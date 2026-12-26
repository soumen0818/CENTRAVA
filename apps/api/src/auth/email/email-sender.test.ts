import { createServer, type Socket } from "node:net";
import { expect, it } from "vitest";
import { LogEmailSender, SmtpEmailSender } from "./email-sender.js";
import { verificationEmail } from "./templates.js";

it("in development, prints the email as readable lines, with the link whole", async () => {
  let printed = "";
  const sender = new LogEmailSender((text) => {
    printed += text;
  });
  const link = "http://localhost:4000/v1/auth/verify-email?token=abc&callbackURL=%2Fsign-in";
  await sender.send(verificationEmail("new@example.test", link));
  const lines = printed.split("\n");
  expect(lines).toContain(`Verify email address: ${link}`);
  expect(printed).toContain("email not sent (no SMTP_URL; development only) to=new@example.test ");
});

it("in production, sends nothing over a connection that is not encrypted", async () => {
  const received: string[] = [];
  // A mail server that offers no encryption, as an attacker in between can make any server look.
  const server = createServer((socket: Socket) => {
    socket.write("220 test\r\n");
    socket.on("error", () => undefined);
    socket.on("data", (data) => {
      const line = data.toString();
      received.push(line);
      if (line.startsWith("EHLO")) socket.write("250 test\r\n");
      else if (line.startsWith("STARTTLS")) socket.write("502 not supported\r\n");
      else socket.write("250 ok\r\n");
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  const sender = new SmtpEmailSender(`smtp://127.0.0.1:${port}`, "a@example.test", { requireTls: true });
  await expect(sender.send(verificationEmail("new@example.test", "https://x.test/secret-link"))).rejects.toThrow();
  sender.close();
  server.close();
  expect(received.join("")).not.toMatch(/MAIL FROM|secret-link/);
});
