import { Inject, Injectable, Optional } from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../../../identity/index.js';
import {
  ACCOUNT_PANELS,
  type AccountPanel,
  type AccountPanelProvider,
} from '../../dto/account-panels.contract.js';
import { AccountService } from './account.service.js';
import { ContactService } from './contact.service.js';
import { SubscriptionService } from './subscription.service.js';

/**
 * The Account 360 view (FR-03.3).
 *
 * "Account page shows contacts, opportunities (open and closed across
 * pipelines), activity timeline, emails, quotes, subscription details,
 * documents. Each tab loads within 2 s."
 *
 * Two design points behind the 2 s:
 *
 * **Tabs load independently.** `panels()` fetches everything and is what the
 * page uses on first paint; `panel(key)` serves one tab on demand. A single
 * endpoint that always assembled every tab would make the slowest one the cost
 * of all of them, and the timeline (Day 4) will be the slowest.
 *
 * **Everything runs in parallel.** The panels have no ordering relationship, so
 * awaiting them in sequence would add their latencies for no reason.
 *
 * A provider that throws does not take the page down: that tab comes back empty
 * with the error recorded against it. A 360 view is a reading surface, and
 * losing the whole account because the quotes service is unhappy is worse than
 * losing a tab.
 */
export interface Account360 {
  readonly account: Record<string, unknown>;
  readonly domains: readonly string[];
  readonly contacts: readonly unknown[];
  readonly subscription: unknown;
  readonly engagements: readonly unknown[];
  readonly hierarchy: {
    readonly children: readonly unknown[];
    readonly rolledUpOpenValue: number;
  };
  readonly panels: Readonly<Record<string, AccountPanel>>;
}

@Injectable()
export class AccountViewService {
  private readonly providers: readonly AccountPanelProvider[];

  constructor(
    private readonly accounts: AccountService,
    private readonly contacts: ContactService,
    private readonly subscriptions: SubscriptionService,
    private readonly access: AccessService,
    @Optional()
    @Inject(ACCOUNT_PANELS)
    providers?: readonly AccountPanelProvider[],
  ) {
    this.providers = providers ?? [];
  }

  async view(
    principal: SecurityPrincipal,
    accountId: string,
  ): Promise<Account360> {
    // One ACL check, at the top. Every panel below is a slice of this account,
    // so a caller who may not see the account may not see any of it — and
    // re-checking per panel would be six identical queries.
    const account = await this.accounts.get(principal, accountId);

    const [domains, contacts, subscription, engagements, panels] =
      await Promise.all([
        this.accounts.domainsOf(accountId),
        this.contacts.forAccount(accountId),
        this.subscriptions.forAccount(accountId),
        this.subscriptions.engagementsFor(accountId),
        this.panels(accountId),
      ]);

    const openValues = await this.openValues(accountId);
    const hierarchy = await this.accounts.children(principal, accountId, openValues);

    // The field mask is applied to the account record itself (TAD 2.5 check 3).
    // Panel items carry other objects' fields and are masked by the modules
    // that own them.
    const mask = await this.access.fieldMaskFor(principal, 'account');

    return {
      account: mask.apply(account as Record<string, unknown>),
      domains,
      contacts,
      subscription,
      engagements,
      hierarchy,
      panels,
    };
  }

  /** One tab, for a lazy-loaded panel. */
  async panel(
    principal: SecurityPrincipal,
    accountId: string,
    key: string,
  ): Promise<AccountPanel> {
    await this.accounts.get(principal, accountId);

    const provider = this.providers.find((candidate) => candidate.key === key);
    if (!provider) return { key, items: [] };
    return this.safely(provider, accountId);
  }

  private async panels(
    accountId: string,
  ): Promise<Record<string, AccountPanel>> {
    const results = await Promise.all(
      this.providers.map((provider) => this.safely(provider, accountId)),
    );

    const byKey: Record<string, AccountPanel> = {};
    for (const panel of results) byKey[panel.key] = panel;
    return byKey;
  }

  private async safely(
    provider: AccountPanelProvider,
    accountId: string,
  ): Promise<AccountPanel> {
    try {
      return await provider.panelFor(accountId);
    } catch (error) {
      return {
        key: provider.key,
        items: [],
        summary: {
          unavailable: true,
          reason: error instanceof Error ? error.message : 'unknown',
        },
      };
    }
  }

  /**
   * Open pipeline value for the account and its children, for the roll-up.
   *
   * Asked of the providers that can answer it, in one call for the whole set —
   * a per-account query would be N+1 across a hierarchy.
   */
  private async openValues(
    accountId: string,
  ): Promise<Record<string, number>> {
    const childIds = await this.childIds(accountId);
    const ids = [accountId, ...childIds];

    const totals: Record<string, number> = {};
    for (const provider of this.providers) {
      if (!provider.openValueFor) continue;
      try {
        const values = await provider.openValueFor(ids);
        for (const [id, value] of Object.entries(values)) {
          totals[id] = (totals[id] ?? 0) + value;
        }
      } catch {
        // A roll-up that cannot be computed reads as zero rather than breaking
        // the page; the panel itself will already be showing `unavailable`.
      }
    }
    return totals;
  }

  private async childIds(accountId: string): Promise<string[]> {
    // The un-ACL'd read, deliberately: the caller's right to see this account
    // was checked once at the top of `view`, and a roll-up that silently
    // excluded a child the reader cannot open would report a smaller number
    // rather than a restricted one — which is a wrong figure, not a safe one.
    return this.accounts.childIdsOf(accountId);
  }
}
