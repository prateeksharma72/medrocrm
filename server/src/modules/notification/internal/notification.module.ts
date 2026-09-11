import { Module } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { TenantDb } from '../../../shared-kernel/db/tenant-db.js';
import { REDIS } from '../../../shared-kernel/di/tokens.js';
import {
  TenantDirectory,
  TENANT_DIRECTORY,
} from '../../../shared-kernel/tenant/tenant-directory.js';
import { MAIL_SENDER, type MailSender } from '../dto/notification.contract.js';
import { NotificationsController } from './http/notifications.controller.js';
import { NotificationEventHandlers } from './jobs/notification.handlers.js';
import { NotificationJobs } from './jobs/notification.jobs.js';
import { NotificationService } from './service/notification.service.js';

/**
 * Wiring for `notification` (FR-13).
 *
 * `MAIL_SENDER` is not provided here: which SMTP host, which sender address and
 * whether the environment is a sandbox are deployment facts, so the adapter is
 * built in the composition root (ADR-06). That is also what lets a test bind a
 * recorder and assert on what would have been sent.
 */
@Module({
  controllers: [NotificationsController],
  providers: [
    {
      provide: NotificationService,
      inject: [TenantDb, REDIS],
      useFactory: (db: TenantDb, redis: Redis): NotificationService =>
        new NotificationService(db, redis),
    },
    {
      provide: NotificationEventHandlers,
      inject: [NotificationService],
      useFactory: (
        notifications: NotificationService,
      ): NotificationEventHandlers => new NotificationEventHandlers(notifications),
    },
    {
      provide: NotificationJobs,
      inject: [TenantDb, REDIS, MAIL_SENDER, TENANT_DIRECTORY],
      useFactory: (
        db: TenantDb,
        redis: Redis,
        mail: MailSender,
        tenants: TenantDirectory,
      ): NotificationJobs => new NotificationJobs(db, redis, mail, tenants),
    },
  ],
  exports: [NotificationService, NotificationEventHandlers, NotificationJobs],
})
export class NotificationModule {}
