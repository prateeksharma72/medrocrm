/**
 * Public surface of the `account` module — FR-03.
 *
 * Owns: Account, AccountDomain, AccountShare, Contact, ContactEmail,
 *       ContactPhone, ContactConsent, Subscription, Engagement,
 *       OpportunityContactRole.
 * Publishes: AccountCreated, ContactCreated, ConsentChanged,
 *            SubscriptionRenewalDue.
 * Consumes:  LeadConverted, ActivityLogged.
 *
 * Three exports carry cross-module weight:
 *
 *   `AccountService` and `ContactService` expose `*InTransaction` creates so
 *   FR-02.13 conversion can write an account and a contact inside its own
 *   transaction. Conversion is atomic across three modules or it is nothing.
 *
 *   `ContactService.assertContactable` is FR-03.7's outreach gate. Anything
 *   that sends — sequences, WhatsApp, a one-off email — calls it first, and it
 *   throws with the reason rather than returning a bare false.
 *
 *   `ContactService.contactRolesFor` is how `pipeline` builds the FR-04.9
 *   handoff summary without touching `opportunity_contact_role` itself.
 *
 * The 360 view's other tabs arrive through `AccountPanelProvider`, which
 * inverts the dependency: `account` declares the port, other modules implement
 * it, and the composition root binds them.
 */
export { AccountModule } from './internal/account.module.js';
export { AccountService } from './internal/service/account.service.js';
export { ContactService } from './internal/service/contact.service.js';
export { SubscriptionService } from './internal/service/subscription.service.js';
export { AccountViewService } from './internal/service/account-view.service.js';
export { AccountEventHandlers } from './internal/jobs/account.handlers.js';
export { AccountJobs } from './internal/jobs/account.jobs.js';

export type {
  CreateAccountInput,
  CreateContactInput,
  DomainConflict,
} from './internal/service/account.service.js';
export type { ContactRow } from './internal/service/contact.service.js';
export type {
  CreateSubscriptionInput,
  SubscriptionRow,
} from './internal/service/subscription.service.js';
export type { Account360 } from './internal/service/account-view.service.js';

export {
  ACCOUNT_PANELS,
  type AccountPanel,
  type AccountPanelProvider,
} from './dto/account-panels.contract.js';
export { PRICING, computeMrr } from './internal/domain/pricing.js';
export {
  PLAN_PRICING,
  type PlanPrice,
  type PlanPricing,
} from './dto/plan-pricing.contract.js';
