export class HttpStatusError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "HttpStatusError";
    this.status = status;
  }
}

export function isTransientError(err: unknown): boolean {
  if (err instanceof HttpStatusError) {
    return err.status === 429 || err.status >= 500;
  }
  if (err instanceof Error) {
    if (err.name === "AbortError" || err.name === "TimeoutError" || err.name === "TypeError") {
      return true;
    }
  }
  return false;
}

export async function runWithRetries<T>(
  operation: () => Promise<T>,
  maxRetries = 2,
  baseDelayMs = 500
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= maxRetries || !isTransientError(err)) {
        throw err;
      }
      const delay = baseDelayMs * 2 ** attempt;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}
