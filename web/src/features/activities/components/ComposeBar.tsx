import { Button, DatePicker, FileDropzone, FormField, Input, RichTextEditor, Select, Switch, Textarea, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { FileUp, Phone, StickyNote, Users } from 'lucide-react';
import { useState } from 'react';
import { useCan } from '../../../shared/auth/me';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, picklistQuery } from '../../leads/api';
import type { RelatedType } from '../api';
import { useCreateNote, useLogCall, useLogMeeting, useUploadAttachment } from '../mutations';

type Mode = 'call' | 'meeting' | 'note' | 'file';

/** A date at 09:00 local, which is what "tomorrow" means for a follow-up. */
function morningOf(date: string): string {
  const at = new Date(`${date}T09:00:00`);
  return at.toISOString();
}

/**
 * FR-05.1: the compose bar above a record's timeline — log a call, a meeting, a
 * note or a file without leaving the record. FR-05.2's callback outcome shows
 * the follow-up fields inline, because the promise and the task are one action.
 */
export function ComposeBar({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const can = useCan();
  const [mode, setMode] = useState<Mode>('call');

  if (!can('activity.write')) return null;

  const tabs: ReadonlyArray<[Mode, string, typeof Phone]> = [
    ['call', t('activities.tab.call'), Phone],
    ['meeting', t('activities.tab.meeting'), Users],
    ['note', t('activities.tab.note'), StickyNote],
    ['file', t('activities.tab.file'), FileUp],
  ];

  return (
    <section className="rounded-lg border border-line bg-surface" aria-label={t('activities.compose')}>
      <div role="group" aria-label={t('activities.compose')} className="flex gap-1 border-b border-line p-1.5">
        {tabs.map(([key, label, Icon]) => (
          <button
            key={key}
            type="button"
            aria-pressed={mode === key}
            onClick={() => setMode(key)}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium transition-colors duration-fast',
              mode === key ? 'bg-selected text-fg-link' : 'text-fg-secondary hover:bg-hover hover:text-fg',
            )}
          >
            <Icon className="size-4" aria-hidden />
            {label}
          </button>
        ))}
      </div>

      <div className="p-3">
        {mode === 'call' ? (
          <CallForm relatedType={relatedType} relatedId={relatedId} />
        ) : mode === 'meeting' ? (
          <MeetingForm relatedType={relatedType} relatedId={relatedId} />
        ) : mode === 'note' ? (
          <NoteForm relatedType={relatedType} relatedId={relatedId} />
        ) : (
          <FileForm relatedType={relatedType} relatedId={relatedId} />
        )}
      </div>
    </section>
  );
}

