import { BookUser, Building, ChartColumnBig, ChartSpline, Inbox, LayoutGrid, ListTodo, ReceiptText, Settings2, SquareKanban, UsersRound, type LucideIcon } from 'lucide-react';
import type { MessageKey } from '../../shared/i18n/messages';

/**
 * Primary navigation (TAD 4.4), filtered by the capability map from /me.
 *
 * An item appears only when its feature is built AND the user holds one of its
 * capabilities. Each feature adds its entry here as it lands, so the nav never
 * links to a page that does not exist.
 */
export interface NavItem {
  readonly key: string;
  readonly label: MessageKey;
  readonly icon: LucideIcon;
  readonly to: string;
  /** Any one of these capabilities shows the item; empty means everyone. */
  readonly anyOf: readonly string[];
  readonly shortcut?: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { key: 'home', label: 'nav.home', icon: LayoutGrid, to: '/', anyOf: [] },
  { key: 'leads', label: 'nav.leads', icon: UsersRound, to: '/leads', anyOf: ['lead.read'] },
  { key: 'deals', label: 'nav.deals', icon: SquareKanban, to: '/deals', anyOf: ['deal.read'] },
  { key: 'accounts', label: 'nav.accounts', icon: Building, to: '/accounts', anyOf: ['account.read'] },
  { key: 'contacts', label: 'nav.contacts', icon: BookUser, to: '/contacts', anyOf: ['contact.read'] },
  { key: 'tasks', label: 'nav.tasks', icon: ListTodo, to: '/tasks', anyOf: ['task.read'] },
  { key: 'activity', label: 'nav.activity', icon: Inbox, to: '/notifications', anyOf: [] },
  { key: 'quotes', label: 'nav.quotes', icon: ReceiptText, to: '/quotes', anyOf: ['quote.read'] },
  { key: 'reports', label: 'nav.reports', icon: ChartColumnBig, to: '/reports', anyOf: ['report.read'] },
  { key: 'forecast', label: 'nav.forecast', icon: ChartSpline, to: '/forecast', anyOf: ['report.read'] },
];

export const NAV_FOOTER: readonly NavItem[] = [
  { key: 'settings', label: 'nav.settings', icon: Settings2, to: '/settings/sessions', anyOf: [] },
];

export function visibleNav(items: readonly NavItem[], capabilities: Readonly<Record<string, unknown>>): NavItem[] {
  return items.filter((item) => item.anyOf.length === 0 || item.anyOf.some((capability) => capability in capabilities));
}
