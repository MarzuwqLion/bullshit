import { ZodError } from "zod";
import { MissingConfigurationError } from "./config";
import { InvalidInputError } from "./ingestion";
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
  // Only our own input errors are safe to show. Provider and validation messages may
  // contain request data or service configuration.
  if (err instanceof InvalidInputError) {
    return jsonResponse({ detail: err.message }, 400);
  }
  if (err instanceof MissingConfigurationError) {
    return jsonResponse({ detail: "Checking isn't set up on this server yet: provider keys are missing." }, 503);
  }
  if (err instanceof HttpStatusError || err instanceof ZodError) {
    return jsonResponse({ detail: "Verification is temporarily unavailable. Please try again later." }, 502);
  }
  return jsonResponse({ detail: "We couldn't complete the check. Please try again later." }, 500);
}
