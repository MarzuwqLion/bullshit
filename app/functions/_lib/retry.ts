// One queue per pipeline run. Start the operation's deadline only after a
// Cloudflare outbound connection slot is free.
export function connectionQueue() {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async function schedule<T>(task: () => Promise<T>): Promise<T> {
    if (active < 6) active++;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

// Bound the entire operation even for injected ports that do not implement cancellation.
export async function withDeadline<T>(timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error("Provider deadline exceeded."));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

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

export async function runWithRetries<T>(operation: () => Promise<T>, maxRetries = 2, baseDelayMs = 500): Promise<T> {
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
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
}
