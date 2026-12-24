// @centrava/core/webhooks: Standard Webhooks signing for the API (endpoint secrets) and the worker
// (signing deliveries), and the SSRF rules for where a webhook may be sent (checked by the API at
// endpoint creation and by the worker before every attempt). A separate entry point because it uses `node:crypto`, which the
// browser-facing packages that import `@centrava/core` must not pull in.

export {
  createSecretBox,
  MIN_KEK_LENGTH,
  SECRET_BOX_VERSION,
  type SecretBox,
  type SecretBoxContext,
  SecretBoxError,
} from "./secret-box.js";
export {
  generateWebhookSecret,
  MAX_SIGNING_SECRETS,
  parseWebhookSecret,
  signWebhook,
  verifyWebhook,
  WEBHOOK_SECRET_BYTES,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_TOLERANCE_SECONDS,
  type WebhookBody,
  type WebhookHeaders,
  WebhookVerificationError,
  type WebhookVerificationFailure,
  webhookHeaders,
} from "./signing.js";
export {
  checkWebhookTarget,
  DEFAULT_WEBHOOK_TARGET_POLICY,
  DEVELOPMENT_WEBHOOK_TARGET_POLICY,
  type HostResolver,
  isPublicAddress,
  MAX_WEBHOOK_URL_LENGTH,
  parseWebhookUrl,
  type ResolvedAddress,
  resolveWebhookTarget,
  systemResolver,
  type WebhookTargetPolicy,
  type WebhookTargetProblem,
  type WebhookUrl,
} from "./target-policy.js";
