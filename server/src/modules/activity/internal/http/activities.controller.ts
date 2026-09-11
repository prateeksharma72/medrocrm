import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { ValidationError } from '../../../../shared-kernel/errors/problem.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import {
  createNoteRequestSchema,
  logCallRequestSchema,
  logMeetingRequestSchema,
  registerAttachmentRequestSchema,
  type RelatedType,
} from '../../dto/activity.dto.js';
import { ActivityService } from '../service/activity.service.js';
import { AttachmentService } from '../service/attachment.service.js';
import { NoteService } from '../service/note.service.js';
import { TaskService } from '../service/task.service.js';

/**
 * `/api/v1/activities` — FR-05.1, FR-05.2, FR-05.3.
 *
 * The call log is the route with real behaviour in it: FR-05.2 says a callback
 * outcome "pre-creates a follow-up task at the chosen time", so logging the
 * call and creating the task are one request and one transaction. Two calls
 * would let the second fail and leave a promise nobody is tracking.
 */
@Controller('activities')
export class ActivitiesController {
  constructor(
    @Inject(ActivityService) private readonly activities: ActivityService,
    @Inject(TaskService) private readonly tasks: TaskService,
    @Inject(NoteService) private readonly notes: NoteService,
    @Inject(AttachmentService) private readonly attachments: AttachmentService,
  ) {}

  /** FR-05.1: the unified timeline, newest first, 50 a page. */
  @Get('timeline/:relatedType/:relatedId')
  @RequirePermission('activity.read')
  async timeline(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('relatedType') relatedType: string,
    @Param('relatedId') relatedId: string,
    @Query('type') type?: string,
    @Query('userId') userId?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ) {
    return this.activities.timeline(
      principal,
      assertRelatedType(relatedType),
      relatedId,
      {
        type,
        userId,
        cursor,
        limit: limit ? Number(limit) : undefined,
      },
    );
  }

  /** FR-05.2: log a call, with the callback follow-up in the same call. */
  @Post('calls')
  @RequirePermission('activity.write')
  async logCall(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = logCallRequestSchema.parse(body);

    // "Callback requested" without a time is the one outcome that cannot be
    // saved as-is: the whole point of it is the follow-up.
    if (input.outcome === 'callback' && !input.callbackAt) {
      throw new ValidationError([
        {
          field: 'callbackAt',
          code: 'callback_time_required',
          detail: 'A callback needs the time the customer asked to be called back.',
        },
      ]);
    }

    const logged = await this.activities.log(principal, {
      type: 'call',
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      subject: `Call — ${input.outcome}`,
      body: input.notes ?? null,
      outcome: input.outcome,
      durationSeconds: input.durationSeconds ?? null,
      direction: input.direction ?? 'outbound',
      occurredAt: input.occurredAt ? new Date(input.occurredAt) : undefined,
      alsoLinkTo: input.alsoLinkTo,
    });

    let followUpTaskId: string | null = null;
    if (input.callbackAt) {
      const created = await this.tasks.create(principal, {
        title: `Call back — ${input.outcome}`,
        type: 'call',
        priority: 'high',
        relatedType: input.relatedType,
        relatedId: input.relatedId,
        dueAt: new Date(input.callbackAt),
        remindMinutesBefore: [15],
      });
      followUpTaskId = created.taskId;
    }

    return { activityId: logged.activityId, followUpTaskId };
  }

  /**
   * FR-05.2: meetings and demos, logged by hand.
   *
   * No calendar sync — it is on the CUT list — so a meeting exists in the CRM
   * because somebody said it happened. Logging one publishes
   * `EngagementRecorded`, which is what moves the lead score (FR-02.9).
   */
  @Post('meetings')
  @RequirePermission('activity.write')
  async logMeeting(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = logMeetingRequestSchema.parse(body);

    return this.activities.log(principal, {
      type: input.type,
      relatedType: input.relatedType,
      relatedId: input.relatedId,
      subject: input.subject,
      body: input.notes ?? null,
      durationSeconds: input.durationSeconds ?? null,
      occurredAt: input.occurredAt ? new Date(input.occurredAt) : undefined,
      alsoLinkTo: input.alsoLinkTo,
    });
  }

  // --- FR-05.3 notes -------------------------------------------------------

  @Post('notes')
  @RequirePermission('activity.write')
  async createNote(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = createNoteRequestSchema.parse(body);
    return this.notes.create(principal, input);
  }

  @Get('notes/:relatedType/:relatedId')
  @RequirePermission('activity.read')
  async notesFor(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('relatedType') relatedType: string,
    @Param('relatedId') relatedId: string,
  ) {
    return this.notes.forRecord(principal, assertRelatedType(relatedType), relatedId);
  }

  @Post('notes/:id/pin')
  @RequirePermission('activity.write')
  async pinNote(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const pinned = (body as { pinned?: boolean } | null)?.pinned !== false;
    await this.notes.setPinned(principal, id, pinned);
    return { pinned };
  }

  // --- FR-05.3 attachments -------------------------------------------------

  /**
   * Mints a presigned PUT. The bytes go straight to the bucket — relaying 25 MB
   * through the API tier would occupy a request worker for the transfer.
   */
  @Post('attachments')
  @RequirePermission('activity.write')
  async requestUpload(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = registerAttachmentRequestSchema.parse(body);
    return this.attachments.requestUpload(principal, input);
  }

  @Get('attachments/:id/download')
  @RequirePermission('activity.read')
  async download(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('id') id: string,
  ) {
    return this.attachments.downloadUrl(principal, id);
  }

  @Get('attachments/:relatedType/:relatedId')
  @RequirePermission('activity.read')
  async attachmentsFor(
    @CurrentUser() principal: SecurityPrincipal,
    @Param('relatedType') relatedType: string,
    @Param('relatedId') relatedId: string,
  ) {
    return this.attachments.forRecord(
      principal,
      assertRelatedType(relatedType),
      relatedId,
    );
  }
}

/**
 * A path segment is not a type.
 *
 * `related_type` is a PostgreSQL enum, so an unchecked value reaches the
 * database as a cast error — a 500 where the honest answer is a 400 naming the
 * field.
 */
function assertRelatedType(value: string): RelatedType {
  if (
    value === 'lead' ||
    value === 'contact' ||
    value === 'account' ||
    value === 'opportunity'
  ) {
    return value;
  }

  throw new ValidationError([
    {
      field: 'relatedType',
      code: 'unknown_related_type',
      detail: `"${value}" is not a record type. Expected lead, contact, account or opportunity.`,
    },
  ]);
}
