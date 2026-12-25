// Reads the settings, checks them against Centrava, and starts the shop.
import { Centrava } from "@centrava/sdk";
import { createApp } from "./app.ts";
import { Store } from "./store.ts";

function setting(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is not set. Copy .env.example to .env and fill it in.`);
  return value;
}

async function start(): Promise<void> {
  const centrava = new Centrava({
    apiKey: setting("CENTRAVA_API_KEY"),
    baseUrl: setting("CENTRAVA_API_URL"),
  });
  const destination = setting("CENTRAVA_DESTINATION");
  const webhookSecrets = setting("CENTRAVA_WEBHOOK_SECRET").split(",");

  // Find a wrong key or address now, not when the first customer pays.
  const { environment } = await centrava.account.whoami();
  if (environment !== "testnet") throw new Error("This example is for testnet only. Use a ck_test_ key.");

  const store = new Store(process.env["DATABASE_FILE"] ?? "merchant.db");
  const port = Number(process.env["PORT"] ?? 3200);
  // Only this computer can reach it: the shop has no login, so everyone who can open it sees everything.
  const server = createApp({ centrava, destination, webhookSecrets, store }).listen(port, "127.0.0.1", (error) => {
    if (error) {
      console.error(`The shop did not start: ${error.message}`);
      process.exit(1);
    }
    console.log(`The shop is open: http://127.0.0.1:${port}`);
  });

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      server.close(() => store.close());
      server.closeIdleConnections();
    });
  }
}

start().catch((error: unknown) => {
  // Usually a wrong setting: the message is enough, and it never contains the key or the secret.
  console.error(`The shop did not start: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
