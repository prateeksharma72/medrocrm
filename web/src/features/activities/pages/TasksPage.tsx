import { Badge, Button, Card, CardHeader, Checkbox, Combobox, Dialog, DialogContent, EmptyState, ErrorState, FormField, Select, Skeleton, Textarea, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { CheckCircle2, Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import { describeError } from '../../../shared/api/client';
import { useMe } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, picklistQuery } from '../../leads/api';
import { bucketOf, myTasksQuery, type TaskRow } from '../api';
import { useCompleteTask } from '../mutations';
import { PRIORITY_LABEL, PRIORITY_TONE, TaskDrawer } from '../components/TaskDrawer';

const route = getRouteApi('/app/tasks');

const BUCKET_LABEL = {
  overdue: 'tasks.bucket.overdue',
  today: 'tasks.bucket.today',
  upcoming: 'tasks.bucket.upcoming',
  noDate: 'tasks.bucket.noDate',
} as const satisfies Record<string, MessageKey>;

const RECORD_PATH = {
  lead: '/leads/$leadId',
  opportunity: '/deals/$dealId',
  account: '/accounts/$accountId',
  contact: '/contacts/$contactId',
} as const;

/** FR-05.4: My Tasks — what is late, what is due today, and what is coming. */
export function TasksPage() {
  const t = useT();
  const me = useMe();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const people = useQuery(directoryQuery);

  const assigneeId = search.assignee ?? me.user.id;
  const tasks = useQuery(myTasksQuery({ assigneeId, status: search.status ?? 'open' }));
  const [editing, setEditing] = useState<TaskRow | null>(null);
  const [creating, setCreating] = useState(false);
  const [completing, setCompleting] = useState<TaskRow | null>(null);

  const setSearch = (patch: Partial<typeof search>) => void navigate({ search: (previous) => ({ ...previous, ...patch }), replace: true });

  const buckets = useMemo(() => {
    const grouped: Record<'overdue' | 'today' | 'upcoming' | 'noDate', TaskRow[]> = { overdue: [], today: [], upcoming: [], noDate: [] };
    for (const task of tasks.data?.items ?? []) grouped[bucketOf(task)].push(task);
    for (const list of Object.values(grouped)) {
      list.sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''));
    }
    return grouped;
  }, [tasks.data]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface px-6 py-4">
        <h1 className="text-xl font-semibold text-fg">
          {t('tasks.title')}
          {tasks.data && tasks.data.overdueCount > 0 ? (
            <Badge tone="danger" className="ml-2">
              {t('tasks.overdueCount', { count: tasks.data.overdueCount })}
            </Badge>
          ) : null}
        </h1>
        <div className="flex items-center gap-2">
          <div className="w-56">
            <Combobox
              value={assigneeId}
              onChange={(value) => setSearch({ assignee: value ?? undefined })}
              options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
              aria-label={t('tasks.assignee')}
              searchPlaceholder={t('leads.owner.search')}
            />
          </div>
          <div className="w-40">
            <Select
              value={search.status ?? 'open'}
              onValueChange={(value) => setSearch({ status: value as 'open' | 'in_progress' | 'completed' })}
              aria-label={t('tasks.statusFilter')}
              options={[
                { value: 'open', label: t('tasks.status.open') },
                { value: 'in_progress', label: t('tasks.status.inProgress') },
                { value: 'completed', label: t('tasks.status.completed') },
              ]}
            />
          </div>
          <Button variant="primary" leadingIcon={Plus} onClick={() => setCreating(true)}>
            {t('tasks.new')}
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto p-6">
        {tasks.isPending ? (
          <div className="flex flex-col gap-3">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-12" />
            ))}
          </div>
        ) : tasks.isError ? (
          <ErrorState title={describeError(tasks.error).title} onRetry={() => void tasks.refetch()} />
        ) : (tasks.data?.items.length ?? 0) === 0 ? (
          <EmptyState icon={CheckCircle2} title={t('tasks.empty.title')} description={t('tasks.empty.body')} />
        ) : (
          <div className="flex flex-col gap-5">
            {(['overdue', 'today', 'upcoming', 'noDate'] as const).map((bucket) =>
              buckets[bucket].length === 0 ? null : (
                <Card key={bucket}>
                  <CardHeader title={t(BUCKET_LABEL[bucket])} actions={<span className="tabular text-xs text-fg-muted">{buckets[bucket].length}</span>} />
                  <ul className="flex flex-col px-4 pb-4" aria-label={t(BUCKET_LABEL[bucket])}>
                    {buckets[bucket].map((task) => (
                      <li key={task.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
                        <Checkbox
                          checked={task.status === 'completed'}
                          disabled={task.status === 'completed'}
                          aria-label={t('tasks.completeAria', { title: task.title })}
                          onCheckedChange={(checked) => {
                            if (checked === true) setCompleting(task);
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setEditing(task)}
                          className={cn('min-w-0 flex-1 truncate text-left text-sm', task.status === 'completed' ? 'text-fg-muted line-through' : 'text-fg hover:text-fg-link')}
                        >
                          {task.title}
                        </button>
                        <Badge tone={PRIORITY_TONE[task.priority]}>{t(PRIORITY_LABEL[task.priority])}</Badge>
                        {task.relatedType && task.relatedId ? (
                          <Link
                            to={RECORD_PATH[task.relatedType]}
                            params={{ leadId: task.relatedId, dealId: task.relatedId, accountId: task.relatedId, contactId: task.relatedId }}
                            className="w-28 truncate text-right text-xs text-fg-link hover:underline"
                          >
                            {t(`tasks.related.${task.relatedType}`)}
                          </Link>
                        ) : (
                          <span className="w-28" />
                        )}
                        <span className={cn('tabular w-32 text-right text-xs', task.overdue ? 'text-danger-fg' : 'text-fg-muted')}>
                          {task.dueAt ? t.relative(task.dueAt) : t('leads.tasks.noDue')}
                        </span>
                      </li>
                    ))}
                  </ul>
                </Card>
              ),
            )}
          </div>
        )}
      </div>

      <TaskDrawer open={creating} onOpenChange={setCreating} />
      <TaskDrawer task={editing} open={editing !== null} onOpenChange={(open) => (open ? undefined : setEditing(null))} />
      {completing ? <CompleteDialog task={completing} onClose={() => setCompleting(null)} /> : null}
    </div>
  );
}

