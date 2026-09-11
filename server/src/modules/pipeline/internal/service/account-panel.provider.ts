import { Injectable } from '@nestjs/common';
import type {
  AccountPanel,
  AccountPanelProvider,
} from '../../../account/index.js';
import { OpportunityService } from './opportunity.service.js';

/**
 * The opportunities tab of the Account 360 (FR-03.3), and the open-deal
 * roll-up behind the account hierarchy (FR-03.1).
 *
 * `pipeline` implements a port that `account` declares, rather than `account`
 * reading `opportunity`. The dependency then points the way the data does — an
 * opportunity has an `account_id`, an account has no column pointing back — and
 * the two modules do not import each other.
 *
 * Registered in the composition root, not here: a module that registered itself
 * into another module's registry would be the same coupling wearing a different
 * hat.
 */
@Injectable()
export class OpportunityAccountPanel implements AccountPanelProvider {
  readonly key = 'opportunities';

  constructor(private readonly opportunities: OpportunityService) {}

  async panelFor(accountId: string): Promise<AccountPanel> {
    const deals = await this.opportunities.forAccount(accountId);

    const open = deals.filter((deal) => deal.status === 'open');
    const won = deals.filter((deal) => deal.status === 'won');

    return {
      key: this.key,
      items: deals,
      summary: {
        open: open.length,
        won: won.length,
        lost: deals.length - open.length - won.length,
        openValueBase: open
          .reduce((total, deal) => total + Number(deal.amountBase), 0)
          .toFixed(2),
        wonValueBase: won
          .reduce((total, deal) => total + Number(deal.amountBase), 0)
          .toFixed(2),
      },
    };
  }

  async openValueFor(
    accountIds: readonly string[],
  ): Promise<Readonly<Record<string, number>>> {
    return this.opportunities.openValueByAccount(accountIds);
  }
}
