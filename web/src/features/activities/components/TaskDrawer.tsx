import { Badge, Button, Combobox, DatePicker, Drawer, FormField, Input, Select, Textarea } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useMe } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, picklistQuery } from '../../leads/api';
import { TASK_PRIORITIES, type RelatedType, type TaskPriority, type TaskRow } from '../api';
import { useCompleteTask, useCreateTask, useUpdateTask } from '../mutations';

export const PRIORITY_LABEL: Record<TaskPriority, MessageKey> = {
  low: 'tasks.priority.low',
  normal: 'tasks.priority.normal',
  high: 'tasks.priority.high',
  urgent: 'tasks.priority.urgent',
};

export const PRIORITY_TONE: Record<TaskPriority, 'neutral' | 'info' | 'warning' | 'danger'> = {
  low: 'neutral',
  normal: 'info',
  high: 'warning',
  urgent: 'danger',
};

function atNine(date: string): string {
  return new Date(`${date}T09:00:00`).toISOString();
}

/**
 * FR-05.4: one drawer for creating and editing a task, including the recurrence
 * rule and "complete with an activity" — completing a call-back task without
 * recording the call is how a timeline ends up lying about what happened.
 */
export function TaskDrawer({
  task,
  open,
  onOpenChange,
  related,
}: {
  task?: TaskRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  related?: { relatedType: RelatedType; relatedId: string };
}) {
  const t = useT();
  const me = useMe();
  const people = useQuery({ ...directoryQuery, enabled: open });
  const types = useQuery({ ...picklistQuery('task_type'), enabled: open });
  const create = useCreateTask();
  const update = useUpdateTask();
  const complete = useCompleteTask();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [assigneeId, setAssigneeId] = useState<string | null>(me.user.id);
  const [dueDate, setDueDate] = useState<string | null>(null);
  const [recurrence, setRecurrence] = useState('');
  const [type, setType] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setPriority(task?.priority ?? 'normal');
    setAssigneeId(task?.assigneeId ?? me.user.id);
    setDueDate(task?.dueAt ? task.dueAt.slice(0, 10) : null);
    setRecurrence(task?.recurrence ?? '');
    setType(task?.type && task.type !== 'task' ? task.type : undefined);
  }, [open, task, me.user.id]);

  const save = () => {
    const body = {
      title: title.trim(),
      ...(description.trim() ? { description: description.trim() } : {}),
      priority,
      ...(assigneeId ? { assigneeId } : {}),
      ...(dueDate ? { dueAt: atNine(dueDate) } : {}),
      ...(recurrence.trim() ? { recurrence: recurrence.trim() } : {}),
      ...(type ? { type } : {}),
    };
    if (task) update.mutate({ id: task.id, patch: body }, { onSuccess: () => onOpenChange(false) });
    else create.mutate({ ...body, ...(related ?? {}) }, { onSuccess: () => onOpenChange(false) });
  };

  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={task ? t('tasks.edit') : t('tasks.new')}
      {...(task?.overdue ? { description: t('tasks.overdue') } : {})}
      actions={
        task && task.status !== 'completed' ? (
          <Button size="sm" loading={complete.isPending} onClick={() => complete.mutate({ id: task.id }, { onSuccess: () => onOpenChange(false) })}>
            {t('tasks.complete')}
          </Button>
        ) : null
      }
      footer={
        <div className="flex w-full items-center justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{t('common.cancel')}</Button>
          <Button variant="primary" disabled={title.trim() === ''} loading={create.isPending || update.isPending} onClick={save}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <div className="flex flex-col gap-4">
        {task ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <Badge tone={PRIORITY_TONE[task.priority]}>{t(PRIORITY_LABEL[task.priority])}</Badge>
            {task.status === 'completed' ? <Badge tone="success">{t('tasks.status.completed')}</Badge> : null}
          </p>
        ) : null}

        <FormField label={t('tasks.field.title')} required>
          <Input value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
        </FormField>
        <FormField label={t('tasks.field.description')}>
          <Textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} />
        </FormField>

        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('tasks.field.priority')}>
            <Select
              value={priority}
              onValueChange={(value) => setPriority(value as TaskPriority)}
              options={TASK_PRIORITIES.map((value) => ({ value, label: t(PRIORITY_LABEL[value]) }))}
            />
          </FormField>
          <FormField label={t('tasks.field.due')}>
            <DatePicker value={dueDate} onChange={setDueDate} />
          </FormField>
        </div>

        <FormField label={t('tasks.field.assignee')}>
          <Combobox
            value={assigneeId}
            onChange={setAssigneeId}
            options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
            searchPlaceholder={t('leads.owner.search')}
          />
        </FormField>

        <div className="grid grid-cols-2 gap-3">
          <FormField label={t('tasks.field.type')}>
            <Select
              value={type}
              onValueChange={setType}
              placeholder={t('common.none')}
              options={(types.data ?? []).map((entry) => ({ value: entry.value, label: entry.label }))}
            />
          </FormField>
          <FormField label={t('tasks.field.recurrence')} help={t('tasks.field.recurrenceHelp')}>
            <Input value={recurrence} placeholder="FREQ=WEEKLY;INTERVAL=1" onChange={(event) => setRecurrence(event.target.value)} />
          </FormField>
        </div>
      </div>
    </Drawer>
  );
}
