import { jsonResponse } from "../../_lib/http";
import { getClaim, type LibraryEnv } from "../../_lib/library";

export const onRequestGet: PagesFunction<LibraryEnv, "id"> = async ({ env, params }) => {
  try {
    const claim = await getClaim(env, String(params.id));
    return claim ? jsonResponse(claim) : jsonResponse({ detail: "Claim not found." }, 404);
  } catch {
    return jsonResponse({ detail: "Claim library temporarily unavailable." }, 503);
  }
};
