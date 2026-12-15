import { ZodError } from "zod";
import { HttpStatusError } from "./retry";

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ZodError) {
    const detail = err.errors.map((e) => `${e.path.join(".")}: ${e.message}`).join("; ");
    return jsonResponse({ detail }, 400);
  }
  if (err instanceof HttpStatusError) {
    return jsonResponse({ detail: `Upstream verification provider error: ${err.message}` }, 502);
  }
  if (err instanceof Error) {
    const msg = err.message;
    const isClientError =
      msg.includes("cannot be empty") ||
      msg.includes("Uploaded image") ||
      msg.includes("Unsupported image") ||
      msg.includes("exceeds maximum") ||
      msg.includes("could not extract");
    return jsonResponse({ detail: msg }, isClientError ? 400 : 500);
  }
  return jsonResponse({ detail: "Verification pipeline failed." }, 500);
}
