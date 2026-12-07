import type { ProviderId } from "@/lib/providers/rules";

export interface ProviderErrorOptions {
  provider: ProviderId;
  status?: number;
  /** Safe to try again automatically. */
  retryable?: boolean;
  /** The platform rejected the token. The channel needs to be reconnected. */
  authFailed?: boolean;
  /** The request may have gone through. Never retry these automatically. */
  outcomeUnknown?: boolean;
}

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly status?: number;
  readonly retryable: boolean;
  readonly authFailed: boolean;
  readonly outcomeUnknown: boolean;

  constructor(message: string, options: ProviderErrorOptions) {
    super(message);
    this.name = "ProviderError";
    this.provider = options.provider;
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.authFailed = options.authFailed ?? false;
    this.outcomeUnknown = options.outcomeUnknown ?? false;
  }
}

/** A failure outside the platform call itself (storage, database) that is safe to retry. */
export class RetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryableError";
  }
}

export interface RequestOptions {
  provider: ProviderId;
  method?: string;
  headers?: Record<string, string>;
  /** Sent as JSON. */
  json?: unknown;
  /** Sent as application/x-www-form-urlencoded. */
  form?: Record<string, string | number | boolean | undefined | null>;
  /** Raw body (bytes or FormData). */
  body?: BodyInit;
  /**
   * Set to false for calls that create something public (the final "publish"
   * call). If such a call times out or returns a 5xx we cannot know whether
   * the post went out, so it is reported instead of retried.
   */
  idempotent?: boolean;
  timeoutMs?: number;
  /** Extra status codes to treat as success (for example 308 on resumable uploads). */
  okStatuses?: number[];
}

export interface ApiResponse<T> {
  status: number;
  headers: Headers;
  data: T;
}

function pickMessage(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const record = body as Record<string, unknown>;
  const nested = record.error;
  if (nested && typeof nested === "object") {
    const inner = nested as Record<string, unknown>;
    for (const key of ["error_user_msg", "message", "detail"]) {
      if (typeof inner[key] === "string" && inner[key]) return inner[key] as string;
    }
  }
  for (const key of ["error_description", "message", "detail", "title"]) {
    if (typeof record[key] === "string" && record[key]) return record[key] as string;
  }
  if (typeof nested === "string") return nested;
  if (Array.isArray(record.errors) && record.errors.length > 0) {
    const first = record.errors[0] as Record<string, unknown>;
    if (typeof first?.message === "string") return first.message;
    if (typeof first?.detail === "string") return first.detail;
  }
  return undefined;
}

export async function request<T = unknown>(url: string, options: RequestOptions): Promise<ApiResponse<T>> {
  const { provider, idempotent = true, timeoutMs = 60_000 } = options;
  const headers: Record<string, string> = { Accept: "application/json", ...options.headers };
  let body: BodyInit | undefined = options.body;

  if (options.json !== undefined) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.form) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(options.form)) {
      if (value !== undefined && value !== null) params.set(key, String(value));
    }
    body = params.toString();
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? (body === undefined ? "GET" : "POST"),
      headers,
      body,
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new ProviderError(
      idempotent
        ? `Could not reach ${provider}: ${reason}`
        : `The connection to ${provider} dropped while publishing (${reason}). Check the channel before retrying.`,
      { provider, retryable: idempotent, outcomeUnknown: !idempotent },
    );
  }

  const raw = await response.text();
  let data: unknown = undefined;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      data = raw;
    }
  }

  const ok = response.ok || (options.okStatuses ?? []).includes(response.status);
  if (!ok) {
    const detail = pickMessage(data) ?? (typeof data === "string" ? data.slice(0, 300) : undefined);
    const message = `${provider} returned ${response.status}${detail ? `: ${detail}` : ""}`;
    const serverSide = response.status >= 500;
    throw new ProviderError(message, {
      provider,
      status: response.status,
      authFailed: response.status === 401,
      retryable: response.status === 429 || (serverSide && idempotent),
      outcomeUnknown: serverSide && !idempotent,
    });
  }

  return { status: response.status, headers: response.headers, data: data as T };
}

export function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

export function expiresAt(seconds: unknown): Date | null {
  const value = typeof seconds === "string" ? Number(seconds) : seconds;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return new Date(Date.now() + value * 1000);
}
