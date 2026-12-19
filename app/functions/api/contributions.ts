import { jsonResponse } from "../_lib/http";
import type { LibraryEnv } from "../_lib/library";
import { contribution } from "../_lib/librarySchemas";

async function readSubmission(request: Request) {
  const limit = 4096;
  const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type !== "application/json" || Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let body = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    body += decoder.decode(value, { stream: true });
  }
  return contribution.parse(JSON.parse(body + decoder.decode()));
}

export const onRequestPost: PagesFunction<LibraryEnv> = async ({ env, request }) => {
  const unavailable = () => jsonResponse({ detail: "Contributions are temporarily unavailable." }, 503);
  if (!env.CLAIMS_DB) return unavailable();
  const input = await readSubmission(request).catch(() => null);
  if (!input)
    return jsonResponse(
      {
        detail:
          "Consent and one public claim (8–360 characters) are required. Omit links, personal details and attachments.",
      },
      400,
    );
  try {
    await env.CLAIMS_DB.prepare("INSERT INTO library_contributions (id, text, consent) VALUES (?, ?, 1)")
      .bind(crypto.randomUUID(), input.text)
      .run();
    return jsonResponse({ received: true });
  } catch {
    return unavailable();
  }
};
