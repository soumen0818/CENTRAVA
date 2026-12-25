// Renders the error catalogue as `docs/api/errors.md` and as a page of the documentation site. Each
// code is a heading, so the problem document's `type` URI (`…/errors.md#<code>`) opens the right section.
import { ERROR_CATALOGUE, ERROR_CODES } from "./catalogue.js";

const GENERATED = "Generated from packages/schemas/src/errors/catalogue.ts by `pnpm api:contract`. Do not edit.";

export function renderErrorCatalogueMarkdown(): string {
  return [`<!-- ${GENERATED} -->`, "", "# API error catalogue", "", ...body()].join("\n");
}

/** The same page for the documentation site (`apps/docs`). MDX reads `{` and `<` in text as code. */
export function renderErrorCatalogueMdx(): string {
  const front = ["---", `# ${GENERATED}`, "title: Error catalogue"];
  return [...front, "description: Every error code of the API, and what to do about it.", "---", "", ...body()].join(
    "\n",
  );
}

function body(): string[] {
  const lines = [
    "Every error response is an RFC 9457 problem document, sent with",
    "`Content-Type: application/problem+json`:",
    "",
    "```json",
    "{",
    '  "type": "https://github.com/soumen0818/CENTRAVA/blob/main/docs/api/errors.md#validation_failed",',
    '  "title": "Validation failed",',
    '  "status": 400,',
    '  "code": "validation_failed",',
    '  "detail": "1 field failed validation.",',
    '  "request_id": "req_01jfzq3v8se6fa5gq2k1v0m3xd",',
    '  "errors": [{ "field": "body.customer", "code": "required", "message": "Required" }]',
    "}",
    "```",
    "",
    "- Branch on `code`. It never changes meaning. `title` and `detail` are for people and may change.",
    "- `request_id` is also in the `Centrava-Request-Id` response header. Quote it when you report a problem.",
    "- `errors` lists individual fields (`body.…`, `query.…`, `params.…`) with a field code:",
    "  `required`, `invalid_type`, `invalid_format`, `invalid_value`, `too_small`, `too_big`, `unknown_field` or `invalid`.",
    "",
    "| Code | HTTP | Title |",
    "|---|---|---|",
    ...ERROR_CODES.map(
      (code) => `| [\`${code}\`](#${code}) | ${ERROR_CATALOGUE[code].status} | ${ERROR_CATALOGUE[code].title} |`,
    ),
    "",
  ];
  for (const code of ERROR_CODES) {
    const { status, title, description } = ERROR_CATALOGUE[code];
    lines.push(`## ${code}`, "", `**HTTP ${status}: ${title}**`, "", description, "");
  }
  return lines;
}
