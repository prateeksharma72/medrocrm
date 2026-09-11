import { describe, expect, it } from 'vitest';
import { newId } from '../ids/uuidv7.js';
import {
  can,
  hasScope,
  scopeFor,
  widest,
  type SecurityPrincipal,
} from './principal.js';

/**
 * FR-01.4 / TAD 2.5 — scope is a widening of one predicate, not a bypass.
 */
function principal(
  permissions: SecurityPrincipal['permissions'],
): SecurityPrincipal {
  return {
    userId: newId(),
    tenantId: newId(),
    roleId: newId(),
    roleKey: 'sales_rep',
    teamId: newId(),
    territoryIds: [],
    permissions,
    sessionId: newId(),
  };
}

describe('security principal', () => {
  it('FR-01.4: a capability not granted is not held at any scope', () => {
    const rep = principal({ 'lead.read': 'team' });
    expect(can(rep, 'lead.read')).toBe(true);
    expect(can(rep, 'user.manage')).toBe(false);
    expect(scopeFor(rep, 'user.manage')).toBeNull();
  });

  it('FR-01.4: null and own are different answers', () => {
    // null means "cannot do this at all" (403); own means "can, to their own
    // records" (a predicate). Collapsing them would turn a 403 into a silently
    // empty list.
    const rep = principal({ 'lead.write': 'own' });
    expect(scopeFor(rep, 'lead.write')).toBe('own');
    expect(scopeFor(rep, 'lead.delete')).toBeNull();
  });

  it('FR-01.4: a wider grant satisfies a narrower requirement', () => {
    const manager = principal({ 'lead.read': 'all' });
    expect(hasScope(manager, 'lead.read', 'own')).toBe(true);
    expect(hasScope(manager, 'lead.read', 'team')).toBe(true);
    expect(hasScope(manager, 'lead.read', 'all')).toBe(true);
  });

  it('FR-01.4: a narrower grant does not satisfy a wider requirement', () => {
    const rep = principal({ 'lead.read': 'own' });
    expect(hasScope(rep, 'lead.read', 'own')).toBe(true);
    expect(hasScope(rep, 'lead.read', 'team')).toBe(false);
    expect(hasScope(rep, 'lead.read', 'all')).toBe(false);
  });

  it('FR-01.4: duplicate grants collapse to the widest, whatever the row order', () => {
    // A role legitimately holds the same permission through more than one row.
    // Taking the widest is the only answer that does not depend on the order
    // the rows happen to come back in.
    expect(widest('own', 'team')).toBe('team');
    expect(widest('team', 'own')).toBe('team');
    expect(widest('all', 'own')).toBe('all');
    expect(widest(undefined, 'own')).toBe('own');
  });
});
