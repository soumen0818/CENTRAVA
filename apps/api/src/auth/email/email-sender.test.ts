import { expect, it } from "vitest";
import { LogEmailSender } from "./email-sender.js";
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
