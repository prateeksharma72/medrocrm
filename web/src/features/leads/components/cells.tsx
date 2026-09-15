import { Avatar, StatusPill, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery, sourcesQuery, type DirectoryUser, type LeadListRow, type LeadStatus } from '../api';

export const STATUS_LABEL: Readonly<Record<LeadStatus, MessageKey>> = {
  new: 'leads.status.new',
  contacted: 'leads.status.contacted',
  working: 'leads.status.working',
  qualified: 'leads.status.qualified',
  converted: 'leads.status.converted',
  unqualified: 'leads.status.unqualified',
  nurture: 'leads.status.nurture',
};

/** A clock that ticks, so countdowns move without a refetch. */
export function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useDirectory(): ReadonlyMap<string, DirectoryUser> {
  const { data } = useQuery(directoryQuery);
  return useMemo(() => new Map((data ?? []).map((user) => [user.id, user])), [data]);
}

/** Source and sub-source names by id, "Parent · Child" for a sub-source. */
export function useSourceNames(): ReadonlyMap<string, string> {
  const { data } = useQuery(sourcesQuery);
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const source of data ?? []) {
      names.set(source.id, source.name);
      for (const child of source.subSources) names.set(child.id, `${source.name} · ${child.name}`);
    }
    return names;
  }, [data]);
}

export function LeadStatusPill({ status }: { status: LeadStatus }) {
  const t = useT();
  return <StatusPill kind="lead" value={status} label={t(STATUS_LABEL[status])} />;
}

/** Score as a number and a thin bar; the number carries the meaning, the bar only helps scanning. */
export function ScoreBar({ score }: { score: number }) {
  const t = useT();
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const fill = clamped >= 70 ? 'bg-success' : clamped >= 40 ? 'bg-warning' : 'bg-line-strong';
  return (
    <span className="flex items-center gap-2" role="img" aria-label={t('leads.score.aria', { score: clamped })}>
      <span className="tabular w-6 text-right text-sm text-fg">{clamped}</span>
      <span aria-hidden className="h-1.5 w-14 overflow-hidden rounded-full bg-inset">
        <span className={cn('block h-full rounded-full transition-[width] duration-base ease-out', fill)} style={{ width: `${clamped}%` }} />
      </span>
    </span>
  );
}

export function useFormatDuration() {
  const t = useT();
  return (ms: number): string => {
    const minutes = Math.max(1, Math.round(ms / 60_000));
    if (minutes < 60) return t.number(minutes, { style: 'unit', unit: 'minute', unitDisplay: 'narrow' });
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return t.number(hours, { style: 'unit', unit: 'hour', unitDisplay: 'narrow' });
    return t.number(Math.floor(hours / 24), { style: 'unit', unit: 'day', unitDisplay: 'narrow' });
  };
}

/** FR-02.8: the first-touch SLA as a live countdown pill. */
export function SlaPill({ lead }: { lead: Pick<LeadListRow, 'slaDueAt' | 'slaFirstTouchAt' | 'slaBreachedAt'> }) {
  const t = useT();
  const now = useNow();
  const duration = useFormatDuration();

  if (lead.slaFirstTouchAt) return <StatusPill kind="sla" value="ok" label={t('leads.sla.met')} />;
  if (!lead.slaDueAt) return <span className="text-sm text-fg-muted">{t('common.none')}</span>;

  const remaining = new Date(lead.slaDueAt).getTime() - now;
  if (lead.slaBreachedAt || remaining <= 0) {
    return <StatusPill kind="sla" value="breached" label={t('leads.sla.overdue', { time: duration(-remaining) })} />;
  }
  // Amber inside the last half hour: late enough to act on, early enough to still make it.
  return <StatusPill kind="sla" value={remaining < 30 * 60_000 ? 'warn' : 'ok'} label={t('leads.sla.dueIn', { time: duration(remaining) })} />;
}

export function OwnerCell({ ownerId }: { ownerId: string | null }) {
  const t = useT();
  const people = useDirectory();
  if (!ownerId) return <span className="text-sm text-fg-muted">{t('leads.unassigned')}</span>;
  const name = people.get(ownerId)?.fullName;
  if (!name) return <span className="text-sm text-fg-muted">{t('common.none')}</span>;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar name={name} size="sm" />
      <span className="truncate text-sm text-fg">{name}</span>
    </span>
  );
}

export function SourceCell({ sourceId }: { sourceId: string | null }) {
  const t = useT();
  const names = useSourceNames();
  return <span className="truncate text-sm text-fg-secondary">{(sourceId && names.get(sourceId)) ?? t('common.none')}</span>;
}
