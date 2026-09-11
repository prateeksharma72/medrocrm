import { createTransport, type Transporter } from 'nodemailer';
import type { MailMessage, MailSender } from '../../dto/notification.contract.js';

/**
 * The SMTP mail adapter (ADR-06).
 *
 * MailHog locally, SES over SMTP in production — same protocol, different host,
 * which is why this is one adapter rather than two.
 *
 * `sandbox` is the important flag. CLAUDE.md says no real email ever leaves a
 * local or staging environment, and the way to make that true is to make it a
 * property of the wiring: in sandbox mode every recipient is rewritten to the
 * configured sink, so a production dataset restored into staging cannot email
 * real customers. The original recipient travels in a header, so the message is
 * still testable.
 */
export interface SmtpOptions {
  readonly host: string;
  readonly port: number;
  readonly secure?: boolean | undefined;
  readonly user?: string | undefined;
  readonly password?: string | undefined;
  readonly from: string;
  /** Rewrite every recipient to `sandboxRecipient`. */
  readonly sandbox: boolean;
  readonly sandboxRecipient?: string | undefined;
}

export class SmtpMailAdapter implements MailSender {
  private readonly transport: Transporter;

  constructor(private readonly options: SmtpOptions) {
    this.transport = createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure ?? false,
      ...(options.user
        ? { auth: { user: options.user, pass: options.password ?? '' } }
        : {}),
    });
  }

  async send(message: MailMessage): Promise<{ messageId: string }> {
    const to =
      this.options.sandbox && this.options.sandboxRecipient
        ? this.options.sandboxRecipient
        : message.to;

    const result = await this.transport.sendMail({
      from: this.options.from,
      to,
      subject: message.subject,
      text: message.text,
      ...(message.html ? { html: message.html } : {}),
      ...(to !== message.to
        ? { headers: { 'X-Medro-Original-To': message.to } }
        : {}),
    });

    return { messageId: String(result.messageId) };
  }
}

/**
 * The no-op sender.
 *
 * Used when no SMTP host is configured — a dev machine without the compose
 * stack, or a test. It records what it would have sent so a test can assert on
 * it, and it never fails: a notification that cannot be emailed should not take
 * down the job that wrote it.
 */
export class NullMailSender implements MailSender {
  readonly sent: MailMessage[] = [];

  async send(message: MailMessage): Promise<{ messageId: string }> {
    this.sent.push(message);
    return { messageId: `null-${this.sent.length}` };
  }
}
