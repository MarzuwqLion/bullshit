import type { CheckOptions, FeedbackRequest, FeedbackResponse, HealthResponse, VerificationReport } from "./types";

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    // Never display raw provider errors, request bodies or validation traces.
    const detail = (await response.json().catch(() => null))?.detail;
    if (response.status === 429) throw new CheckError("Too many requests. Wait a moment and try again.");
    if (response.status === 413) throw new CheckError("This file is too large. Choose an image up to 10 MB.");
    if (response.status === 503) throw new CheckError("Checking isn’t available on this server yet. Try again later.");
    if (typeof detail === "string" && /extract|readable|transcri/i.test(detail) && response.status === 400) {
      throw new CheckError("We couldn’t read the text. Try a clearer screenshot or paste the words instead.");
    }
    if ([400, 415, 422].includes(response.status)) {
      throw new CheckError("We couldn’t read this submission. Check the text or choose a different image.");
    }
    throw new CheckError("The checking service is unavailable. Your draft is safe. Please try again.");
  }
  return (await response.json()) as T;
}

export class CheckError extends Error {}

export async function sendFeedback(payload: FeedbackRequest): Promise<void> {
  const res = await fetch(`/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const ack = await parseResponse<FeedbackResponse>(res);
  if (ack.received !== true) throw new Error("Feedback was not acknowledged.");
}

export async function checkHealth(signal?: AbortSignal): Promise<HealthResponse> {
  const res = await fetch(`/api/health`, { signal });
  return parseResponse<HealthResponse>(res);
}

export async function verifyText(
  text: string,
  signal: AbortSignal,
  options: CheckOptions,
): Promise<VerificationReport> {
  const res = await fetch(`/api/verify/text`, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...options }),
  });
  return parseResponse<VerificationReport>(res);
}

export async function verifyImage(file: File, signal: AbortSignal, options: CheckOptions): Promise<VerificationReport> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("mode", options.mode);
  if (options.reference_date) formData.append("reference_date", options.reference_date);
  const res = await fetch(`/api/verify/image`, {
    signal,
    method: "POST",
    body: formData,
  });
  return parseResponse<VerificationReport>(res);
}
