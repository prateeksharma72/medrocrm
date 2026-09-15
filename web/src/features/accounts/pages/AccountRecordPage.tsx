import { Badge, Breadcrumb, Card, CardHeader, EmptyState, Select, Tabs, TabsContent, TabsList, TabsTrigger } from '@medro/design-system';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Building2, Network, Users } from 'lucide-react';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { money } from '../../deals/api';
import { territoriesQuery } from '../../leads/api';
import { OwnerCell } from '../../leads/components/cells';
import { InlineText } from '../../leads/components/InlineText';
import { FilesTab, TasksTab, TimelineTab } from '../../leads/components/RecordTabs';
import { ACCOUNT_TYPES, account360Query, type Account360, type AccountContact, type AccountType } from '../api';
import { SubscriptionPanel } from '../components/SubscriptionPanel';
import { useUpdateAccount } from '../mutations';
import { HealthCell } from './AccountsListPage';

const route = getRouteApi('/app/accounts/$accountId');

export const ACCOUNT_TABS = ['overview', 'contacts', 'deals', 'timeline', 'tasks', 'subscription', 'files'] as const;
export type AccountTab = (typeof ACCOUNT_TABS)[number];

const TAB_LABEL: Record<AccountTab, MessageKey> = {
  overview: 'accounts.tabs.overview',
  contacts: 'accounts.tabs.contacts',
  deals: 'accounts.tabs.deals',
  timeline: 'accounts.tabs.timeline',
  tasks: 'accounts.tabs.tasks',
  subscription: 'accounts.tabs.subscription',
  files: 'accounts.tabs.files',
};

interface DealPanelItem {
  readonly id?: string;
  readonly name?: string;
  readonly amountBase?: string;
  readonly status?: string;
  readonly stageName?: string;
  readonly expectedClose?: string | null;
}

/** FR-03.3: the account 360 — everything about a customer on one page. */
export function AccountRecordPage() {
  const t = useT();
  const can = useCan();
  const { accountId } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: view } = useSuspenseQuery(account360Query(accountId));
  const territories = useQuery(territoriesQuery);
  const update = useUpdateAccount();

  const account = view.account;
  const tab = search.tab ?? 'overview';
  const editable = can('account.write');
  const territory = territories.data?.find((entry) => entry.id === account.territoryId);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-6 py-4">
        <Breadcrumb items={[{ label: t('accounts.title'), onClick: () => void navigate({ to: '/accounts', search: {} }) }, { label: account.name }]} />

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-fg">
              <InlineText
                value={account.name}
                label={t('accounts.col.name')}
                disabled={!editable}
                onSave={(next) => update.mutateAsync({ id: accountId, patch: { name: next ?? account.name } })}
              />
            </h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              <Badge tone={account.type === 'customer' ? 'success' : 'neutral'}>{t(`accounts.type.${account.type}`)}</Badge>
              {account.industry ? <span>{account.industry}</span> : null}
              {view.domains.length > 0 ? <span className="font-mono text-xs">{view.domains[0]}</span> : null}
            </p>
          </div>
          <div className="flex items-center gap-4 text-sm">
            <span className="flex items-center gap-2">
              <span className="text-fg-muted">{t('accounts.col.health')}</span>
              <HealthCell score={account.healthScore} />
            </span>
            <span className="flex items-center gap-2">
              <span className="text-fg-muted">{t('accounts.col.owner')}</span>
              <OwnerCell ownerId={account.ownerId} />
            </span>
          </div>
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Tabs value={tab} onValueChange={(value) => void navigate({ search: { tab: value as AccountTab }, replace: true })} className="min-w-0">
          <TabsList aria-label={account.name}>
            {ACCOUNT_TABS.map((key) => (
              <TabsTrigger key={key} value={key} {...(key === 'contacts' ? { count: view.contacts.length } : {})}>
                {t(TAB_LABEL[key])}
              </TabsTrigger>
            ))}
          </TabsList>

          <TabsContent value="overview" className="pt-4">
            <Card>
              <CardHeader title={t('accounts.details')} />
              <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 px-4 pb-4 text-sm">
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.type')}</dt>
                <dd className="py-1.5">
                  {editable ? (
                    <span className="w-40">
                      <Select
                        value={account.type}
                        onValueChange={(value) => update.mutate({ id: accountId, patch: { type: value as AccountType } })}
                        options={ACCOUNT_TYPES.map((value) => ({ value, label: t(`accounts.type.${value}`) }))}
                        aria-label={t('accounts.col.type')}
                      />
                    </span>
                  ) : (
                    t(`accounts.type.${account.type}`)
                  )}
                </dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.industry')}</dt>
                <dd className="py-1.5">
                  <InlineText
                    value={account.industry}
                    label={t('accounts.col.industry')}
                    placeholder={t('common.none')}
                    disabled={!editable}
                    onSave={(next) => update.mutateAsync({ id: accountId, patch: { industry: next } })}
                  />
                </dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.website')}</dt>
                <dd className="py-1.5">
                  <InlineText
                    value={account.website ?? null}
                    label={t('accounts.col.website')}
                    placeholder={t('common.none')}
                    disabled={!editable}
                    onSave={(next) => update.mutateAsync({ id: accountId, patch: { website: next } })}
                  />
                </dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.employees')}</dt>
                <dd className="tabular py-1.5 text-fg">{account.employeeCount ?? t('common.none')}</dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.country')}</dt>
                <dd className="py-1.5 text-fg">{account.hqCountry ?? t('common.none')}</dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.col.territory')}</dt>
                <dd className="py-1.5 text-fg">{territory ? `${territory.name} (${territory.code})` : t('common.none')}</dd>
                <dt className="py-1.5 text-fg-muted">{t('accounts.domains')}</dt>
                <dd className="py-1.5 font-mono text-xs text-fg">{view.domains.join(', ') || t('common.none')}</dd>
              </dl>
            </Card>
          </TabsContent>

          <TabsContent value="contacts" className="pt-4">
            <ContactsTab contacts={view.contacts} />
          </TabsContent>

          <TabsContent value="deals" className="pt-4">
            <DealsTab view={view} />
          </TabsContent>

          <TabsContent value="timeline" className="pt-4">
            <TimelineTab relatedType="account" relatedId={accountId} />
          </TabsContent>

          <TabsContent value="tasks" className="pt-4">
            <TasksTab relatedType="account" relatedId={accountId} />
          </TabsContent>

          <TabsContent value="subscription" className="pt-4">
            <SubscriptionPanel accountId={accountId} subscription={view.subscription} />
          </TabsContent>

          <TabsContent value="files" className="pt-4">
            <FilesTab relatedType="account" relatedId={accountId} />
          </TabsContent>
        </Tabs>

        <aside className="flex flex-col gap-4" aria-label={t('accounts.details')}>
          <HierarchyCard view={view} />
        </aside>
      </div>
    </div>
  );
}

