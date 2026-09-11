import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainEventType, type DomainEventEnvelope } from '@medro/shared';
import type { FieldError } from '../src/shared-kernel/errors/problem.js';
import { newId, type Uuid } from '../src/shared-kernel/ids/uuidv7.js';
import type { SecurityPrincipal } from '../src/shared-kernel/security/principal.js';
import { NoteService } from '../src/modules/activity/internal/service/note.service.js';
import { asSuperuser, asUser, ROLE, seedUser } from './support/identity-fixture.js';
import {
  buildActivityHarness,
  SEEDED_TENANT,
  type ActivityHarness,
} from './support/activity-fixture.js';

/**
 * FR-05.1 the timeline, FR-05.2 calls, FR-05.3 notes and attachments.
 *
 * The suite is hermetic: every test creates its own record id, so two tests
 * never share a timeline. That lesson came from FR-02.7, where a shared seeded
 * rule made two suites fight over a load cap.
 */
describe('activity: timeline, calls, notes and attachments', () => {
  let h: ActivityHarness;
  let user: Uuid;
  let other: Uuid;
  let principal: SecurityPrincipal;

  /** A fresh lead id per test. No lead row is needed — the timeline is by id. */
  const record = (): Uuid => newId();

  const fieldErrorsOf = async (
    call: () => Promise<unknown>,
  ): Promise<readonly FieldError[]> => {
    try {
      await call();
    } catch (error) {
      return (error as { fieldErrors?: readonly FieldError[] }).fieldErrors ?? [];
    }
    throw new Error('expected the call to fail');
  };

  const envelope = (
    type: string,
    payload: Record<string, unknown>,
  ): DomainEventEnvelope => ({
    id: newId(),
    type,
    occurredAt: new Date().toISOString(),
    tenantId: SEEDED_TENANT,
    aggregateType: 'test',
    aggregateId: newId(),
    actorId: user,
    correlationId: newId(),
    causationId: null,
    payload,
  });

  beforeAll(async () => {
    h = buildActivityHarness();

    user = await seedUser({
      email: `act.user.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesManager,
    });
    other = await seedUser({
      email: `act.other.${newId().slice(-8)}@medro.test`,
      roleId: ROLE.salesRep,
    });

    principal = (await asUser(user, () =>
      h.access.loadPrincipal(user, newId()),
    ))!;
  }, 120_000);

  afterAll(async () => {
    await h.close();
  });

  // --- FR-05.1 the timeline ------------------------------------------------

  it('FR-05.1: activities appear on the record\'s timeline, newest first', async () => {
    const leadId = record();

    for (const [index, subject] of ['first', 'second', 'third'].entries()) {
      await asUser(user, () =>
        h.activities.log(principal, {
          type: 'call',
          relatedType: 'lead',
          relatedId: leadId,
          subject,
          outcome: 'connected',
          occurredAt: new Date(Date.now() - (3 - index) * 60_000),
        }),
      );
    }

    const page = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId),
    );

    expect(page.items.map((item) => item.subject)).toEqual([
      'third',
      'second',
      'first',
    ]);
  });

  it('FR-05.1: the timeline pages 50 at a time with a stable cursor', async () => {
    const leadId = record();

    for (let index = 0; index < 60; index += 1) {
      await asUser(user, () =>
        h.activities.log(principal, {
          type: 'note',
          relatedType: 'lead',
          relatedId: leadId,
          subject: `entry ${index}`,
          occurredAt: new Date(Date.now() - (60 - index) * 1000),
        }),
      );
    }

    const first = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId),
    );
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).not.toBeNull();

    const second = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId, {
        cursor: first.nextCursor!,
      }),
    );
    expect(second.items).toHaveLength(10);

    // No row appears on both pages — the keyset seek is exact.
    const firstIds = new Set(first.items.map((item) => item.id));
    expect(second.items.every((item) => !firstIds.has(item.id))).toBe(true);
  });

  it('FR-05.1: the timeline filters by type and by user', async () => {
    const leadId = record();

    await asUser(user, () =>
      h.activities.log(principal, {
        type: 'call',
        relatedType: 'lead',
        relatedId: leadId,
        subject: 'a call',
        outcome: 'connected',
      }),
    );
    await asUser(user, () =>
      h.activities.log(principal, {
        type: 'meeting',
        relatedType: 'lead',
        relatedId: leadId,
        subject: 'a meeting',
      }),
    );
    await asUser(user, () =>
      h.activities.log(principal, {
        type: 'call',
        relatedType: 'lead',
        relatedId: leadId,
        subject: 'someone else\'s call',
        outcome: 'no_answer',
        userId: other,
      }),
    );

    const calls = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId, { type: 'call' }),
    );
    expect(calls.items).toHaveLength(2);
    expect(calls.items.every((item) => item.type === 'call')).toBe(true);

    const mine = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId, { userId: user }),
    );
    expect(mine.items).toHaveLength(2);
    expect(mine.items.every((item) => item.userId === user)).toBe(true);
  });

  it('FR-05.1: a secondary link puts one activity on two timelines', async () => {
    const contactId = record();
    const accountId = record();

    await asUser(user, () =>
      h.activities.log(principal, {
        type: 'call',
        relatedType: 'contact',
        relatedId: contactId,
        subject: 'call with the CFO',
        outcome: 'connected',
        alsoLinkTo: [{ relatedType: 'account', relatedId: accountId }],
      }),
    );

    const onContact = await asUser(user, () =>
      h.activities.timeline(principal, 'contact', contactId),
    );
    const onAccount = await asUser(user, () =>
      h.activities.timeline(principal, 'account', accountId),
    );

    expect(onContact.items).toHaveLength(1);
    expect(onAccount.items).toHaveLength(1);
    // Same row, reached two ways — not a copy.
    expect(onAccount.items[0]!.id).toBe(onContact.items[0]!.id);
    expect(onAccount.items[0]!.linked).toBe(true);
    expect(onContact.items[0]!.linked).toBe(false);
  });

  it('FR-05.1: a system entry is flagged and has no actor', async () => {
    const leadId = record();
    const handler =
      h.activityHandlers.handlers()[DomainEventType.LeadStatusChanged]!;

    await asUser(user, () =>
      h.db.transaction('test.systemEntry', (tx) =>
        handler(
          envelope(DomainEventType.LeadStatusChanged, {
            leadId,
            from: 'new',
            to: 'working',
          }),
          tx,
        ),
      ),
    );

    const page = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId),
    );

    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.isSystem).toBe(true);
    // NULL actor is what stops a system entry clearing an SLA timer (FR-02.8).
    expect(page.items[0]!.userId).toBeNull();
    expect(page.items[0]!.subject).toContain('working');
  });

  it('FR-05.1: a redelivered event does NOT write a second timeline entry', async () => {
    const leadId = record();
    const handler = h.activityHandlers.handlers()[DomainEventType.StageChanged]!;
    const event = envelope(DomainEventType.StageChanged, {
      opportunityId: leadId,
      toStageKey: 'proposal_sent',
    });

    for (let attempt = 0; attempt < 3; attempt += 1) {
      await asUser(user, () =>
        h.db.transaction('test.redelivery', (tx) => handler(event, tx)),
      );
    }

    const page = await asUser(user, () =>
      h.activities.timeline(principal, 'opportunity', leadId),
    );
    expect(page.items).toHaveLength(1);
  });

  // --- FR-05.2 calls -------------------------------------------------------

  it('FR-05.2: a logged call records its outcome and duration', async () => {
    const leadId = record();

    const logged = await asUser(user, () =>
      h.activities.log(principal, {
        type: 'call',
        relatedType: 'lead',
        relatedId: leadId,
        subject: 'Call — connected',
        outcome: 'connected',
        durationSeconds: 420,
        direction: 'outbound',
        body: 'Discussed the payroll module.',
      }),
    );

    const row = await asSuperuser((client) =>
      client.query<{
        outcome: string;
        duration_seconds: number;
        direction: string;
      }>(
        `SELECT outcome, duration_seconds, direction FROM activity WHERE id = $1`,
        [logged.activityId],
      ),
    );

    expect(row.rows[0]).toMatchObject({
      outcome: 'connected',
      duration_seconds: 420,
      direction: 'outbound',
    });
  });

  it('FR-05.2: logging a meeting publishes EngagementRecorded', async () => {
    const leadId = record();

    const logged = await asUser(user, () =>
      h.activities.log(principal, {
        type: 'meeting',
        relatedType: 'lead',
        relatedId: leadId,
        subject: 'Discovery call',
      }),
    );

    const outbox = await asSuperuser((client) =>
      client.query<{ payload: { kind: string; targetId: string } }>(
        `SELECT payload FROM outbox
          WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.EngagementRecorded, logged.activityId],
      ),
    );

    expect(outbox.rowCount).toBe(1);
    // FR-02.9's engagement bucket scores a booked meeting at +20.
    expect(outbox.rows[0]!.payload.kind).toBe('meeting_booked');
    expect(outbox.rows[0]!.payload.targetId).toBe(leadId);
  });

  it('FR-05.2: a system entry does NOT count as engagement', async () => {
    const leadId = record();

    await asUser(user, () =>
      h.db.transaction('test.systemMeeting', (tx) =>
        h.activities.logInTransaction(tx, {
          type: 'meeting',
          relatedType: 'lead',
          relatedId: leadId,
          subject: 'Auto-logged from a calendar sync',
          isSystem: true,
        }),
      ),
    );

    const outbox = await asSuperuser((client) =>
      client.query(
        `SELECT 1 FROM outbox
          WHERE event_type = $1 AND payload->>'targetId' = $2`,
        [DomainEventType.EngagementRecorded, leadId],
      ),
    );
    expect(outbox.rowCount).toBe(0);
  });

  // --- FR-05.3 notes -------------------------------------------------------

  it('FR-05.3: note HTML is sanitised server-side', () => {
    const dirty =
      '<p>Spoke to <strong>Priya</strong></p><script>steal()</script>' +
      '<img src=x onerror="steal()">';
    const clean = NoteService.sanitise(dirty);

    expect(clean).toContain('<strong>Priya</strong>');
    expect(clean).not.toContain('script');
    expect(clean).not.toContain('onerror');
  });

  it('FR-05.3: a javascript: link is stripped, a real one survives', () => {
    const clean = NoteService.sanitise(
      '<a href="javascript:alert(1)">click</a><a href="https://medro.dev">docs</a>',
    );

    expect(clean).not.toContain('javascript:');
    expect(clean).toContain('https://medro.dev');
  });

  it('FR-05.3: a note lands on the timeline and keeps its full HTML', async () => {
    const leadId = record();

    const created = await asUser(user, () =>
      h.notes.create(principal, {
        relatedType: 'lead',
        relatedId: leadId,
        bodyHtml: '<p>Budget confirmed at <strong>₹24L</strong></p>',
      }),
    );

    const timeline = await asUser(user, () =>
      h.activities.timeline(principal, 'lead', leadId),
    );
    expect(timeline.items[0]!.type).toBe('note');
    // The timeline carries a plain-text preview, not the markup.
    expect(timeline.items[0]!.body).not.toContain('<');

    const notes = await asUser(user, () =>
      h.notes.forRecord(principal, 'lead', leadId),
    );
    expect(notes[0]!.id).toBe(created.noteId);
    expect(notes[0]!.bodyHtml).toContain('<strong>');
  });

  it('FR-05.3: a note that is only markup is refused', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(user, () =>
        h.notes.create(principal, {
          relatedType: 'lead',
          relatedId: record(),
          bodyHtml: '<p></p><script>x()</script>',
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'bodyHtml', code: 'empty_note' }),
    );
  });

  it('FR-05.3: @mentions resolve to real users and ride on the event', async () => {
    const leadId = record();

    const created = await asUser(user, () =>
      h.notes.create(principal, {
        relatedType: 'lead',
        relatedId: leadId,
        // A real user and an id that names nobody.
        mentions: [other, newId()],
        bodyHtml: '<p>Handing this to you</p>',
      }),
    );

    const mentions = await asSuperuser((client) =>
      client.query<{ user_id: string }>(
        `SELECT user_id FROM note_mention WHERE note_id = $1`,
        [created.noteId],
      ),
    );

    // The unresolvable id is dropped rather than losing the note.
    expect(mentions.rows.map((row) => row.user_id)).toEqual([other]);

    const outbox = await asSuperuser((client) =>
      client.query<{ payload: { mentions?: string[] } }>(
        `SELECT payload FROM outbox
          WHERE event_type = $1 AND aggregate_id = $2`,
        [DomainEventType.ActivityLogged, created.activityId],
      ),
    );
    expect(outbox.rows[0]!.payload.mentions).toEqual([other]);
  });

  it('FR-05.3: a note can be pinned, and pinned notes sort first', async () => {
    const leadId = record();

    await asUser(user, () =>
      h.notes.create(principal, {
        relatedType: 'lead',
        relatedId: leadId,
        bodyHtml: '<p>older, unpinned</p>',
      }),
    );
    const pinned = await asUser(user, () =>
      h.notes.create(principal, {
        relatedType: 'lead',
        relatedId: leadId,
        bodyHtml: '<p>the important one</p>',
      }),
    );

    await asUser(user, () => h.notes.setPinned(principal, pinned.noteId, true));

    const notes = await asUser(user, () =>
      h.notes.forRecord(principal, 'lead', leadId),
    );
    expect(notes[0]!.id).toBe(pinned.noteId);
    expect(notes[0]!.pinned).toBe(true);
  });

  // --- FR-05.3 attachments -------------------------------------------------

  it('FR-05.3: an upload is presigned and the metadata is recorded', async () => {
    const leadId = record();

    const upload = await asUser(user, () =>
      h.attachments.requestUpload(principal, {
        filename: 'proposal.pdf',
        contentType: 'application/pdf',
        sizeBytes: 2_400_000,
        relatedType: 'lead',
        relatedId: leadId,
      }),
    );

    expect(upload.url).toContain('signed');
    expect(upload.requiredHeaders['content-type']).toBe('application/pdf');

    const attachments = await asUser(user, () =>
      h.attachments.forRecord(principal, 'lead', leadId),
    );
    expect(attachments[0]).toMatchObject({
      filename: 'proposal.pdf',
      contentType: 'application/pdf',
      sizeBytes: 2_400_000,
    });
  });

  it('FR-05.3: the storage key is generated, never taken from the filename', async () => {
    await asUser(user, () =>
      h.attachments.requestUpload(principal, {
        filename: '../../other-tenant/contract.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1000,
      }),
    );

    const key = h.storage.uploads[h.storage.uploads.length - 1]!.storageKey;
    // A filename in the key would be a path-traversal bug in the bucket.
    expect(key).not.toContain('..');
    expect(key).not.toContain('contract');
    expect(key.startsWith(`${SEEDED_TENANT}/`)).toBe(true);
  });

  it('FR-05.3: a content type outside the allow-list is refused', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(user, () =>
        h.attachments.requestUpload(principal, {
          // An SVG is a script container browsers render.
          filename: 'logo.svg',
          contentType: 'image/svg+xml',
          sizeBytes: 1000,
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'contentType', code: 'type_not_allowed' }),
    );
  });

  it('FR-05.3: an attachment over 25 MB is refused', async () => {
    const errors = await fieldErrorsOf(() =>
      asUser(user, () =>
        h.attachments.requestUpload(principal, {
          filename: 'huge.zip',
          contentType: 'application/zip',
          sizeBytes: 30 * 1024 * 1024,
        }),
      ),
    );

    expect(errors).toContainEqual(
      expect.objectContaining({ field: 'sizeBytes', code: 'too_large' }),
    );
  });

  it('FR-05.3: the download URL is signed and carries the real filename', async () => {
    const upload = await asUser(user, () =>
      h.attachments.requestUpload(principal, {
        filename: 'signed sow.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1000,
      }),
    );

    const download = await asUser(user, () =>
      h.attachments.downloadUrl(principal, upload.attachmentId),
    );

    expect(download.filename).toBe('signed sow.pdf');
    expect(download.url).toContain('download=');
  });
});
