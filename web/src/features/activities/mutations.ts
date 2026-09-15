import { useToast } from '@medro/design-system';
import { useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '../../shared/api/client';
import { uploadAttachment } from '../../shared/api/upload';
import { useT } from '../../shared/i18n/useT';
import { taskKeys, type RelatedType, type TaskPriority } from './api';

/** Activity, note, task and playbook writes (FR-05). */

function settleRecord(queryClient: QueryClient, relatedType: RelatedType, relatedId: string): void {
  void queryClient.invalidateQueries({ queryKey: ['timeline', relatedType, relatedId] });
  void queryClient.invalidateQueries({ queryKey: ['notes', relatedType, relatedId] });
  void queryClient.invalidateQueries({ queryKey: ['attachments', relatedType, relatedId] });
  void queryClient.invalidateQueries({ queryKey: taskKeys.all });
  void queryClient.invalidateQueries({ queryKey: ['tasks', { relatedType, relatedId }] });
}

export interface LogCallInput {
  readonly relatedType: RelatedType;
  readonly relatedId: string;
  readonly outcome: string;
  readonly durationSeconds?: number;
  readonly direction?: 'inbound' | 'outbound';
  readonly notes?: string;
  /** FR-05.2: a callback time; the service creates the follow-up task from it. */
  readonly callbackAt?: string;
}

export function useLogCall() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (input: LogCallInput) => api.post('/api/v1/activities/calls', { body: input }),
    onSuccess: (_data, input) => {
      settleRecord(queryClient, input.relatedType, input.relatedId);
      toast({ title: t('activities.call.logged'), tone: 'success' });
    },
  });
}

export interface LogMeetingInput {
  readonly relatedType: RelatedType;
  readonly relatedId: string;
  readonly type: 'meeting' | 'demo';
  readonly subject: string;
  readonly notes?: string;
  readonly durationSeconds?: number;
  readonly occurredAt?: string;
}

export function useLogMeeting() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (input: LogMeetingInput) => api.post('/api/v1/activities/meetings', { body: input }),
    onSuccess: (_data, input) => {
      settleRecord(queryClient, input.relatedType, input.relatedId);
      toast({ title: t('activities.meeting.logged'), tone: 'success' });
    },
  });
}

export interface CreateNoteInput {
  readonly relatedType: RelatedType;
  readonly relatedId: string;
  readonly bodyHtml: string;
  readonly pinned?: boolean;
  readonly mentions?: string[];
  readonly attachmentIds?: string[];
}

export function useCreateNote() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (input: CreateNoteInput) => api.post('/api/v1/activities/notes', { body: input }),
    onSuccess: (_data, input) => {
      settleRecord(queryClient, input.relatedType, input.relatedId);
      toast({ title: t('activities.note.added'), tone: 'success' });
    },
  });
}

export function usePinNote(relatedType: RelatedType, relatedId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ noteId, pinned }: { noteId: string; pinned: boolean }) =>
      api.post('/api/v1/activities/notes/{id}/pin', { path: { id: noteId }, body: { pinned } }),
    onSettled: () => settleRecord(queryClient, relatedType, relatedId),
  });
}

/** FR-05.3: the bytes go to the bucket, then the note or record links the attachment. */
export function useUploadAttachment(relatedType: RelatedType, relatedId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (file: File) => uploadAttachment(file, { relatedType, relatedId }),
    onSuccess: () => {
      settleRecord(queryClient, relatedType, relatedId);
      toast({ title: t('activities.file.uploaded'), tone: 'success' });
    },
  });
}

export interface CreateTaskInput {
  readonly title: string;
  readonly description?: string;
  readonly priority?: TaskPriority;
  readonly assigneeId?: string;
  readonly relatedType?: RelatedType;
  readonly relatedId?: string;
  readonly dueAt?: string;
  readonly recurrence?: string;
  readonly type?: string;
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (input: CreateTaskInput) => api.post('/api/v1/tasks', { body: input }),
    onSuccess: (_data, input) => {
      if (input.relatedType && input.relatedId) settleRecord(queryClient, input.relatedType, input.relatedId);
      void queryClient.invalidateQueries({ queryKey: taskKeys.all });
      toast({ title: t('tasks.created'), tone: 'success' });
    },
  });
}

export function useUpdateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Partial<CreateTaskInput> & { status?: 'open' | 'in_progress' | 'cancelled' } }) =>
      api.patch('/api/v1/tasks/{id}', { path: { id }, body: patch }),
    onSettled: () => void queryClient.invalidateQueries({ queryKey: taskKeys.all }),
  });
}

/** FR-05.4: completing a task can log what happened in the same call. */
export function useCompleteTask() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: ({ id, activity }: { id: string; activity?: { type: 'call' | 'meeting' | 'demo' | 'note' | 'email'; subject?: string; notes?: string; outcome?: string; durationSeconds?: number } }) =>
      api.post('/api/v1/tasks/{id}/complete', { path: { id }, body: activity ? { activity } : {} }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: taskKeys.all });
      void queryClient.invalidateQueries({ queryKey: ['timeline'] });
      toast({ title: t('tasks.completed'), tone: 'success' });
    },
  });
}

/** FR-05.5: a playbook drops its whole set of follow-ups onto a record at once. */
export function useApplyPlaybook() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMutation({
    mutationFn: (input: { playbookKey: string; relatedType: RelatedType; relatedId: string; assigneeId?: string }) =>
      api.post('/api/v1/playbooks/apply', { body: input }),
    onSuccess: (result, input) => {
      settleRecord(queryClient, input.relatedType, input.relatedId);
      const created = (result as { taskIds?: string[] } | undefined)?.taskIds?.length ?? 0;
      toast({ title: t('tasks.playbookApplied', { count: created }), tone: 'success' });
    },
  });
}
