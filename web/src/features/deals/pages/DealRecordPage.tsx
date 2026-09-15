import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  CardHeader,
  Combobox,
  CurrencyInput,
  DatePicker,
  EmptyState,
  Input,
  Select,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  cn,
} from '@medro/design-system';
import { queryOptions, useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link } from '@tanstack/react-router';
import { Check, FileText, Trash2, Users, X } from 'lucide-react';
import { useState } from 'react';
import { api } from '../../../shared/api/client';
import { useCan } from '../../../shared/auth/me';
import type { MessageKey } from '../../../shared/i18n/messages';
import { useT } from '../../../shared/i18n/useT';
import { directoryQuery } from '../../leads/api';
import { OwnerCell } from '../../leads/components/cells';
import { InlineText } from '../../leads/components/InlineText';
import { HistoryTab, TasksTab, TimelineTab } from '../../leads/components/RecordTabs';
import {
  FORECAST_CATEGORIES,
  accountQuery,
  contactRolesQuery,
  dealQuery,
  lineItemsQuery,
  money,
  pipelinesWithStagesQuery,
  productsQuery,
  stageHistoryQuery,
  type DealRow,
  type ForecastCategory,
  type MissingItem,
  type Stage,
} from '../api';
import { ApplyPlaybookButton } from '../../activities/components/ApplyPlaybookButton';
import { NewQuoteButton } from '../../quotes/components/NewQuoteButton';
import { DealStatusPill, FORECAST_LABEL, StageStepper } from '../components/cells';
import { ExitCriteriaDialog } from '../components/ExitCriteriaDialog';
import { useAddLineItem, useMoveStage, useRemoveLineItem, useUpdateDeal } from '../mutations';

const route = getRouteApi('/app/deals/$dealId');

export const DEAL_TABS = ['overview', 'lineItems', 'timeline', 'quotes', 'tasks', 'history'] as const;
export type DealTab = (typeof DEAL_TABS)[number];

const TAB_LABEL: Record<DealTab, MessageKey> = {
  overview: 'deals.record.tabs.overview',
  lineItems: 'deals.record.tabs.lineItems',
  timeline: 'deals.record.tabs.timeline',
  quotes: 'deals.record.tabs.quotes',
  tasks: 'deals.record.tabs.tasks',
  history: 'deals.record.tabs.history',
};

interface QuoteSummary {
  readonly id: string;
  readonly number: string;
  readonly version: number;
  readonly status: string;
  readonly currency: string;
  readonly totalAmount: number;
  readonly validUntil: string | null;
  readonly sentAt: string | null;
}

const dealQuotesQuery = (opportunityId: string) =>
  queryOptions({
    queryKey: ['quotes', 'for-opportunity', opportunityId],
    queryFn: async () => (await api.get('/api/v1/quotes', { query: { opportunityId } })) as QuoteSummary[],
  });

