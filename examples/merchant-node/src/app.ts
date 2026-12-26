// The shop: users, their deposit addresses, their balances, and the webhooks from Centrava.
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ApiError, type Centrava, CentravaError, ConflictError } from "@centrava/sdk";
import { verifyWebhook, type WebhookEvent, WebhookVerificationError } from "@centrava/sdk/webhooks";
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from "express";
import { errorPage, homePage, userPage } from "./pages.ts";
import type { Store, User } from "./store.ts";

export interface Shop {
  readonly centrava: Centrava;
  /** The vault that receives the money (`dst_…`). */
  readonly destination: string;
  readonly webhookSecrets: readonly string[];
  readonly store: Store;
}

export function createApp({ centrava, destination, webhookSecrets, store }: Shop): Express {
  /** Finds or creates the customer. Safe to repeat, also when an earlier try stopped halfway. */
  async function customerOf(user: User): Promise<string> {
    if (user.customer !== null) return user.customer;
    try {
      // Only our own ID: Centrava does not need to know anybody's name.
      return (await centrava.customers.create({ external_ref: user.id })).id;
    } catch (error) {
      if (!(error instanceof ConflictError) || error.code !== "external_ref_taken") throw error;
      const [existing] = (await centrava.customers.list({ external_ref: user.id })).data;
      if (existing === undefined) throw error;
      return existing.id;
    }
  }

  const app = express();
  app.disable("x-powered-by");
  app.use(securityHeaders);
  app.use(express.static(join(import.meta.dirname, "../public")));

  // The signature covers the exact bytes, so this route must not parse the JSON first.
  app.post("/webhooks/centrava", express.raw({ type: "application/json" }), (req, res) => {
    if (!Buffer.isBuffer(req.body)) return void res.sendStatus(400); // no JSON body
    let event: WebhookEvent;
    try {
      event = verifyWebhook({ payload: req.body, headers: req.headers, secret: webhookSecrets });
    } catch (error) {
      if (!(error instanceof WebhookVerificationError)) throw error; // a mistake in this code
      console.warn(`Refused a webhook: ${error.reason}`);
      return void res.sendStatus(400);
    }
    // Save first, then answer. If saving fails, the answer is 500 and Centrava sends it again.
    const outcome = store.receive(event);
    console.log(`Webhook ${event.type} ${event.id}: ${outcome}`);
    res.sendStatus(204);
  });

  app.get("/", (_req, res) => {
    res.send(homePage(store.users(), store.events()));
  });

  app.post("/users", sameSite, express.urlencoded({ extended: false }), (req, res) => {
    const name: unknown = req.body?.name;
    if (typeof name !== "string" || name.trim() === "" || name.length > 80) {
      return void res.status(400).send(errorPage("Give a name of 1 to 80 characters."));
    }
    const id = `user_${randomUUID()}`;
    store.addUser(id, name.trim());
    res.redirect(303, `/users/${id}`);
  });

  app.get("/users/:id", async (req, res) => {
    const user = store.user(req.params.id);
    if (user === undefined) return void res.status(404).send(errorPage("There is no such user."));
    if (user.customer === null) return void res.send(userPage(user, [], []));
    // The balance comes from Centrava's ledger, never from adding up webhooks.
    const balances = await centrava.customers.balances(user.customer);
    res.send(userPage(user, balances.data, store.payments(user.customer)));
  });

  app.post("/users/:id/address", sameSite, async (req, res) => {
    const user = store.user(String(req.params["id"]));
    if (user === undefined) return void res.status(404).send(errorPage("There is no such user."));
    const customer = await customerOf(user);
    // Gives the address they already have, if there is one.
    const { address } = await centrava.depositAddresses.create({ customer, destination });
    store.saveAddress(user.id, customer, address);
    res.redirect(303, `/users/${user.id}`);
  });

  app.use((_req, res) => {
    res.status(404).send(errorPage("There is no such page."));
  });
  app.use(onError);
  return app;
}

const securityHeaders: RequestHandler = (_req, res, next) => {
  res.set({
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
  });
  next();
};

/** Another website, open in the same browser, must not be able to send our forms. */
const sameSite: RequestHandler = (req, res, next) => {
  const from = req.get("sec-fetch-site");
  if (from === undefined || from === "same-origin" || from === "none") return next();
  res.status(403).send(errorPage("This form was sent from another website."));
};

const onError: ErrorRequestHandler = (error: unknown, _req, res, next) => {
  if (res.headersSent) return next(error);
  if (error instanceof CentravaError) {
    console.error(error.message);
    const reference = error instanceof ApiError && error.requestId !== null ? ` Reference: ${error.requestId}.` : "";
    return void res.status(502).send(errorPage(`Centrava could not do this. Try again.${reference}`));
  }
  // Express's own errors for a bad request (a body that is too large, a broken encoding).
  const status = error instanceof Error && "status" in error ? Number(error.status) : 500;
  if (status >= 400 && status < 500) return void res.status(status).send(errorPage("The request is not valid."));
  console.error(error);
  res.status(500).send(errorPage("Something went wrong."));
};