function ContactsTab({ contacts }: { contacts: readonly AccountContact[] }) {
  const t = useT();
  if (contacts.length === 0) return <EmptyState icon={Users} title={t('accounts.contacts.empty')} />;

  return (
    <ul className="flex flex-col" aria-label={t('accounts.tabs.contacts')}>
      {contacts.map((contact) => (
        <li key={contact.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
          <Link to="/contacts/$contactId" params={{ contactId: contact.id }} className="min-w-0 flex-1 truncate text-sm font-medium text-fg-link hover:underline">
            {contact.name}
          </Link>
          <span className="w-40 truncate text-sm text-fg-secondary">{contact.title ?? ''}</span>
          {contact.buyingRole ? <Badge tone="neutral">{contact.buyingRole.replace(/_/g, ' ')}</Badge> : null}
          <span className="w-56 truncate text-right text-sm text-fg-muted">{contact.emails[0] ?? ''}</span>
        </li>
      ))}
    </ul>
  );
}

function DealsTab({ view }: { view: Account360 }) {
  const t = useT();
  const items = (view.panels['opportunities']?.items ?? []) as DealPanelItem[];
  if (items.length === 0) return <EmptyState icon={Building2} title={t('accounts.deals.empty')} />;

  return (
    <ul className="flex flex-col" aria-label={t('accounts.tabs.deals')}>
      {items.map((deal, index) => (
        <li key={deal.id ?? index} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
          {deal.id ? (
            <Link to="/deals/$dealId" params={{ dealId: deal.id }} className="min-w-0 flex-1 truncate text-sm font-medium text-fg-link hover:underline">
              {deal.name ?? deal.id}
            </Link>
          ) : (
            <span className="min-w-0 flex-1 truncate text-sm text-fg">{deal.name}</span>
          )}
          {deal.stageName ? <span className="w-40 truncate text-sm text-fg-secondary">{deal.stageName}</span> : null}
          <span className="tabular w-32 text-right text-sm text-fg">{deal.amountBase ? money(deal.amountBase) : ''}</span>
          {deal.status ? <Badge tone={deal.status === 'won' ? 'success' : deal.status === 'lost' ? 'danger' : 'info'}>{deal.status}</Badge> : null}
        </li>
      ))}
    </ul>
  );
}

/** FR-03.1: child accounts and the pipeline value rolled up from them. */
function HierarchyCard({ view }: { view: Account360 }) {
  const t = useT();
  const { children, rolledUpOpenValue } = view.hierarchy;

  return (
    <Card>
      <CardHeader title={t('accounts.hierarchy.title')} description={t('accounts.hierarchy.rollUp', { amount: money(rolledUpOpenValue) })} />
      <div className="px-4 pb-4">
        {children.length === 0 ? (
          <p className="text-sm text-fg-muted">{t('accounts.hierarchy.none')}</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={t('accounts.hierarchy.title')}>
            {children.map((child) => (
              <li key={child.id} className="flex items-center gap-2">
                <Network className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
                <Link to="/accounts/$accountId" params={{ accountId: child.id }} className="min-w-0 flex-1 truncate text-sm text-fg-link hover:underline">
                  {child.name}
                </Link>
                <span className="tabular shrink-0 text-xs text-fg-muted">{money(child.openValue)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
