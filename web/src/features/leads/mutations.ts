import { useToast } from '@medro/design-system';
import type { ConvertLeadRequest, CreateLeadRequest, QualificationRequest, UpdateLeadRequest } from '@medro/shared';
import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { api, describeError } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';
import { directoryQuery, leadKeys, leadViewsQuery, type DuplicateCandidate, type LeadListRow, type LeadRecord, type LeadStatus } from './api';
import { STATUS_LABEL } from './components/cells';

/**
 * Lead writes. Every change the user can see happen — status, owner, an inline
 * field, qualification — is applied to the cache first and rolled back if the
 * server refuses; the global mutation handler shows the refusal as a toast.
 */

type ListPage = { items: LeadListRow[]; nextCursor: string | null };

/** Applies a patch to a lead in its record and in every cached list page; returns the rollback. */
function patchLeadEverywhere(queryClient: QueryClient, id: string, patch: Partial<LeadRecord>): () => void {
  const detailKey = leadKeys.detail(id);
  const previousDetail = queryClient.getQueryData<LeadRecord>(detailKey);
  const previousLists = queryClient.getQueriesData<InfiniteData<ListPage>>({ queryKey: leadKeys.lists() });

  if (previousDetail) queryClient.setQueryData<LeadRecord>(detailKey, { ...previousDetail, ...patch });
  for (const [key, data] of previousLists) {
    if (!data) continue;
    queryClient.setQueryData<InfiniteData<ListPage>>(key, {
      ...data,
      pages: data.pages.map((page) => ({
        ...page,
        items: page.items.map((item) => (item.id === id ? ({ ...item, ...patch } as LeadListRow) : item)),
      })),
    });
  }

  return () => {
    queryClient.setQueryData(detailKey, previousDetail);
    for (const [key, data] of previousLists) queryClient.setQueryData(key, data);
  };
}

function settleLead(queryClient: QueryClient, id: string): void {
  void queryClient.invalidateQueries({ queryKey: leadKeys.detail(id) });
  void queryClient.invalidateQueries({ queryKey: leadKeys.lists() });
  void queryClient.invalidateQueries({ queryKey: ['timeline', 'lead', id] });
  void queryClient.invalidateQueries({ queryKey: ['field-history', 'lead', id] });
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

// --- single-lead changes ---------------------------------------------------------

export function useChangeLeadStatus() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, ...body }: { id: string; status: LeadStatus; unqualifiedReasonId?: string; nurtureUntil?: string }) =>
      api.post('/api/v1/leads/{id}/status', { path: { id }, body }),
    onMutate: async ({ id, status, unqualifiedReasonId, nurtureUntil }) => {
      await queryClient.cancelQueries({ queryKey: leadKeys.all });
      return {
        rollback: patchLeadEverywhere(queryClient, id, {
          status,
          ...(unqualifiedReasonId ? { unqualifiedReasonId } : {}),
          ...(nurtureUntil ? { nurtureUntil } : {}),
        }),
      };
    },
    onError: (_error, _variables, context) => context?.rollback(),
    onSuccess: (_data, { status }) => toast({ title: t('leads.status.changed', { status: t(STATUS_LABEL[status]) }), tone: 'success' }),
    onSettled: (_data, _error, { id }) => settleLead(queryClient, id),
  });
}

export function useUpdateLead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: UpdateLeadRequest }) =>
      (await api.patch('/api/v1/leads/{id}', { path: { id }, body: patch })) as Partial<LeadRecord>,
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: leadKeys.all });
      return { rollback: patchLeadEverywhere(queryClient, id, patch as Partial<LeadRecord>) };
    },
    onError: (_error, _variables, context) => context?.rollback(),
    onSettled: (_data, _error, { id }) => settleLead(queryClient, id),
  });
}

export function useReassignLead() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, ownerId }: { id: string; ownerId: string }) => api.post('/api/v1/leads/{id}/reassign', { path: { id }, body: { ownerId } }),
    onMutate: async ({ id, ownerId }) => {
      await queryClient.cancelQueries({ queryKey: leadKeys.all });
      return { rollback: patchLeadEverywhere(queryClient, id, { ownerId }) };
    },
    onError: (_error, _variables, context) => context?.rollback(),
    onSuccess: (_data, { ownerId }) => {
      const name = queryClient.getQueryData(directoryQuery.queryKey)?.find((person) => person.id === ownerId)?.fullName ?? '';
      toast({ title: t('leads.owner.changed', { name }), tone: 'success' });
    },
    onSettled: (_data, _error, { id }) => settleLead(queryClient, id),
  });
}

export function useSaveQualification() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: QualificationRequest }) => api.post('/api/v1/leads/{id}/qualification', { path: { id }, body }),
    onMutate: async ({ id, body }) => {
      await queryClient.cancelQueries({ queryKey: leadKeys.detail(id) });
      return { rollback: patchLeadEverywhere(queryClient, id, body as Partial<LeadRecord>) };
    },
    onError: (_error, _variables, context) => context?.rollback(),
    onSuccess: () => toast({ title: t('leads.qual.saved'), tone: 'success' }),
    onSettled: (_data, _error, { id }) => settleLead(queryClient, id),
  });
}

export function useDeleteLead() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (id: string) => api.delete('/api/v1/leads/{id}', { path: { id } }),
    onSuccess: (_data, id) => {
      queryClient.removeQueries({ queryKey: leadKeys.detail(id) });
      void queryClient.invalidateQueries({ queryKey: leadKeys.lists() });
      toast({ title: t('leads.record.deleted'), tone: 'success' });
    },
  });
}