/** FR-04: the deal record — stage, money, the people on it, and everything it has produced. */
export function DealRecordPage() {
  const t = useT();
  const can = useCan();
  const { dealId } = route.useParams();
  const search = route.useSearch();
  const navigate = route.useNavigate();
  const { data: deal } = useSuspenseQuery(dealQuery(dealId));
  const pipelines = useQuery(pipelinesWithStagesQuery);
  const update = useUpdateDeal();
  const move = useMoveStage();
  const [blocked, setBlocked] = useState<{ stage: Stage; missing: MissingItem[] } | null>(null);

  const tab = search.tab ?? 'overview';
  const pipeline = pipelines.data?.find((entry) => entry.id === deal.pipelineId);
  const stages = pipeline?.stages ?? [];
  const stage = stages.find((entry) => entry.id === deal.stageId);
  const editable = can('deal.write') && deal.status === 'open';

  const onPickStage = (target: Stage) => {
    move.mutate(
      { id: deal.id, stageKey: target.key, stageId: target.id },
      {
        onSuccess: (result) => {
          if (!result.moved) setBlocked({ stage: target, missing: result.missing ?? [] });
        },
      },
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-3 border-b border-line bg-surface px-6 py-4">
        <Breadcrumb items={[{ label: t('deals.title'), onClick: () => void navigate({ to: '/deals', search: {} }) }, { label: deal.name }]} />

        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="text-2xl font-semibold text-fg">
              <InlineText
                value={deal.name}
                label={t('deals.col.name')}
                disabled={!editable}
                onSave={(next) => update.mutateAsync({ id: deal.id, patch: { name: next ?? deal.name } })}
              />
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <DealStatusPill status={deal.status} />
              <InlineMoney deal={deal} disabled={!editable || deal.amountLocked} />
              {deal.amountLocked ? <Badge tone="neutral">{t('deals.lineItems.fromLines')}</Badge> : null}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <StageStepper stages={stages} currentStageId={deal.stageId} onPick={onPickStage} disabled={!editable} />
          <ApplyPlaybookButton relatedType="opportunity" relatedId={deal.id} />
        </div>

        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
          <span className="tabular text-fg-muted">{t('deals.card.probability', { probability: deal.probability })}</span>
          <label className="flex items-center gap-2">
            <span className="text-fg-muted">{t('deals.field.forecastCategory')}</span>
            <span className="w-36">
              <Select
                value={deal.forecastCategory}
                disabled={!editable}
                onValueChange={(value) => update.mutate({ id: deal.id, patch: { forecastCategory: value as ForecastCategory } })}
                options={FORECAST_CATEGORIES.map((category) => ({ value: category, label: t(FORECAST_LABEL[category]) }))}
                aria-label={t('deals.field.forecastCategory')}
              />
            </span>
          </label>
          <label className="flex items-center gap-2">
            <span className="text-fg-muted">{t('deals.field.expectedClose')}</span>
            <span className="w-40">
              <DatePicker
                value={deal.expectedClose}
                disabled={!editable}
                onChange={(value) => update.mutate({ id: deal.id, patch: { expectedClose: value } })}
              />
            </span>
          </label>
          <DealOwnerControl deal={deal} editable={can('deal.reassign')} />
        </div>
      </header>

      <div className="grid min-h-0 flex-1 grid-cols-1 gap-6 overflow-auto p-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Tabs value={tab} onValueChange={(value) => void navigate({ search: { tab: value as DealTab }, replace: true })} className="min-w-0">
          <TabsList aria-label={deal.name}>
            {DEAL_TABS.map((key) => (
              <TabsTrigger key={key} value={key}>
                {t(TAB_LABEL[key])}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="overview" className="pt-4">
            <OverviewTab deal={deal} stage={stage} editable={editable} />
          </TabsContent>
          <TabsContent value="lineItems" className="pt-4">
            <LineItemsTab deal={deal} editable={editable} />
          </TabsContent>
          <TabsContent value="timeline" className="pt-4">
            <TimelineTab relatedType="opportunity" relatedId={deal.id} />
          </TabsContent>
          <TabsContent value="quotes" className="pt-4">
            <QuotesTab dealId={deal.id} />
          </TabsContent>
          <TabsContent value="tasks" className="pt-4">
            <TasksTab relatedType="opportunity" relatedId={deal.id} />
          </TabsContent>
          <TabsContent value="history" className="pt-4">
            <HistoryTab objectType="opportunity" objectId={deal.id} />
          </TabsContent>
        </Tabs>

        <aside className="flex flex-col gap-4" aria-label={t('deals.record.details')}>
          <AccountCard accountId={deal.accountId} />
          <ContactRolesCard dealId={deal.id} />
          <NextStepCard deal={deal} editable={editable} />
          {deal.status === 'won' && deal.handoffSummary ? <HandoffCard summary={deal.handoffSummary} /> : null}
          <StageHistoryCard dealId={deal.id} />
        </aside>
      </div>

      {blocked && stage ? (
        <ExitCriteriaDialog deal={deal} stage={blocked.stage} missing={blocked.missing} open onOpenChange={(open) => (open ? undefined : setBlocked(null))} />
      ) : null}
    </div>
  );
}

/** Click-to-edit money, so an amount can be corrected without leaving the header. */
function InlineMoney({ deal, disabled }: { deal: DealRow; disabled?: boolean }) {
  const t = useT();
  const update = useUpdateDeal();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<number | null>(Number(deal.amount));

  if (!editing) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          setValue(Number(deal.amount));
          setEditing(true);
        }}
        aria-label={`${t('deals.field.amount')}: ${money(deal.amount, deal.currency)}`}
        className="tabular -mx-1 rounded-sm px-1 text-lg font-semibold text-fg transition-colors duration-fast hover:bg-hover disabled:hover:bg-transparent"
      >
        {money(deal.amount, deal.currency)}
      </button>
    );
  }

  const commit = () => {
    setEditing(false);
    if (value !== null && value !== Number(deal.amount)) update.mutate({ id: deal.id, patch: { amount: value } });
  };

  return (
    <span className="flex items-center gap-1">
      <span className="w-48">
        <CurrencyInput value={value} onChange={setValue} currency={deal.currency} aria-label={t('deals.field.amount')} />
      </span>
      <Button size="sm" variant="primary" onClick={commit} aria-label={t('common.save')}>
        <Check className="size-4" aria-hidden />
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)} aria-label={t('common.cancel')}>
        <X className="size-4" aria-hidden />
      </Button>
    </span>
  );
}

