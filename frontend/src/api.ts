import type { HealthResponse, VerificationReport } from "./types";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "";

async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let message = `Request failed with status ${response.status}`;
    try {
      const err = await response.json();
      if (err?.detail) {
        message = typeof err.detail === "string" ? err.detail : JSON.stringify(err.detail);
      }
    } catch {
      // keep default message
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export async function checkHealth(): Promise<HealthResponse> {
  const res = await fetch(`${API_BASE}/api/health`);
  return parseResponse<HealthResponse>(res);
}

export async function verifyText(text: string): Promise<VerificationReport> {
  const res = await fetch(`${API_BASE}/api/verify/text`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  return parseResponse<VerificationReport>(res);
}

export async function verifyImage(file: File): Promise<VerificationReport> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await fetch(`${API_BASE}/api/verify/image`, {
    method: "POST",
    body: formData,
  });
  return parseResponse<VerificationReport>(res);
}