export type CreateLeadResponse =
  | { leadId: string; ownerId: string | null; assignmentRuleId: string | null; slaDueAt: string | null; duplicates: DuplicateCandidate[] }
  | { blocked: true; duplicates: DuplicateCandidate[] };

export function useCreateLead() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async (body: CreateLeadRequest) => (await api.post('/api/v1/leads', { body })) as CreateLeadResponse,
    // Field errors are shown on the form; anything else still gets a toast.
    meta: { silent: true },
    onError: (error) => {
      const described = describeError(error);
      if (!described.fieldErrors) toast({ title: described.title, ...(described.detail ? { description: described.detail } : {}), tone: 'danger' });
    },
    onSuccess: (result) => {
      if ('blocked' in result) return;
      void queryClient.invalidateQueries({ queryKey: leadKeys.lists() });
      const owner = result.ownerId ? queryClient.getQueryData(directoryQuery.queryKey)?.find((person) => person.id === result.ownerId)?.fullName : null;
      toast({ title: t('leads.create.created'), ...(owner ? { description: t('leads.create.assignedTo', { name: owner }) } : {}), tone: 'success' });
    },
  });
}

export function useMergeLeads() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ survivorId, losingId, fieldChoices }: { survivorId: string; losingId: string; fieldChoices: Record<string, 'survivor' | 'losing'> }) =>
      api.post('/api/v1/leads/{id}/merge', { path: { id: survivorId }, body: { losingId, fieldChoices } }),
    onSuccess: (_data, { survivorId, losingId }) => {
      queryClient.removeQueries({ queryKey: leadKeys.detail(losingId) });
      void queryClient.invalidateQueries({ queryKey: leadKeys.all });
      void queryClient.invalidateQueries({ queryKey: ['timeline', 'lead', survivorId] });
      toast({ title: t('leads.merge.done'), tone: 'success' });
    },
  });
}

export function useConvertLead() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async ({ id, body }: { id: string; body: ConvertLeadRequest }) =>
      (await api.post('/api/v1/leads/{id}/convert', { path: { id }, body })) as { opportunityId: string; accountId: string; contactId: string; accountWasCreated: boolean },
    onSuccess: (_result, { id }) => {
      settleLead(queryClient, id);
      toast({ title: t('leads.convert.done'), tone: 'success' });
    },
  });
}

// --- views, bulk, export ---------------------------------------------------------

export function useSaveView() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (body: { key: string; name: string; filter: string | null; sort: string | null }) => api.post('/api/v1/leads/views', { body }),
    onSuccess: (_data, { name }) => {
      void queryClient.invalidateQueries({ queryKey: leadViewsQuery.queryKey });
      toast({ title: t('leads.views.saved', { name }), tone: 'success' });
    },
  });
}

interface BulkJob {
  readonly id: string;
  readonly status: 'queued' | 'running' | 'completed' | 'failed';
  readonly total: number;
  readonly succeeded: number;
  readonly failed: number;
  readonly failures: ReadonlyArray<{ id: string; reason: string }>;
}

export interface BulkBody {
  readonly action: 'assign' | 'status' | 'tag' | 'delete';
  readonly leadIds: string[];
  readonly ownerId?: string;
  readonly status?: LeadStatus;
  readonly tagId?: string;
  readonly unqualifiedReasonId?: string;
  readonly nurtureUntil?: string;
}

/** FR-02.14: queue the job, report progress, then the partial-failure summary. */
export function useBulkLeads() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async (body: BulkBody) => {
      const { jobId, total } = (await api.post('/api/v1/leads/bulk', { body })) as { jobId: string; total: number };
      toast({ title: t('leads.bulk.running', { count: total }), tone: 'info' });
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const job = (await api.get('/api/v1/leads/bulk/{jobId}', { path: { jobId } })) as BulkJob;
        if (job.status === 'completed' || job.status === 'failed') return job;
        await sleep(Math.min(2_000, 300 + attempt * 150));
      }
      throw new Error('The bulk update is still running. Refresh in a moment to see the result.');
    },
    onSuccess: (job) => {
      toast(
        job.failed > 0
          ? { title: t('leads.bulk.partial', { succeeded: job.succeeded, failed: job.failed }), description: job.failures[0]?.reason, tone: 'warning' }
          : { title: t('leads.bulk.done', { succeeded: job.succeeded }), tone: 'success' },
      );
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: leadKeys.all }),
  });
}

/** FR-12.3 export of the leads this user can see; the file is offered from the toast when it is ready. */
export function useExportLeads() {
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async () => {
      const { exportId } = (await api.post('/api/v1/exports', { body: { object: 'lead' } })) as { exportId: string };
      toast({ title: t('leads.export.started'), tone: 'info' });
      for (let attempt = 0; attempt < 90; attempt += 1) {
        const job = (await api.get('/api/v1/exports/{id}', { path: { id: exportId } })) as { status: string; rowCount: number | null; downloadUrl: string | null };
        if (job.status === 'completed' && job.downloadUrl) return job;
        if (job.status === 'failed') throw new Error(t('leads.export.failed'));
        await sleep(Math.min(2_000, 400 + attempt * 200));
      }
      throw new Error(t('leads.export.failed'));
    },
    onSuccess: (job) =>
      toast({
        title: t('leads.export.ready'),
        tone: 'success',
        durationMs: 30_000,
        action: { label: t('leads.export.download'), onClick: () => window.open(job.downloadUrl!, '_blank', 'noopener') },
      }),
  });
}
