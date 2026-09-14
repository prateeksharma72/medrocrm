/**
 * Typed client generated from the server's OpenAPI 3.1 document.
 *
 * `pnpm api:generate` regenerates `openapi.json` from the running server's
 * routes and Zod schemas, then `src/generated/schema.d.ts` from that. Never
 * hand-edit either, and never hand-write a fetch call in the web app — if the
 * client is missing something, the API is missing it too.
 *
 * The wrapper is deliberately thin: paths, path parameters, query parameters
 * and request bodies are typed from the document; errors come back as
 * `ApiError` carrying the RFC 9457 problem document, field errors included.
 * Response bodies are typed where the document describes them and `unknown`
 * where it does not yet — the server declares request schemas today, not
 * response schemas, and a guessed response type would be a lie the compiler
 * then enforces.
 */
import type { paths } from './generated/schema.js';

export type { paths } from './generated/schema.js';

export type HttpMethod = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** Paths that support a given method. */
export type PathsWith<M extends HttpMethod> = {
  [P in keyof paths]: [NonNullable<paths[P][M]>] extends [never] ? never : P;
}[keyof paths];

type Operation<P extends keyof paths, M extends HttpMethod> = NonNullable<paths[P][M]>;

type PathParams<O> = O extends { parameters: { path: infer X } } ? ([X] extends [never] ? never : X) : never;
type QueryParams<O> = O extends { parameters: { query?: infer X } } ? ([X] extends [never] ? never : X) : never;
type JsonBody<O> = O extends { requestBody: { content: { 'application/json': infer B } } }
  ? B
  : O extends { requestBody?: { content: { 'application/json': infer B } } }
    ? [B] extends [never] ? never : B
    : never;
type JsonResponse<O> = O extends { responses: infer R }
  ? {
      [S in keyof R]: S extends 200 | 201 | 202
        ? R[S] extends { content: { 'application/json': infer B } } ? B : unknown
        : never;
    }[keyof R]
  : unknown;

export interface RequestOptions<O> {
  readonly path?: PathParams<O> | undefined;
  readonly query?: QueryParams<O> | undefined;
  readonly body?: JsonBody<O> | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface ProblemDocument {
  readonly type: string;
  readonly title: string;
  readonly status: number;
  readonly detail?: string;
  readonly instance?: string;
  readonly traceId?: string;
  readonly errors?: ReadonlyArray<{ field: string; code: string; detail?: string }>;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly problem: ProblemDocument,
  ) {
    super(problem.detail ?? problem.title);
    this.name = 'ApiError';
  }
}

export interface ClientOptions {
  /** Origin the API is served from, e.g. `https://crm.medro.com`. Paths carry `/api/v1`. */
  readonly baseUrl: string;
  /** The current access token, or null when signed out. */
  readonly getToken?: (() => string | null | Promise<string | null>) | undefined;
  readonly fetch?: typeof fetch | undefined;
}

export function createApiClient(options: ClientOptions) {
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const base = options.baseUrl.replace(/\/+$/, '');

  async function request<M extends HttpMethod, P extends PathsWith<M>>(
    method: M,
    path: P,
    init: RequestOptions<Operation<P, M>> = {},
  ): Promise<JsonResponse<Operation<P, M>>> {
    const resolved = String(path).replace(/\{(\w+)\}/g, (_match, name: string) => {
      const value = (init.path as Record<string, unknown> | undefined)?.[name];
      if (value === undefined || value === null) throw new Error(`Missing path parameter "${name}" for ${String(path)}`);
      return encodeURIComponent(String(value));
    });

    const search = new URLSearchParams();
    for (const [key, value] of Object.entries((init.query as Record<string, unknown> | undefined) ?? {})) {
      if (value === undefined || value === null) continue;
      search.set(key, Array.isArray(value) ? value.join(',') : String(value));
    }
    const url = `${base}${resolved}${search.size > 0 ? `?${search.toString()}` : ''}`;

    const token = options.getToken ? await options.getToken() : null;
    const headers: Record<string, string> = {
      accept: 'application/json, application/problem+json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    };

    const response = await doFetch(url, {
      method: method.toUpperCase(),
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      ...(init.signal ? { signal: init.signal } : {}),
    });

    if (!response.ok) {
      const problem = (await response.json().catch(() => null)) as ProblemDocument | null;
      throw new ApiError(
        response.status,
        problem ?? { type: 'about:blank', title: response.statusText || 'Request failed', status: response.status },
      );
    }

    if (response.status === 204) return undefined as JsonResponse<Operation<P, M>>;
    const type = response.headers.get('content-type') ?? '';
    return (type.includes('json') ? await response.json() : await response.text()) as JsonResponse<Operation<P, M>>;
  }

  return {
    request,
    get: <P extends PathsWith<'get'>>(path: P, init?: RequestOptions<Operation<P, 'get'>>) => request('get', path, init),
    post: <P extends PathsWith<'post'>>(path: P, init?: RequestOptions<Operation<P, 'post'>>) => request('post', path, init),
    put: <P extends PathsWith<'put'>>(path: P, init?: RequestOptions<Operation<P, 'put'>>) => request('put', path, init),
    patch: <P extends PathsWith<'patch'>>(path: P, init?: RequestOptions<Operation<P, 'patch'>>) => request('patch', path, init),
    delete: <P extends PathsWith<'delete'>>(path: P, init?: RequestOptions<Operation<P, 'delete'>>) => request('delete', path, init),
  };
}

export type ApiClient = ReturnType<typeof createApiClient>;