/** FR-05.4: completing a task can log the call or meeting it represented, in one call. */
function CompleteDialog({ task, onClose }: { task: TaskRow; onClose: () => void }) {
  const t = useT();
  const complete = useCompleteTask();
  const outcomes = useQuery(picklistQuery('call_outcome'));
  const [logActivity, setLogActivity] = useState(true);
  const [type, setType] = useState<'call' | 'meeting' | 'note'>('call');
  const [outcome, setOutcome] = useState<string | undefined>(undefined);
  const [notes, setNotes] = useState('');

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="sm"
        title={t('tasks.completeTitle')}
        description={task.title}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={complete.isPending}
              onClick={() =>
                complete.mutate(
                  {
                    id: task.id,
                    ...(logActivity
                      ? {
                          activity: {
                            type,
                            ...(notes.trim() ? { notes: notes.trim() } : {}),
                            ...(type === 'call' && outcome ? { outcome } : {}),
                          },
                        }
                      : {}),
                  },
                  { onSuccess: onClose },
                )
              }
            >
              {t('tasks.complete')}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3">
          <label className="flex items-center gap-2 text-md text-fg">
            <Checkbox checked={logActivity} onCheckedChange={(checked) => setLogActivity(checked === true)} />
            {t('tasks.logActivity')}
          </label>

          {logActivity ? (
            <>
              <FormField label={t('tasks.activityType')}>
                <Select
                  value={type}
                  onValueChange={(value) => setType(value as 'call' | 'meeting' | 'note')}
                  options={[
                    { value: 'call', label: t('activities.tab.call') },
                    { value: 'meeting', label: t('activities.tab.meeting') },
                    { value: 'note', label: t('activities.tab.note') },
                  ]}
                />
              </FormField>
              {type === 'call' ? (
                <FormField label={t('activities.call.outcome')}>
                  <Select
                    value={outcome}
                    onValueChange={setOutcome}
                    placeholder={t('activities.call.outcomePlaceholder')}
                    options={(outcomes.data ?? []).map((entry) => ({ value: entry.value, label: entry.label }))}
                  />
                </FormField>
              ) : null}
              <FormField label={t('activities.notes')}>
                <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
              </FormField>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
