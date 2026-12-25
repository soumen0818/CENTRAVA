// CommonJS projects can load the package too (Node.js 22.12 and newer).
const assert = require("node:assert/strict");
const { Centrava } = require("@centrava/sdk");
const { verifyWebhook } = require("@centrava/sdk/webhooks");

assert.equal(typeof Centrava, "function");
assert.equal(typeof verifyWebhook, "function");
console.log("require: ok");
