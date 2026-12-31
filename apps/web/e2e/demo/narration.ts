// What the narrator of the product film says, and when. compose.ts lets the picture wait where a line
// needs more time than the scene has, so words and clicks stay together.
import type { Reel } from "./film.js";

export interface Line {
  /** The start of the caption or full-screen text it belongs to. */
  readonly scene: string;
  /** Milliseconds after that scene starts. */
  readonly after?: number;
  readonly text: string;
}

export const NARRATION: readonly Line[] = [
  {
    scene: "Every deposit",
    after: 700,
    text: "Hi, and welcome to Centrava. In the next few minutes, we'll show you, step by step, how a business keeps track of every deposit on Stellar.",
  },
  {
    scene: "10,000 customers",
    text: "Imagine ten thousand customers, all paying into one vault. A payment arrives. Whose money is it?",
  },
  {
    scene: "Open source, on Stellar",
    text: "That is the question Centrava answers. It's open source, and it's built for Stellar. Every customer gets a deposit address of their own. Every payment is written into a proper ledger. And that ledger is checked against the blockchain.",
  },
  {
    scene: "A business creates",
    text: "Let's start from the beginning. Maya works at an exchange called Northwind. She enters her name, her work email, and a strong password. She accepts the terms, and creates the account.",
  },
  {
    scene: "The email address must",
    text: "Centrava sends her an email with a link. Until she confirms her address, nothing else is possible.",
  },
  { scene: "Confirmed. Signing in", text: "She confirms it, and signs in." },
  {
    scene: "The organization keeps",
    text: "Next, she creates her organization, Northwind Exchange. Its data is kept apart from every other business.",
  },
  {
    scene: "Its vault is",
    text: "Then she adds the vault. That's a smart contract on Stellar, and it receives the deposits. Only the business controls it. Centrava just watches, and never holds the keys.",
  },
  {
    scene: "One customer, one deposit",
    text: "Now, the first customer. Maya types the ID that she already uses in her own system.",
  },
  {
    scene: "One customer, one deposit",
    after: 3_200,
    text: "And here is the customer's own deposit address. It starts with a W, and the customer's number is inside it. So there is no memo to forget.",
  },
  {
    scene: "A real transaction",
    text: "Time for a payment. Maya clicks, Send test deposit, and a real transaction goes out on a private Stellar test network. From here on, nobody touches anything.",
  },
  {
    scene: "Found, checked and credited",
    text: "And there it is! Centrava found the payment, checked it, matched it to the right customer, and credited it, seconds after the ledger closed.",
  },
  {
    scene: "When it was confirmed",
    text: "Let's open that deposit. You can see when the network confirmed it, when it was recorded, and exactly whose it is.",
  },
  {
    scene: "Two sides that",
    text: "Below that is the ledger entry. It always has two equal sides. The vault holds one lumen more, and the business owes its customer one lumen more.",
  },
  {
    scene: "The business's own server",
    text: "Your own software should know about this, too. So Maya adds a webhook, which is the address of her server. Centrava will send it a signed message for every deposit.",
  },
  {
    scene: "The same through the API",
    text: "Developers can do the same through the API. One request creates a customer.",
  },
  { scene: "The same through the API", after: 1960, text: "A second one returns the deposit address." },
  {
    scene: "Six customers paid",
    text: "Now six customers have paid, and six messages were delivered to Maya's server. Each one is logged, and can be sent again if something goes wrong.",
  },
  { scene: "Everything about one customer", text: "Here are all the customers. Let's open one." },
  {
    scene: "Everything about one customer",
    after: 3_300,
    text: "You see the profile, the balance, the deposits, and the deposit address. Even as a QR code, ready to scan.",
  },
  {
    scene: "Someone paid an address",
    text: "But what if someone pays an address that belongs to no customer? Centrava does not guess. The deposit is marked as unmatched.",
  },
  {
    scene: "The money waits",
    text: "The money waits in a separate account, called suspense. And an exception is opened, so that a person can look into it.",
  },
  { scene: "Everything they do", text: "Maya starts to investigate, and every step is kept in the history." },
  { scene: "Anyone can make a token", text: "Now, something nastier. Anyone can create a token, and call it USDC." },
  {
    scene: "Anyone can make a token",
    after: 1620,
    text: "This attacker sends fifty thousand of them to one of our customers.",
  },
  { scene: "Anyone can make a token", after: 2400, text: "And the network accepts it." },
  {
    scene: "No deposit and no credit",
    text: "But Centrava doesn't. Nothing is credited. It checks the contract behind a token, never just the name, and it warns the team.",
  },
  {
    scene: "The business withdraws",
    text: "Money also leaves the vault. The business withdraws one hundred and fifty lumens, signed with its own key. Centrava could never do that.",
  },
  {
    scene: "The business withdraws",
    after: 2650,
    text: "But it does see the withdrawal, and records it, because it always follows the network.",
  },
  {
    scene: "Reconciliation compares",
    text: "Now, the most important question. Do the books match reality? Maya runs a reconciliation. It compares the ledger with what the vault really holds.",
  },
  {
    scene: "Everything matches",
    text: "Everything matches, down to the last unit. The difference is zero.",
  },
  {
    scene: "Now an older vault",
    text: "And if it doesn't match? Here is an older vault, that already held money before Centrava was watching.",
  },
  {
    scene: "The exact difference",
    text: "Centrava finds the difference. The network holds exactly seven lumens more than the books. And somebody is asked to explain why.",
  },
  {
    scene: "What if the server dies",
    text: "One last test. What if the server dies, while payments are arriving?",
  },
  { scene: "Four customers pay", after: 900, text: "Four customers are about to pay." },
  {
    scene: "Four customers pay",
    after: 1590,
    text: "After the first payment, we kill the program that reads the network.",
  },
  { scene: "Four customers pay", after: 3400, text: "Three more payments arrive, and nobody is reading." },
  { scene: "Four customers pay", after: 4830, text: "We start it again, and it continues exactly where it stopped." },
  { scene: "Four customers pay", after: 5560, text: "Four more deposits. None lost, and none counted twice." },
  {
    scene: "What came in",
    text: "And this is the whole picture, on one page. What came in, whether the books match, and what still needs a person.",
  },
  {
    scene: "Open source. Runs",
    after: 500,
    text: "Centrava is open source, and it runs on your own server. Today, it works on the Stellar test network. It has not been audited, and it is not for real money yet. You'll find the code, and the documentation, on GitHub. Thanks for watching!",
  },
];

