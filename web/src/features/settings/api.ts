import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** The admin console (FR-01.4, FR-01.6, FR-04.1, FR-12.2, FR-12.4, FR-14.1, FR-16.1). */

export interface AdminUser {
  readonly id: string;
  readonly email: string;
  readonly fullName: string;
  readonly roleId: string;
  readonly roleKey: string;
  readonly teamId: string | null;
  readonly status: string;
  readonly timezone: string;
  readonly lastLoginAt: string | null;
  readonly deactivatedAt: string | null;
  readonly createdAt: string;
}

export interface Role {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly isSystem: boolean;
}

export interface Team {
  readonly id: string;
  readonly name: string;
  readonly managerId: string | null;
}

export const usersQuery = queryOptions({
  queryKey: ['admin', 'users'],
  queryFn: async () => (await api.get('/api/v1/users')) as AdminUser[],
});

export const rolesQuery = queryOptions({
  queryKey: ['roles'],
  queryFn: async () => (await api.get('/api/v1/roles')) as Role[],
  staleTime: 10 * 60_000,
});

export const teamsQuery = queryOptions({
  queryKey: ['teams'],
  queryFn: async () => (await api.get('/api/v1/teams')) as Team[],
});

/** A stable, API-safe key from a label: `Security review` → `security_review`. */
export function toKey(label: string, prefix = 'k'): string {
  const base = label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  if (!base) return prefix;
  return /^[a-z]/.test(base) ? base : `${prefix}_${base}`.slice(0, 63);
}

// --- custom fields and picklists ------------------------------------------------

export const CUSTOM_FIELD_OBJECTS = ['lead', 'contact', 'account', 'opportunity'] as const;
export type CustomFieldObject = (typeof CUSTOM_FIELD_OBJECTS)[number];

/** The types an admin can create here without per-type configuration. */
export const CREATABLE_FIELD_TYPES = ['text', 'number', 'currency', 'date', 'checkbox', 'url'] as const;
export type CreatableFieldType = (typeof CREATABLE_FIELD_TYPES)[number];

export interface CustomField {
  readonly id: string;
  readonly objectType: string;
  readonly key: string;
  readonly label: string;
  readonly fieldType: string;
  readonly required: boolean;
  readonly position: number;
  readonly active: boolean;
  readonly helpText: string | null;
}

export const customFieldsQuery = (objectType: CustomFieldObject) =>
  queryOptions({
    queryKey: ['admin', 'fields', objectType],
    queryFn: async () => (await api.get('/api/v1/admin/fields', { query: { objectType } })) as CustomField[],
  });

export interface Picklist {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly isSystem: boolean;
}

export const picklistsQuery = queryOptions({
  queryKey: ['admin', 'picklists'],
  queryFn: async () => (await api.get('/api/v1/admin/picklists')) as Picklist[],
});

export const adminPicklistValuesQuery = (key: string) =>
  queryOptions({
    queryKey: ['admin', 'picklists', key],
    queryFn: async () =>
      (await api.get('/api/v1/admin/picklists/{key}/values', { path: { key } })) as Array<{ id: string; value: string; label: string; position: number }>,
  });

// --- audit ------------------------------------------------------------------------

export interface AuditEntry {
  readonly id: string;
  readonly actorId: string | null;
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string | null;
  readonly before: Record<string, unknown> | null;
  readonly after: Record<string, unknown> | null;
  readonly ip: string | null;
  readonly at: string;
}

export interface AuditFilters {
  readonly action?: string | undefined;
  readonly objectType?: string | undefined;
  readonly actorId?: string | undefined;
}

export const auditQuery = (filters: AuditFilters) =>
  infiniteQueryOptions({
    queryKey: ['admin', 'audit', filters],
    queryFn: async ({ pageParam }) =>
      (await api.get('/api/v1/admin/audit', {
        query: {
          ...(filters.action ? { action: filters.action } : {}),
          ...(filters.objectType ? { objectType: filters.objectType } : {}),
          ...(filters.actorId ? { actorId: filters.actorId } : {}),
          limit: 50,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      })) as { items: AuditEntry[]; nextCursor: string | null },
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.nextCursor,
  });

// --- import -----------------------------------------------------------------------

export const LEAD_IMPORT_FIELDS = [
  'firstName',
  'lastName',
  'company',
  'email',
  'secondaryEmail',
  'phone',
  'secondaryPhone',
  'linkedinUrl',
  'website',
  'campaign',
  'businessLine',
  'subSource',
  'territory',
  'serviceInterest',
] as const;
export type LeadImportField = (typeof LEAD_IMPORT_FIELDS)[number];
export type ImportMapping = Partial<Record<LeadImportField, string>>;

export interface ImportUpload {
  readonly batchId: string;
  readonly filename: string;
  readonly headers: string[];
  readonly totalRows: number;
  readonly suggestedMapping: ImportMapping;
  readonly savedMappings: Array<{ id: string; name: string; mapping: ImportMapping }>;
}

export interface ImportPlan {
  readonly mapping: Record<string, string>;
  readonly defaults: { sourceId: string; businessLine: 'services' | 'medroworks' | 'both' };
  readonly dedupeStrategy: 'skip' | 'update' | 'merge';
}

export interface ImportPreview {
  readonly batchId: string;
  readonly totalRows: number;
  readonly validRows: number;
  readonly errorRows: number;
  readonly errorsByField: Record<string, number>;
  readonly previewDuplicateRows: number;
  readonly rows: Array<{ rowNumber: number; input: unknown; errors: Array<{ field: string; detail: string }>; duplicateOf: string | null }>;
}

export type ImportStatus = 'uploaded' | 'queued' | 'running' | 'completed' | 'failed' | 'rolled_back';

export interface ImportBatch {
  readonly id: string;
  readonly filename: string;
  readonly status: ImportStatus;
  readonly totalRows: number;
  readonly processedRows: number | null;
  readonly counts: { created: number; updated: number; merged: number; skipped: number; failed: number };
  readonly errorFileUrl: string | null;
  readonly error: string | null;
  readonly rolledBackAt: string | null;
}

export const importBatchQuery = (id: string) =>
  queryOptions({
    queryKey: ['imports', id],
    queryFn: async () => (await api.get('/api/v1/imports/{id}', { path: { id } })) as ImportBatch,
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'queued' || status === 'running' || status === undefined ? 1500 : false;
    },
  });

export interface LeadSource {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly active: boolean;
  readonly subSources: Array<{ id: string; key: string; name: string; active: boolean }>;
}

export const leadSourcesAdminQuery = queryOptions({
  queryKey: ['admin', 'lead-sources'],
  queryFn: async () => (await api.get('/api/v1/admin/lead/sources')) as LeadSource[],
  staleTime: 10 * 60_000,
});
