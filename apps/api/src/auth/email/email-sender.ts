// Outgoing email for authentication (verification, password reset; invitations in P5-T12).
// Production sends through SMTP; development writes the message to the log so links can be opened
// without a mail server (the environment refuses that mode in production).
import { createTransport, type Transporter } from "nodemailer";

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<void>;
  close?(): Promise<void> | void;
}

/** Injection token for the email sender. */
export const EMAIL_SENDER = Symbol("EMAIL_SENDER");

/** Nodemailer waits up to ten minutes by default; a server that is this slow is not working. */
const TIME_LIMITS = { connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 };

export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
    options: { requireTls: boolean },
  ) {
    // The URL holds the SMTP password; nodemailer never logs it (logger: false). On an `smtp://`
    // connection encryption is only an offer of the server, which an attacker in between can remove:
    // the emails carry reset links, so nothing is sent without it.
    this.transport = createTransport({ url: smtpUrl, requireTLS: options.requireTls, ...TIME_LIMITS }, { from });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }

  close(): void {
    this.transport.close();
  }
}

/**
 * Development only: prints the message, including its link, in the terminal instead of sending it.
 * Plain text on purpose: a person has to find the link, and inside a JSON log line nobody does.
 */
export class LogEmailSender implements EmailSender {
  constructor(private readonly print: (text: string) => void = (text) => process.stdout.write(text)) {}

  async send(message: EmailMessage): Promise<void> {
    const line = "─".repeat(72);
    this.print(
      `\n${line}\nemail not sent (no SMTP_URL; development only) to=${message.to} subject="${message.subject}"\n\n${message.text}\n${line}\n\n`,
    );
  }
}
