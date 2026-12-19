import { jsonResponse } from "../_lib/http";
import { type LibraryEnv, searchClaims } from "../_lib/library";

export const onRequestGet: PagesFunction<LibraryEnv> = async ({ request, env }) => {
  const q = (new URL(request.url).searchParams.get("q") ?? "").normalize("NFKC").trim();
  if (q.length > 360) return jsonResponse({ detail: "Search for up to 360 characters." }, 400);
  try {
    return jsonResponse({ claims: await searchClaims(env, q) });
  } catch {
    return jsonResponse({ detail: "Claim library temporarily unavailable." }, 503);
  }
};
