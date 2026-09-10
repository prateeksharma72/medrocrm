import { describe, expect, it } from 'vitest';
import { MissingTenantContextError } from '../errors/problem.js';
import { newId, type Uuid } from '../ids/uuidv7.js';
import {
  currentContext,
  requireTenantContext,
  runAsSystem,
  runInTenantContext,
} from './tenant-context.js';

const tenantA = newId();
const tenantB = newId();
const user = newId();

describe('tenant context (ADR-05)', () => {
  it('throws outside any scope rather than defaulting to a tenant', () => {
    expect(() => requireTenantContext('lead.list')).toThrow(
      MissingTenantContextError,
    );
    expect(() => requireTenantContext('lead.list')).toThrow(/lead\.list/);
  });

  it('survives an await chain, which is the whole reason for ALS', () => {
    return runInTenantContext(
      { tenantId: tenantA, userId: user, correlationId: newId(), source: 'test' },
      async () => {
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 1));
        // Five awaits deep, the scope is still the one we opened.
        expect(requireTenantContext('deep').tenantId).toBe(tenantA);
      },
    );
  });

  it('keeps concurrent requests isolated from each other', async () => {
    const seen: string[] = [];

    const request = (tenantId: Uuid, delay: number) =>
      runInTenantContext(
        { tenantId, userId: user, correlationId: newId(), source: 'test' },
        async () => {
          await new Promise((resolve) => setTimeout(resolve, delay));
          seen.push(requireTenantContext('concurrent').tenantId);
        },
      );

    // B finishes first; A must still see A.
    await Promise.all([request(tenantA, 20), request(tenantB, 1)]);
    expect(seen).toEqual([tenantB, tenantA]);
  });

  it('does not leak a scope after it closes', async () => {
    await runInTenantContext(
      { tenantId: tenantA, userId: user, correlationId: newId(), source: 'test' },
      async () => Promise.resolve(),
    );
    expect(currentContext()).toBeUndefined();
  });

  it('gives a system task a tenant but no actor', () => {
    runAsSystem(tenantA, 'outbox-relay', newId(), () => {
      const context = requireTenantContext('system');
      expect(context.tenantId).toBe(tenantA);
      // Audit rows written here read as "the system did it", not as a user.
      expect(context.userId).toBeNull();
      expect(context.source).toBe('outbox-relay');
    });
  });
});
