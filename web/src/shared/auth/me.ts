import { queryOptions, useQuery } from '@tanstack/react-query';
import { api } from '../api/client';

/** `/me` — who is signed in and what they may do (TAD 4.5). The server remains the enforcer. */
export type Scope = 'own' | 'team' | 'all';

export interface Me {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly timezone: string;
    readonly roleId: string;
    readonly roleKey: string;
    readonly teamId: string | null;
    readonly territoryIds: readonly string[];
  };
  readonly capabilities: Readonly<Record<string, Scope>>;
  readonly featureFlags: Readonly<Record<string, boolean>>;
}

export const meQuery = queryOptions({
  queryKey: ['me'],
  queryFn: async () => (await api.get('/api/v1/me')) as Me,
  staleTime: 5 * 60_000,
});

export function useMe(): Me {
  const { data } = useQuery(meQuery);
  // The app layout's loader guarantees /me before any screen renders.
  if (!data) throw new Error('useMe used outside the authenticated app layout.');
  return data;
}

export function useCan() {
  const me = useMe();
  return (capability: string): boolean => capability in me.capabilities;
}

export function scopeOf(me: Me, capability: string): Scope | null {
  return me.capabilities[capability] ?? null;
}

/** A record the capability map can be checked against. */
export interface OwnedRecord {
  readonly ownerId: string | null;
  readonly ownerTeamId?: string | null;
}

/**
 * Whether this user may act on THIS record, not merely on records of its kind.
 *
 * The same three scopes the server enforces (TAD 2.5): `all` is unrestricted,
 * `team` covers the user's own records and their team's, `own` is theirs alone.
 * Hiding a control is not access control — the server still refuses — but
 * offering an editable form that can only ever fail is its own bug, and that is
 * what this prevents.
 */
export function useCanOnRecord() {
  const me = useMe();
  return (capability: string, record: OwnedRecord): boolean => {
    const scope = me.capabilities[capability];
    if (!scope) return false;
    if (scope === 'all') return true;
    if (record.ownerId === me.user.id) return true;
    if (scope === 'team' && me.user.teamId && record.ownerTeamId && record.ownerTeamId === me.user.teamId) return true;
    return false;
  };
}
