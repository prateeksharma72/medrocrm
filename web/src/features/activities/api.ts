import { queryOptions } from '@tanstack/react-query';
import { api } from '../../shared/api/client';

/** Activities, tasks and playbooks (FR-05). */

export type RelatedType = 'lead' | 'contact' | 'account' | 'opportunity';
export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
export type TaskStatus = 'open' | 'in_progress' | 'completed' | 'cancelled';

export interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly description: string | null;
  readonly type: string;
  readonly priority: TaskPriority;
  readonly status: TaskStatus;
  readonly assigneeId: string;
  readonly relatedType: RelatedType | null;
  readonly relatedId: string | null;
  readonly dueAt: string | null;
  readonly completedAt: string | null;
  readonly recurrence: string | null;
  readonly overdue: boolean;
}

export interface Playbook {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly description: string | null;
  readonly appliesTo: string;
  readonly steps: Array<{ title?: string; dueInDays?: number }> | null;
}

export interface MyTaskParams {
  readonly assigneeId?: string | undefined;
  readonly status?: TaskStatus | undefined;
  readonly overdue?: boolean | undefined;
}

export const taskKeys = {
  all: ['tasks'] as const,
  mine: (params: MyTaskParams) => [...taskKeys.all, 'mine', params] as const,
};

export const myTasksQuery = (params: MyTaskParams) =>
  queryOptions({
    queryKey: taskKeys.mine(params),
    queryFn: async () =>
      (await api.get('/api/v1/tasks', {
        query: {
          ...(params.assigneeId ? { assigneeId: params.assigneeId } : {}),
          ...(params.status ? { status: params.status } : {}),
          ...(params.overdue ? { overdue: 'true' } : {}),
          limit: 200,
        },
      })) as { items: TaskRow[]; overdueCount: number },
  });

export const playbooksQuery = queryOptions({
  queryKey: ['playbooks'],
  queryFn: async () => (await api.get('/api/v1/playbooks')) as Playbook[],
  staleTime: 10 * 60_000,
});

/** Today, overdue and upcoming — the three piles FR-05.4 asks My Tasks to show. */
export function bucketOf(task: TaskRow, now = Date.now()): 'overdue' | 'today' | 'upcoming' | 'noDate' {
  if (task.status === 'completed' || task.status === 'cancelled') return 'upcoming';
  if (!task.dueAt) return 'noDate';
  const due = new Date(task.dueAt).getTime();
  if (due < now) return 'overdue';
  const endOfDay = new Date();
  endOfDay.setHours(23, 59, 59, 999);
  return due <= endOfDay.getTime() ? 'today' : 'upcoming';
}
