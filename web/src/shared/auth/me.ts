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
