// Runs in an empty project where only the packed tarball is installed (scripts/check-package.sh).
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { Centrava, formatAmount, NotFoundError } from "@centrava/sdk";
import { getCustomer } from "@centrava/sdk/api";
import { verifyWebhook, WebhookVerificationError } from "@centrava/sdk/webhooks";

const seen = [];
const server = createServer((request, response) => {
  seen.push(`${request.method} ${request.url}`);
  const found = request.url.startsWith("/v1/customers?");
  response.writeHead(found ? 200 : 404, { "content-type": "application/json" });
  const customers = { object: "list", data: [{ id: "cus_1" }], has_more: false, next_cursor: null };
  response.end(JSON.stringify(found ? customers : { code: "resource_not_found", detail: "No such customer." }));
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const centrava = new Centrava({ apiKey: "ck_test_example", baseUrl: `http://127.0.0.1:${server.address().port}` });

const ids = [];
for await (const { id } of centrava.customers.list({ limit: 5 })) ids.push(id);
assert.deepEqual(ids, ["cus_1"]);
await assert.rejects(centrava.customers.get("cus_2"), NotFoundError);
assert.deepEqual(seen, ["GET /v1/customers?limit=5", "GET /v1/customers/cus_2"]);
server.close();

assert.equal(formatAmount("1250000000", 7), "125");
assert.equal(typeof getCustomer, "function");

const key = Buffer.alloc(32, 1);
const secret = `whsec_${key.toString("base64")}`;
const payload = '{"id":"evt_1","type":"webhook.ping"}';
const timestamp = String(Math.floor(Date.now() / 1000));
const headers = {
  "webhook-id": "evt_1",
  "webhook-timestamp": timestamp,
  "webhook-signature": `v1,${createHmac("sha256", key).update(`evt_1.${timestamp}.${payload}`).digest("base64")}`,
};
assert.equal(verifyWebhook({ payload, headers, secret }).id, "evt_1");
assert.throws(() => verifyWebhook({ payload: `${payload} `, headers, secret }), WebhookVerificationError);

console.log(`smoke: ok (node ${process.version})`);
