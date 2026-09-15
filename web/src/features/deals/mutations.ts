import { useToast } from '@medro/design-system';
import { useMutation, useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { api } from '../../shared/api/client';
import { useT } from '../../shared/i18n/useT';
import { dealKeys, type Board, type DealRow, type ForecastCategory, type MoveResult } from './api';

/**
 * Deal writes. A stage move is optimistic on the board — the card lands in the
 * column under the cursor and goes back if the stage refuses it (FR-04.1),
 * which is also how the exit-criteria dialog gets its list of blockers.
 */

type ListPage = { items: DealRow[]; nextCursor: string | null };

export interface DealPatch {
  readonly name?: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly expectedClose?: string | null;
  readonly ownerId?: string;
  readonly primaryContactId?: string | null;
  readonly probability?: number;
  readonly forecastCategory?: ForecastCategory;
  readonly nextStep?: string | null;
  readonly nextStepDate?: string | null;
  readonly competitorId?: string | null;
  readonly competitor?: string | null;
  readonly customFields?: Record<string, unknown>;
}

function patchDealEverywhere(queryClient: QueryClient, id: string, patch: Partial<DealRow>): () => void {
  const detailKey = dealKeys.detail(id);
  const previousDetail = queryClient.getQueryData<DealRow>(detailKey);
  const previousLists = queryClient.getQueriesData<InfiniteData<ListPage>>({ queryKey: dealKeys.lists() });

  if (previousDetail) queryClient.setQueryData<DealRow>(detailKey, { ...previousDetail, ...patch });
  for (const [key, data] of previousLists) {
    if (!data) continue;
    queryClient.setQueryData<InfiniteData<ListPage>>(key, {
      ...data,
      pages: data.pages.map((page) => ({ ...page, items: page.items.map((item) => (item.id === id ? { ...item, ...patch } : item)) })),
    });
  }

  return () => {
    queryClient.setQueryData(detailKey, previousDetail);
    for (const [key, data] of previousLists) queryClient.setQueryData(key, data);
  };
}

/** Moves a card between columns in every cached board; returns the rollback. */
function moveCardOnBoards(queryClient: QueryClient, dealId: string, toStageId: string): () => void {
  const boards = queryClient.getQueriesData<Board>({ queryKey: dealKeys.boards() });

  for (const [key, board] of boards) {
    if (!board) continue;
    const card = board.columns.flatMap((column) => column.cards).find((entry) => entry.id === dealId);
    if (!card) continue;

    queryClient.setQueryData<Board>(key, {
      ...board,
      columns: board.columns.map((column) => {
        if (column.stageId === toStageId) {
          const weighted = String(Number(column.weightedBase) + (Number(card.amountBase) * column.probability) / 100);
          return {
            ...column,
            cards: [{ ...card, probability: column.probability }, ...column.cards],
            count: column.count + 1,
            totalBase: String(Number(column.totalBase) + Number(card.amountBase)),
            weightedBase: weighted,
          };
        }
        if (!column.cards.some((entry) => entry.id === dealId)) return column;
        const weighted = String(Number(column.weightedBase) - (Number(card.amountBase) * column.probability) / 100);
        return {
          ...column,
          cards: column.cards.filter((entry) => entry.id !== dealId),
          count: Math.max(0, column.count - 1),
          totalBase: String(Number(column.totalBase) - Number(card.amountBase)),
          weightedBase: weighted,
        };
      }),
    });
  }

  return () => {
    for (const [key, board] of boards) queryClient.setQueryData(key, board);
  };
}

function settleDeal(queryClient: QueryClient, id: string): void {
  void queryClient.invalidateQueries({ queryKey: dealKeys.detail(id) });
  void queryClient.invalidateQueries({ queryKey: dealKeys.lists() });
  void queryClient.invalidateQueries({ queryKey: dealKeys.boards() });
  void queryClient.invalidateQueries({ queryKey: ['timeline', 'opportunity', id] });
  void queryClient.invalidateQueries({ queryKey: ['forecast'] });
}

export interface MoveStageVariables {
  readonly id: string;
  readonly stageKey: string;
  /** Present on the board so the card can jump before the server answers. */
  readonly stageId?: string;
  readonly checklistConfirmed?: string[];
  readonly lossReasonId?: string | null;
  readonly competitorId?: string | null;
  readonly competitor?: string | null;
  readonly poNumber?: string | null;
}

export function useMoveStage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: async ({ id, stageId: _stageId, ...body }: MoveStageVariables) =>
      (await api.post('/api/v1/opportunities/{id}/stage', { path: { id }, body })) as MoveResult,
    onMutate: async ({ id, stageId }) => {
      await queryClient.cancelQueries({ queryKey: dealKeys.all });
      return { rollback: stageId ? moveCardOnBoards(queryClient, id, stageId) : undefined };
    },
    onError: (_error, _variables, context) => context?.rollback?.(),
    onSuccess: (result, _variables, context) => {
      // A refused move is a 200 with the blockers; the card goes back and the
      // caller opens the exit-criteria dialog with `result.missing`.
      if (!result.moved) {
        context?.rollback?.();
        return;
      }
      if (result.status === 'won') toast({ title: t('deals.move.won'), tone: 'success' });
      else if (result.status === 'lost') toast({ title: t('deals.move.lost'), tone: 'info' });
    },
    onSettled: (_result, _error, { id }) => settleDeal(queryClient, id),
  });
}

