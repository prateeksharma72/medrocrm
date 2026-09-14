import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { defer, Observable, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { newId } from '../ids/uuidv7.js';
import { currentContext } from './tenant-context.js';
import { TenantContextInterceptor } from './tenant-context.interceptor.js';

const tenantId = newId();
const userId = newId();

function httpContext(user?: unknown): ExecutionContext {
  const request = { user, method: 'GET', path: '/api/v1/notifications/stream', headers: {}, header: () => undefined };
  return { switchToHttp: () => ({ getRequest: () => request }) } as unknown as ExecutionContext;
}

describe('TenantContextInterceptor', () => {
  const interceptor = new TenantContextInterceptor();

  it('ADR-05: the handler runs inside the tenant scope, including work after an await', async () => {
    const handler: CallHandler = {
      handle: () =>
        defer(async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          return currentContext()?.tenantId;
        }),
    };

    const seen = await new Promise((resolve, reject) =>
      interceptor.intercept(httpContext({ tenantId, userId }), handler).subscribe({ next: resolve, error: reject }),
    );
    expect(seen).toBe(tenantId);
  });

  it('FR-13.1: a stream that never completes still delivers each value as it is emitted', () => {
    const source = new Subject<string>();
    const received: string[] = [];
    const subscription = interceptor
      .intercept(httpContext({ tenantId, userId }), { handle: () => source.asObservable() })
      .subscribe((value) => received.push(value as string));

    source.next('ready');
    source.next('notification');
    expect(received).toEqual(['ready', 'notification']);
    subscription.unsubscribe();
  });

  it('FR-13.1: closing the response tears down the handler stream', () => {
    let tornDown = false;
    const stream = new Observable<string>(() => () => {
      tornDown = true;
    });
    const subscription = interceptor.intercept(httpContext({ tenantId, userId }), { handle: () => stream }).subscribe();

    subscription.unsubscribe();
    expect(tornDown).toBe(true);
  });

  it('ADR-05: an error from the handler reaches the caller rather than being swallowed', async () => {
    const failure = new Error('boom');
    const outcome = await new Promise((resolve) =>
      interceptor
        .intercept(httpContext({ tenantId, userId }), { handle: () => defer(() => Promise.reject(failure)) })
        .subscribe({ error: resolve }),
    );
    expect(outcome).toBe(failure);
  });

  it('ADR-05: a request without a principal passes through with no scope', async () => {
    const seen = await new Promise((resolve) =>
      interceptor.intercept(httpContext(undefined), { handle: () => defer(async () => currentContext()) }).subscribe(resolve),
    );
    expect(seen).toBeUndefined();
  });
});
