import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  CardHeader,
  Dialog,
  DialogContent,
  Menu,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@medro/design-system';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi } from '@tanstack/react-router';
import { ArrowRightLeft, Info, Mail, MoreHorizontal, Phone, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useCan, useCanOnRecord } from '../../../shared/auth/me';
import { fieldDefinitionsQuery } from '../../../shared/fields/definitions';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { LEAD_TABS, leadName, leadQuery, scoreHistoryQuery, territoriesQuery, type LeadRecord, type LeadTab } from '../api';
import { ScoreBar, SlaPill, SourceCell } from '../components/cells';
import { ApplyPlaybookButton } from '../../activities/components/ApplyPlaybookButton';
import { ConvertDialog } from '../components/ConvertDialog';
import { DuplicatesCard } from '../components/DuplicatesCard';
import { InlineText } from '../components/InlineText';
import { OwnerControl } from '../components/OwnerControl';
import { QualificationPanel } from '../components/QualificationPanel';
import { FilesTab, HistoryTab, NotesTab, TasksTab, TimelineTab } from '../components/RecordTabs';
import { StatusControl } from '../components/StatusControl';
import { useDeleteLead, useUpdateLead } from '../mutations';

const route = getRouteApi('/app/leads/$leadId');

const TAB_LABEL: Record<LeadTab, MessageKey> = {
  overview: 'leads.record.tabs.overview',
  timeline: 'leads.record.tabs.timeline',
  tasks: 'leads.record.tabs.tasks',
  notes: 'leads.record.tabs.notes',
  files: 'leads.record.tabs.files',
  history: 'leads.record.tabs.history',
};

type EditableField = 'firstName' | 'lastName' | 'company' | 'website' | 'linkedinUrl' | 'campaign';

