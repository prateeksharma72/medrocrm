import { Global, Module } from '@nestjs/common';
import {
  S3StorageAdapter,
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../modules/activity/index.js';
import {
  MAIL_SENDER,
  NullMailSender,
  SmtpMailAdapter,
  type MailSender,
} from '../modules/notification/index.js';
import {
  ChromiumPdfRenderer,
  PDF_RENDERER,
  type PdfRenderer,
} from '../modules/quote/index.js';
import { readConfig } from './config.js';

/**
 * The ADR-06 provider adapters.
 *
 * Separate from `PortsModule` for a structural reason, not a stylistic one:
 * `ActivityModule` *consumes* `STORAGE_PROVIDER`, so whatever provides it
 * cannot also import `ActivityModule`. `PortsModule` does — it binds the
 * account panels, which need the activity module's provider instances — so the
 * adapters live here, with no module imports at all.
 *
 * Which bucket and which SMTP host are deployment facts rather than module
 * decisions, which is why these are bound in the composition root and not in
 * the modules that use them. It is also what lets a test bind a fake without
 * touching either module.
 */
const config = readConfig();

@Global()
@Module({
  providers: [
    {
      provide: STORAGE_PROVIDER,
      useFactory: (): StorageProvider =>
        new S3StorageAdapter({
          endpoint: config.storage.endpoint,
          region: config.storage.region,
          bucket: config.storage.bucket,
          accessKeyId: config.storage.accessKeyId,
          secretAccessKey: config.storage.secretAccessKey,
          forcePathStyle: config.storage.forcePathStyle,
        }),
    },
    {
      provide: MAIL_SENDER,
      useFactory: (): MailSender =>
        // No SMTP host means a dev machine without the compose stack, or a
        // test. The null sender records what it would have sent and never
        // fails: a notification that cannot be emailed must not take down the
        // job that wrote it.
        config.mail.host
          ? new SmtpMailAdapter({
              host: config.mail.host,
              port: config.mail.port,
              user: config.mail.user,
              password: config.mail.password,
              from: config.mail.from,
              sandbox: config.mail.sandbox,
              sandboxRecipient: config.mail.sandboxRecipient,
            })
          : new NullMailSender(),
    },
    {
      // ADR-10. One lazily launched Chromium per process; it runs offline, so a
      // template cannot be made to fetch anything.
      provide: PDF_RENDERER,
      useFactory: (): PdfRenderer => new ChromiumPdfRenderer(),
    },
  ],
  exports: [STORAGE_PROVIDER, MAIL_SENDER, PDF_RENDERER],
})
export class AdaptersModule {}
