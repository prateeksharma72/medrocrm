import { Button, Drawer, ErrorState, Skeleton } from '@medro/design-system';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Mail, Phone } from 'lucide-react';
import { describeError } from '../../../shared/api/client';
import { useT } from '../../../shared/i18n/useT';
import { leadName, leadQuery } from '../api';
import { ScoreBar, SlaPill, SourceCell } from './cells';
import { OwnerControl } from './OwnerControl';
import { StatusControl } from './StatusControl';

/**
 * The quick view: a lead in a right-side drawer, so triage never loses the
 * list's place. Non-modal — the table stays usable behind it and J/K keeps
 * moving; Esc closes.
 */
export function LeadQuickView({ leadId, onClose }: { leadId: string | null; onClose: () => void }) {
  const t = useT();
  const query = useQuery({ ...leadQuery(leadId ?? ''), enabled: Boolean(leadId) });
  const lead = query.data;

  return (
    <Drawer
      open={Boolean(leadId)}
      onOpenChange={(open) => (open ? undefined : onClose())}
      modal={false}
      title={lead ? leadName(lead) : t('common.loading')}
      {...(lead?.company && (lead.firstName || lead.lastName) ? { description: lead.company } : {})}
      actions={
        leadId ? (
          <Button asChild size="sm" trailingIcon={ArrowUpRight}>
            <Link to="/leads/$leadId" params={{ leadId }}>
              {t('leads.quick.open')}
            </Link>
          </Button>
        ) : null
      }
    >
      {query.isPending ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-24" />
        </div>
      ) : query.isError ? (
        <ErrorState title={describeError(query.error).title} onRetry={() => void query.refetch()} />
      ) : lead ? (
        <div className="flex flex-col gap-6">
          <div className="flex flex-wrap items-center gap-3">
            <StatusControl lead={lead} onConvert={() => undefined} />
            <ScoreBar score={lead.score} />
            <SlaPill lead={lead} />
          </div>

          <dl className="grid grid-cols-[minmax(0,7rem)_minmax(0,1fr)] items-center gap-x-4 gap-y-3.5 rounded-xl border border-line p-4 text-sm">
            <dt className="text-fg-muted">{t('leads.col.owner')}</dt>
            <dd>
              <OwnerControl leadId={lead.id} ownerId={lead.ownerId} />
            </dd>
            <dt className="text-fg-muted">{t('leads.field.source')}</dt>
            <dd>
              <SourceCell sourceId={lead.subSourceId ?? lead.sourceId} />
            </dd>
            <dt className="text-fg-muted">{t('leads.field.created')}</dt>
            <dd className="tabular text-fg">{t.date(lead.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</dd>
          </dl>

          <section aria-labelledby="quick-contact">
            <h3 id="quick-contact" className="mb-3 text-xs font-medium uppercase tracking-wide text-fg-muted">
              {t('leads.quick.contact')}
            </h3>
            {lead.emails.length === 0 && lead.phones.length === 0 ? (
              <p className="text-sm text-fg-muted">{t('leads.quick.noChannels')}</p>
            ) : (
              <ul className="flex flex-col gap-1.5 text-sm">
                {lead.emails.map((email) => (
                  <li key={email} className="flex items-center gap-2">
                    <Mail className="size-4 text-fg-muted" aria-hidden />
                    <a href={`mailto:${email}`} className="truncate text-fg-link hover:underline">
                      {email}
                    </a>
                  </li>
                ))}
                {lead.phones.map((phone) => (
                  <li key={phone} className="flex items-center gap-2">
                    <Phone className="size-4 text-fg-muted" aria-hidden />
                    <a href={`tel:${phone}`} className="tabular text-fg-link hover:underline">
                      {phone}
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {lead.need || lead.painPoints ? (
            <section aria-labelledby="quick-need">
              <h3 id="quick-need" className="mb-1 text-xs font-medium uppercase tracking-wide text-fg-muted">
                {t('leads.field.need')}
              </h3>
              <p className="whitespace-pre-line text-sm text-fg-secondary">{lead.need ?? lead.painPoints}</p>
            </section>
          ) : null}
        </div>
      ) : null}
    </Drawer>
  );
}
