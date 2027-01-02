const STATIC_CACHE = "minidraft-static-v3";
const AVATAR_CACHE = "minidraft-avatars-v1";
const ACTIVE_CACHES = new Set([STATIC_CACHE, AVATAR_CACHE]);
const BUILD_MARKER = "/__minidraft-build-entry__";
const PREV_ASSETS_KEY = "/__minidraft-prev-assets__";
const ENTRY_PATTERN = /\/assets\/index-[\w-]+\.js/;
const ASSET_PATTERN = /\/assets\/[\w.-]+/g;

// Hashed bundles pile up across deploys; when the entry bundle changes, keep the
// current and immediately previous deploy's cached assets (including lazy chunks) so
// still-open tabs and offline fallback stay intact across transitions, while pruning
// anything from two deploys ago.
async function pruneStaleAssets(cache, html) {
  const entry = html.match(ENTRY_PATTERN);
  if (!entry) return;
  const marker = await cache.match(BUILD_MARKER);
  if (marker && (await marker.text()) === entry[0]) return;
  const currentAssets = new Set(html.match(ASSET_PATTERN) || []);
  const prevStored = await cache.match(PREV_ASSETS_KEY);
  const prevList = prevStored ? await prevStored.json().catch(() => []) : [];
  const prevSet = new Set(Array.isArray(prevList) ? prevList : []);
  const keys = await cache.keys();
  const deleted = new Set();
  const toDelete = [];
  const cachedAssets = [];
  for (const req of keys) {
    const path = new URL(req.url).pathname;
    if (!path.startsWith("/assets/")) continue;
    cachedAssets.push(path);
    if (prevSet.has(path) && !currentAssets.has(path)) {
      deleted.add(path);
      toDelete.push(cache.delete(req));
    }
  }
  await Promise.all(toDelete);
  const nextPrev = [...new Set(cachedAssets.filter((path) => !deleted.has(path) && !currentAssets.has(path)))];
  await cache.put(PREV_ASSETS_KEY, new Response(JSON.stringify(nextPrev)));
  await cache.put(BUILD_MARKER, new Response(entry[0]));
}

const NETWORK_ONLY_PREFIXES = [
  "/auth",
  "/billing",
  "/predict",
  "/practice/predict",
  "/practice/start",
  "/draft",
  "/tier-lists",
  "/room",
  "/rooms",
  "/user",
  "/admin",
  "/telemetry",
  "/survey",
  "/feedback",
  "/inbox",
  "/announcements",
  "/health",
  "/analytics/",
  "/meta/pro-pools",
  "/privacy",
  "/sitemap.xml",
  "/combat",
  "/heroes",
  "/heroes-media",
  "/items-media",
];

async function refreshBuildMarker() {
  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(3000)
        : undefined;
    const response = await fetch("/", { cache: "no-store", headers: { Accept: "text/html" }, signal });
    if (!response.ok || response.redirected) return;
    const contentType = response.headers.get("content-type") || "";
    const cacheControl = (response.headers.get("cache-control") || "").toLowerCase();
    if (!contentType.includes("text/html") || cacheControl.includes("no-store")) return;
    const html = await response.text();
    if (!ENTRY_PATTERN.test(html)) return;
    const cache = await caches.open(STATIC_CACHE);
    // Cache the matching root shell before pruning older assets so offline fallback never points at deleted scripts.
    await cache.put(
      "/",
      new Response(html, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
    );
    await pruneStaleAssets(cache, html);
  } catch {
    // Offline activation keeps the existing cached shell and assets intact
  }
}

// Wait for an explicit SKIP_WAITING message when updating an active worker so
// open tabs reload on the user's terms instead of mid-draft. First installs
// activate immediately without waiting.
self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") {
    event.waitUntil(self.skipWaiting());
  }
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !ACTIVE_CACHES.has(k)).map((k) => caches.delete(k))))
      .then(() => refreshBuildMarker())
      .then(() => self.clients.claim()),
  );
});

function isNetworkOnlyPath(pathname) {
  return NETWORK_ONLY_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix));
}

async function cacheFirst(request, cacheName, bgTasks) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      bgTasks.push(cache.put(request, response.clone()).catch(() => {}));
    }
    return response;
  } catch {
    return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
  }
}

async function staleWhileRevalidate(request, cacheName, bgTasks) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const revalidate = fetch(request)
    .then(async (response) => {
      if (response && response.ok) {
        await cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => null);
  bgTasks.push(revalidate);
  if (cached) return cached;
  const network = await revalidate;
  if (network) return network;
  return new Response("Offline", { status: 503, statusText: "Service Unavailable" });
}

// These pages carry their own content and tags, so they never become the shell that other pages start from offline.
const PRERENDERED_PATH = /^\/(?:tier$|meta$|pro-pools$|counter\/)/;

async function networkFirstNavigation(request, bgTasks) {
  const cache = await caches.open(STATIC_CACHE);
  try {
    const response = await fetch(request);
    const contentType = response.headers.get("content-type") || "";
    const cacheControl = (response.headers.get("cache-control") || "").toLowerCase();
    if (
      response &&
      response.ok &&
      !response.redirected &&
      !cacheControl.includes("no-store") &&
      contentType.includes("text/html") &&
      !PRERENDERED_PATH.test(new URL(request.url).pathname)
    ) {
      const shellCopy = response.clone();
      const htmlCopy = response.clone();
      bgTasks.push(
        cache
          .put("/", shellCopy)
          .then(() => htmlCopy.text())
          .then((html) => pruneStaleAssets(cache, html))
          .catch(() => {}),
      );
    }
    return response;
  } catch {
    return (
      (await cache.match(request)) ||
      (await cache.match("/")) ||
      new Response("Offline", { status: 503, statusText: "Service Unavailable" })
    );
  }
}

function respondWithBackground(event, handler) {
  const bgTasks = [];
  const responsePromise = handler(bgTasks);
  event.respondWith(responsePromise);
  // Register waitUntil synchronously during the fetch event, waiting for both response and background cache writes.
  event.waitUntil(
    responsePromise
      .catch(() => {})
      .then(() => Promise.allSettled(bgTasks)),
  );
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const { pathname } = url;
  if (isNetworkOnlyPath(pathname) || pathname === "/sw.js") {
    return;
  }

  if (request.mode === "navigate") {
    respondWithBackground(event, (bg) => networkFirstNavigation(request, bg));
    return;
  }

  if (pathname.startsWith("/avatars/")) {
    respondWithBackground(event, (bg) => cacheFirst(request, AVATAR_CACHE, bg));
    return;
  }

  if (pathname.startsWith("/assets/")) {
    respondWithBackground(event, (bg) => cacheFirst(request, STATIC_CACHE, bg));
    return;
  }

  if (
    pathname === "/favicon.svg" ||
    pathname === "/icon-192.png" ||
    pathname === "/logo.png" ||
    pathname === "/manifest.webmanifest"
  ) {
    respondWithBackground(event, (bg) => staleWhileRevalidate(request, STATIC_CACHE, bg));
  }
});
