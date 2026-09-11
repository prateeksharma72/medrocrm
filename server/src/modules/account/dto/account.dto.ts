import { z } from 'zod';

/**
 * Account, contact and subscription request contracts (FR-03, TAD 2.9).
 *
 * Shape only. Rules that span fields or need a database lookup — "a contact
 * needs an account", "an unsubscribed contact cannot be enrolled" — live in the
 * services, where the error can name the field and say why.
 */
export const ACCOUNT_TYPES = [
  'prospect',
  'customer',
  'partner',
  'vendor',
  'competitor',
] as const;

export const CONSENT_CHANNELS = ['email', 'whatsapp', 'call', 'sms'] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

export const CONSENT_BASES = [
  'consent',
  'legitimate_interest',
  'contract',
  'legal_obligation',
] as const;

const country = z.string().length(2).regex(/^[A-Z]{2}$/);

export const createAccountRequestSchema = z.object({
  name: z.string().min(1).max(200),
  legalName: z.string().max(200).nullish(),
  website: z.string().max(500).nullish(),
  domains: z.array(z.string().max(253)).max(20).optional(),
  industry: z.string().max(120).nullish(),
  employeeCount: z.number().int().positive().max(10_000_000).nullish(),
  hqCountry: country.nullish(),
  operatingCountries: z.array(country).max(50).optional(),
  taxId: z.string().max(60).nullish(),
  type: z.enum(ACCOUNT_TYPES).optional(),
  parentAccountId: z.string().uuid().nullish(),
  territoryId: z.string().uuid().nullish(),
  ownerId: z.string().uuid().nullish(),
  ownerTeamId: z.string().uuid().nullish(),
  healthScore: z.number().int().min(0).max(100).nullish(),
  customFields: z.record(z.unknown()).optional(),
  /**
   * FR-03.1: a domain collision is reported as a merge suggestion, not an
   * error. This is the caller saying "I have seen the suggestion, proceed" —
   * and the service still refuses to steal a domain from another account.
   */
  ignoreDomainConflict: z.boolean().optional(),
});
export type CreateAccountRequest = z.infer<typeof createAccountRequestSchema>;

export const updateAccountRequestSchema = createAccountRequestSchema
  .partial()
  .omit({ ignoreDomainConflict: true })
  .extend({ ignoreDomainConflict: z.boolean().optional() });
export type UpdateAccountRequest = z.infer<typeof updateAccountRequestSchema>;

export const shareAccountRequestSchema = z
  .object({
    userId: z.string().uuid().nullish(),
    teamId: z.string().uuid().nullish(),
    access: z.enum(['read', 'edit']).default('read'),
  })
  .refine((value) => Boolean(value.userId) !== Boolean(value.teamId), {
    message: 'Share with exactly one of userId or teamId.',
    path: ['userId'],
  });
export type ShareAccountRequest = z.infer<typeof shareAccountRequestSchema>;

export const createContactRequestSchema = z.object({
  /** FR-03.2: required — but `account` may be created inline instead. */
  accountId: z.string().uuid().nullish(),
  /** Inline account creation, so a contact never has to be abandoned mid-form. */
  account: z
    .object({
      name: z.string().min(1).max(200),
      domain: z.string().max(253).nullish(),
      industry: z.string().max(120).nullish(),
      territoryId: z.string().uuid().nullish(),
    })
    .nullish(),

  firstName: z.string().min(1).max(120),
  lastName: z.string().max(120).nullish(),
  title: z.string().max(200).nullish(),
  buyingRole: z.string().max(60).nullish(),
  emails: z.array(z.string().max(320)).max(10).optional(),
  phones: z.array(z.string().max(40)).max(10).optional(),
  linkedinUrl: z.string().max(500).nullish(),
  timezone: z.string().max(60).nullish(),
  preferredChannel: z.enum(['email', 'phone', 'whatsapp', 'linkedin']).nullish(),
  ownerId: z.string().uuid().nullish(),
  ownerTeamId: z.string().uuid().nullish(),
  customFields: z.record(z.unknown()).optional(),
});
export type CreateContactRequest = z.infer<typeof createContactRequestSchema>;

export const updateContactRequestSchema = createContactRequestSchema
  .partial()
  .omit({ account: true, accountId: true });
export type UpdateContactRequest = z.infer<typeof updateContactRequestSchema>;

export const recordConsentRequestSchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  granted: z.boolean(),
  basis: z.enum(CONSENT_BASES),
  source: z.string().min(1).max(60),
  note: z.string().max(1000).nullish(),
  occurredAt: z.string().datetime().nullish(),
});
export type RecordConsentRequest = z.infer<typeof recordConsentRequestSchema>;

export const createSubscriptionRequestSchema = z.object({
  accountId: z.string().uuid(),
  plan: z.string().min(1).max(60),
  employeeCount: z.number().int().positive().max(1_000_000),
  foundingPartner: z.boolean().optional(),
  tenantRef: z.string().max(120).nullish(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Defaults to one year after `startDate` when omitted. */
  renewalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  ownerId: z.string().uuid().nullish(),
  status: z.enum(['trial', 'active', 'past_due', 'churned']).optional(),
});
export type CreateSubscriptionRequest = z.infer<
  typeof createSubscriptionRequestSchema
>;

export const updateSubscriptionRequestSchema = z.object({
  plan: z.string().min(1).max(60).optional(),
  employeeCount: z.number().int().positive().max(1_000_000).optional(),
  foundingPartner: z.boolean().optional(),
  renewalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  status: z.enum(['trial', 'active', 'past_due', 'churned']).optional(),
  ownerId: z.string().uuid().nullish(),
});
export type UpdateSubscriptionRequest = z.infer<
  typeof updateSubscriptionRequestSchema
>;

export const createEngagementRequestSchema = z.object({
  accountId: z.string().uuid(),
  name: z.string().min(1).max(200),
  opportunityId: z.string().uuid().nullish(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
  value: z.number().nonnegative().nullish(),
  currency: z.string().length(3).optional(),
  caseStudyConsent: z.boolean().optional(),
  ownerId: z.string().uuid().nullish(),
});
export type CreateEngagementRequest = z.infer<
  typeof createEngagementRequestSchema
>;

export const setContactRolesRequestSchema = z.object({
  opportunityId: z.string().uuid(),
  roles: z
    .array(
      z.object({
        contactId: z.string().uuid(),
        role: z.string().min(1).max(60),
        isPrimary: z.boolean().optional(),
      }),
    )
    .max(50),
});
export type SetContactRolesRequest = z.infer<typeof setContactRolesRequestSchema>;
