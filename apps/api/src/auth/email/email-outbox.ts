// Every email the API sends goes through here, for three reasons:
//
// - Nobody waits for the mail server. A password-reset request sends an email only when the account
//   exists; waiting for it would tell, by the time the answer takes, who has an account. A mail server
//   that hangs would also hold up sign-ups.
// - One address gets at most a few emails of a kind per hour, whoever asks for them and from wherever.
//   The limits per client address do not stop somebody who has many addresses.
// - A failure is logged (never the address or the link) and changes nothing else: the person can ask
//   again.
//
// Emails wait in memory: one that is lost in a crash is asked for again.
import { Logger, type OnApplicationShutdown } from "@nestjs/common";
import { TokenBuckets } from "../../http/rate-limit/token-bucket.js";
import type { EmailMessage, EmailSender } from "./email-sender.js";

export type EmailKind = "verification" | "password_reset" | "invitation";

/** Emails of one kind that one address may get at once; then one more every 12 minutes. */
export const EMAILS_PER_RECIPIENT = 5;
const REFILL_MS = 12 * 60_000;
/** Emails under way at once. More than this means the mail server is down. */
export const MAX_EMAILS_WAITING = 200;
/** Remembered addresses, so that a flood of different ones cannot fill the memory. */
const MAX_RECIPIENTS = 50_000;

export class EmailOutbox implements OnApplicationShutdown {
  private readonly logger = new Logger("Email");
  private readonly waiting = new Set<Promise<void>>();
  private readonly recipients: TokenBuckets;

  constructor(
    private readonly sender: EmailSender,
    now: () => number = Date.now,
  ) {
    // The bucket's clock runs slower, so that one token "per second" is one per 12 minutes.
    this.recipients = new TokenBuckets(
      { name: "email", burst: EMAILS_PER_RECIPIENT, perSecond: 1 },
      MAX_RECIPIENTS,
      () => Math.floor(now() / (REFILL_MS / 1000)),
    );
  }

  /** Starts sending and returns at once. */
  send(kind: EmailKind, message: EmailMessage): void {
    if (!this.recipients.take(`${kind}:${message.to.toLowerCase()}`).allowed) {
      this.logger.warn({ kind }, "email not sent: this address already got several of this kind");
      return;
    }
    if (this.waiting.size >= MAX_EMAILS_WAITING) {
      this.logger.error({ kind }, "email not sent: too many are waiting for the mail server");
      return;
    }
    const sending: Promise<void> = this.deliver(kind, message).finally(() => this.waiting.delete(sending));
    this.waiting.add(sending);
  }

  private async deliver(kind: EmailKind, message: EmailMessage): Promise<void> {
    try {
      await this.sender.send(message);
    } catch (error) {
      this.logger.error({ err: error, kind }, "email could not be sent");
    }
  }

  /** Lets the emails under way finish (the sender's own time limits end them), then closes it. */
  async onApplicationShutdown(): Promise<void> {
    await Promise.all(this.waiting);
    await this.sender.close?.();
  }
}
