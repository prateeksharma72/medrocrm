import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ApiError, createApiClient } from './index.js';

/**
 * Smoke test for the generated client (NFR-11): the committed document covers
 * the surface, and the wrapper builds real requests from typed calls.
 *
 * The calls below are type-checked against `src/generated/schema.d.ts` by
 * `pnpm --filter @medro/api-client typecheck` — a renamed route or a changed
 * body schema breaks this file at compile time, which is the point.
 */
const document = JSON.parse(readFileSync(new URL('../openapi.json', import.meta.url), 'utf8')) as {
  openapi: string;
  paths: Record<string, Record<string, { requestBody?: any; parameters?: Array<{ name: string; in: string }> }>>;
};

function recorder(reply: { status: number; body?: unknown; type?: string }) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { 'content-type': reply.type ?? 'application/json' },
    });
  }) as typeof globalThis.fetch;
  return { calls, fetch };
}

describe('api-client smoke', () => {
  it('the committed OpenAPI 3.1 document covers the Day 5 surface', () => {
    expect(document.openapi).toBe('3.1.0');
    const paths = Object.keys(document.paths);
    for (const path of [
      '/api/v1/quotes',
      '/api/v1/quotes/{id}/send',
      '/api/v1/quotes/{id}/approval',
      '/api/v1/price-book',
      '/api/v1/dashboards/{role}',
      '/api/v1/reports/{key}',
      '/api/v1/search',
      '/api/v1/imports',
      '/api/v1/imports/{id}/run',
      '/api/v1/exports',
      '/api/v1/leads',
    ]) {
      expect(paths).toContain(path);
    }

    const createQuote = document.paths['/api/v1/quotes']!.post!.requestBody.content['application/json'].schema;
    expect(createQuote.properties).toHaveProperty('lines');
    expect(createQuote.required).toEqual(expect.arrayContaining(['opportunityId', 'lines']));

    const search = document.paths['/api/v1/search']!.get!.parameters!.map((p) => `${p.in}:${p.name}`);
    expect(search).toEqual(expect.arrayContaining(['query:q', 'query:types', 'query:limit']));
  });

  it('builds the URL from path and query parameters, and sends the bearer token', async () => {
    const { calls, fetch } = recorder({ status: 200, body: { lead: [] } });
    const client = createApiClient({ baseUrl: 'https://crm.medro.test/', getToken: () => 'tok-123', fetch });

    await client.get('/api/v1/search', { query: { q: 'acme ind', limit: 5 } });
    await client.get('/api/v1/reports/{key}', { path: { key: 'win-loss' }, query: { from: '2026-07-01' } });

    expect(calls[0]!.url).toBe('https://crm.medro.test/api/v1/search?q=acme+ind&limit=5');
    expect((calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer tok-123');
    expect(calls[1]!.url).toBe('https://crm.medro.test/api/v1/reports/win-loss?from=2026-07-01');
  });

  it('sends a typed JSON body', async () => {
    const { calls, fetch } = recorder({ status: 201, body: { quoteId: 'q1' } });
    const client = createApiClient({ baseUrl: 'https://crm.medro.test', fetch });

    await client.post('/api/v1/quotes', {
      body: {
        opportunityId: '01900000-0000-7000-8000-000000000001',
        lines: [{ productId: '01900000-0021-7000-8000-000000000001', quantity: 5 }],
      },
    });

    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ lines: [{ quantity: 5 }] });
  });

  it('turns a problem+json response into an ApiError with field errors', async () => {
    const { fetch } = recorder({
      status: 400,
      type: 'application/problem+json',
      body: {
        type: 'https://errors.medro.dev/crm/validation-failed',
        title: 'Request validation failed',
        status: 400,
        detail: 'One or more fields are invalid.',
        errors: [{ field: 'id', code: 'invalid_uuid' }],
      },
    });
    const client = createApiClient({ baseUrl: 'https://crm.medro.test', fetch });

    const failure = await client
      .post('/api/v1/quotes/{id}/send', { path: { id: 'nope' } })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(400);
    expect((failure as ApiError).problem.errors?.[0]?.code).toBe('invalid_uuid');
  });

  it('refuses to send a request with a missing path parameter', async () => {
    const { fetch } = recorder({ status: 200, body: {} });
    const client = createApiClient({ baseUrl: 'https://crm.medro.test', fetch });
    await expect(client.get('/api/v1/quotes/{id}', {})).rejects.toThrow(/Missing path parameter "id"/);
  });
});
