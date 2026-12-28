import { describe, expect, it } from "vitest";
import { EMAILS_PER_RECIPIENT, EmailOutbox, MAX_EMAILS_WAITING } from "./email-outbox.js";
import type { EmailMessage, EmailSender } from "./email-sender.js";

const message = (to: string): EmailMessage => ({ to, subject: "s", text: "t", html: "h" });

class Recorder implements EmailSender {
  readonly sent: string[] = [];
  closed = false;
  /** What each send waits for. */
  answer: () => Promise<void> = async () => {};
  async send({ to }: EmailMessage) {
    this.sent.push(to);
    await this.answer();
  }
  close() {
    this.closed = true;
  }
}

describe("EmailOutbox", () => {
  it("sends one address a few of each kind, then one every 12 minutes; others are not affected", () => {
    const sender = new Recorder();
    let now = 1_800_000_000_000;
    const outbox = new EmailOutbox(sender, () => now);
    for (let i = 0; i < 20; i += 1) outbox.send("password_reset", message(i % 2 === 0 ? "a@x.test" : "A@X.test"));
    expect(sender.sent).toHaveLength(EMAILS_PER_RECIPIENT);
    outbox.send("verification", message("a@x.test")); // invitations or resets never block another kind
    outbox.send("password_reset", message("b@x.test"));
    expect(sender.sent).toHaveLength(EMAILS_PER_RECIPIENT + 2);
    now += 12 * 60_000 + 1_000;
    outbox.send("password_reset", message("a@x.test"));
    outbox.send("password_reset", message("a@x.test"));
    expect(sender.sent).toHaveLength(EMAILS_PER_RECIPIENT + 3);
  });

  it("survives a mail server that fails, and one that never answers", async () => {
    const sender = new Recorder();
    const outbox = new EmailOutbox(sender);
    sender.answer = () => Promise.reject(new Error("refused"));
    outbox.send("verification", message("a@x.test"));
    await new Promise((resolve) => setImmediate(resolve));

    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    sender.answer = () => held;
    for (let i = 0; i < MAX_EMAILS_WAITING + 10; i += 1) outbox.send("verification", message(`p${i}@x.test`));
    expect(sender.sent).toHaveLength(1 + MAX_EMAILS_WAITING);

    // Shutting down waits for the ones under way, then closes the connection.
    const stopped = outbox.onApplicationShutdown();
    await new Promise((resolve) => setImmediate(resolve));
    expect(sender.closed).toBe(false);
    release();
    await stopped;
    expect(sender.closed).toBe(true);
  });
});
