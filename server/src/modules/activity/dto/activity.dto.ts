import { z } from 'zod';

/**
 * Activity, task, note and attachment contracts (FR-05, TAD 2.9).
 *
 * Shape only. Rules that need the database — "the callback time must be in the
 * future", "this playbook has already been applied" — live in the services,
 * where the error can name the field and say why.
 */
export const RELATED_TYPES = ['lead', 'contact', 'account', 'opportunity'] as const;
export type RelatedType = (typeof RELATED_TYPES)[number];

export const ACTIVITY_TYPES = [
  'call',
  'meeting',
  'demo',
  'note',
  'email',
  'whatsapp',
  'task',
  'system',
] as const;
export type ActivityType = (typeof ACTIVITY_TYPES)[number];

export const TASK_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

const relatedRef = z.object({
  relatedType: z.enum(RELATED_TYPES),
  relatedId: z.string().uuid(),
});

export const logCallRequestSchema = relatedRef.extend({
  /** From the `call_outcome` picklist, validated against it in the service. */
  outcome: z.string().min(1).max(60),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  direction: z.enum(['inbound', 'outbound']).optional(),
  notes: z.string().max(10_000).optional(),
  occurredAt: z.string().datetime().optional(),
  /**
   * FR-05.2: "Callback requested pre-creates a follow-up task at the chosen
   * time." Required when the outcome is a callback — the service enforces that,
   * because which outcome means "callback" is picklist data, not a type.
   */
  callbackAt: z.string().datetime().optional(),
  /** Secondary records this call also belongs to (the account, the deal). */
  alsoLinkTo: z.array(relatedRef).max(5).optional(),
});
export type LogCallRequest = z.infer<typeof logCallRequestSchema>;

export const logMeetingRequestSchema = relatedRef.extend({
  type: z.enum(['meeting', 'demo']),
  subject: z.string().min(1).max(200),
  notes: z.string().max(10_000).optional(),
  durationSeconds: z.number().int().min(0).max(86_400).optional(),
  occurredAt: z.string().datetime().optional(),
  alsoLinkTo: z.array(relatedRef).max(5).optional(),
});
export type LogMeetingRequest = z.infer<typeof logMeetingRequestSchema>;

export const createNoteRequestSchema = relatedRef.extend({
  /** Rich text. Sanitised server-side before it is stored — never trusted. */
  bodyHtml: z.string().min(1).max(100_000),
  pinned: z.boolean().optional(),
  /** User ids to notify. Parsed from the body on the client, verified here. */
  mentions: z.array(z.string().uuid()).max(25).optional(),
  attachmentIds: z.array(z.string().uuid()).max(10).optional(),
});
export type CreateNoteRequest = z.infer<typeof createNoteRequestSchema>;

export const createTaskRequestSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(10_000).optional(),
  type: z.string().max(60).optional(),
  priority: z.enum(TASK_PRIORITIES).optional(),
  assigneeId: z.string().uuid().optional(),
  relatedType: z.enum(RELATED_TYPES).optional(),
  relatedId: z.string().uuid().optional(),
  dueAt: z.string().datetime().optional(),
  /** `FREQ=WEEKLY;INTERVAL=2;COUNT=5` — parsed and validated in the service. */
  recurrence: z.string().max(200).optional(),
  /** Minutes before `dueAt`. The service turns each into a durable reminder. */
  remindMinutesBefore: z.array(z.number().int().min(0).max(20_160)).max(5).optional(),
});
export type CreateTaskRequest = z.infer<typeof createTaskRequestSchema>;

export const updateTaskRequestSchema = createTaskRequestSchema
  .partial()
  .extend({ status: z.enum(['open', 'in_progress', 'cancelled']).optional() });
export type UpdateTaskRequest = z.infer<typeof updateTaskRequestSchema>;

export const completeTaskRequestSchema = z.object({
  /**
   * FR-05.4: "complete with an activity in one call." Optional, because not
   * every task completion is a logged interaction — but when it is, the two
   * must commit together or the timeline and the task disagree.
   */
  activity: z
    .object({
      type: z.enum(['call', 'meeting', 'demo', 'note', 'email']),
      subject: z.string().max(200).optional(),
      notes: z.string().max(10_000).optional(),
      outcome: z.string().max(60).optional(),
      durationSeconds: z.number().int().min(0).max(86_400).optional(),
    })
    .optional(),
});
export type CompleteTaskRequest = z.infer<typeof completeTaskRequestSchema>;

export const applyPlaybookRequestSchema = relatedRef.extend({
  playbookKey: z.string().min(1).max(60),
  assigneeId: z.string().uuid().optional(),
});
export type ApplyPlaybookRequest = z.infer<typeof applyPlaybookRequestSchema>;

export const registerAttachmentRequestSchema = z.object({
  filename: z.string().min(1).max(255),
  contentType: z.string().min(1).max(200),
  sizeBytes: z.number().int().positive().max(26_214_400),
  relatedType: z.enum(RELATED_TYPES).optional(),
  relatedId: z.string().uuid().optional(),
});
export type RegisterAttachmentRequest = z.infer<
  typeof registerAttachmentRequestSchema
>;

/**
 * What an attachment may be.
 *
 * An allow-list, not a deny-list: the interesting attack is a content type
 * nobody thought to ban, and a CRM does not need to accept one. `svg` is
 * excluded on purpose — it is a script container that browsers render.
 */
export const ALLOWED_CONTENT_TYPES = [
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/plain',
  'text/csv',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/zip',
] as const;

/** 25 MB (FR-05.3), as bytes, matching `chk_attachment_size`. */
export const MAX_ATTACHMENT_BYTES = 26_214_400;
