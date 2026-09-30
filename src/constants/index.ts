/**
 * Driven by the build mode, never edited by hand — a stale manual flag here
 * silently points production at the dev proxy (and vice versa).
 */
export const IS_PRODUCTION = import.meta.env.PROD;

export const BACKEND_URL = "https://alterlit.ru";

/** The single channel we point readers to whenever something goes wrong. */
export const SUPPORT_EMAIL = "alterlit@mail.ru";

/** Where a reader tops up the "бука" balance. */
export const TOPUP_URL = `${BACKEND_URL}/pay/?currency=books`;

/**
 * In production the SPA is served by Django from BACKEND_URL, so these stay
 * same-origin and the session cookie is sent automatically. In dev the paths
 * stay relative and go through the Vite proxy, which attaches the cookie
 * from the env file.
 */
function apiUrl(path: string): string {
  if (IS_PRODUCTION) return `${BACKEND_URL}${path}`;
  return path;
}

export const CDEK_ENDPOINTS = {
  cities: apiUrl("/api/v1/cdek/cities/"),
  deliveryPoints: apiUrl("/api/v1/cdek/offices/"),
  submitOrder: apiUrl("/api/v1/cdek/order/"),
  submitGuestOrder: apiUrl("/api/v1/cdek/order/guest/"),
  guestPay: apiUrl("/api/v1/pay/guest/"),
  bookInfo: (slug: string) => apiUrl(`/api/v1/preorder/info/${slug}/`),
  /** Doubles as the session check: it only answers for a valid session. */
  balance: apiUrl("/api/v1/users/balance/"),
} as const;

const OSM_CREDIT =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors';

/**
 * The tile provider is picked at build time through VITE_MAP_PROVIDER, so it
 * is ours to switch and never something a reader can flip.
 *
 * - "osm" (the default): OpenStreetMap's own servers. No key, but the usage
 *   policy asks for light traffic.
 * - "carto": CARTO's light basemap. Needs VITE_CARTO_API_KEY; without one
 *   CARTO serves an "API key required" watermark instead of the map, so a
 *   missing key falls back to OSM rather than shipping that.
 *
 * The key is only read when CARTO is chosen, so an OSM build does not carry it.
 * When it is carried it is public: the browser fetches the tiles itself.
 */
const requestedProvider = import.meta.env.VITE_MAP_PROVIDER === "carto" ? "carto" : "osm";
const cartoKey: string =
  requestedProvider === "carto" ? (import.meta.env.VITE_CARTO_API_KEY ?? "") : "";

if (requestedProvider === "carto" && !cartoKey) {
  console.warn("VITE_MAP_PROVIDER=carto but VITE_CARTO_API_KEY is not set: using OpenStreetMap.");
}

export const MAP_PROVIDER: "osm" | "carto" = cartoKey ? "carto" : "osm";

const MAP_TILES = {
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attribution: OSM_CREDIT,
  },
  carto: {
    url: `https://{s}.basemaps.cartocdn.com/rastertiles/light_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(cartoKey)}`,
    attribution: `${OSM_CREDIT} &copy; <a href="https://carto.com/attributions" target="_blank" rel="noopener noreferrer">CARTO</a>`,
  },
} as const;

export const MAP_TILE_URL = MAP_TILES[MAP_PROVIDER].url;

/** Both the OpenStreetMap licence and CARTO's terms require a visible credit. */
export const MAP_ATTRIBUTION = MAP_TILES[MAP_PROVIDER].attribution;

/** Hard cap on one preorder — anything larger is a wholesale conversation. */
export const MAX_BOOKS_PER_ORDER = 20;

/**
 * How long a quantity change has to settle before the balance is re-read.
 * Long enough that holding "+" down costs one request instead of twenty.
 */
export const BALANCE_RECHECK_DELAY_MS = 500;

export const POPULAR_CITIES = [
  "Москва",
  "Санкт-Петербург",
  "Владивосток",
  "Волгоград",
  "Екатеринбург",
  "Казань",
  "Краснодар",
  "Красноярск",
  "Новосибирск",
  "Ростов-на-Дону",
  "Самара",
  "Саратов",
  "Тюмень",
  "Уфа",
  "Хабаровск",
  "Челябинск",
];
