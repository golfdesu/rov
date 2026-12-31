const STATIC_CACHE = "minidraft-static-v3";
const AVATAR_CACHE = "minidraft-avatars-v1";
const ACTIVE_CACHES = new Set([STATIC_CACHE, AVATAR_CACHE]);
const BUILD_MARKER = "/__minidraft-build-entry__";
const ENTRY_PATTERN = /\/assets\/index-[\w-]+\.js/;
const ASSET_PATTERN = /\/assets\/[\w.-]+/g;

// Hashed bundles pile up across deploys; when the entry bundle changes, drop cached
// assets the new index.html no longer references (lazy chunks refetch on demand).
async function pruneStaleAssets(cache, html) {
  const entry = html.match(ENTRY_PATTERN);
  if (!entry) return;
  const marker = await cache.match(BUILD_MARKER);
  if (marker && (await marker.text()) === entry[0]) return;
  const keep = new Set(html.match(ASSET_PATTERN) || []);
  const keys = await cache.keys();
  await Promise.all(
    keys
      .filter((req) => {
        const path = new URL(req.url).pathname;
        return path.startsWith("/assets/") && !keep.has(path);
      })
      .map((req) => cache.delete(req)),
  );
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

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

// Tabs still running a pre-update bundle. Current pages report themselves ("minidraft-build"),
// so a window open at activation that never reports is stale: reload it once, never mid-use —
// when it is hidden, or when it refreshes its session on return to the tab (GET /auth/me).
const LEGACY_CLIENTS_KEY = "/__minidraft-legacy-clients__";
const reportedClients = new Set();
let legacyClients = null;
let legacyClientsLoad = null;
let legacySweep = null;
let legacySweepRemaining = 0;

async function fetchCurrentEntry() {
  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(3000)
        : undefined;
    const response = await fetch("/", { cache: "no-store", headers: { Accept: "text/html" }, signal });
    if (!response.ok) return null;
    const html = await response.text();
    const match = html.match(ENTRY_PATTERN);
    if (!match) return null;
    const cache = await caches.open(STATIC_CACHE);
    // Prune stale hashed bundles and update BUILD_MARKER together so deploys never skip cleanup.
    await pruneStaleAssets(cache, html);
    return match[0];
  } catch {
    return null;
  }
}

async function loadLegacyClients() {
  if (legacyClients) return legacyClients;
  legacyClientsLoad ??= (async () => {
    try {
      const cache = await caches.open(STATIC_CACHE);
      const stored = await cache.match(LEGACY_CLIENTS_KEY);
      const ids = stored ? await stored.json().catch(() => []) : [];
      legacyClients ??= new Set(ids);
      return legacyClients;
    } finally {
      legacyClientsLoad = null;
    }
  })();
  return legacyClientsLoad;
}

async function saveLegacyClients() {
  const cache = await caches.open(STATIC_CACHE);
  await cache.put(LEGACY_CLIENTS_KEY, new Response(JSON.stringify([...(legacyClients || [])])));
}

async function reloadLegacyClient(client, force) {
  if (!client || client.type !== "window" || reportedClients.has(client.id)) return;
  const legacy = await loadLegacyClients();
  if (!legacy.has(client.id) || (!force && client.visibilityState !== "hidden")) return;
  legacy.delete(client.id); // at most one reload per stale tab
  await saveLegacyClients();
  await client.navigate(client.url).catch(() => {});
}

async function pruneLegacyClients(windows) {
  const legacy = await loadLegacyClients();
  const activeIds = new Set(windows.map((client) => client.id));
  for (const id of Array.from(reportedClients)) {
    if (!activeIds.has(id)) reportedClients.delete(id);
  }
  if (legacy.size === 0) return legacy;
  let changed = false;
  for (const id of Array.from(legacy)) {
    if (!activeIds.has(id) || reportedClients.has(id)) {
      legacy.delete(id);
      changed = true;
    }
  }
  if (changed) await saveLegacyClients();
  return legacy;
}

async function sweepHiddenLegacyClients() {
  const windows = await self.clients.matchAll({ type: "window" });
  const legacy = await pruneLegacyClients(windows);
  if (legacy.size === 0) return;
  await Promise.all(windows.map((client) => reloadLegacyClient(client, false)));
}

function extendLegacySweep(legacy) {
  legacySweepRemaining = 8;
  legacySweep ??= (async () => {
    try {
      while (legacySweepRemaining > 0 && legacy.size > 0) {
        await new Promise((resolve) => setTimeout(resolve, 15000));
        await sweepHiddenLegacyClients();
        legacySweepRemaining -= 1;
      }
    } finally {
      legacySweep = null;
    }
  })();
  return legacySweep;
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !ACTIVE_CACHES.has(k)).map((k) => caches.delete(k))))
      // Record the deployed entry bundle before claiming clients so controllerchange compares against it.
      .then(() => fetchCurrentEntry())
      .then(async (currentEntry) => {
        await self.clients.claim();
        if (!currentEntry) return;
        const windows = await self.clients.matchAll({ type: "window" });
        legacyClients = new Set(windows.map((client) => client.id).filter((id) => !reportedClients.has(id)));
        return saveLegacyClients();
      }),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "minidraft-build" || !event.source) return;
  const entry = typeof event.data.entry === "string" ? event.data.entry : "";
  // A current page is alive: ignore legacy tabs without a matching entry id so they stay eligible for reload.
  event.waitUntil(
    (async () => {
      if (!entry) return;
      const cache = await caches.open(STATIC_CACHE);
      const marker = await cache.match(BUILD_MARKER);
      const current = marker ? await marker.text() : null;
      if (current && entry !== current) return;
      reportedClients.add(event.source.id);
      const legacy = await loadLegacyClients();
      if (legacy.delete(event.source.id)) await saveLegacyClients();
      if (legacy.size > 0) await extendLegacySweep(legacy);
    })(),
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
      bgTasks.push(cache.put("/", response.clone()).catch(() => {}));
      bgTasks.push(
        response
          .clone()
          .text()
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
  if (event.clientId && !reportedClients.has(event.clientId) && (!legacyClients || legacyClients.has(event.clientId))) {
    const onReturn = url.origin === self.location.origin && url.pathname === "/auth/me";
    event.waitUntil(
      self.clients
        .get(event.clientId)
        .then((client) => reloadLegacyClient(client, onReturn))
        .catch(() => {}),
    );
  }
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
