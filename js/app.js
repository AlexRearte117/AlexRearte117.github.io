(() => {
  "use strict";

  const CONFIG = window.APP_CONFIG || {};
  const STORAGE_KEY = "cafeterias:favorites:v2";

  const state = {
    map: null,
    markers: [],
    markerById: new Map(),
    userMarker: null,
    places: [],
    favorites: loadFavorites(),
    activePlaceId: null,
    activeTab: "all",
    userLocation: null,
    searchCenter: null,
    isLoading: false,
  };

  const $ = (id) => document.getElementById(id);
  const dom = {
    map: $("map"),
    results: $("results"),
    status: $("status"),
    statusText: $("status-text"),
    searchInput: $("search-input"),
    searchBtn: $("search-btn"),
    radiusSelect: $("radius-select"),
    sortSelect: $("sort-select"),
    tabAll: $("tab-all"),
    tabFavorites: $("tab-favorites"),
    countAll: $("count-all"),
    countFav: $("count-fav"),
    locateBtn: $("locate-btn"),
    overlay: $("map-overlay"),
    overlayLocateBtn: $("overlay-locate-btn"),
    toast: $("toast"),
  };

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function setStatus(message, mode) {
    dom.statusText.textContent = message;
    dom.status.className = "status" + (mode ? " " + mode : "");
  }

  let toastTimer = null;
  function showToast(message) {
    dom.toast.textContent = message;
    dom.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => dom.toast.classList.remove("show"), 2600);
  }

  function loadFavorites() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.favorites));
    } catch {}
  }

  function isFavorite(id) {
    return Boolean(state.favorites[id]);
  }

  function toggleFavorite(placeId) {
    const place = state.places.find((p) => p.id === placeId) || state.favorites[placeId];
    if (!place) return;
    if (state.favorites[placeId]) {
      delete state.favorites[placeId];
      showToast("Eliminada de favoritas");
    } else {
      state.favorites[placeId] = {
        id: place.id, name: place.name, address: place.address,
        lat: place.lat, lon: place.lon, distance: place.distance,
        openingHours: place.openingHours, website: place.website,
        phone: place.phone, mapsUrl: place.mapsUrl, savedAt: Date.now(),
      };
      showToast("Guardada en favoritas");
    }
    saveFavorites();
    syncFavCount();
    render();
  }
  if (state.activeTab === "favorites") {
    closePopup();
    syncMarkers(getVisiblePlaces());
  }

  function syncFavCount() {
    dom.countFav.textContent = String(Object.keys(state.favorites).length);
  }

  function getApiKey() {
    const key = (CONFIG.GEOAPIFY_API_KEY || "").trim();
    if (!key || key === "TU_API_KEY_AQUI") return "";
    return key;
  }

  function getRadius() {
    const v = parseInt(dom.radiusSelect.value, 10);
    return Number.isFinite(v) ? v : (CONFIG.DEFAULT_RADIUS || 2000);
  }

  function toRad(v) { return (v * Math.PI) / 180; }

  function computeDistance(a, b) {
    if (!a || !b || a.lat == null || a.lon == null || b.lat == null || b.lon == null) return null;
    const R = 6371000;
    const dLat = toRad(b.lat - a.lat);
    const dLon = toRad(b.lon - a.lon);
    const lat1 = toRad(a.lat);
    const lat2 = toRad(b.lat);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function formatDistance(meters) {
    if (meters == null || !isFinite(meters)) return "";
    if (meters < 1000) return Math.round(meters) + " m";
    return (meters / 1000).toFixed(meters < 10000 ? 1 : 0) + " km";
  }

  function normalizePlace(feature) {
    const p = feature.properties || {};
    const g = (feature.geometry && feature.geometry.coordinates) || [];
    const lon = typeof p.lon === "number" ? p.lon : g[0];
    const lat = typeof p.lat === "number" ? p.lat : g[1];
    const raw = (p.datasource && p.datasource.raw) || {};
    const name = p.name || p.address_line1 || "Cafetería";
    const address = p.formatted || p.address_line2 || [p.street, p.housenumber, p.city || p.town || p.village].filter(Boolean).join(" ") || "Dirección no disponible";
    const place = {
      id: p.place_id || (name + ":" + lat + ":" + lon),
      name,
      address,
      lat,
      lon,
      distance: typeof p.distance === "number" ? p.distance : null,
      openingHours: p.opening_hours || raw.opening_hours || "",
      website: p.website || raw.website || raw["contact:website"] || "",
      phone: (p.contact && p.contact.phone) || raw.phone || raw["contact:phone"] || "",
    };
    place.mapsUrl = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(lat + "," + lon);
    if (place.distance == null) {
      const origin = state.userLocation || state.searchCenter;
      if (origin) place.distance = computeDistance(origin, { lat, lon });
    }
    return place;
  }

  function showOverlay(title, message, buttonText, buttonAction) {
    dom.overlay.classList.add("visible");
    dom.overlay.querySelector("h2").textContent = title;
    dom.overlay.querySelector("p").innerHTML = message;
    dom.overlayLocateBtn.textContent = buttonText;
    dom.overlayLocateBtn.onclick = buttonAction;
  }

  function hideOverlay() {
    dom.overlay.classList.remove("visible");
    dom.overlayLocateBtn.textContent = "Usar mi ubicación";
    dom.overlayLocateBtn.onclick = () => locateUser(true);
  }

  function initMap() {
    const key = getApiKey();
    const center = CONFIG.DEFAULT_CENTER || { lat: 40.4168, lng: -3.7038 };
    const styleUrl = key
      ? (CONFIG.MAP_STYLE || "https://maps.geoapify.com/v1/styles/osm-bright/style.json") + "?apiKey=" + encodeURIComponent(key)
      : "https://demotiles.maplibre.org/style.json";

    state.map = new maplibregl.Map({
      container: dom.map,
      style: styleUrl,
      center: [center.lon ?? center.lng ?? -3.7038, center.lat],
      zoom: CONFIG.DEFAULT_ZOOM || 14,
      attributionControl: true,
    });
    state.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    state.map.on("click", (e) => {
      const el = e.originalEvent && e.originalEvent.target;
      if (el && el.closest && el.closest(".cafe-marker")) return;
      closePopup();
      setActiveCard(null);
    });
  }

  let activePopup = null;
  function closePopup() {
    if (activePopup) { activePopup.remove(); activePopup = null; }
  }

  function clearMarkers() {
    state.markers.forEach((m) => m.remove());
    state.markers = [];
    state.markerById.clear();
  }

  function makeMarkerElement(place, active) {
    const el = document.createElement("button");
    el.className = "cafe-marker" + (active ? " active" : "");
    el.type = "button";
    el.setAttribute("aria-label", place.name);
    el.innerHTML =
      '<svg width="28" height="36" viewBox="0 0 24 32" fill="none" xmlns="http://www.w3.org/2000/svg">' +
      '<path d="M12 1C7.03 1 3 5.03 3 10c0 6.75 9 13 9 13s9-6.25 9-13c0-4.97-4.03-9-9-9z" fill="currentColor" stroke="#fff" stroke-width="1.5"/>' +
      '<circle cx="12" cy="10" r="3.5" fill="#fff" fill-opacity="0.95"/>' +
      "</svg>";
    el.addEventListener("click", (e) => {
      e.stopPropagation();
      focusPlace(place.id, { pan: false, scroll: true });
    });
    return el;
  }

  function syncMarkers(places) {
    clearMarkers();
    const bounds = new maplibregl.LngLatBounds();
    let hasPoint = false;
    places.forEach((place) => {
      if (place.lat == null || place.lon == null) return;
      const el = makeMarkerElement(place, place.id === state.activePlaceId);
      const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat([place.lon, place.lat])
        .addTo(state.map);
      state.markers.push(marker);
      state.markerById.set(place.id, { marker, el, place });
      bounds.extend([place.lon, place.lat]);
      hasPoint = true;
    });
    if (state.userLocation) {
      bounds.extend([state.userLocation.lon, state.userLocation.lat]);
      hasPoint = true;
    }
    if (hasPoint && !state.activePlaceId) {
      if (places.length === 1) {
        state.map.easeTo({ center: [places[0].lon, places[0].lat], zoom: 15 });
      } else {
        state.map.fitBounds(bounds, { padding: 50, maxZoom: 15, duration: 600 });
      }
    }
  }

  function updateMarkerStyles() {
    state.markerById.forEach((entry, id) => {
      entry.el.classList.toggle("active", id === state.activePlaceId);
      entry.marker.getElement().style.zIndex = id === state.activePlaceId ? "10" : "1";
    });
  }

  function showPopup(place) {
    if (!place || place.lat == null) return;
    closePopup();
    const dist = formatDistance(place.distance);
    const hours = place.openingHours ? `<p class="iw-meta">${esc(place.openingHours)}</p>` : "";
    const link = place.mapsUrl ? `<a class="iw-link" href="${esc(place.mapsUrl)}" target="_blank" rel="noopener">Abrir en Google Maps</a>` : "";
    const distHtml = dist ? `<p class="iw-status open">${esc(dist)}</p>` : "";
    activePopup = new maplibregl.Popup({ offset: 28, closeButton: true, maxWidth: "260px" })
      .setLngLat([place.lon, place.lat])
      .setHTML(`<div class="iw"><p class="iw-name">${esc(place.name)}</p><p class="iw-meta">${esc(place.address)}</p>${distHtml}${hours}${link}</div>`)
      .addTo(state.map);
  }

  function setUserMarker(pos) {
    if (state.userMarker) {
      state.userMarker.setLngLat([pos.lon, pos.lat]);
      return;
    }
    const el = document.createElement("div");
    el.className = "user-marker";
    el.innerHTML = '<span class="user-marker-dot"></span>';
    state.userMarker = new maplibregl.Marker({ element: el, anchor: "center" })
      .setLngLat([pos.lon, pos.lat])
      .addTo(state.map);
  }

  async function geocodeQuery(query, key) {
    const url = "https://api.geoapify.com/v1/geocode/search?text=" + encodeURIComponent(query) +
      "&limit=1&format=json&apiKey=" + encodeURIComponent(key);
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    const hit = data && data.results && data.results[0];
    if (!hit || typeof hit.lat !== "number" || typeof hit.lon !== "number") return null;
    return { lat: hit.lat, lon: hit.lon, label: hit.formatted || query };
  }

  async function fetchCafes(center, radius, key) {
    const url = "https://api.geoapify.com/v2/places?categories=catering.cafe&filter=circle:" +
      encodeURIComponent(center.lon + "," + center.lat + "," + radius) +
      "&bias=proximity:" + encodeURIComponent(center.lon + "," + center.lat) +
      "&limit=40&apiKey=" + encodeURIComponent(key);
    const res = await fetch(url);
    if (!res.ok) {
      let detail = "";
      try { const body = await res.json(); detail = body.message || body.error || ""; } catch {}
      const err = new Error("Error de la API de Geoapify" + (detail ? ": " + detail : "") + " (" + res.status + ")");
      err.status = res.status;
      throw err;
    }
    const data = await res.json();
    return (data && data.features) || [];
  }
  let ultimaBusqueda = 0;
  async function searchCafes() {
    const key = getApiKey();
    if (!key) {
      setStatus("Falta la clave de Geoapify. Configúrala en js/config.js.", "error");
      showOverlay(
        "Configura tu clave de Geoapify",
        'Obtén una clave gratuita (sin tarjeta) en <a class="link-btn" href="https://myprojects.geoapify.com/" target="_blank" rel="noopener">myprojects.geoapify.com</a> y pégala en <code style="background:#f3e8df;padding:2px 6px;border-radius:4px;">js/config.js</code>.',
        "Reintentar",
        () => window.location.reload()
      );
      dom.results.innerHTML = renderEmptyState();
      return;
    }

    const query = dom.searchInput.value.trim();
    const radius = getRadius();
    let center = state.searchCenter || state.userLocation || CONFIG.DEFAULT_CENTER;
    if (!center) {
      setStatus("No hay una ubicación disponible para buscar.", "error");
      return;
    }
    // normalizar center a {lat,lon}
    center = { lat: center.lat, lon: center.lon ?? center.lng };

    state.isLoading = true;
    const miBusqueda = ++ultimaBusqueda;
    state.activePlaceId = null;
    setStatus(query ? "Buscando \"" + query + "\"..." : "Buscando cafeterías cercanas...", "loading");
    dom.results.innerHTML = renderSkeleton();

    try {
      if (query) {
        try {
          const geo = await geocodeQuery(query, key);
          if (geo) {
            center = { lat: geo.lat, lon: geo.lon };
            state.searchCenter = center;
          }
        } catch {
          // si falla geocoding, seguimos buscando alrededor del centro actual
        }
      }

      const features = await fetchCafes(center, radius, key);
      let places = features.map(normalizePlace).filter((p) => p.lat != null && p.lon != null);

      // si el usuario escribió algo y geocoding no movió mucho, filtramos por nombre como ayuda
      if (query) {
        const q = query.toLowerCase();
        const nameMatches = places.filter((p) => (p.name || "").toLowerCase().includes(q) || (p.address || "").toLowerCase().includes(q));
        // si hay coincidencias por nombre, las priorizamos; si no, mostramos las cercanas a la zona encontrada
        if (nameMatches.length > 0 && nameMatches.length < places.length) {
          const rest = places.filter((p) => !nameMatches.includes(p));
          places = nameMatches.concat(rest);
        }
      }

      // recalcular distancias respecto al centro de búsqueda/usuario
      const distOrigin = state.userLocation || state.searchCenter || center;
      places.forEach((p) => { if (p.distance == null) p.distance = computeDistance(distOrigin, p); });

      // dedupe por id
      const seen = new Set();
      places = places.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));

      state.places = places;
      dom.countAll.textContent = String(state.places.length);
      setStatus(
        state.places.length + (state.places.length === 1 ? " cafetería encontrada" : " cafeterías encontradas"),
        "ready"
      );
      state.isLoading = false;
      render();
      syncMarkers(getVisiblePlaces());
    } catch (err) {
      console.error(err);
      if (miBusqueda !== ultimaBusqueda) return;
      state.places = [];
      dom.countAll.textContent = "0";
      state.isLoading = false;
      render();
      clearMarkers();
      if (err && (err.status === 401 || err.status === 403)) {
        setStatus("Clave de Geoapify inválida o sin permisos. Revisa js/config.js.", "error");
      } else {
        setStatus("No se pudo completar la búsqueda. Revisa la conexión o la clave.", "error");
      }
    } finally {
      if (miBusqueda === ultimaBusqueda) state.isLoading = false;
    }
  }

  function renderSkeleton() {
    let out = "";
    for (let i = 0; i < 4; i++) {
      out += `<li class="card" style="pointer-events:none; opacity:0.55;">
        <div class="card-photo-placeholder"></div>
        <div class="card-body">
          <div style="height:14px; width:70%; background:#ece5dd; border-radius:4px; margin:4px 0 10px;"></div>
          <div style="height:10px; width:45%; background:#f0eae3; border-radius:4px; margin-bottom:10px;"></div>
          <div style="height:10px; width:85%; background:#f0eae3; border-radius:4px;"></div>
        </div></li>`;
    }
    return out;
  }

  function getVisiblePlaces() {
    let list;
    if (state.activeTab === "favorites") {
      const currentById = new Map(state.places.map((p) => [p.id, p]));
      list = Object.values(state.favorites).map((fav) => {
        const fresh = currentById.get(fav.id);
        const merged = fresh ? { ...fav, ...fresh } : { ...fav };
        merged.distance = computeDistance(state.userLocation || state.searchCenter, merged);
        return merged;
      });
    } else {
      list = [...state.places];
    }
    const sort = dom.sortSelect.value;
    if (sort === "distance") {
      list.sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity));
    } else if (sort === "name") {
      list.sort((a, b) => (a.name || "").localeCompare(b.name || "", "es"));
    }
    return list;
  }

  function render() {
    const places = getVisiblePlaces();
    dom.countAll.textContent = String(state.places.length);
    syncFavCount();
    dom.results.innerHTML = places.length === 0 ? renderEmptyState() : places.map(renderCard).join("");
  }

  function renderEmptyState() {
    if (state.activeTab === "favorites") {
      return `<li class="empty-state">
        <div class="empty-state-icon" aria-hidden="true">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"/></svg>
        </div>
        <h3>Sin favoritas aún</h3>
        <p>Guarda tus cafeterías preferidas tocando el corazón y las verás aquí.</p>
      </li>`;
    }
    if (state.isLoading) return renderSkeleton();
    return `<li class="empty-state">
      <div class="empty-state-icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>
      </div>
      <h3>No hay resultados</h3>
      <p>Prueba a ampliar el radio o buscar otra zona.</p>
    </li>`;
  }

  function renderCard(place) {
    const fav = isFavorite(place.id);
    const dist = formatDistance(place.distance);
    const distHtml = dist ? `<span class="card-distance">${esc(dist)}</span>` : "";
    const hours = place.openingHours
      ? `<span class="badge badge-unknown"><span class="badge-dot"></span>${esc(place.openingHours.length > 28 ? place.openingHours.slice(0, 28) + "…" : place.openingHours)}</span>`
      : `<span class="badge badge-unknown"><span class="badge-dot"></span>Horario no disponible</span>`;
    const safeId = esc(place.id);
    const active = place.id === state.activePlaceId ? " active" : "";
    const mapsUrl = place.mapsUrl ? esc(place.mapsUrl) : "#";
    const detail = place.phone ? esc(place.phone) : (place.website ? esc(new URL(place.website).hostname.replace(/^www\./, "")) : "Cafetería");

    return `
      <li class="card${active}" data-place-id="${safeId}" tabindex="0" role="button" aria-label="Ver ${esc(place.name)} en el mapa">
        <div class="card-photo-placeholder" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>
        </div>
        <div class="card-body">
          <div class="card-top">
            <div style="min-width:0; flex:1;">
              <p class="card-name" title="${esc(place.name)}">${esc(place.name)}</p>
              <div class="card-meta">
                <span class="card-reviews">${detail}</span>
              </div>
            </div>
            <button class="fav-btn ${fav ? "active" : ""}" data-fav-id="${safeId}" aria-label="${fav ? "Quitar de favoritas" : "Guardar en favoritas"}" aria-pressed="${fav ? "true" : "false"}" title="${fav ? "Quitar de favoritas" : "Guardar en favoritas"}">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78L12 21.23l8.84-8.84a5.5 5.5 0 0 0 0-7.78Z"/>
              </svg>
            </button>
          </div>
          <p class="card-address" title="${esc(place.address)}">${esc(place.address)}</p>
          <div class="card-footer">
            ${hours}
            <div class="card-actions">
              ${distHtml}
              <a class="card-link" href="${mapsUrl}" target="_blank" rel="noopener" data-ext-link="1">Mapa</a>
            </div>
          </div>
        </div>
      </li>`;
  }

  function setActiveCard(placeId) {
    state.activePlaceId = placeId;
    dom.results.querySelectorAll(".card[data-place-id]").forEach((el) => {
      el.classList.toggle("active", el.getAttribute("data-place-id") === placeId);
    });
    updateMarkerStyles();
  }

  function focusPlace(placeId, opts) {
    const options = opts || {};
    const place = getVisiblePlaces().find((p) => p.id === placeId) ||
      state.places.find((p) => p.id === placeId) ||
      state.favorites[placeId];
    if (!place) return;

    const onMap = state.markerById.has(placeId);
    if (!onMap && place.lat != null && place.lon != null) {
      syncMarkers(getVisiblePlaces());
    }
    setActiveCard(placeId);

    if (place.lat != null && place.lon != null) {
      if (options.pan !== false) {
        state.map.easeTo({ center: [place.lon, place.lat], zoom: Math.max(state.map.getZoom(), 15) });
      }
      showPopup(place);
    }
    if (options.scroll) {
      const card = dom.results.querySelector(`.card[data-place-id="${CSS.escape(placeId)}"]`);
      if (card) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  function handleResultsClick(e) {
    const favBtn = e.target.closest("[data-fav-id]");
    if (favBtn) {
      e.preventDefault();
      e.stopPropagation();
      toggleFavorite(favBtn.getAttribute("data-fav-id"));
      return;
    }
    if (e.target.closest("[data-ext-link]")) { e.stopPropagation(); return; }
    const card = e.target.closest(".card[data-place-id]");
    if (card) focusPlace(card.getAttribute("data-place-id"), { pan: true, scroll: false });
  }

  function handleResultsKeydown(e) {
    if (e.key !== "Enter" && e.key !== " ") return;
    if (e.target.closest("[data-fav-id]")) return;
    const card = e.target.closest(".card[data-place-id]");
    if (card) { e.preventDefault(); focusPlace(card.getAttribute("data-place-id"), { pan: true, scroll: false }); }
  }

  function setTab(tab) {
    state.activeTab = tab;
    dom.tabAll.classList.toggle("active", tab === "all");
    dom.tabFavorites.classList.toggle("active", tab === "favorites");
    state.activePlaceId = null;
    closePopup();
    render();
    if (state.map) syncMarkers(getVisiblePlaces());
  }

  function locateUser(triggerSearch) {
    if (!navigator.geolocation) {
      setStatus("Tu navegador no soporta geolocalización. Busca una zona manualmente.", "error");
      showOverlay("Ubicación no disponible", "Tu navegador no soporta geolocalización. Puedes buscar una zona manualmente.", "Buscar en el mapa", () => { hideOverlay(); });
      if (triggerSearch) { state.searchCenter = normalizeCenter(CONFIG.DEFAULT_CENTER); searchCafes(); }
      return;
    }
    setStatus("Localizando tu posición...", "loading");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const loc = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        state.userLocation = loc;
        state.searchCenter = loc;
        hideOverlay();
        if (state.map) {
          state.map.easeTo({ center: [loc.lon, loc.lat], zoom: 14 });
          setUserMarker(loc);
        }
        if (triggerSearch) searchCafes();
        else setStatus("Ubicación actualizada.", "ready");hideOverlay();
      },
      (err) => {
        let msg = "No se pudo obtener tu ubicación.";
        if (err && err.code === 1) msg = "Permiso de ubicación denegado. Puedes buscar una zona manualmente.";
        if (err && err.code === 2) msg = "Ubicación no disponible. Puedes buscar una zona manualmente.";
        if (err && err.code === 3) msg = "Se agotó el tiempo para obtener la ubicación.";
        setStatus(msg, "error");
        showOverlay("Activa tu ubicación", "Para mostrarte cafeterías cercanas automáticamente, permite el acceso a tu ubicación o busca una zona manualmente.", "Usar mi ubicación", () => locateUser(true));
        if (!state.searchCenter) {
          state.searchCenter = normalizeCenter(CONFIG.DEFAULT_CENTER);
          if (triggerSearch && state.map) searchCafes();
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 120000 }
    );
  }

  function normalizeCenter(c) {
    if (!c) return null;
    return { lat: c.lat, lon: c.lon ?? c.lng };
  }

  function bindEvents() {
    dom.searchBtn.addEventListener("click", () => { searchCafes(); });
    dom.searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); searchCafes(); }
    });
    dom.radiusSelect.addEventListener("change", () => { if (state.map) searchCafes(); });
    dom.sortSelect.addEventListener("change", () => {
      render();
      syncMarkers(getVisiblePlaces());
      if (state.activePlaceId) focusPlace(state.activePlaceId, { pan: false, scroll: false });
    });
    dom.tabAll.addEventListener("click", () => setTab("all"));
    dom.tabFavorites.addEventListener("click", () => setTab("favorites"));
    dom.results.addEventListener("click", handleResultsClick);
    dom.results.addEventListener("keydown", handleResultsKeydown);
    dom.locateBtn.addEventListener("click", () => {
      dom.searchInput.value = "";
      locateUser(true);
    });
    dom.overlayLocateBtn.addEventListener("click", () => locateUser(true));
  }

  function init() {
    dom.countFav.textContent = String(Object.keys(state.favorites).length);
    dom.results.innerHTML = renderEmptyState();

    if (typeof maplibregl === "undefined") {
      setStatus("No se pudo cargar el mapa (MapLibre). Revisa tu conexión.", "error");
      return;
    }

    const key = getApiKey();
    initMap();
    bindEvents();
    syncFavCount();

    state.map.on("load", () => {
      if (!key) {
        setStatus("Falta la clave de Geoapify. Configúrala en js/config.js.", "error");
        showOverlay(
          "Configura tu clave de Geoapify",
          'Obtén una clave gratuita (sin tarjeta) en <a class="link-btn" href="https://myprojects.geoapify.com/" target="_blank" rel="noopener">myprojects.geoapify.com</a> y pégala en <code style="background:#f3e8df;padding:2px 6px;border-radius:4px;">js/config.js</code> (GEOAPIFY_API_KEY).',
          "Ya la pegué, recargar",
          () => window.location.reload()
        );
        // Aún intentamos geolocalizar para centrar el mapa
        locateUser(false);
        return;
      }
      locateUser(true);
    });

    state.map.on("error", (e) => {
      console.error("Map error:", e && e.error || e);
      const codigo = e.error && e.error.status;
      if (codigo === 401 || codigo === 403) {
        setStatus("Clave de Geoapify inválida. Revisá js/config.js.", "error");
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