function DealOwnerControl({ deal, editable }: { deal: DealRow; editable: boolean }) {
  const t = useT();
  const people = useQuery(directoryQuery);
  const update = useUpdateDeal();

  if (!editable) {
    return (
      <span className="flex items-center gap-2">
        <span className="text-fg-muted">{t('deals.field.owner')}</span>
        <OwnerCell ownerId={deal.ownerId} />
      </span>
    );
  }

  return (
    <span className="w-56">
      <Combobox
        value={deal.ownerId}
        onChange={(value) => {
          if (value && value !== deal.ownerId) update.mutate({ id: deal.id, patch: { ownerId: value } });
        }}
        options={(people.data ?? []).map((person) => ({ value: person.id, label: person.fullName }))}
        loading={people.isPending}
        aria-label={t('deals.field.owner')}
        searchPlaceholder={t('leads.owner.search')}
      />
    </span>
  );
}

function OverviewTab({ deal, stage, editable }: { deal: DealRow; stage: Stage | undefined; editable: boolean }) {
  const t = useT();
  const update = useUpdateDeal();

  const row = (label: MessageKey, value: React.ReactNode) => (
    <div key={label} className="contents">
      <dt className="py-1.5 text-sm text-fg-muted">{t(label)}</dt>
      <dd className="min-w-0 py-1.5 text-sm text-fg">{value}</dd>
    </div>
  );

  return (
    <Card>
      <CardHeader title={t('deals.record.details')} />
      <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 px-4 pb-4">
        {row('deals.col.stage', stage?.name ?? t('common.none'))}
        {row('deals.field.probability', <span className="tabular">{t('deals.card.probability', { probability: deal.probability })}</span>)}
        {row('deals.field.dealType', deal.dealType ?? t('common.none'))}
        {row(
          'deals.field.competitor',
          <InlineText
            value={deal.competitor ?? null}
            label={t('deals.field.competitor')}
            placeholder={t('common.none')}
            disabled={!editable}
            onSave={(next) => update.mutateAsync({ id: deal.id, patch: { competitor: next } })}
          />,
        )}
        {row('deals.field.stageEntered', <span className="tabular">{t.relative(deal.stageEnteredAt)}</span>)}
        {row('deals.field.created', <span className="tabular">{t.date(deal.createdAt, { dateStyle: 'medium' })}</span>)}
      </dl>
    </Card>
  );
}