/** FR-02 lead record: header with inline status/owner/score, tabs, and the qualification rail. */
export function LeadRecordPage() {
  const t = useT();
  const can = useCan();
  const canOnRecord = useCanOnRecord();
  const { leadId } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: lead } = useSuspenseQuery(leadQuery(leadId));
  const update = useUpdateLead();
  const remove = useDeleteLead();
  const [converting, setConverting] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const tab = search.tab ?? 'overview';
  const canWrite = canOnRecord('lead.write', lead);
  const editable = canWrite && lead.status !== 'converted';
  const save = (field: EditableField) => (next: string | null) => update.mutateAsync({ id: lead.id, patch: { [field]: next } });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-3 panel mx-4 mt-4 px-5 py-4">
        <Breadcrumb items={[{ label: t('leads.title'), onClick: () => void navigate({ to: '/leads', search: {} }) }, { label: leadName(lead) }]} />

        {lead.redirectedFrom ? (
          <p role="status" className="flex items-center gap-2 rounded-md bg-info-bg px-3 py-2 text-sm text-info-fg">
            <Info className="size-4" aria-hidden />
            {t('leads.record.redirected')}
          </p>
        ) : null}

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-fg">
              <InlineText value={lead.firstName} label={t('leads.field.firstName')} placeholder={t('leads.field.firstName')} disabled={!editable} onSave={save('firstName')} />
              <InlineText value={lead.lastName} label={t('leads.field.lastName')} placeholder={t('leads.field.lastName')} disabled={!editable} onSave={save('lastName')} />
            </h1>
            <div className="mt-0.5 text-base text-fg-secondary">
              <InlineText value={lead.company} label={t('leads.field.company')} placeholder={t('leads.field.company')} disabled={!editable} onSave={save('company')} />
            </div>
          </div>

          <div className="flex items-center gap-2">
            <ApplyPlaybookButton relatedType="lead" relatedId={lead.id} />
            {editable ? (
              <Button
                variant={lead.status === 'qualified' ? 'primary' : 'secondary'}
                leadingIcon={ArrowRightLeft}
                disabled={lead.status !== 'qualified'}
                title={lead.status !== 'qualified' ? t('leads.convert.needsQualified') : undefined}
                onClick={() => setConverting(true)}
              >
                {t('leads.record.convert')}
              </Button>
            ) : null}
            {can('lead.delete') ? (
              <Menu
                items={[{ key: 'delete', label: t('leads.record.delete'), icon: Trash2, danger: true, onSelect: () => setDeleting(true) }]}
                trigger={
                  <Button variant="ghost" aria-label={t('leads.record.more')}>
                    <MoreHorizontal className="size-4" aria-hidden />
                  </Button>
                }
              />
            ) : null}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <StatusControl lead={lead} onConvert={() => setConverting(true)} />
          <OwnerControl leadId={lead.id} ownerId={lead.ownerId} />
          <ScorePopover lead={lead} />
          <SlaPill lead={lead} />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Tabs value={tab} onValueChange={(value) => void navigate({ search: { tab: value as LeadTab }, replace: true })} className="min-w-0">
          <TabsList aria-label={leadName(lead)}>
            {LEAD_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(TAB_LABEL[key])}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="pt-4">
            <OverviewTab lead={lead} editable={editable} save={save} />
          </TabsContent>
          <TabsContent value="timeline" className="pt-4">
            <TimelineTab relatedType="lead" relatedId={lead.id} />
          </TabsContent>
          <TabsContent value="tasks" className="pt-4">
            <TasksTab relatedType="lead" relatedId={lead.id} />
          </TabsContent>
          <TabsContent value="notes" className="pt-4">
            <NotesTab relatedType="lead" relatedId={lead.id} />
          </TabsContent>
          <TabsContent value="files" className="pt-4">
            <FilesTab relatedType="lead" relatedId={lead.id} />
          </TabsContent>
          <TabsContent value="history" className="pt-4">
            <HistoryTab objectType="lead" objectId={lead.id} />
          </TabsContent>
        </Tabs>

        <aside className="flex flex-col gap-4" aria-label={t('leads.qual.title')}>
          <QualificationPanel lead={lead} editable={editable} />
          <SlaCard lead={lead} />
          <DuplicatesCard lead={lead} />
        </aside>
      </div>

      <ConvertDialog lead={lead} open={converting} onOpenChange={setConverting} />

      <Dialog open={deleting} onOpenChange={setDeleting}>
        {deleting ? (
          <DialogContent
            size="sm"
            title={t('leads.record.delete')}
            description={t('leads.record.deleteBody')}
            footer={
              <>
                <Button onClick={() => setDeleting(false)}>{t('common.cancel')}</Button>
                <Button
                  variant="danger"
                  loading={remove.isPending}
                  onClick={() => remove.mutate(lead.id, { onSuccess: () => void navigate({ to: '/leads', search: {} }) })}
                >
                  {t('common.delete')}
                </Button>
              </>
            }
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function OverviewTab({ lead, editable, save }: { lead: LeadRecord; editable: boolean; save: (field: EditableField) => (next: string | null) => Promise<unknown> }) {
  const t = useT();
  const territories = useQuery(territoriesQuery);
  const definitions = useQuery(fieldDefinitionsQuery('lead'));
  const customEntries = (definitions.data ?? []).filter((definition) => lead.customFields?.[definition.key] !== undefined);
  const territory = territories.data?.find((entry) => entry.id === lead.territoryId);
  const businessLine: Record<LeadRecord['businessLine'], MessageKey> = { services: 'leads.bl.services', medroworks: 'leads.bl.medroworks', both: 'leads.bl.both' };

  const row = (label: MessageKey, value: React.ReactNode) => (
    <>
      <dt className="py-1.5 text-sm text-fg-muted">{t(label)}</dt>
      <dd className="min-w-0 py-1.5 text-sm text-fg">{value}</dd>
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader title={t('leads.record.details')} />
        <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 px-4 pb-4">
          {row(
            'leads.field.emails',
            lead.emails.length ? (
              <ul className="flex flex-col gap-1">
                {lead.emails.map((email) => (
                  <li key={email} className="flex items-center gap-1.5">
                    <Mail className="size-3.5 text-fg-muted" aria-hidden />
                    <a href={`mailto:${email}`} className="truncate text-fg-link hover:underline">
                      {email}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              t('common.none')
            ),
          )}
          {row(
            'leads.field.phones',
            lead.phones.length ? (
              <ul className="flex flex-col gap-1">
                {lead.phones.map((phone) => (
                  <li key={phone} className="flex items-center gap-1.5">
                    <Phone className="size-3.5 text-fg-muted" aria-hidden />
                    <a href={`tel:${phone}`} className="tabular text-fg-link hover:underline">
                      {phone}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              t('common.none')
            ),
          )}
          {row('leads.field.website', <InlineText value={lead.website} label={t('leads.field.website')} placeholder={t('common.none')} disabled={!editable} onSave={save('website')} />)}
          {row('leads.field.linkedinUrl', <InlineText value={lead.linkedinUrl} label={t('leads.field.linkedinUrl')} placeholder={t('common.none')} disabled={!editable} onSave={save('linkedinUrl')} />)}
          {row('leads.field.campaign', <InlineText value={lead.campaign} label={t('leads.field.campaign')} placeholder={t('common.none')} disabled={!editable} onSave={save('campaign')} />)}
          {row('leads.field.source', <SourceCell sourceId={lead.subSourceId ?? lead.sourceId} />)}
          {row('leads.field.businessLine', t(businessLine[lead.businessLine]))}
          {row('leads.field.territory', territory ? `${territory.name} (${territory.code})` : t('common.none'))}
          {row(
            'leads.field.tags',
            lead.tags.length ? (
              <span className="flex flex-wrap gap-1">
                {lead.tags.map((tag) => (
                  <Badge key={tag.id} tone="brand">
                    {tag.name}
                  </Badge>
                ))}
              </span>
            ) : (
              t('common.none')
            ),
          )}
          {row('leads.field.created', <span className="tabular">{t.date(lead.createdAt, { dateStyle: 'medium', timeStyle: 'short' })}</span>)}
          {row('leads.field.updated', <span className="tabular">{t.relative(lead.updatedAt)}</span>)}
        </dl>
      </Card>

      {customEntries.length > 0 ? (
        <Card>
          <CardHeader title={t('leads.record.customFields')} />
          <dl className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)] gap-x-4 px-4 pb-4">
            {customEntries.map((definition) => (
              <div key={definition.id} className="contents">
                <dt className="py-1.5 text-sm text-fg-muted">{definition.label}</dt>
                <dd className="py-1.5 text-sm text-fg">
                  {Array.isArray(lead.customFields[definition.key])
                    ? (lead.customFields[definition.key] as unknown[]).join(', ')
                    : String(lead.customFields[definition.key] ?? t('common.none'))}
                </dd>
              </div>
            ))}
          </dl>
        </Card>
      ) : null}
    </div>
  );
}

/** Score with its FR-02.9 explanation one click away. */
function ScorePopover({ lead }: { lead: LeadRecord }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const history = useQuery({ ...scoreHistoryQuery(lead.id), enabled: open });
  const latest = history.data?.[0];

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" aria-label={t('leads.score.open')} className="rounded-md px-1 py-0.5 transition-colors duration-fast hover:bg-hover">
          <ScoreBar score={lead.score} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-80">
        <h3 className="text-sm font-semibold text-fg">{t('leads.score.title')}</h3>
        {history.isPending ? (
          <div className="mt-3 flex flex-col gap-2">
            <Skeleton className="h-4" />
            <Skeleton className="h-4" />
          </div>
        ) : !latest ? (
          <p className="mt-2 text-sm text-fg-muted">{t('leads.score.none')}</p>
        ) : (
          <>
            <dl className="mt-3 grid grid-cols-2 gap-2">
              <div className="rounded-md bg-subtle p-2">
                <dt className="text-xs text-fg-muted">{t('leads.score.icp')}</dt>
                <dd className="tabular text-lg font-semibold text-fg">{latest.scoreIcp}</dd>
              </div>
              <div className="rounded-md bg-subtle p-2">
                <dt className="text-xs text-fg-muted">{t('leads.score.engagement')}</dt>
                <dd className="tabular text-lg font-semibold text-fg">{latest.scoreEngagement}</dd>
              </div>
            </dl>
            <h4 className="mt-3 text-xs font-medium text-fg-muted">{t('leads.score.history')}</h4>
            <ol className="mt-1 flex max-h-48 flex-col overflow-y-auto">
              {history.data!.slice(0, 10).map((entry, index) => (
                <li key={`${entry.createdAt}-${index}`} className="flex items-center justify-between gap-2 border-b border-line py-1.5 text-sm last:border-b-0">
                  <span className="min-w-0 truncate text-fg-secondary">{entry.reason}</span>
                  <span className="tabular shrink-0 text-fg">{entry.score}</span>
                </li>
              ))}
            </ol>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

function SlaCard({ lead }: { lead: LeadRecord }) {
  const t = useT();
  return (
    <Card>
      <CardHeader title={t('leads.sla.title')} actions={<SlaPill lead={lead} />} />
      <div className="flex flex-col gap-1 px-4 pb-4 text-sm text-fg-secondary">
        {!lead.slaDueAt && !lead.slaFirstTouchAt ? <p className="text-fg-muted">{t('leads.sla.none')}</p> : null}
        {lead.slaDueAt ? <p className="tabular">{t('leads.sla.dueAt', { when: t.date(lead.slaDueAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</p> : null}
        {lead.slaFirstTouchAt ? <p className="tabular">{t('leads.sla.touchedAt', { when: t.relative(lead.slaFirstTouchAt) })}</p> : null}
        {lead.slaBreachedAt ? <p className="tabular text-danger-fg">{t('leads.sla.breachedAt', { when: t.relative(lead.slaBreachedAt) })}</p> : null}
      </div>
    </Card>
  );
}
