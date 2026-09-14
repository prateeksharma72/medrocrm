import { qs } from '../../../../shared-kernel/http/query-schemas.js';
import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Query,
  Sse,
  type MessageEvent,
} from '@nestjs/common';
import type { Redis } from 'ioredis';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { REDIS } from '../../../../shared-kernel/di/tokens.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { CurrentUser, RequirePermission } from '../../../identity/index.js';
import { NOTIFICATION_CHANNELS } from '../../dto/notification.contract.js';
import {
  NotificationService,
  streamChannelFor,
} from '../service/notification.service.js';

/** NFR-04: every query is parsed. */
export const notificationListQuerySchema = qs.object({ unread: qs.flag(), limit: qs.limit() });

export const preferenceSchema = z.object({
  eventType: z.string().min(1).max(80),
  channel: z.enum(NOTIFICATION_CHANNELS),
  enabled: z.boolean(),
});

export const markReadSchema = z.object({
  ids: z.array(z.string().uuid()).max(200).optional(),
  all: z.boolean().optional(),
});

/**
 * `/api/v1/notifications` — FR-13.1.
 *
 * The stream is Server-Sent Events rather than a WebSocket. Notifications are
 * one-directional and low-volume; SSE reconnects on its own, survives proxies
 * that dislike upgrades, and needs no second protocol in the stack. A WebSocket
 * would buy a channel back to the server that nothing here uses.
 *
 * Each connection subscribes to **one Redis channel, for one user**. A worker
 * writing a notification publishes to that channel, so a browser connected to a
 * different web instance still gets it — which is the whole reason it is not
 * an in-process event emitter.
 */
@Controller('notifications')
export class NotificationsController {
  constructor(
    @Inject(NotificationService) private readonly notifications: NotificationService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  @RequirePermission('activity.read')
  async list(
    @CurrentUser() principal: SecurityPrincipal,
    @Query() query: Record<string, unknown>,
  ) {
    const { unread, limit } = notificationListQuerySchema.parse(query);
    return this.notifications.list(principal, { unreadOnly: unread ?? false, limit });
  }

  @Get('unread-count')
  @RequirePermission('activity.read')
  async unreadCount(@CurrentUser() principal: SecurityPrincipal) {
    return { unread: await this.notifications.unreadCount(principal) };
  }

  /**
   * The live stream.
   *
   * A dedicated Redis connection per subscriber, because a subscribed
   * connection cannot issue ordinary commands — sharing the pool's connection
   * would take the whole application's Redis with it. It is closed when the
   * client disconnects, which is what the teardown returned from the Observable
   * is for.
   */
  @Sse('stream')
  @RequirePermission('activity.read')
  stream(@CurrentUser() principal: SecurityPrincipal): Observable<MessageEvent> {
    const channel = streamChannelFor(principal.tenantId, principal.userId);

    return new Observable<MessageEvent>((subscriber) => {
      const connection = this.redis.duplicate();

      connection.subscribe(channel).catch((error: unknown) => {
        subscriber.error(error);
      });

      connection.on('message', (_channel: string, payload: string) => {
        try {
          subscriber.next({ data: JSON.parse(payload) as Record<string, unknown> });
        } catch {
          // A malformed payload is one dropped notification, not a dead stream.
        }
      });

      // An opening frame so the client knows the stream is live rather than
      // merely connected — and so a proxy with an idle timeout sees traffic.
      subscriber.next({ type: 'ready', data: { channel: 'notifications' } });

      return () => {
        void connection.unsubscribe(channel).finally(() => connection.disconnect());
      };
    });
  }

  @Post('read')
  @RequirePermission('activity.read')
  async markRead(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = markReadSchema.parse(body ?? {});

    const updated = input.all
      ? await this.notifications.markAllRead(principal)
      : await this.notifications.markRead(principal, input.ids ?? []);

    return { updated };
  }

  /** FR-13.1: per-user, per-event-type, per-channel preferences. */
  @Get('preferences')
  @RequirePermission('activity.read')
  async preferences(@CurrentUser() principal: SecurityPrincipal) {
    return this.notifications.preferences(principal);
  }

  @Post('preferences')
  @RequirePermission('activity.read')
  async setPreference(
    @CurrentUser() principal: SecurityPrincipal,
    @Body() body: unknown,
  ) {
    const input = preferenceSchema.parse(body);
    await this.notifications.setPreference(principal, input);
    return { updated: true };
  }
}