export function useUpdateDeal() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: DealPatch }) => api.patch('/api/v1/opportunities/{id}', { path: { id }, body: patch }),
    onMutate: async ({ id, patch }) => {
      await queryClient.cancelQueries({ queryKey: dealKeys.detail(id) });
      const optimistic: Partial<DealRow> = {
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.amount !== undefined ? { amount: String(patch.amount) } : {}),
        ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
        ...(patch.expectedClose !== undefined ? { expectedClose: patch.expectedClose } : {}),
        ...(patch.probability !== undefined ? { probability: patch.probability } : {}),
        ...(patch.forecastCategory !== undefined ? { forecastCategory: patch.forecastCategory } : {}),
        ...(patch.nextStep !== undefined ? { nextStep: patch.nextStep } : {}),
        ...(patch.nextStepDate !== undefined ? { nextStepDate: patch.nextStepDate } : {}),
        ...(patch.competitor !== undefined ? { competitor: patch.competitor } : {}),
        ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
      };
      return { rollback: patchDealEverywhere(queryClient, id, optimistic) };
    },
    onError: (_error, _variables, context) => context?.rollback(),
    onSettled: (_data, _error, { id }) => settleDeal(queryClient, id),
  });
}

export function useAddLineItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: { description: string; quantity: number; unitRate: number; productId?: string | null; discountPct?: number } }) =>
      api.post('/api/v1/opportunities/{id}/line-items', { path: { id }, body }),
    onSettled: (_data, _error, { id }) => {
      void queryClient.invalidateQueries({ queryKey: [...dealKeys.detail(id), 'line-items'] });
      settleDeal(queryClient, id);
    },
  });
}

export function useRemoveLineItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, lineItemId }: { id: string; lineItemId: string }) =>
      api.delete('/api/v1/opportunities/{id}/line-items/{lineItemId}', { path: { id, lineItemId } }),
    onSettled: (_data, _error, { id }) => {
      void queryClient.invalidateQueries({ queryKey: [...dealKeys.detail(id), 'line-items'] });
      settleDeal(queryClient, id);
    },
  });
}

export function useSetContactRoles() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ opportunityId, roles }: { opportunityId: string; roles: Array<{ contactId: string; role: string; isPrimary?: boolean }> }) =>
      api.post('/api/v1/contacts/roles', { body: { opportunityId, roles } }),
    onSuccess: (_data, { opportunityId }) => {
      void queryClient.invalidateQueries({ queryKey: [...dealKeys.detail(opportunityId), 'contact-roles'] });
      toast({ title: t('deals.roles.saved'), tone: 'success' });
    },
  });
}
