/**
 * Domain event type names — TAD Appendix B.
 *
 * The single source of truth for what may appear in `outbox.event_type`. A
 * producer names its event from here and a module subscribes by these values,
 * so a typo becomes a compile error rather than an event nobody consumes.
 *
 * Payload shapes are declared by the owning module (in its `events/` folder)
 * as the features are built; only the names are centralised, because the
 * routing table in shared-kernel has to know them all.
 */
export const DomainEventType = {
  // lead (FR-02)
  LeadCreated: 'lead.LeadCreated',
  LeadUpdated: 'lead.LeadUpdated',
  LeadAssigned: 'lead.LeadAssigned',
  /** Every rep in the pool was at their open-lead cap; the lead is unowned. */
  LeadUnassignedAtCap: 'lead.LeadUnassignedAtCap',
  LeadScored: 'lead.LeadScored',
  LeadStatusChanged: 'lead.LeadStatusChanged',
  LeadConverted: 'lead.LeadConverted',
  SlaBreached: 'lead.SlaBreached',

  // account (FR-03)
  AccountCreated: 'account.AccountCreated',
  ContactCreated: 'account.ContactCreated',
  ConsentChanged: 'account.ConsentChanged',
  SubscriptionRenewalDue: 'account.SubscriptionRenewalDue',

  // pipeline (FR-04)
  OpportunityCreated: 'pipeline.OpportunityCreated',
  StageChanged: 'pipeline.StageChanged',
  OpportunityClosed: 'pipeline.OpportunityClosed',
  ForecastSnapshotTaken: 'pipeline.ForecastSnapshotTaken',

  // activity (FR-05)
  ActivityLogged: 'activity.ActivityLogged',
  TaskCreated: 'activity.TaskCreated',
  TaskCompleted: 'activity.TaskCompleted',

  // comms (FR-06)
  EmailReceived: 'comms.EmailReceived',
  EmailSent: 'comms.EmailSent',
  EmailOpened: 'comms.EmailOpened',
  WhatsAppReceived: 'comms.WhatsAppReceived',
  SequenceExited: 'comms.SequenceExited',
  BounceRecorded: 'comms.BounceRecorded',
  EngagementRecorded: 'comms.EngagementRecorded',

  // quote (FR-07)
  QuoteSent: 'quote.QuoteSent',
  QuoteApproved: 'quote.QuoteApproved',
  // Not in TAD Appendix B, which names only the approval. FR-07.4 requires the
  // requester to be notified of a rejection too, and inferring "rejected" from
  // the absence of an approval would make that notification impossible.
  QuoteRejected: 'quote.QuoteRejected',
  QuoteSubmittedForApproval: 'quote.QuoteSubmittedForApproval',
  SignatureCompleted: 'quote.SignatureCompleted',

  // automation (FR-08)
  WorkflowExecuted: 'automation.WorkflowExecuted',
  ActionFailed: 'automation.ActionFailed',

  // reporting (FR-09)
  ReportDelivered: 'reporting.ReportDelivered',

  // integration (FR-10)
  ProductEventReceived: 'integration.ProductEventReceived',
  WebhookReceived: 'integration.WebhookReceived',
  ConnectionUnhealthy: 'integration.ConnectionUnhealthy',

  // ai (FR-11)
  SummaryGenerated: 'ai.SummaryGenerated',
  RiskScored: 'ai.RiskScored',

  // identity (FR-01), admin (FR-12/16)
  UserInvited: 'identity.UserInvited',
  UserDeactivated: 'identity.UserDeactivated',
  SchemaChanged: 'admin.SchemaChanged',
  ImportCompleted: 'admin.ImportCompleted',
} as const;

export type DomainEventTypeName =
  (typeof DomainEventType)[keyof typeof DomainEventType];
