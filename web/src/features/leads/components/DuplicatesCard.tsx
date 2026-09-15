import { Badge, Button, Card, CardHeader, Dialog, DialogContent, Skeleton, cn } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { leadDuplicatesQuery, leadName, leadQuery, type DuplicateCandidate, type LeadRecord } from '../api';
import { useMergeLeads } from '../mutations';
import { LeadStatusPill } from './cells';

const REASON_LABEL: Record<DuplicateCandidate['reason'], MessageKey> = {
  email: 'leads.dup.reason.email',
  phone: 'leads.dup.reason.phone',
  company_domain: 'leads.dup.reason.company_domain',
  fuzzy_name_company: 'leads.dup.reason.fuzzy_name_company',
};

/** FR-02.4 on the record: likely duplicates the user can see, each with Merge (FR-02.5). */
export function DuplicatesCard({ lead }: { lead: LeadRecord }) {
  const t = useT();
  const can = useCan();
  const query = useQuery(leadDuplicatesQuery(lead.id));
  const [merging, setMerging] = useState<string | null>(null);

  return (
    <Card>
      <CardHeader title={t('leads.dup.title')} />
      <div className="px-4 pb-4">
        {query.isPending ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        ) : (query.data?.length ?? 0) === 0 ? (
          <p className="text-sm text-fg-muted">{t('leads.dup.none')}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {query.data!.map((candidate) => (
              <li key={candidate.leadId} className="rounded-md border border-line p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <Link to="/leads/$leadId" params={{ leadId: candidate.leadId }} className="block truncate text-sm font-medium text-fg-link hover:underline">
                      {leadName(candidate)}
                    </Link>
                    <p className="truncate text-xs text-fg-muted">{candidate.company}</p>
                  </div>
                  <LeadStatusPill status={candidate.status} />
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={candidate.reason === 'email' || candidate.reason === 'phone' ? 'danger' : 'warning'}>{t(REASON_LABEL[candidate.reason])}</Badge>
                    <span className="tabular text-xs text-fg-muted">{t('leads.dup.confidence', { percent: Math.round(candidate.confidence * 100) })}</span>
                  </span>
                  {can('lead.write') && candidate.status !== 'converted' && lead.status !== 'converted' ? (
                    <Button size="sm" onClick={() => setMerging(candidate.leadId)}>
                      {t('leads.dup.merge')}
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {merging ? <MergeDialog survivor={lead} losingId={merging} onClose={() => setMerging(null)} /> : null}
    </Card>
  );
}

/** The fields FR-02.5 lets a user choose between, in the order a person reads a record. */
const MERGE_FIELDS = [
  ['firstName', 'first_name', 'leads.field.firstName'],
  ['lastName', 'last_name', 'leads.field.lastName'],
  ['company', 'company', 'leads.field.company'],
  ['website', 'website', 'leads.field.website'],
  ['linkedinUrl', 'linkedin_url', 'leads.field.linkedinUrl'],
  ['campaign', 'campaign', 'leads.field.campaign'],
  ['budget', 'budget', 'leads.field.budget'],
  ['authority', 'authority', 'leads.field.authority'],
  ['need', 'need', 'leads.field.need'],
  ['timeline', 'timeline', 'leads.field.timeline'],
  ['competitor', 'competitor', 'leads.field.competitor'],
] as const satisfies ReadonlyArray<readonly [keyof LeadRecord, string, MessageKey]>;

/** FR-02.5: field-by-field survivorship; the lead whose page this is survives. */
export function MergeDialog({ survivor, losingId, onClose }: { survivor: LeadRecord; losingId: string; onClose: () => void }) {
  const t = useT();
  const other = useQuery(leadQuery(losingId));
  const merge = useMergeLeads();

  const differing = useMemo(
    () => (other.data ? MERGE_FIELDS.filter(([key]) => (survivor[key] ?? '') !== (other.data![key] ?? '')) : []),
    [other.data, survivor],
  );

  // Default: keep this lead's value, unless it is empty and the other has one.
  const [choices, setChoices] = useState<Record<string, 'survivor' | 'losing'>>({});
  const choiceFor = (key: keyof LeadRecord, column: string): 'survivor' | 'losing' =>
    choices[column] ?? ((survivor[key] ?? '') === '' && (other.data?.[key] ?? '') !== '' ? 'losing' : 'survivor');

  const submit = () => {
    const fieldChoices = Object.fromEntries(differing.map(([key, column]) => [column, choiceFor(key, column)]));
    merge.mutate({ survivorId: survivor.id, losingId, fieldChoices }, { onSuccess: onClose });
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent
        size="lg"
        title={t('leads.merge.title')}
        description={t('leads.merge.description')}
        footer={
          <>
            <Button onClick={onClose}>{t('common.cancel')}</Button>
            <Button variant="primary" loading={merge.isPending} disabled={!other.data} onClick={submit}>
              {t('leads.merge.submit')}
            </Button>
          </>
        }
      >
        {other.isPending ? (
          <div className="flex flex-col gap-2">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-9" />
            ))}
          </div>
        ) : differing.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('leads.merge.same')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-fg-muted">
                  <th scope="col" className="py-1.5 pr-3 font-medium">{t('leads.merge.field')}</th>
                  <th scope="col" className="py-1.5 pr-3 font-medium">{t('leads.merge.thisLead')}</th>
                  <th scope="col" className="py-1.5 font-medium">{t('leads.merge.otherLead')}</th>
                </tr>
              </thead>
              <tbody>
                {differing.map(([key, column, label]) => {
                  const choice = choiceFor(key, column);
                  const option = (side: 'survivor' | 'losing', value: unknown) => (
                    <button
                      type="button"
                      aria-pressed={choice === side}
                      onClick={() => setChoices((current) => ({ ...current, [column]: side }))}
                      className={cn(
                        'w-full rounded-md border px-2.5 py-1.5 text-left transition-colors duration-fast',
                        choice === side ? 'border-action bg-selected text-fg' : 'border-line text-fg-secondary hover:bg-hover',
                      )}
                    >
                      {value === null || value === undefined || value === '' ? <span className="text-fg-muted">{t('common.none')}</span> : String(value)}
                    </button>
                  );
                  return (
                    <tr key={column} className="border-t border-line">
                      <th scope="row" className="py-2 pr-3 text-left font-normal text-fg-muted">{t(label)}</th>
                      <td className="py-2 pr-3">{option('survivor', survivor[key])}</td>
                      <td className="py-2">{option('losing', other.data?.[key])}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
