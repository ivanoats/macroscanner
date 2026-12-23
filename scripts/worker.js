// The build supplies the exact static allowlist and its version.
export function installShell(version, files) {
  const prefix = "macroscan-shell-";
  const shell = `${prefix}${version}`;
  self.addEventListener("install", (event) => {
    event.waitUntil(
      caches
        .open(shell)
        .then((cache) =>
          cache.addAll(
            files.map((path) => new Request(path, { cache: "reload" })),
          ),
        ),
    );
  });
  self.addEventListener("activate", (event) => {
    event.waitUntil(
      caches
        .keys()
        .then((keys) =>
          Promise.all(
            keys
              .filter((key) => key.startsWith(prefix) && key !== shell)
              .map((key) => caches.delete(key)),
          ),
        ),
    );
  });
  self.addEventListener("fetch", (event) => {
    const url = new URL(event.request.url);
    if (
      event.request.method !== "GET" ||
      url.origin !== self.location.origin ||
      !files.includes(url.pathname)
    )
      return;
    const cached = () => caches.match(url.pathname, { cacheName: shell });
    event.respondWith(
      url.pathname === "/"
        ? fetch(event.request).catch(cached)
        : cached().then((hit) => hit || fetch(event.request)),
    );
  });
}
