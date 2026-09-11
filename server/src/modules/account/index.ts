/**
 * Public surface of the `account` module — FR-03.
 *
 * Owns: Account, AccountDomain, Contact, ContactEmail, ContactPhone.
 * Publishes: AccountCreated, ContactCreated.
 * Consumes:  LeadConverted (once FR-03 proper is built).
 *
 * `AccountService` is exported so lead conversion can create the account and
 * contact it needs. Its create methods take the CALLER's transaction: FR-02.13
 * is one atomic action, so a partial conversion is corrupt rather than merely
 * degraded, and an event-driven create could not give that guarantee.
 *
 * Only the subset conversion needs exists today. The 360 view, hierarchy
 * roll-ups, subscriptions and consent arrive with FR-03 proper.
 */
export { AccountModule } from './internal/account.module.js';
export { AccountService } from './internal/service/account.service.js';
export type {
  CreateAccountInput,
  CreateContactInput,
} from './internal/service/account.service.js';
