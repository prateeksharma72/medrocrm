import { Badge, Breadcrumb, Card, CardHeader, Select, Tabs, TabsContent, TabsList, TabsTrigger } from '@medro/design-system';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Mail, Phone } from 'lucide-react';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { picklistQuery } from '../../leads/api';
import { OwnerCell } from '../../leads/components/cells';
import { InlineText } from '../../leads/components/InlineText';
import { FilesTab, TasksTab, TimelineTab } from '../../leads/components/RecordTabs';
import { accountQuery } from '../../deals/api';
import { contactName, contactQuery } from '../api';
import { ConsentControls } from '../components/ConsentControls';
import { useUpdateContact } from '../mutations';

const route = getRouteApi('/app/contacts/$contactId');

export const CONTACT_TABS = ['overview', 'timeline', 'tasks', 'files'] as const;
export type ContactTab = (typeof CONTACT_TABS)[number];

const TAB_LABEL: Record<ContactTab, MessageKey> = {
  overview: 'contacts.tabs.overview',
  timeline: 'contacts.tabs.timeline',
  tasks: 'contacts.tabs.tasks',
  files: 'contacts.tabs.files',
};

/** FR-03.2 and FR-03.7: the contact, their channels, and the consent behind each one. */
export function ContactRecordPage() {
  const t = useT();
  const can = useCan();
  const { contactId } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: contact } = useSuspenseQuery(contactQuery(contactId));
  const account = useQuery({ ...accountQuery(contact.accountId), enabled: Boolean(contact.accountId) });
  const roles = useQuery(picklistQuery('buying_role'));
  const update = useUpdateContact();

  const tab = search.tab ?? 'overview';
  const editable = can('contact.write');

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-6 py-4">
        <Breadcrumb
          items={[
            { label: t('contacts.title'), onClick: () => void navigate({ to: '/contacts', search: {} }) },
            { label: contactName(contact) },
          ]}
        />

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold text-fg">
              <InlineText
                value={contact.firstName}
                label={t('contacts.field.firstName')}
                disabled={!editable}
                onSave={(next) => update.mutateAsync({ id: contactId, patch: { firstName: next ?? contact.firstName } })}
              />
              <InlineText
                value={contact.lastName}
                label={t('contacts.field.lastName')}
                placeholder={t('contacts.field.lastName')}
                disabled={!editable}
                onSave={(next) => update.mutateAsync({ id: contactId, patch: { lastName: next } })}
              />
            </h1>
            <div className="mt-0.5 text-base text-fg-secondary">
              <InlineText
                value={contact.title}
                label={t('contacts.col.title')}
                placeholder={t('contacts.col.title')}
                disabled={!editable}
                onSave={(next) => update.mutateAsync({ id: contactId, patch: { title: next } })}
              />
            </div>
            {account.data ? (
              <Link to="/accounts/$accountId" params={{ accountId: contact.accountId }} className="mt-1 inline-block text-sm text-fg-link hover:underline">
                {account.data.name}
              </Link>
            ) : null}
          </div>

          <div className="flex items-center gap-4 text-sm">
            <span className="flex items-center gap-2">
              <span className="text-fg-muted">{t('contacts.col.buyingRole')}</span>
              {editable ? (
                <span className="w-44">
                  <Select
                    value={contact.buyingRole ?? undefined}
                    onValueChange={(value) => update.mutate({ id: contactId, patch: { buyingRole: value } })}
                    placeholder={t('common.none')}
                    aria-label={t('contacts.col.buyingRole')}
                    options={(roles.data ?? []).map((role) => ({ value: role.value, label: role.label }))}
                  />
                </span>
              ) : contact.buyingRole ? (
                <Badge tone="neutral">{contact.buyingRole.replace(/_/g, ' ')}</Badge>
              ) : (
                <span className="text-fg-muted">{t('common.none')}</span>
              )}
            </span>
            <span className="flex items-center gap-2">
              <span className="text-fg-muted">{t('accounts.col.owner')}</span>
              <OwnerCell ownerId={contact.ownerId} />
            </span>
          </div>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Tabs value={tab} onValueChange={(value) => void navigate({ search: { tab: value as ContactTab }, replace: true })} className="min-w-0">
          <TabsList aria-label={contactName(contact)}>
            {CONTACT_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(TAB_LABEL[key])}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="overview" className="pt-4">
            <Card>
              <CardHeader title={t('contacts.channels')} />
              <div className="px-4 pb-4">
                {contact.emails.length === 0 && contact.phones.length === 0 ? (
                  <p className="text-sm text-fg-muted">{t('leads.quick.noChannels')}</p>
                ) : (
                  <ul className="flex flex-col gap-2 text-sm">
                    {contact.emails.map((entry) => (
                      <li key={entry.email} className="flex items-center gap-2">
                        <Mail className="size-4 text-fg-muted" aria-hidden />
                        <a href={`mailto:${entry.email}`} className="truncate text-fg-link hover:underline">
                          {entry.email}
                        </a>
                        {entry.isPrimary ? <Badge tone="neutral">{t('contacts.primary')}</Badge> : null}
                      </li>
                    ))}
                    {contact.phones.map((entry) => (
                      <li key={entry.e164} className="flex items-center gap-2">
                        <Phone className="size-4 text-fg-muted" aria-hidden />
                        <a href={`tel:${entry.e164}`} className="tabular text-fg-link hover:underline">
                          {entry.e164}
                        </a>
                        {entry.isPrimary ? <Badge tone="neutral">{t('contacts.primary')}</Badge> : null}
                      </li>
                    ))}
                  </ul>
                )}

                <dl className="mt-4 grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 border-t border-line pt-3 text-sm">
                  <dt className="py-1.5 text-fg-muted">{t('contacts.field.linkedin')}</dt>
                  <dd className="py-1.5">
                    <InlineText
                      value={contact.linkedinUrl ?? null}
                      label={t('contacts.field.linkedin')}
                      placeholder={t('common.none')}
                      disabled={!editable}
                      onSave={(next) => update.mutateAsync({ id: contactId, patch: { linkedinUrl: next } })}
                    />
                  </dd>
                  <dt className="py-1.5 text-fg-muted">{t('contacts.field.preferredChannel')}</dt>
                  <dd className="py-1.5 capitalize text-fg">{contact.preferredChannel ?? t('common.none')}</dd>
                  <dt className="py-1.5 text-fg-muted">{t('leads.field.created')}</dt>
                  <dd className="tabular py-1.5 text-fg">{t.date(contact.createdAt, { dateStyle: 'medium' })}</dd>
                </dl>
              </div>
            </Card>
          </TabsContent>

          <TabsContent value="timeline" className="pt-4">
            <TimelineTab relatedType="contact" relatedId={contactId} />
          </TabsContent>
          <TabsContent value="tasks" className="pt-4">
            <TasksTab relatedType="contact" relatedId={contactId} />
          </TabsContent>
          <TabsContent value="files" className="pt-4">
            <FilesTab relatedType="contact" relatedId={contactId} />
          </TabsContent>
        </Tabs>

        <aside className="flex flex-col gap-4" aria-label={t('contacts.consent.title')}>
          <ConsentControls contact={contact} />
        </aside>
      </div>
    </div>
  );
}