function CallForm({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const log = useLogCall();
  const outcomes = useQuery(picklistQuery('call_outcome'));
  const [outcome, setOutcome] = useState<string | undefined>(undefined);
  const [direction, setDirection] = useState<'inbound' | 'outbound'>('outbound');
  const [minutes, setMinutes] = useState('');
  const [notes, setNotes] = useState('');
  const [followUpDate, setFollowUpDate] = useState<string | null>(null);

  // FR-05.2: "callback requested" is the outcome that owes someone a follow-up.
  const needsFollowUp = outcome === 'callback';

  const submit = () => {
    if (!outcome) return;
    log.mutate(
      {
        relatedType,
        relatedId,
        outcome,
        direction,
        ...(minutes.trim() ? { durationSeconds: Math.round(Number(minutes) * 60) } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(needsFollowUp && followUpDate ? { callbackAt: morningOf(followUpDate) } : {}),
      },
      {
        onSuccess: () => {
          setOutcome(undefined);
          setMinutes('');
          setNotes('');
          setFollowUpDate(null);
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <FormField label={t('activities.call.outcome')} required>
          <Select
            value={outcome}
            onValueChange={setOutcome}
            placeholder={t('activities.call.outcomePlaceholder')}
            options={(outcomes.data ?? []).map((entry) => ({ value: entry.value, label: entry.label }))}
          />
        </FormField>
        <FormField label={t('activities.call.direction')}>
          <Select
            value={direction}
            onValueChange={(value) => setDirection(value as 'inbound' | 'outbound')}
            options={[
              { value: 'outbound', label: t('activities.call.outbound') },
              { value: 'inbound', label: t('activities.call.inbound') },
            ]}
          />
        </FormField>
        <FormField label={t('activities.call.minutes')}>
          <Input value={minutes} inputMode="numeric" className="tabular" onChange={(event) => setMinutes(event.target.value)} />
        </FormField>
      </div>

      <FormField label={t('activities.notes')}>
        <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
      </FormField>

      {needsFollowUp ? (
        <div className="rounded-md bg-subtle p-3 md:w-1/2">
          <FormField label={t('activities.call.followUpDate')} required help={t('activities.call.followUpHelp')}>
            <DatePicker value={followUpDate} onChange={setFollowUpDate} />
          </FormField>
        </div>
      ) : null}

      <div className="flex justify-end">
        <Button variant="primary" size="sm" loading={log.isPending} disabled={!outcome || (needsFollowUp && !followUpDate)} onClick={submit}>
          {t('activities.call.submit')}
        </Button>
      </div>
    </div>
  );
}

function MeetingForm({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const log = useLogMeeting();
  const [type, setType] = useState<'meeting' | 'demo'>('meeting');
  const [subject, setSubject] = useState('');
  const [minutes, setMinutes] = useState('30');
  const [notes, setNotes] = useState('');

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-[10rem_minmax(0,1fr)_8rem]">
        <FormField label={t('activities.meeting.type')}>
          <Select
            value={type}
            onValueChange={(value) => setType(value as 'meeting' | 'demo')}
            options={[
              { value: 'meeting', label: t('activities.meeting.meeting') },
              { value: 'demo', label: t('activities.meeting.demo') },
            ]}
          />
        </FormField>
        <FormField label={t('activities.meeting.subject')} required>
          <Input value={subject} maxLength={200} onChange={(event) => setSubject(event.target.value)} />
        </FormField>
        <FormField label={t('activities.call.minutes')}>
          <Input value={minutes} inputMode="numeric" className="tabular" onChange={(event) => setMinutes(event.target.value)} />
        </FormField>
      </div>

      <FormField label={t('activities.notes')}>
        <Textarea rows={2} value={notes} onChange={(event) => setNotes(event.target.value)} />
      </FormField>

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          loading={log.isPending}
          disabled={subject.trim() === ''}
          onClick={() =>
            log.mutate(
              {
                relatedType,
                relatedId,
                type,
                subject: subject.trim(),
                ...(minutes.trim() ? { durationSeconds: Math.round(Number(minutes) * 60) } : {}),
                ...(notes.trim() ? { notes: notes.trim() } : {}),
              },
              {
                onSuccess: () => {
                  setSubject('');
                  setNotes('');
                },
              },
            )
          }
        >
          {t('activities.meeting.submit')}
        </Button>
      </div>
    </div>
  );
}

function NoteForm({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const create = useCreateNote();
  const people = useQuery(directoryQuery);
  const [html, setHtml] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [empty, setEmpty] = useState(true);
  const [pinned, setPinned] = useState(false);

  const submit = () => {
    if (empty) return;
    create.mutate(
      { relatedType, relatedId, bodyHtml: html, pinned, ...(mentions.length > 0 ? { mentions } : {}) },
      {
        onSuccess: () => {
          setHtml('');
          setMentions([]);
          setEmpty(true);
          setPinned(false);
        },
      },
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <RichTextEditor
        value={html}
        aria-label={t('activities.note.label')}
        placeholder={t('activities.note.placeholder')}
        onChange={(next, meta) => {
          setHtml(next);
          setMentions(meta.mentionIds);
          setEmpty(meta.isEmpty);
        }}
        onSubmit={submit}
        searchMentions={async (query) =>
          (people.data ?? [])
            .filter((person) => person.fullName.toLowerCase().includes(query.toLowerCase()))
            .slice(0, 8)
            .map((person) => ({ id: person.id, label: person.fullName }))
        }
      />
      <div className="flex items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-sm text-fg-secondary">
          <Switch checked={pinned} onCheckedChange={setPinned} aria-label={t('activities.note.pin')} />
          {t('activities.note.pin')}
        </label>
        <Button variant="primary" size="sm" loading={create.isPending} disabled={empty} onClick={submit}>
          {t('activities.note.submit')}
        </Button>
      </div>
    </div>
  );
}

function FileForm({ relatedType, relatedId }: { relatedType: RelatedType; relatedId: string }) {
  const t = useT();
  const upload = useUploadAttachment(relatedType, relatedId);
  const [rejected, setRejected] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-2">
      <FileDropzone
        maxBytes={25 * 1024 * 1024}
        hint={t('activities.file.hint')}
        disabled={upload.isPending}
        onReject={(reason) => setRejected(reason)}
        onFiles={(files) => {
          setRejected(null);
          for (const file of files) upload.mutate(file);
        }}
      />
      {rejected ? (
        <p role="alert" className="text-sm text-danger-fg">
          {rejected}
        </p>
      ) : null}
    </div>
  );
}
