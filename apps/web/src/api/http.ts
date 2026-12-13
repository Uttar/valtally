/**
 * The one place the browser talks to the API.
 *
 * The generated client calls through here, so credential handling, CSRF, and error
 * shape are decided once rather than at every call site. Nothing in this file knows
 * what any endpoint means.
 */

/** Kept in memory only. It is never written to storage, so logout has nothing to clear. */
let csrfToken: string | undefined;

export function rememberCsrfToken(token: string): void {
  csrfToken = token;
}

export function forgetCsrfToken(): void {
  csrfToken = undefined;
}

export interface ProblemFieldIssue {
  readonly pointer: string;
  readonly code: string;
}

/**
 * A failure the server described in Problem Details. The stable `code` is what the
 * interface maps to a message; the server sends no prose to display.
 */
export class ApiProblem extends Error {
  readonly status: number;
  readonly code: string;
  readonly correlationId: string;
  readonly issues: readonly ProblemFieldIssue[];

  constructor(
    status: number,
    code: string,
    correlationId: string,
    issues: readonly ProblemFieldIssue[],
  ) {
    super(`${String(status)} ${code}`);
    this.name = 'ApiProblem';
    this.status = status;
    this.code = code;
    this.correlationId = correlationId;
    this.issues = issues;
  }
}

interface ProblemBody {
  readonly code?: unknown;
  readonly correlation_id?: unknown;
  readonly errors?: unknown;
}

function asIssues(value: unknown): ProblemFieldIssue[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.flatMap((issue) => {
    if (typeof issue !== 'object' || issue === null) {
      return [];
    }
    const { pointer, code } = issue as { pointer?: unknown; code?: unknown };
    return typeof pointer === 'string' && typeof code === 'string' ? [{ pointer, code }] : [];
  });
}

function problemFrom(status: number, body: unknown): ApiProblem {
  const problem = (typeof body === 'object' && body !== null ? body : {}) as ProblemBody;
  return new ApiProblem(
    status,
    typeof problem.code === 'string' ? problem.code : 'unexpected_error',
    typeof problem.correlation_id === 'string' ? problem.correlation_id : '',
    asIssues(problem.errors),
  );
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The envelope the generated client is typed around: it exposes the status and headers
 * alongside the body, so a caller never has to reach past this module to see them.
 */
export interface ApiResponse<T> {
  readonly data: T;
  readonly status: number;
  readonly headers: Headers;
}

export async function valtallyFetch<T extends { data: unknown; status: number }>(
  url: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const headers = new Headers(options.headers);
  if (!SAFE_METHODS.has(method) && csrfToken !== undefined) {
    headers.set('X-Valtally-Csrf', csrfToken);
  }

  const response = await fetch(url, {
    ...options,
    method,
    headers,
    // The session travels in a cookie this origin set; no other origin is ever called.
    credentials: 'same-origin',
  });

  const body: unknown = response.status === 204 ? undefined : await response.json();
  if (!response.ok) {
    throw problemFrom(response.status, body);
  }
  return { data: body, status: response.status, headers: response.headers } as unknown as T;
}
