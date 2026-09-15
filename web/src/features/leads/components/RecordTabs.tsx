import { Badge, EmptyState, ErrorState, Skeleton, cn } from '@medro/design-system';
import { queryOptions, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { CalendarClock, CheckSquare, FileText, History, Paperclip, Phone, Pin, StickyNote, Users, Zap, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { api, describeError } from '../../../shared/api/client';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { ComposeBar } from '../../activities/components/ComposeBar';
import { useDirectory } from './cells';

/**
 * The record tabs that read other modules (FR-05.1 timeline, FR-05.4 tasks,
 * FR-05.3 notes and files, FR-14.2 field history). Composing on them — log a
 * call, write a note, add a task — is feature 6; here they show what exists.
 */

type RelatedType = 'lead' | 'contact' | 'account' | 'opportunity';

interface TimelineEntry {
  readonly id: string;
  readonly type: string;
  readonly subject: string | null;
  readonly body: string | null;
  readonly isSystem: boolean;
  readonly outcome: string | null;
  readonly durationSeconds: number | null;
  readonly userId: string | null;
  readonly occurredAt: string;
}

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly priority: string;
  readonly status: string;
  readonly assigneeId: string;
  readonly dueAt: string | null;
  readonly overdue: boolean;
}

interface NoteRow {
  readonly id: string;
  readonly bodyHtml: string;
  readonly pinned: boolean;
  readonly createdBy: string | null;
  readonly createdAt: string;
}

interface AttachmentRow {
  readonly id: string;
  readonly filename: string;
  readonly contentType: string;
  readonly sizeBytes: number;
  readonly uploadedBy: string | null;
  readonly createdAt: string;
}

interface FieldChange {
  readonly field: string;
  readonly from: unknown;
  readonly to: unknown;
  readonly actorId: string | null;
  readonly at: string;
}

export const timelineQuery = (relatedType: RelatedType, relatedId: string) =>
  queryOptions({
    queryKey: ['timeline', relatedType, relatedId],
    queryFn: async () =>
      (await api.get('/api/v1/activities/timeline/{relatedType}/{relatedId}', { path: { relatedType, relatedId } })) as {
        items: TimelineEntry[];
        nextCursor: string | null;
      },
  });

export const recordTasksQuery = (relatedType: RelatedType, relatedId: string) =>
  queryOptions({
    queryKey: ['tasks', { relatedType, relatedId }],
    queryFn: async () =>
      (await api.get('/api/v1/tasks', { query: { relatedType, relatedId, limit: 100 } })) as { items: TaskRow[]; overdueCount: number },
  });

export const notesQuery = (relatedType: RelatedType, relatedId: string) =>
  queryOptions({
    queryKey: ['notes', relatedType, relatedId],
    queryFn: async () => (await api.get('/api/v1/activities/notes/{relatedType}/{relatedId}', { path: { relatedType, relatedId } })) as NoteRow[],
  });

export const attachmentsQuery = (relatedType: RelatedType, relatedId: string) =>
  queryOptions({
    queryKey: ['attachments', relatedType, relatedId],
    queryFn: async () =>
      (await api.get('/api/v1/activities/attachments/{relatedType}/{relatedId}', { path: { relatedType, relatedId } })) as AttachmentRow[],
  });

export const fieldHistoryQuery = (objectType: string, objectId: string) =>
  queryOptions({
    queryKey: ['field-history', objectType, objectId],
    queryFn: async () =>
      (await api.get('/api/v1/admin/audit/field-history/{objectType}/{objectId}', { path: { objectType, objectId } })) as FieldChange[],
  });

const ACTIVITY_ICON: Record<string, LucideIcon> = {
  call: Phone,
  meeting: Users,
  demo: Users,
  note: StickyNote,
  task: CheckSquare,
  system: Zap,
};

/** Loading, error and empty handled the same way on every tab: skeleton, retry, one clear message. */
function TabState<T>({
  query,
  isEmpty,
  empty,
  children,
}: {
  query: UseQueryResult<T>;
  isEmpty: (data: T) => boolean;
  empty: ReactNode;
  children: (data: T) => ReactNode;
}) {
  if (query.isPending) {
    return (
      <div className="flex flex-col gap-3 py-2" aria-busy="true">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="flex gap-3">
            <Skeleton className="size-8 rounded-full" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3 w-1/3" />
              <Skeleton className="h-3 w-2/3" />
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (query.isError) {
    const described = describeError(query.error);
    return (
      <ErrorState
        title={described.title}
        {...(described.detail ? { description: described.detail } : {})}
        {...(described.requestId ? { requestId: described.requestId } : {})}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return <>{isEmpty(query.data) ? empty : children(query.data)}</>;
}

export function TimelineTab({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const people = useDirectory();
  const query = useQuery(timelineQuery(relatedType, relatedId));
  return (
    <div className="flex flex-col gap-4">
      {/* FR-05.1: logging what happened belongs above the thing it happened to. */}
      <ComposeBar relatedType={relatedType} relatedId={relatedId} />
      <TabState
        query={query}
        isEmpty={(data) => data.items.length === 0}
        empty={<EmptyState icon={CalendarClock} title={t('leads.timeline.empty')} description={t('leads.timeline.emptyBody')} />}
      >
      {(data) => (
        <ol className="flex flex-col" aria-label={t('leads.record.tabs.timeline')}>
          {data.items.map((entry) => {
            const Icon = ACTIVITY_ICON[entry.type] ?? FileText;
            return (
              <li key={entry.id} className="flex gap-3 border-b border-line py-3 last:border-b-0">
                <span className={cn('flex size-8 shrink-0 items-center justify-center rounded-full', entry.isSystem ? 'bg-subtle text-fg-muted' : 'bg-selected text-fg-link')}>
                  <Icon className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-x-2 text-sm">
                    <span className="font-medium text-fg">{entry.subject ?? entry.type}</span>
                    {entry.outcome ? <Badge>{entry.outcome.replace(/_/g, ' ')}</Badge> : null}
                  </p>
                  {entry.body ? <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-sm text-fg-secondary">{entry.body}</p> : null}
                  <p className="tabular mt-1 text-xs text-fg-muted">
                    {[entry.userId ? people.get(entry.userId)?.fullName : t('leads.history.system'), t.relative(entry.occurredAt)].filter(Boolean).join(' · ')}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
        )}
      </TabState>
    </div>
  );
}

const PRIORITY_TONE: Record<string, 'neutral' | 'info' | 'warning' | 'danger'> = { low: 'neutral', normal: 'info', high: 'warning', urgent: 'danger' };

export function TasksTab({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const people = useDirectory();
  const query = useQuery(recordTasksQuery(relatedType, relatedId));
  return (
    <TabState query={query} isEmpty={(data) => data.items.length === 0} empty={<EmptyState icon={CheckSquare} title={t('leads.tasks.empty')} />}>
      {(data) => (
        <ul className="flex flex-col" aria-label={t('leads.record.tabs.tasks')}>
          {data.items.map((task) => (
            <li key={task.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
              <CheckSquare className={cn('size-4 shrink-0', task.status === 'completed' ? 'text-success' : 'text-fg-muted')} aria-hidden />
              <span className={cn('min-w-0 flex-1 truncate text-sm', task.status === 'completed' ? 'text-fg-muted line-through' : 'text-fg')}>{task.title}</span>
              <Badge tone={PRIORITY_TONE[task.priority] ?? 'neutral'}>{task.priority}</Badge>
              <span className={cn('tabular w-32 text-right text-xs', task.overdue ? 'text-danger-fg' : 'text-fg-muted')}>
                {task.overdue ? t('leads.tasks.overdue') : task.dueAt ? t('leads.tasks.due', { when: t.relative(task.dueAt) }) : t('leads.tasks.noDue')}
              </span>
              <span className="w-28 truncate text-right text-xs text-fg-muted">{people.get(task.assigneeId)?.fullName}</span>
            </li>
          ))}
        </ul>
      )}
    </TabState>
  );
}

export function NotesTab({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const people = useDirectory();
  const query = useQuery(notesQuery(relatedType, relatedId));
  return (
    <TabState query={query} isEmpty={(data) => data.length === 0} empty={<EmptyState icon={StickyNote} title={t('leads.notes.empty')} />}>
      {(data) => (
        <ul className="flex flex-col gap-3" aria-label={t('leads.record.tabs.notes')}>
          {[...data]
            .sort((a, b) => Number(b.pinned) - Number(a.pinned))
            .map((note) => (
              <li key={note.id} className="rounded-md border border-line bg-surface p-3">
                <p className="mb-1.5 flex items-center gap-2 text-xs text-fg-muted">
                  {note.pinned ? (
                    <Badge tone="warning" icon={<Pin className="size-3" aria-hidden />}>
                      {t('leads.notes.pinned')}
                    </Badge>
                  ) : null}
                  <span>{[note.createdBy ? people.get(note.createdBy)?.fullName : null, t.relative(note.createdAt)].filter(Boolean).join(' · ')}</span>
                </p>
                {/* Sanitised on the server before it is stored (FR-05.3); never raw user input. */}
                <div className="prose-note text-sm text-fg" dangerouslySetInnerHTML={{ __html: note.bodyHtml }} />
              </li>
            ))}
        </ul>
      )}
    </TabState>
  );
}

export function FilesTab({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const query = useQuery(attachmentsQuery(relatedType, relatedId));
  return (
    <TabState query={query} isEmpty={(data) => data.length === 0} empty={<EmptyState icon={Paperclip} title={t('leads.files.empty')} />}>
      {(data) => (
        <ul className="flex flex-col" aria-label={t('leads.record.tabs.files')}>
          {data.map((file) => (
            <li key={file.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
              <Paperclip className="size-4 text-fg-muted" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm text-fg">{file.filename}</span>
              <span className="tabular text-xs text-fg-muted">{t.number(file.sizeBytes / 1024, { maximumFractionDigits: 0 })} KB</span>
              <span className="tabular w-28 text-right text-xs text-fg-muted">{t.relative(file.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </TabState>
  );
}

const FIELD_LABEL: Record<string, MessageKey> = {
  firstName: 'leads.field.firstName',
  lastName: 'leads.field.lastName',
  company: 'leads.field.company',
  website: 'leads.field.website',
  linkedinUrl: 'leads.field.linkedinUrl',
  campaign: 'leads.field.campaign',
  budget: 'leads.field.budget',
  authority: 'leads.field.authority',
  need: 'leads.field.need',
  timeline: 'leads.field.timeline',
  competitor: 'leads.field.competitor',
  status: 'leads.col.status',
  ownerId: 'leads.col.owner',
  score: 'leads.col.score',
};

function display(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

export function HistoryTab({ objectType, objectId }: { objectType: string; objectId: string }) {
  const t = useT();
  const can = useCan();
  const people = useDirectory();
  const allowed = can('audit.read');
  const query = useQuery({ ...fieldHistoryQuery(objectType, objectId), enabled: allowed });

  if (!allowed) return <EmptyState icon={History} title={t('leads.history.noAccess')} />;

  return (
    <TabState query={query} isEmpty={(data) => data.length === 0} empty={<EmptyState icon={History} title={t('leads.history.empty')} />}>
      {(data) => (
        <ol className="flex flex-col" aria-label={t('leads.record.tabs.history')}>
          {data.map((change, index) => (
            <li key={`${change.at}-${change.field}-${index}`} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-3 border-b border-line py-2.5 text-sm last:border-b-0">
              <span className="text-fg-muted">{FIELD_LABEL[change.field] ? t(FIELD_LABEL[change.field]!) : change.field}</span>
              <span className="min-w-0">
                <span className="text-fg-muted line-through">{display(change.from)}</span>
                <span aria-hidden className="mx-1.5 text-fg-muted">→</span>
                <span className="text-fg">{display(change.to)}</span>
                <span className="tabular mt-0.5 block text-xs text-fg-muted">
                  {[change.actorId ? people.get(change.actorId)?.fullName : t('leads.history.system'), t.relative(change.at)].filter(Boolean).join(' · ')}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </TabState>
  );
}
