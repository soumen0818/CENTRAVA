// Outgoing email for authentication (verification, password reset; invitations in P5-T12).
// Production sends through SMTP; development writes the message to the log so links can be opened
// without a mail server (the environment refuses that mode in production).
import { Logger } from "@nestjs/common";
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

export class SmtpEmailSender implements EmailSender {
  private readonly transport: Transporter;

  constructor(
    smtpUrl: string,
    private readonly from: string,
  ) {
    // The URL holds the SMTP password; nodemailer never logs it (logger: false).
    this.transport = createTransport(smtpUrl, { from });
  }

  async send(message: EmailMessage): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...message });
  }

  close(): void {
    this.transport.close();
  }
}

/** Development only: logs the message, including its links, instead of sending it. */
export class LogEmailSender implements EmailSender {
  private readonly logger = new Logger("Email");

  async send(message: EmailMessage): Promise<void> {
    this.logger.log(
      `email not sent (no SMTP_URL; development only) to=${message.to} subject="${message.subject}"\n${message.text}`,
    );
  }
}
