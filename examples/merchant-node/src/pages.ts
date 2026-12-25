// The HTML. `html` escapes every value, so a user's name can never become markup.
import type { Balance } from "@centrava/sdk";
import type { Payment, ReceivedEvent, User } from "./store.ts";

class Html {
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function html(parts: TemplateStringsArray, ...values: readonly (string | number | Html | readonly Html[])[]): Html {
  const shown = values.map((value) => {
    if (value instanceof Html) return value.text;
    if (Array.isArray(value)) return value.map((part: Html) => part.text).join("");
    return String(value).replace(/[&<>"']/g, (character) => ENTITIES[character] ?? "");
  });
  return new Html(String.raw({ raw: parts }, ...shown));
}

function page(title: string, content: Html): string {
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Example shop</title>
<link rel="stylesheet" href="/style.css">
<script type="module" src="/refresh.js"></script>
</head>
<body>
<header class="testnet"><strong>Testnet.</strong> An example shop with play money. Never send real funds.</header>
<main><h1>${title}</h1>${content}</main>
</body>
</html>`.text;
}

export function homePage(users: readonly User[], events: readonly ReceivedEvent[]): string {
  return page(
    "Example shop",
    html`<h2>Users</h2>
<form method="post" action="/users">
<label for="name">Name</label>
<input id="name" name="name" required maxlength="80" autocomplete="off">
<button>Add user</button>
</form>
${users.length === 0 ? html`<p>No users yet.</p>` : html`<ul>${users.map((user) => html`<li><a href="/users/${user.id}">${user.name}</a></li>`)}</ul>`}
<h2>Webhooks received</h2>
<div data-live>${
      events.length === 0
        ? html`<p>None yet. Send a test event from the endpoint's page in the Centrava dashboard.</p>`
        : html`<table>
<thead><tr><th scope="col">Type</th><th scope="col">Event</th><th scope="col">Received</th></tr></thead>
<tbody>${events.map(
            (event) =>
              html`<tr><td>${event.type}</td><td><code>${event.id}</code></td><td>${
                event.times_received === 1 ? "once" : `${event.times_received} times, handled once`
              }</td></tr>`,
          )}</tbody>
</table>`
    }</div>`,
  );
}

export function userPage(user: User, balances: readonly Balance[], payments: readonly Payment[]): string {
  const back = html`<p><a href="/">All users</a></p>`;
  if (user.address === null) {
    return page(
      user.name,
      html`${back}<form method="post" action="/users/${user.id}/address"><button>Get a deposit address</button></form>`,
    );
  }
  return page(
    user.name,
    html`${back}
<h2>Deposit address</h2>
<p><code>${user.address}</code></p>
<p>Whatever arrives here belongs to ${user.name}.</p>
<div data-live>
<h2>Balance</h2>
${
  balances.length === 0
    ? html`<p>Nothing yet. This page changes by itself when a payment arrives.</p>`
    : html`<ul>${balances.map(({ amount_formatted, asset }) => html`<li>${amount_formatted} ${asset.symbol}</li>`)}</ul>`
}
<h2>Payments announced by webhook</h2>
${
  payments.length === 0
    ? html`<p>None yet.</p>`
    : html`<ul>${payments.map(
        ({ amount, symbol, credited_at, deposit }) =>
          html`<li>${amount} ${symbol} at ${credited_at} <code>${deposit}</code></li>`,
      )}</ul>`
}
</div>`,
  );
}

export function errorPage(message: string): string {
  return page("That did not work", html`<p>${message}</p><p><a href="/">Back to the shop</a></p>`);
}
