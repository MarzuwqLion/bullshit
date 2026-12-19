// Web Share Target only. No offline cache, cookie access or report persistence.
const pending = new Map();
self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === "/share-target" && event.request.method === "POST") {
    event.respondWith((async () => {
      const key = crypto.randomUUID();
      const form = await event.request.formData();
      const image = form.get("image");
      if (image instanceof File && image.size > 10 * 1024 * 1024) {
        return new Response("Choose a screenshot up to 10 MB.", { status: 413 });
      }
      if (pending.size >= 4) pending.delete(pending.keys().next().value);
      pending.set(key, { form, expires: Date.now() + 60000 });
      setTimeout(() => pending.delete(key), 60000);
      return Response.redirect(`${url.origin}/?incoming=${key}`, 303);
    })());
  } else if (url.pathname.startsWith("/shared-draft/")) {
    const key = url.pathname.slice("/shared-draft/".length);
    const item = pending.get(key);
    pending.delete(key);
    const headers = { "Cache-Control": "no-store" };
    event.respondWith(item && item.expires > Date.now()
      ? new Response(item.form, { headers })
      : new Response("Expired", { status: 410, headers }));
  }
});
