# @centrava/core

Foundations shared by every package: IDs, money (bigint), errors, environment parsing, webhook signing.

| | |
|---|---|
| **Status** | IDs, money, errors, `Result` (P2-T01) environment parsing (P1-T04) webhook signing (P6-T02) and webhook URL rules (P6-T03) implemented ([plan](../../docs/plan/implementation-plan.md)). |
| **Licence** | Apache-2.0 ([LICENSE](LICENSE), ADR-0013): bundled into the published `@centrava/stellar` |
| **May import** | imports nothing internal ([module boundaries](../../docs/engineering/repository-structure.md#2-module-boundaries-enforced-by-dependency-cruiser-in-ci)) |
| **Visibility** | internal (`private: true`) |

## What it provides

| Module | Exports | Rules |
|---|---|---|
| IDs | `newId`, `newUuid`, `toPublicId`, `parsePublicId`, `isPublicId`, `ID_PREFIXES`, types `Uuid`, `TypedId<P>`, `IdOf<K>` | Database keys are UUIDv7; the API shows TypeIDs (`cus_01jfz…`). Parsing always names the expected prefix, so an ID of the wrong kind is rejected ([ADR-0017](../../docs/decisions/0017-typeid-uuidv7-ids.md)). |
| TypeID codec | `encodeTypeId`, `decodeTypeId`, `isValidTypeIdPrefix` | Implements TypeID spec v0.3.0; passes the official test vectors ([fixtures](test/fixtures/typeid-spec)). |
| Money | `RawAmount`, `rawAmount`, `parseRawAmount`, `rawAmountToString`, `formatAmount`, `parseAmount`, `I128_MIN`, `I128_MAX`, `MAX_DECIMALS` | Integers only (`bigint`, i128 range). Formatting and parsing are exact string operations; a value that would need rounding is **rejected**, never rounded ([ADR-0012](../../docs/decisions/0012-integer-amounts.md)). |
| Errors | `DomainError`, `DOMAIN_ERROR_CODES`, `isDomainError` | The only error type domain code throws; the API maps `code` to RFC 9457 responses. |
| Result | `Result`, `ok`, `err` | For expected failures the caller must handle. |
| Environment (`@centrava/core/env`) | `parseEnv`, `loadEnvOrExit`, field helpers | Fail-closed startup validation (P1-T04). |
| Webhooks (`@centrava/core/webhooks`) | `generateWebhookSecret`, `parseWebhookSecret`, `signWebhook`, `webhookHeaders`, `verifyWebhook`, `WebhookVerificationError`, `checkWebhookTarget`, `resolveWebhookTarget`, `parseWebhookUrl`, `isPublicAddress`, `DEVELOPMENT_WEBHOOK_TARGET_POLICY`, `createSecretBox`, `SecretBoxError` | Standard Webhooks (ADR-0010): `v1` HMAC-SHA256 over `{id}.{timestamp}.{raw body}`; secrets `whsec_…` (32 bytes); ±5 min tolerance; constant-time comparison. Passes the reference library's vectors and agrees with it on random inputs. SSRF rules for webhook URLs (`checkWebhookTarget`, `parseWebhookUrl`, `isPublicAddress`): https, ports 443/8443, every DNS answer public (the development policy, for `ALLOW_HTTP_WEBHOOKS` on testnet, allows http, any port and any address). `createSecretBox(kek)`: envelope encryption of endpoint secrets at rest (AES-256-GCM data key per secret, wrapped with an HKDF-derived KEK, bound to organization, environment and endpoint). Separate entry point because it uses `node:crypto`, `node:dns` and `node:net`. |

```ts
import { formatAmount, newId, parseAmount, parsePublicId } from "@centrava/core";

const { uuid, id } = newId("cus");          // uuid → database, id ("cus_01jfz…") → API
parsePublicId("cus", id);                    // → uuid
parsePublicId("dep", id);                    // throws DomainError("invalid_id")

parseAmount("1.05", 7);                      // → 10500000n
formatAmount(parseAmount("1.05", 7), 7);     // → "1.05"
parseAmount("1.123", 2);                     // throws DomainError("invalid_amount"): would need rounding
```

## Scripts

| Command | What it does |
|---|---|
| `pnpm build` | compiles `src/` to `dist/` (ESM + type declarations) |
| `pnpm typecheck` | type-checks sources and tests |
| `pnpm test` | runs unit tests with Vitest |
