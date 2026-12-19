import type { Draft } from "./components/Composer";

// Consume a handoff once, including under React development StrictMode.
let pending: Promise<Draft | null> | undefined;
export function receiveSharedDraft() {
  if (pending) return pending;
  const token = new URLSearchParams(location.search).get("incoming");
  if (!token || !/^[a-f0-9-]{36}$/i.test(token)) return Promise.resolve(null);
  history.replaceState(null, "", "/");
  pending = (async () => {
    const response = await fetch(`/shared-draft/${token}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Expired handoff");
    const form = await response.formData();
    const file = form.get("image");
    const text = form.get("text") || form.get("url") || form.get("title");
    const image = file instanceof File && file.size ? file : null;
    if (!image && typeof text !== "string") throw new Error("Empty handoff");
    return { text: typeof text === "string" ? text : "", image };
  })().finally(() => {
    pending = undefined;
  });
  return pending;
}

export function registerShareTarget() {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/share-worker.js").catch(() => {
      // A blocked service worker must not stop ordinary text or screenshot checks.
    });
  }
}
