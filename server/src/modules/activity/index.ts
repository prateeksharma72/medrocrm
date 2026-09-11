/**
 * Public surface of the `activity` module — FR-05.
 *
 * Owns: Activity, ActivityLink, Task, TaskReminder, Playbook, PlaybookStep,
 *       PlaybookApplication, Note, NoteMention, Attachment, AttachmentLink.
 * Publishes: ActivityLogged, TaskCreated, TaskCompleted, EngagementRecorded.
 * Consumes:  most of the catalogue — every event that belongs on a timeline.
 *
 * This module is where two ports declared on Day 3 finally get implementations,
 * and neither of the modules that declared them changes at all:
 *
 *   `TimelineAccountPanel` fills the Account 360's timeline tab
 *   (`ACCOUNT_PANELS`, declared by `account`).
 *
 *   `ActivityTaskCreator` creates FR-04.9's onboarding tasks (`TASK_CREATOR`,
 *   declared by `pipeline`), which until now recorded what it wanted and
 *   created nothing.
 *
 * `TaskService` and `PlaybookService` expose `*InTransaction` methods because
 * the automation engine applies a playbook or creates a task as part of its own
 * transaction: a rule that fired must produce the whole task set or none of it.
 *
 * `PartitionGuard` is called at boot. `activity` and `audit_event` are
 * partitioned by month, and a missing current partition makes every insert fail
 * — so the app refuses to start rather than accepting traffic it cannot record.
 */
export { ActivityModule } from './internal/activity.module.js';
export { ActivityService } from './internal/service/activity.service.js';
export { TaskService } from './internal/service/task.service.js';
export { PlaybookService } from './internal/service/playbook.service.js';
export { NoteService } from './internal/service/note.service.js';
export { AttachmentService } from './internal/service/attachment.service.js';
export {
  ActivityTaskCreator,
  PartitionGuard,
  TimelineAccountPanel,
} from './internal/service/ports.js';
export { ActivityEventHandlers } from './internal/jobs/activity.handlers.js';
export { ActivityJobs } from './internal/jobs/activity.jobs.js';
export { S3StorageAdapter } from './internal/adapter/s3-storage.adapter.js';
export type { S3StorageOptions } from './internal/adapter/s3-storage.adapter.js';

export type {
  LogActivityInput,
  TimelineEntry,
} from './internal/service/activity.service.js';
export type { CreateTaskInput, TaskRow } from './internal/service/task.service.js';
export type { PlaybookRow } from './internal/service/playbook.service.js';
export type { NoteRow } from './internal/service/note.service.js';

export {
  STORAGE_PROVIDER,
  type PresignedUpload,
  type StorageProvider,
} from './dto/storage.contract.js';
export {
  ALLOWED_CONTENT_TYPES,
  MAX_ATTACHMENT_BYTES,
  type ActivityType,
  type RelatedType,
} from './dto/activity.dto.js';
export {
  parseRecurrence,
  nextOccurrence,
  hasMoreOccurrences,
  InvalidRecurrenceError,
  type Recurrence,
} from './internal/domain/recurrence.js';