/** FR-04.8: what the deal is actually made of, and the total the quote will carry. */
function LineItemsTab({ deal, editable }: { deal: DealRow; editable: boolean }) {
  const t = useT();
  const items = useQuery(lineItemsQuery(deal.id));
  const products = useQuery(productsQuery);
  const add = useAddLineItem();
  const remove = useRemoveLineItem();
  const [productId, setProductId] = useState<string | null>(null);
  const [description, setDescription] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [rate, setRate] = useState<number | null>(null);

  const canAdd = description.trim() !== '' && Number(quantity) > 0 && (rate ?? 0) >= 0;

  const submit = () => {
    add.mutate(
      {
        id: deal.id,
        body: { description: description.trim(), quantity: Number(quantity), unitRate: rate ?? 0, ...(productId ? { productId } : {}) },
      },
      {
        onSuccess: () => {
          setProductId(null);
          setDescription('');
          setQuantity('1');
          setRate(null);
        },
      },
    );
  };

  return (
    <Card>
      <CardHeader title={t('deals.record.tabs.lineItems')} description={deal.amountLocked ? t('deals.lineItems.fromLines') : undefined} />
      <div className="px-4 pb-4">
        {items.isPending ? (
          <Skeleton className="h-24" />
        ) : (items.data?.items.length ?? 0) === 0 ? (
          <p className="py-4 text-sm text-fg-muted">{t('deals.lineItems.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-fg-muted">
                  <th scope="col" className="py-1.5 pr-3 font-medium">{t('deals.lineItems.description')}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('deals.lineItems.quantity')}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('deals.lineItems.rate')}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('deals.lineItems.discount')}</th>
                  <th scope="col" className="py-1.5 pr-3 text-right font-medium">{t('deals.lineItems.lineTotal')}</th>
                  <th scope="col" className="w-8" />
                </tr>
              </thead>
              <tbody>
                {items.data!.items.map((item) => (
                  <tr key={item.id} className="border-t border-line">
                    <td className="py-2 pr-3">{item.description}</td>
                    <td className="tabular py-2 pr-3 text-right">{item.quantity}</td>
                    <td className="tabular py-2 pr-3 text-right">{money(item.unitRate, deal.currency)}</td>
                    <td className="tabular py-2 pr-3 text-right">{item.discountPct}</td>
                    <td className="tabular py-2 pr-3 text-right font-medium">{money(item.lineTotal, deal.currency)}</td>
                    <td className="py-2 text-right">
                      {editable ? (
                        <button
                          type="button"
                          aria-label={t('deals.lineItems.remove')}
                          onClick={() => remove.mutate({ id: deal.id, lineItemId: item.id })}
                          className="rounded-sm p-1 text-fg-muted transition-colors duration-fast hover:bg-hover hover:text-danger-fg"
                        >
                          <Trash2 className="size-4" aria-hidden />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-line-strong">
                  <th scope="row" colSpan={4} className="py-2 text-right text-sm font-medium text-fg-muted">
                    {t('deals.lineItems.total')}
                  </th>
                  <td className="tabular py-2 pr-3 text-right text-base font-semibold text-fg">{money(items.data!.total, deal.currency)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>
        )}

        {editable ? (
          <div className="mt-4 grid grid-cols-1 gap-2 border-t border-line pt-4 md:grid-cols-[minmax(0,1fr)_6rem_10rem_auto]">
            <Combobox
              value={productId}
              onChange={(value, option) => {
                setProductId(value);
                if (option) setDescription(option.label);
                const product = products.data?.find((entry) => entry.id === value);
                if (product) setRate(Number(product.rate));
              }}
              options={(products.data ?? []).map((product) => ({ value: product.id, label: product.name }))}
              placeholder={t('deals.lineItems.product')}
              aria-label={t('deals.lineItems.product')}
              clearable
            />
            <Input
              value={quantity}
              inputMode="decimal"
              onChange={(event) => setQuantity(event.target.value)}
              aria-label={t('deals.lineItems.quantity')}
              className="tabular"
            />
            <CurrencyInput value={rate} onChange={setRate} currency={deal.currency} aria-label={t('deals.lineItems.rate')} />
            <Button variant="primary" disabled={!canAdd} loading={add.isPending} onClick={submit}>
              {t('deals.lineItems.add')}
            </Button>
            <Input
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              aria-label={t('deals.lineItems.description')}
              placeholder={t('deals.lineItems.description')}
              className="md:col-span-4"
            />
          </div>
        ) : null}
      </div>
    </Card>
  );
}

function QuotesTab({ dealId }: { dealId: string }) {
  const t = useT();
  const can = useCan();
  const quotes = useQuery({ ...dealQuotesQuery(dealId), enabled: can('quote.read') });

  if (!can('quote.read')) return <EmptyState icon={FileText} title={t('deals.quotes.empty')} />;
  if (quotes.isPending) return <Skeleton className="h-24" />;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex justify-end">
        <NewQuoteButton opportunityId={dealId} />
      </div>

      {(quotes.data ?? []).length === 0 ? (
        <EmptyState icon={FileText} title={t('deals.quotes.empty')} />
      ) : (
        <ul className="flex flex-col" aria-label={t('deals.record.tabs.quotes')}>
          {quotes.data!.map((quote) => (
            <li key={quote.id} className="flex items-center gap-3 border-b border-line py-2.5 last:border-b-0">
              <Link to="/quotes/$quoteId" params={{ quoteId: quote.id }} className="tabular min-w-0 flex-1 truncate font-mono text-sm text-fg-link hover:underline">
                {quote.number}
              </Link>
              <Badge tone="neutral">{t('deals.quotes.version', { version: quote.version })}</Badge>
              <Badge tone={quote.status === 'approved' || quote.status === 'accepted' ? 'success' : quote.status === 'rejected' ? 'danger' : 'info'}>
                {quote.status.replace(/_/g, ' ')}
              </Badge>
              <span className="tabular w-32 text-right text-sm font-medium text-fg">{money(quote.totalAmount, quote.currency)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function AccountCard({ accountId }: { accountId: string }) {
  const t = useT();
  const account = useQuery(accountQuery(accountId));

  return (
    <Card>
      <CardHeader title={t('deals.record.account')} />
      <div className="px-4 pb-4 text-sm">
        {account.isPending ? (
          <Skeleton className="h-10" />
        ) : account.data ? (
          <>
            {/* Account 360 arrives in feature 5; until then the name is not a link to nowhere. */}
            <p className="truncate font-medium text-fg">{account.data.name}</p>
            <p className="mt-1 text-fg-muted">{[account.data.industry, account.data.hqCountry].filter(Boolean).join(' · ') || t('common.none')}</p>
          </>
        ) : (
          <p className="text-fg-muted">{t('common.none')}</p>
        )}
      </div>
    </Card>
  );
}

function ContactRolesCard({ dealId }: { dealId: string }) {
  const t = useT();
  const roles = useQuery(contactRolesQuery(dealId));

  return (
    <Card>
      <CardHeader title={t('deals.roles.title')} />
      <div className="px-4 pb-4">
        {roles.isPending ? (
          <Skeleton className="h-16" />
        ) : (roles.data ?? []).length === 0 ? (
          <p className="text-sm text-fg-muted">{t('deals.roles.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-2" aria-label={t('deals.roles.title')}>
            {roles.data!.map((role) => (
              <li key={role.contactId} className="flex items-center gap-2">
                <Users className="size-4 shrink-0 text-fg-muted" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-fg">{role.name}</span>
                  <span className="block truncate text-xs text-fg-muted">{role.role.replace(/_/g, ' ')}</span>
                </span>
                {role.isPrimary ? <Badge tone="brand">{t('deals.roles.primary')}</Badge> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

/** FR-04.4: the next step is what stops a deal going quiet, so it sits in the rail. */
function NextStepCard({ deal, editable }: { deal: DealRow; editable: boolean }) {
  const t = useT();
  const update = useUpdateDeal();

  return (
    <Card>
      <CardHeader title={t('deals.record.nextStep')} />
      <div className="flex flex-col gap-2 px-4 pb-4 text-sm">
        <InlineText
          value={deal.nextStep ?? null}
          label={t('deals.field.nextStep')}
          placeholder={t('deals.record.nextStepEmpty')}
          disabled={!editable}
          onSave={(next) => update.mutateAsync({ id: deal.id, patch: { nextStep: next } })}
        />
        <DatePicker
          value={deal.nextStepDate ?? null}
          disabled={!editable}
          onChange={(value) => update.mutate({ id: deal.id, patch: { nextStepDate: value } })}
        />
      </div>
    </Card>
  );
}

function HandoffCard({ summary }: { summary: Record<string, unknown> }) {
  const t = useT();
  const entries = Object.entries(summary).filter(([, value]) => value !== null && value !== undefined && value !== '');

  return (
    <Card>
      <CardHeader title={t('deals.record.handoff')} description={t('deals.record.handoffBody')} />
      <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-3 px-4 pb-4 text-sm">
        {entries.map(([key, value]) => (
          <div key={key} className="contents">
            <dt className="py-1 capitalize text-fg-muted">{key.replace(/([A-Z])/g, ' $1').toLowerCase()}</dt>
            <dd className="min-w-0 py-1 text-fg">{typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function StageHistoryCard({ dealId }: { dealId: string }) {
  const t = useT();
  const history = useQuery(stageHistoryQuery(dealId));

  return (
    <Card>
      <CardHeader title={t('deals.record.stageHistory')} />
      <div className="px-4 pb-4">
        {history.isPending ? (
          <Skeleton className="h-16" />
        ) : (history.data ?? []).length === 0 ? (
          <p className="text-sm text-fg-muted">{t('deals.record.noHistory')}</p>
        ) : (
          <ol className="flex flex-col gap-2 text-sm" aria-label={t('deals.record.stageHistory')}>
            {history.data!.map((entry, index) => (
              <li key={`${entry.at}-${index}`} className={cn('flex items-baseline justify-between gap-2', index === 0 && 'font-medium')}>
                <span className="min-w-0 truncate text-fg">{entry.to}</span>
                <span className="tabular shrink-0 text-xs text-fg-muted">
                  {entry.hours !== null ? t('deals.record.stageHours', { hours: Math.round(entry.hours) }) : t.relative(entry.at)}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}