/** Quiet between two lines. */
const PAUSE_MS = 420;
/** After the last word. */
const END_MS = 2_200;

export interface Spoken {
  readonly text: string;
  readonly from: number;
  readonly to: number;
}

/**
 * Gives every line its time. Where the voice is still speaking when the next line is due, the film waits:
 * at a moment when nothing moves, so the wait looks like a pause and not like a frozen picture.
 */
export function narrate(reel: Reel, lengths: readonly number[]): { reel: Reel; spoken: Spoken[] } {
  const scenes = [
    ...reel.cards.map(({ from, title }) => ({ at: from, text: title })),
    ...reel.captions.map(({ at, text }) => ({ at, text })),
  ];
  const starts = NARRATION.map(({ scene, after = 150 }) => {
    const found = scenes.filter(({ text }) => text.startsWith(scene));
    if (found[0] === undefined || found.length > 1) throw new Error(`"${scene}" starts ${found.length} scenes, not 1`);
    return found[0].at + after;
  });
  const moves = (ms: number) =>
    reel.pointer.some(({ from, to }) => ms > from - 60 && ms < to + 60) ||
    reel.keys.some(({ from, to }) => ms > from - 60 && ms < to + 160) ||
    reel.clicks.some(({ at }) => ms >= at - 60 && ms < at + 620) ||
    reel.cards.some(({ from, to }) => (ms > from - 400 && ms < from + 1_000) || (ms > to - 420 && ms < to + 750)) ||
    // Something changes on the page just then: typing in the terminal, scrolling, or a new page fading in.
    reel.frames.some(({ at, cut }) => at > ms - (cut ? 300 : 90) && at < ms + 90) ||
    reel.captions.some(({ at }) => ms >= at && ms < at + 420);
  const waits: { at: number; ms: number }[] = [];
  const spoken: Spoken[] = [];
  let waited = 0;
  let quietFrom = 0;
  for (const [n, { text }] of NARRATION.entries()) {
    const due = starts[n] ?? 0;
    const length = lengths[n];
    if (length === undefined) throw new Error(`no recording of line ${n + 1}`);
    const missing = quietFrom - (due + waited);
    if (missing > 0) {
      const earliest = Math.max(starts[n - 1] ?? 0, waits.at(-1)?.at ?? 0);
      let at = due - 160;
      while (at > earliest && moves(at)) at -= 20;
      if (at <= earliest) at = due - 160;
      waits.push({ at, ms: missing });
      waited += missing;
    }
    const from = due + waited;
    spoken.push({ text, from, to: from + length });
    quietFrom = from + length + PAUSE_MS;
  }
  const late = (ms: number) => waits.reduce((sum, wait) => (ms > wait.at ? sum + wait.ms : sum), ms);
  const span = <T extends { from: number; to: number }>(one: T): T => ({
    ...one,
    from: late(one.from),
    to: late(one.to),
  });
  const point = <T extends { at: number }>(one: T): T => ({ ...one, at: late(one.at) });
  const totalMs = Math.max(late(reel.totalMs), quietFrom - PAUSE_MS + END_MS);
  return {
    spoken,
    reel: {
      totalMs,
      frames: reel.frames.map(point),
      pointer: reel.pointer.map(span),
      clicks: reel.clicks.map(point),
      keys: reel.keys.map(span),
      camera: reel.camera.map(point),
      captions: reel.captions.map(point),
      cards: reel.cards.map((card) => (card.kind === "end" ? { ...span(card), to: totalMs } : span(card))),
      addresses: reel.addresses.map(point),
    },
  };
}
