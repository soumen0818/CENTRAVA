# Concepts Explained (Plain-Language Teaching Notes)

> For the founder and new contributors. Each concept: **what it is**, **a simple analogy**,
> **why Centrava uses it**, and **where it appears**. New concepts are added as the build goes on.

---

## Stellar and blockchain

### Muxed addresses (M… and W…)
**What:** one real address plus a 64-bit number, written as one combined string. `M…` = account
+ number. `W…` = contract + number (new in Protocol 30, CAP-84).
**Analogy:** an office building (the real address) with apartment numbers (the 64-bit ID). Mail
goes to the same building, but the apartment number tells the receptionist who it is for.
**Why we use it:** we give each customer their own "apartment number" on the business's vault,
so we know who paid without asking them to type a memo.
**Important:** the money is held by the building (the vault), not by the apartment. There is
**no separate on-chain balance per customer**. Per-customer balances live in Centrava's ledger.

### Strkey and checksum
**What:** "strkey" is Stellar's way of writing binary keys as text (SEP-23): one letter that
says the type (`G` account, `C` contract, `M`/`W` muxed, `S` secret seed), the key bytes, and a
2-byte **checksum**, all in base32 (letters A–Z and digits 2–7).
**Analogy:** the check digit on a bank card number. If one character is mistyped, the check
fails, so a typo is caught instead of sending money to a different address.
**How we use it:** `packages/stellar/src/strkey/` wraps the SDK. Routing IDs are always `bigint`,
because a normal JavaScript number silently changes values above 2^53 (9,007,199,254,740,993
becomes ...992), and that would credit the wrong customer. Errors never repeat what was typed,
because people sometimes paste a secret seed into an address box by mistake.

### Random routing IDs and CSPRNG
**What:** each customer's routing ID is a random number between 1 and about 9.2 quintillion
(2^63−1), drawn from a **CSPRNG** (cryptographically secure random number generator: the
operating system's unpredictable randomness, not `Math.random`).
**Why random, not 1, 2, 3…:** with counting numbers a typo in a memo (1002 instead of 1001)
lands on another real customer, and their account is credited silently. With random numbers a typo
almost never matches anyone, so it shows up as an unmatched deposit that a person checks.
**Why not 0:** 0 is what an empty field often becomes, so it never names a customer.
**Fairness detail:** we take 64 random bits and drop one, which gives every allowed number the
same chance. (Using `random % N` would make some numbers slightly more likely.)

### Memos
**What:** a note attached to a classic Stellar payment. Exchanges traditionally say "send to
address G… with memo 12345".
**Problem:** people forget or mistype them. That is why muxed addresses exist, and why we
allocate *random* IDs (a typo then hits nobody, instead of hitting another customer).

### CAP-67 unified events
**What:** since Protocol 23, every token movement, whether a classic payment or a smart-contract
call, produces the same kind of event: `transfer(from, to, amount)` with an optional
`to_muxed_id`.
**Why it matters:** we can build *one* indexer that understands W addresses, M addresses and
memos in the same way.

### Event decoder (and why it is versioned)
**What:** the code that turns a raw token event from the network (compact binary "XDR", stored as
text) into plain facts: "transfer, 10 CTEST, from G…, to our vault, for routing ID 1001".
**Three answers:** `ok` (a token movement), `skip` (a valid event we do not record, such as a fee),
or `error` (a shape we do not understand). An error is never a guess and never stops the indexer:
the event is kept as evidence and a person looks at it.
**Why versions:** if we ever change how events are read, old events must still be read the old
way during a replay, or past balances could change. So each decoder version is kept, and every
deposit records which version produced it.

### SAC (Stellar Asset Contract)
**What:** a built-in smart contract that wraps a classic Stellar asset (USDC, XLM) so contracts
can use it. Each asset has exactly one SAC, and its address is *calculated* from the asset code,
issuer and network.
**Why it matters (security):** anyone can write a fake contract that *pretends* to send USDC. We
only trust events from the real SAC address, which we calculate ourselves.
**How the address is calculated:** a fingerprint (sha256 hash) of the network's name plus the
asset. The same asset has a different SAC address on testnet, local and mainnet, so a contract
from the wrong network is rejected too.
**Watch out:** anyone can issue a token whose code is "XLM". It is not real XLM, and Centrava
refuses such lookalikes in its asset list.

### Friendbot and throwaway accounts
Test networks have a free faucet called **friendbot**: you give it an address, and it puts 10,000 test XLM on it.
That money is worth nothing, so anyone may take it. The "Send test deposit" button uses this. For each press, the
API makes a new key, lets friendbot fund its account, signs one payment of 1 XLM to your customer's address, and
forgets the key.

*Why it matters:* a key is dangerous when it can move money somebody owns. This one never could, and it exists for a
few seconds only, so Centrava still holds no key that a thief would want (ADR-0003, ADR-0021). The payment itself is
real: the indexer has to find it on the network like any other, which is what makes it a good test.

### Vault roles, pause and two-step admin
**What:** the vault contract has a few separate keys, each allowed to do one thing. The **admin**
changes settings, the **operator** sends money out, and the **pauser** can freeze withdrawals in an
emergency.
**Why separate:** if the operator's (always-online) key is stolen, the pauser freezes the vault
and the admin removes the operator. A stolen pauser key can freeze but never unfreeze or withdraw.
**Two-step admin:** handing over the admin role needs the new admin to accept. A typo in the new
address therefore cannot lock the business out of its own vault.

### Reproducible build
**What:** building the same source code with the same pinned tools always gives exactly the same
file, byte for byte, on any computer.
**Why it matters:** a business can build the vault itself and check that the file's fingerprint
(SHA-256 hash) equals the one we publish. Then it knows the contract it deploys is exactly the
open-source code it can read, with nothing hidden added. Our deploy command refuses any file whose
fingerprint differs, and after deploying it reads the fingerprint back from the blockchain.

### Finality (SCP)
**What:** Stellar's consensus (SCP) guarantees that honest validators never agree on different
ledgers, so a closed ledger (every 5 seconds; measured in P0) is not replaced later. Some other
chains can "reorganise" recent blocks, so you wait for several confirmations.
**Why it matters:** a Stellar deposit can be treated as settled once its ledger closes. We still
keep the `observed` and `confirmed` states in our model for future chains. We also avoid the word
"final" in public claims until we can cite an official statement (verification log V9).

### RPC retention window
**What:** the Stellar RPC server only remembers the last ~7 days of events.
**Analogy:** a security camera that overwrites footage after a week.
**Why it matters:** if our indexer is down longer than that, we must fetch the missing history
from an archive. So we alert early, and never skip silently.
**What the indexer does:** if the history it needs is gone (a "gap"), or the network was reset
(testnet starts again from ledger 1), it stops that stream and opens a critical alert for an
operator. It never jumps ahead: a skipped ledger could hold a customer's payment. On every restart
it also checks that the last payment it saved is still on the chain with the same transaction,
so it can never mix an old chain with a new one.

### State archival / TTL (Soroban)
**What:** smart-contract data on Stellar has a "time to live" (TTL), counted in ledgers. When it
runs out, the data is **archived**, not deleted. The next transaction that needs it restores it
automatically, for a small extra fee (since Protocol 23).
**Analogy:** a storage unit with prepaid rent. If the rent runs out, your boxes go to the
warehouse. They are still yours, but fetching them costs a little extra.
**Why it matters:** a vault that only *receives* money never runs its own code, so it never
renews its own "rent". Centrava does not watch this yet; nothing is lost when it runs out, the next use pays a little more. Anyone
can pay to extend it, without needing any key to the vault.

---

## Reliability engineering

### Idempotency
**What:** doing something twice has the same effect as doing it once.
**Analogy:** pressing a lift button five times still calls one lift.
**Why we use it:** networks retry, workers crash and restart, RPC pages repeat. A deposit must
be credited **exactly once** regardless. We enforce it with **unique constraints in the
database** (the database refuses a second row with the same event key). This is stronger than
an `if` check in code, which two parallel workers could both pass.
**Where:** deposits, journal entries, outbox events, API `Idempotency-Key`.

### Get-or-create (deposit addresses)
**What:** "give me this customer's deposit address" either returns the address they already have
(`200 OK`) or makes a new one (`201 Created`). Asking twice never gives a customer two addresses
on the same vault, even when two requests arrive at the same moment: the database allows only one
active address per customer, vault and kind, and the slower request simply receives the first
one's address. The request must carry an `Idempotency-Key`, so a retry after a network error gets
exactly the same answer, status included.
**Why:** an integration usually calls this when a user opens the "Deposit" page. It must be safe
to call again and again.

### Cursor pagination that stays stable (keyset pages)
**What:** a list comes back in pages of up to 100 items, newest first. The answer ends with
`next_cursor`, the ID of the last item; you pass it back as `starting_after` to get the next page.
The server then asks the database for "items with an ID smaller than this one". It never says
"skip the first 50", as offset pages do.
**Why:** deposits keep arriving while someone pages through them. With "skip 50", a new deposit
pushes every item down by one: the next page repeats an item, or an item is skipped. Our IDs grow
with time (UUIDv7), so a new deposit always gets a larger ID and lands *before* your cursor. It
never moves the items you have not read yet. A test adds deposits while it reads page after page,
and checks that nothing was repeated or skipped.

### Exception lifecycle (a to-do list for problems)
**What:** when something needs a person (a deposit with an unknown routing ID, a clawback, an
indexer gap), Centrava opens an **exception**. Its status moves from `open` to `investigating`
and ends as `resolved` (fixed) or `dismissed` (not a real problem). Every step is written to the
exception's **trail**: who did what, when and why. You see it with `expand[]=trail`.
**Rules:** closing needs a note, because "resolved" without a reason helps nobody six months
later. A closed exception stays closed; if the problem comes back, a *new* exception opens, so
the history of the first one never changes. You can still add notes to a closed one.
**Two people at once:** the API locks the exception row while it changes it. If two people press
"resolve" at the same moment, the second waits, then sees it is already closed and gets
`409 exception_closed`. Only one `exception.resolved` webhook is sent.

### Event log (catch up without webhooks)
**What:** every webhook Centrava sends is first saved as an **event** (the transactional outbox,
below). `GET /v1/events` lists those saved events, newest first, in the same envelope the webhook
uses.
**Why:** webhooks can be missed: your server was down, or you added the endpoint later. With the
log you can poll ("anything new since this ID?") and fill the gap. Each event holds a snapshot of
the object *at the time it happened*; read the resource itself for its state now.

### Indexer lag (how far behind is the reader?)
**What:** the indexer reads the chain ledger by ledger. **Lag** is the newest ledger on the
network minus the last ledger the indexer finished. One ledger closes about every 5 seconds, so
a lag of 60 ledgers is about five minutes.
**Where you see it:** `GET /v1/indexer/status` says `ok`, `behind` (more than 60), `halted` (it
stopped on purpose to avoid skipping data, with the reason), `paused`, `idle` (nothing to watch
yet) or `unknown` (the network could not be asked). If the indexer is behind, a missing deposit
is probably just not read *yet*. An operator restarts a halted reader with
`pnpm db:resume-stream`, which is recorded in the audit log.

### Members, roles and the "last owner" rule
**What:** everyone in an organization is a **member** with one role: owner, admin, developer,
operator or viewer. Owners and admins invite people, change roles and remove people.
**The rules:** only an owner can make someone an owner or take the owner role away (so an admin
cannot promote themselves). There is always at least one owner, because otherwise nobody could
manage the organization again. To hand over ownership, make the new person an owner first, then
step down. The API checks this, and the database checks it again with a **trigger** (a rule inside
PostgreSQL that runs on every change), so no code path can get around it. If two owners try to
step down at the very same moment, the database makes them take turns, and the second is refused.
**Fresh sign-in:** inviting, changing a role, removing someone and changing the 2FA rule need a
sign-in from the last 10 minutes. A stolen, days-old session cookie cannot quietly add an attacker
as admin.

### Invitations
**What:** an owner or admin types an email address and a role. Centrava emails a link that works
for 7 days. The person signs in, or creates an account, **with that same address** and accepts.
**Safety:** the invitation ID in the link is not a password. Accepting also needs a signed-in,
verified account with the invited address. If the person who sent the invitation was removed or
lost the right to grant that role, the invitation stops working. One open invitation per address,
and at most 50 at once, so nobody can use Centrava to send bulk email.

### Cross-tenant test suite (proving one company never sees another's data)
**What:** a test that creates two companies, A and B, each with one of everything (a vault,
a customer, deposits, an exception, an API key, a member…). Then it calls **every** API endpoint
as B, using A's IDs, and checks that B gets "not found" and that no answer contains anything of
A's. It does the same with B's API key, and with A itself in mainnet using A's testnet IDs (the
two environments are kept apart too). At the end it checks that A's data did not change at all.
**Why it is generated:** the list of endpoints comes from the same route table that builds the
API. A new endpoint without a test case makes the suite fail, so nobody can forget it.
**How we know it works:** we switched off the database's tenant protection on one table on
purpose, and the suite failed straight away.

### Idempotency-Key (API retries)
**What:** a random value the client sends with a `POST`. If the network drops the answer and the
client sends the same request again with the same key, Centrava returns the first answer instead
of doing the work twice.
**Analogy:** a numbered order slip: hand in the same slip twice and the kitchen knows it is one
order, not two.
**How we make it safe:** the key, the request's changes and the stored answer are saved in **one
database transaction**. Either all of it is saved or none of it. So a request that crashes halfway
leaves nothing, and the retry simply runs again. A second copy arriving while the first is still
running is told "in progress, retry shortly" (409); the same key with a different request is
refused (422).

### Cursor
**What:** a bookmark that says "I have read the chain up to here".
**Why the way we save it matters:** we save the bookmark *in the same database transaction* as
the events we read. If we crash, both are saved or neither is, so we never skip or lose a page.
**A trap we found:** the Stellar RPC reads at most 10,000 ledgers (about 14 hours) per request. A
half-empty answer does not mean "no more events", only "this stretch is done". We keep asking
until the bookmark reaches the newest ledger.

### Database transaction (ACID)
**What:** a group of database changes that succeed or fail together.
**Analogy:** a bank transfer that either moves money out of A *and* into B, or does nothing.
Never half.
**Where:** TX1 (raw events + cursor) and TX2 (deposit + ledger entry + webhook event).
**How we prove it (crash injection):** a test counts every step inside these transactions (222 of
them in our test workload). Then, for each step, it runs the work again on a fresh copy of the
database, makes it fail exactly there, throws the process away and starts a new one, the way a
server that crashed would restart. Every one of those runs must end with exactly the same books
as a run that never crashed. If a change ever splits a transaction in two, these runs catch it.

### Transactional outbox
**What:** instead of sending a webhook directly, we *write* "send this event" into an `outbox`
table in the same transaction as the ledger change. A separate worker sends it later.
**Problem it solves:** the "dual write" problem. Without it, you could save the deposit and crash
before sending the webhook (customer never notified), or send the webhook and then have the
database roll back (customer notified about something that did not happen).

### At-least-once delivery
**What:** we guarantee a webhook is delivered *at least* once, possibly more. Receivers must
deduplicate by event ID. This is the industry standard (Stripe, GitHub, Shopify), because
"exactly once over the internet" is impossible.

### Exponential backoff with jitter
**What:** after a failure, wait 5 s, then 5 min, then 30 min…, each with some randomness.
**Why:** avoids hammering a broken server, and the randomness stops many retries from hitting it
at the same second.

### Deadlock
**What:** two transactions each hold something the other needs, so both wait forever. Postgres
notices and cancels one of them.
**Analogy:** two people in a narrow corridor, each waiting for the other to step back.
**How Centrava avoids it:** when two deposits arrive at once and both need to create the same new
ledger accounts, they always create them in the same (alphabetical) order. The second one simply
waits for the first, like people queueing on the same side. A test sends transfers in both
directions at once to prove it.

### Advisory lock / lease
**What:** a lightweight lock in Postgres that only one process can hold.
**Why:** guarantees only one indexer instance reads a stream at a time. If it dies, its lock is
released and the standby takes over.
**How we checked it:** two real indexer processes on one database. One held the stream, the other
waited. We killed the first with `kill -9` (no chance to clean up); about 5 seconds later the second
held the stream. Postgres itself frees the lock when the dead process's connection closes.
**Fencing:** a lock alone is not enough if a network cut makes an instance *think* it still holds
it. So every cursor update also checks that the cursor is still the one this instance read last;
a stale instance's write changes nothing.

### `SKIP LOCKED`
**What:** a Postgres query option that lets many workers grab *different* jobs from the same
table without waiting on each other. It is the basis of Postgres job queues like pg-boss.
**Where we use it:** the processor takes the oldest unprocessed chain event with
`FOR UPDATE SKIP LOCKED`. Four workers racing over 12 events processed each exactly once. We still
run only one processor per network (it holds a lease), because then balances change in exactly
the order the chain changed them.

### Processing one event (TX2)
**What:** turning one raw chain event into what the business sees: a deposit or outflow, a balanced
journal entry, an exception if a person must look, and an outbox event for webhooks. All of it
is written in **one transaction**, so either everything about the event exists or nothing does.
**Why it is safe to repeat:** the deposit and outflow tables allow one row per event and
destination. Processing an event again (a replay) stops at that insert and posts nothing twice.
**Poison event:** an event that fails every time (for example because of a bug). After 5 tries it
is set aside as `failed` with a critical exception, so the events behind it keep flowing.
**Fake tokens:** anyone can create a token contract that says "I sent 1 million to your vault". Only
contracts on the destination's allow-list (checked, real Stellar Asset Contracts) can create
deposits. Anything else gives at most one warning per vault and contract, never a balance.

### Replay and divergence
**What:** a replay asks the processor to look at stored chain events again, for a range of
ledgers. It is how we fix things after the fact: an event that failed because of a bug that is now
fixed, or a vault that was registered after a payment to it had already been processed.
**Why it is safe:** the processor compares what it decodes now with what it booked before. Same
facts → nothing changes, so replaying twice never moves a balance. A vault that has nothing yet
gets its deposit.
**Divergence:** if the new decode says something different (another amount, another sender), we
never quietly rewrite the books. A critical `replay_divergence` exception shows both versions, and
a person corrects it with a new entry. Every replay needs a reason and leaves an audit record.

---

## Accounting

### Double-entry bookkeeping
**What:** every money movement is recorded twice, as a **debit** in one account and a **credit**
in another, and the two always sum to zero.
**Analogy:** a see-saw that must always balance. If 100 USDC arrives, the vault side goes up by
100 (we hold more) *and* the customer side goes up by 100 (we owe them more).
**Why we use it:** it makes errors visible. If anything is recorded on only one side, the books
do not balance and our database refuses to commit. It also makes reconciliation an exact
equation.

### Suspense account
**What:** a temporary "we don't know whose this is yet" account.
**Why:** unmatched deposits really arrived on-chain, so we must record them. They go to suspense
until someone investigates and moves them to the right customer, with a new entry.

### Reconciliation
**What:** proving that two independent records agree. Here: "what the blockchain says the vault
holds" versus "what our ledger says the vault holds".
**Analogy:** checking your bank statement against your own spending notes.
**Why "at a ledger snapshot":** both numbers must describe the *same moment*, or they will differ
just because a new deposit arrived in between.
**Two checks, two scopes:** R1 compares each vault with the chain. R2 checks that our own books
add up to zero, for each token across the whole organization. It cannot be done vault by vault,
because one customer can pay into several vaults: Alice's balance is not "inside" any one of them.

### Registering a destination (`watch_from_ledger`)
**What:** a destination is the vault where customers' deposits arrive. When a business registers
one, Centrava first asks the Stellar network two questions: "what is the latest ledger?" and "is
there really a vault contract at this address?". The latest ledger becomes `watch_from_ledger`:
payments from then on count; older ones are not booked. A token contract or an empty address is
refused, and each address can belong to one organization only.
**Late registration:** if money moved between one of your vaults and the new one just before you
registered it, the indexer had already handled that payment for the first vault only. Right after
registration, Centrava looks for such payments and, if it finds any, asks the processor to handle
those few ledgers again (a *replay*), with an audit entry. Replays are safe to repeat: nothing is
ever booked twice.
**Analogy:** opening a new mailbox and asking the post office to re-sort today's letters, in case
one addressed to it went into another box before the box existed.

### Audit log
**What:** a permanent record of who did what, when and from where: "alice@acme created API key
ck_test_AbCd from 203.0.113.7 at 10:42". Rows can be added but never changed or deleted.
**Why:** when something goes wrong (a leaked key, a surprising role change), owners can see exactly
what happened. We write the record in the same database transaction as the change itself, so
there is never a change without its record.

### Reading balances and journal entries (`/v1/balances`, `/v1/ledger/entries`)
**What:** a *journal entry* is one event in the books, for example "100 USDC arrived for Alice".
It has two or more *postings*: +100 to the vault's holdings (a debit) and −100 to what we owe
Alice (a credit). Together they always add up to zero. A *balance* is the sum of an account's
postings, worked out at the moment you ask; no running total is stored that could drift.
Accounts that record money owed (a customer's balance, suspense) are shown as positive numbers,
because "we owe Alice 100" reads better than "−100".
**As of a ledger:** `as_of_ledger=1234600` counts only postings up to that chain ledger, so you
can see a balance as it was at an earlier point. Reconciliation uses this too.
**`expand[]`:** a deposit names its customer by ID. With `expand[]=customer` the whole customer
object comes back instead, which saves a second request. Showing the customer also needs
permission to read customers, so a key that may only read deposits cannot use expansion to see
more than it is allowed to.

### Append-only / immutable ledger
**What:** we never edit or delete past entries. To fix a mistake, we add a new correcting entry.
**Why:** a full, honest history is what auditors and customers trust.
**How the database enforces it:** a *trigger* is a small function that Postgres runs by itself
when rows change. Ours refuses every edit and delete in the ledger, even by the database owner.
Another trigger waits until `COMMIT` and then checks that the entry sums to zero and has exactly
the number of postings it announced. It must wait, because the two sides are written one after
the other.
The same rule protects other records: the audit log, the exception trail, published events and
finished reconciliation results. A reconciliation run may still change while it is running, and
is frozen the moment it finishes.

### Generated columns
**What:** a column whose value the database computes from other columns in the same row. Nobody
can write it, not even a buggy program.
**Example from Centrava:** a reconciliation result stores the on-chain balance and the ledger
balances. The database itself computes the difference and decides "matched" or "discrepancy".
So a bug in our worker can never store "matched" next to numbers that disagree.

---

## Security

### Multi-tenancy and Row-Level Security (RLS)
**What:** many businesses (tenants) share one database. RLS is a Postgres feature that
automatically hides rows that do not belong to the current tenant, even if application code has
a bug.
**Analogy:** apartment keys. Even if someone walks into the wrong corridor, their key only opens
their own door.
**Why both code checks and RLS:** defence in depth. Two independent locks.
**How Centrava tells the database who is asking:** each API request runs in one database
transaction that first records "this is org X, testnet". That note is erased automatically when
the transaction ends, so the next request on the same connection cannot inherit it.
**Fail closed:** if code forgets to record the tenant, the database raises an error instead of
showing rows. A mistake becomes a visible error, never a silent data leak. A door that stays
locked when its lock breaks "fails closed"; one that swings open "fails open".

### Database roles (least privilege)
**What:** each service logs in to Postgres as its own user with only the rights it needs. The
API's user is checked by RLS on every row. The indexer's user may see all tenants because chain
events arrive before we know whose they are. Only the migration user can change tables.
**Why:** if one service is hacked, the attacker gets only that service's small set of rights.

### Foreign keys and constraints
**What:** rules the database checks on every write. A *foreign key* says "this customer must
exist". A *unique constraint* says "no two rows may have the same value". A *check constraint*
says "this value must look like this".
**Why:** code can have bugs; the database refuses wrong data no matter which code sent it.
**Example from Centrava:** a deposit address must point to a customer *of the same organization*.
RLS does not cover foreign keys, so our keys include the organization and environment. And a
routing ID can never be given to a second customer, even after the first address is disabled:
an old payment link would otherwise credit the wrong person.
**A trap we hit:** in SQL, "unknown" (NULL) is neither true nor false, and a check constraint lets
"unknown" through. So "the note must contain text" accepted a note that was missing entirely.
A test caught it; the rule now treats a missing note as empty text.

### Database migrations
**What:** numbered SQL files that change the database step by step (add a table, add a column).
Every database (your laptop, CI, production) runs the same files in the same order, and records
which ones it has run.
**Rule:** never edit a migration that already ran somewhere; add a new one. Our runner checks
this and refuses to continue if an old file changed, and a lock stops two servers migrating at
once.

### Sessions and cookies
**What:** after you sign in, the server gives your browser a long random "ticket" (the session
token) in a cookie. The browser sends it back with every request, so you stay signed in. Our
cookie is `HttpOnly` (page scripts cannot read it, so an injected script cannot steal it),
`SameSite=Lax` (other websites cannot make your browser send it with their forms) and `Secure` on
HTTPS. A session ends after 7 days without use, and after 30 days in any case: the database itself
enforces that limit, so no code path can forget it.
**Why:** a stolen password is not enough to stay in forever, and signing out, resetting the
password or changing it ends the other sessions.

### Password hashing (scrypt) and email verification
**What:** we never store passwords. We store the result of *scrypt*, a hash that is deliberately
slow and memory-hungry, with a random salt per user. Checking one guess is fast enough for a
sign-in, but trying billions of guesses from a leaked database is very expensive. Before the first
sign-in, the user must click a link we email, which proves they own the address.
**Why:** human passwords are guessable (unlike our API keys), so they need a slow hash; email
verification stops people signing up with someone else's address.

### Two-factor authentication (TOTP)
**What:** an authenticator app and our server share a secret. Both compute a 6-digit code from
that secret and the current time (it changes every 30 seconds). After the password, we ask for the
code. Backup codes are one-time spare codes for a lost phone. We store the secret and the backup
codes encrypted, and lock the check for 15 minutes after 5 wrong codes.
**Why:** a stolen password alone no longer opens the account.

### A narrow role that bypasses RLS (`centrava_auth`)
**What:** signing up, signing in and creating an organization happen *before* we know which
tenant someone belongs to, so row-level security (which needs a tenant) cannot apply there. Better
Auth therefore uses its own database user that skips RLS, but that user is given access to the
identity tables only (users, sessions, organizations, members, …), never to deposits, the ledger
or keys. And no other service can read passwords, sessions or 2FA secrets.
**Why:** each part of the system can touch only what it really needs, so a bug in one part cannot
read another part's data.

### A function that runs with more rights (`SECURITY DEFINER`)
**What:** normally a database function runs with the rights of whoever calls it. A `SECURITY
DEFINER` function runs with the rights of its owner instead, like a bank teller who may open the
vault for you but only follows one fixed procedure. The API may not read raw chain events or queue
replays, but it may call one such function right after registering a destination. The function
checks everything itself: the destination must be yours, registered minutes ago, and it works out
the rest from stored data, never from what the caller sends.
**Why:** the API gets exactly one narrow power it needs, instead of broad access to tables it could
misuse if it had a bug or were attacked.

### Deny by default (authorization)
**What:** every endpoint must say who may call it: "needs `deposits:read`" or "public, because …".
A guard in front of every endpoint refuses anything that says nothing, and a test fails the build
if any endpoint forgets. Each request is first turned into a *principal*: which organization and
environment it acts in, and what it may do (from the member's role or the API key's list).
**Why:** a forgotten check is the most common way data leaks. With deny by default, forgetting
means "nobody can use it" (noticed at once) instead of "everybody can" (noticed by an attacker).

### CSRF (cross-site request forgery)
**What:** a browser sends a site's cookies with every request to it, even when another website
triggers the request. A malicious page could make your browser "click" a button in our dashboard.
Browsers add an `Origin` header saying which site started the request; for changes, we accept the
session cookie only when that origin is our dashboard.
**Why:** being signed in to Centrava must not let other websites act in your name.

### Fresh authentication
**What:** for a few dangerous actions (creating an API key, changing roles, enabling mainnet) we
ask that you signed in within the last 10 minutes, even if your session is still valid.
**Why:** if someone walks up to an unlocked laptop, or steals a session cookie, they still cannot
mint a long-lived API key without knowing the password (and the 2FA code).

### Token bucket (rate limiting)
**What:** each caller has a bucket of tokens; every request takes one, and the bucket refills at a
steady rate up to its size. Ours: 100 tokens, refilled 25 per second, per API key.
**Analogy:** a ticket machine that prints 25 tickets a second into a tray holding at most 100.
You can grab a handful at once, but over time you get only what the machine prints.
**Why:** short bursts are normal; endless floods are not. An empty bucket answers `429` with
`Retry-After`, so well-behaved clients know exactly how long to wait.

### Trusted proxy
**What:** behind a load balancer, every request seems to come from the balancer's address. The
balancer writes the real client address into `X-Forwarded-For`, but any client can write that
header too. `TRUST_PROXY` names the proxies whose word we accept.
**Why:** without it, every user shares one rate-limit budget; with too wide a setting, attackers
pick a fresh fake address for every request and are never limited.

### Breached-password check (k-anonymity)
**What:** when someone picks a password, we ask Have I Been Pwned whether it appears in a public
leak, and refuse it if so. We send only the first 5 characters of the password's fingerprint
(hash); HIBP returns hundreds of fingerprints starting the same way, and our server looks for a
match itself. HIBP never learns the password, or even which of those fingerprints was ours.
**Why:** attackers try leaked passwords first ("credential stuffing"). A password from a leak is
weak however long it is.

### Pepper rotation
**What:** the pepper is a secret mixed into every API key hash, kept outside the database. Each
stored hash remembers which pepper version made it, so we can add a new pepper (V2) for new keys
while old keys, hashed with V1, keep working until they are replaced.
**Why:** a database leak alone is not enough to test guessed keys, and the pepper can be changed
without breaking every customer's integration at once.

### API key hashing
**What:** we store a *fingerprint* (HMAC hash) of each API key, never the key itself. The full key
is shown once.
**Why:** if our database leaked, the attacker still could not use the keys.
**Why HMAC and not bcrypt:** our keys are long random values (impossible to guess), so a fast
keyed hash is enough. bcrypt is for human passwords, which are guessable.

### HMAC webhook signatures (Standard Webhooks)
**What:** we sign each webhook with a secret shared only with the business. They recompute the
signature. If it matches, the message is really from us and was not changed.
**Analogy:** a wax seal on a letter that only we can make, and only they can check.
**Timestamp in the signature:** stops someone from recording an old webhook and replaying it later.
**In our code:** `@centrava/core/webhooks`. The signed text is `{event id}.{unix time}.{exact body
bytes}`. The receiver must check the bytes it received *before* parsing the JSON, because parsing
and re-serializing can change spaces or key order and break the match. During a secret rotation
we sign with both secrets, so a receiver that still has the old one keeps working.
**Constant-time comparison:** comparing two signatures character by character and stopping at the
first difference leaks, through timing, how much of a guess was right. We compare every byte of
every signature, always.
**How we know it is right:** the official library's own test values ("known answers") must come
out identical, and the official library must accept what we sign, for thousands of random cases.

### SSRF (Server-Side Request Forgery)
**What:** an attacker gives us a "webhook URL" that actually points inside our own network
(e.g. the cloud's secret metadata service), hoping our server will fetch it for them.
**Defence:** we resolve the URL's IP ourselves and block private and internal ranges, then
connect only to that checked IP.
**Tricks we block:** the same address can be written many ways (`2130706433`, `0177.0.0.1` and
`[::ffff:127.0.0.1]` all mean `127.0.0.1`). The URL parser turns them into the normal form before
we check. *DNS rebinding* is a name that answers "public" when we check and "internal" a moment
later when we connect. We connect to the exact address we checked, so a second answer is never
used. We also never follow redirects, because a redirect could point inside.
**In our code:** `checkWebhookTarget` in `@centrava/core/webhooks` holds the rules, and
`safeFetch` in the worker sends. The tests aim 21 tricks at a real local server, and it must
receive nothing.

### Envelope encryption
**What:** data is encrypted with a data key, and that data key is itself encrypted with a master
key kept outside the database (in a KMS).
**Why:** webhook secrets must be *recoverable* (we need them to sign), so we cannot hash them.
Encryption with a master key outside the DB is the next best protection.

### Non-custodial
**What:** we never hold the keys that can move funds. The business does.
**Why:** much less risk of theft, much simpler legal position, and an easier trust story.

---

## Software engineering

### Monorepo + Turborepo
**What:** all apps and packages in one repository. Turborepo runs tasks (build, test) in the right
order and skips what has not changed (caching).

### ADRs (Architecture Decision Records)
**What:** short documents recording an important decision, why we made it, and what we rejected.
**Why:** six months later, anyone (including us) can understand *why* the code is the way it is.

### OpenAPI (code-first)
**What:** a standard, machine-readable description of our API. "Code-first" means we generate it
from the same Zod schemas that validate requests, so the docs can never drift from reality.
**In our code:** each endpoint is one *route contract* (`defineRoute` in `packages/schemas`):
method, path, input and output schemas, and the errors it can return. The API mounts the handler
with `@Route(contract)`, validates every request against it, and sends every response through the
output schema (fields that are not listed are dropped, so a private column cannot leak).
`pnpm api:contract` writes `openapi.json` from the same contracts, and the page at
`/v1/reference` shows it. A test checks that what the server mounts and what the document lists
are exactly the same set.

### Generated API client
**What:** code produced by a tool from the OpenAPI document: one typed function per endpoint
(`getDeposit`, `listCustomers`, ...) plus the types of every request, response and error.
**Why:** the dashboard and the SDK cannot call an endpoint with a wrong field name or forget a
required parameter. The compiler catches it. When an endpoint changes, regenerating the client
makes every caller that no longer fits fail to compile.
**In our code:** `pnpm api:contract` writes `openapi.json` and then runs `@hey-api/openapi-ts`,
which writes `packages/sdk/src/generated/`. CI regenerates both and fails if the committed copies
differ, so the client can never fall behind the API. Use it as `@centrava/sdk/api`.
`apiKeyAuth(key)` sends the key only as `Authorization: Bearer`. A plain string would also put the
key in a cookie, because every endpoint also accepts the dashboard's session cookie.
**Vendored code:** hey-api copies its small fetch client into our folder instead of making us
depend on a package. We treat those copied files like a library: we don't type-check or lint them
with our extra-strict rules. The code generated from *our* contract is fully checked.

### RFC 9457 Problem Details
**What:** a standard JSON shape for API errors (`type`, `title`, `status`, `detail`, plus our
`code`). Clients get consistent, predictable errors.
**Example:** sending `{"amout": "5"}` (a typo) returns `400` with `"code": "unknown_parameter"` and
`errors: [{ "field": "body.amout", "code": "unknown_field" }]`. We never ignore unknown input,
because a silently ignored typo could change what a payment request does. Every code is listed in
[`docs/api/errors.md`](../api/errors.md), generated from the catalogue.

### Security headers, CSP and Subresource Integrity
**Security headers** tell the browser what a response may do. Our API's
**Content-Security-Policy** (CSP) is `default-src 'none'`: a JSON response may load and run
nothing, so even a bug that put HTML into a response could not run a script.
**Subresource Integrity** (SRI): the reference page loads Scalar from a CDN with
`integrity="sha384-…"`, the hash of the exact file. If the CDN ever served a different file
(hacked or changed), the browser would refuse to run it. The page's own CSP also allows network
requests only to our API, so the page cannot send anything to a third party.

### TypeID + UUIDv7
**What:** IDs like `cus_01jfz6c3…`. The prefix says what the ID is, and the UUIDv7 inside is
time-ordered, which keeps database indexes fast and makes sorting by creation natural.

### Property-based testing (fast-check)
**What:** instead of writing a few example tests, you describe a *rule* ("the books always
balance") and the tool generates thousands of random cases trying to break it.
**Why:** finds edge cases humans never think of. Ideal for ledgers and idempotency.
**How we know the ledger is right:** the test keeps its own simple copy of "what the chain
holds" and checks that reconciliation agrees with it. It also deletes or repeats one random
event and checks that reconciliation *always* notices.
**How we know the indexer is right:** a second property test sends random payments through the
real pipeline in the worst possible way: every payment delivered up to three times, in random
order, processed by two workers at once, replayed in the middle. A thousand times. Each time, the
books must show every payment exactly once, with the exact balances. "Seeded" means the random
choices come from a fixed starting number, so any failure can be replayed exactly.

### Testcontainers
**What:** tests start a real Postgres in Docker, so we test real constraints, triggers and RLS,
not a fake.

### End-to-end test
**What:** a test that runs the real pieces together, the way they run in production: a real
Stellar network, a real vault, a real database and the indexer started as its own program. It
sends real payments and checks what ends up in the books.
**Why:** unit and integration tests prove each part; only an end-to-end test proves they fit.
Ours also measures speed: a payment must be credited within 10 seconds (it takes about 1).

### Licenses: AGPL vs Apache
**Apache-2.0:** anyone can use, modify and embed it, even in closed products (with a patent
grant). **AGPL-3.0:** you may use and modify it, but if you offer a modified version *as a
service over a network*, you must publish your changes. We propose Apache for things businesses
embed (SDK, contract) and AGPL for the platform itself.

### Conventional Commits + Changesets + SemVer
**What:** commit messages like `feat(api): …` / `fix(indexer): …`; tools turn them into
changelogs and version numbers (`MAJOR.MINOR.PATCH`). A breaking change bumps MAJOR.

### Module boundaries (dependency-cruiser)
**What:** written rules about which parts of the code may import which, checked automatically.
Example from our repo: `packages/ledger` may import only `packages/core`, so the ledger can never
reach the database or the network by accident.
**Why:** keeps the money logic pure and testable, and stops the code from turning into a tangle
as it grows. `pnpm lint` fails if a rule is broken.

### Structured logs, request IDs, metrics, traces
**Structured log:** one JSON object per line (`{"level":"warn","service":"api","requestId":…}`)
instead of free text, so tools can search and filter it. Secrets such as `authorization` headers
are replaced with `[REDACTED]` before they are written.
**Request ID:** a unique label for one HTTP request (`req_01jf…`), returned in the
`Centrava-Request-Id` header, put in every error document, and added to every log line of that
request, so you can follow one request through the logs. A client may send its own `X-Request-Id`;
we echo it and log it as `clientRequestId`, but never use it as our ID (it could be forged).
**Metrics:** numbers that are counted all the time (memory, request count, later "deposits
processed"). Prometheus reads them from `/metrics`. The API serves them on a separate internal
port (9464) so the public never sees them.
**Traces:** a timeline of one request across services (OpenTelemetry). Off unless configured.

### Liveness, readiness and lag
**Liveness** (`/healthz`) answers "is the process alive?". If not, the platform restarts it. It
checks nothing else, because restarting a healthy process during a database blip only makes
things worse.
**Readiness** (`/readyz`) answers "can it do its job right now?": database and RPC reachable,
and, for the instance that holds a stream, not too far behind the chain. A **standby** is ready
too: it is waiting to take over, which is its job.
**Lag** is how many ledgers the indexer is behind the network (one ledger ≈ 5 seconds). 60
ledgers ≈ 5 minutes: beyond that an alert fires.
**Retention headroom** is how many ledgers can still close before the RPC forgets the next ledger
we need to read. If it reaches zero we have a gap, so the alert fires a full day earlier.

### Multi-stage, non-root Docker images
**Multi-stage:** the Dockerfile first builds the app in a big "build" image, then copies only
the finished result into a small "runtime" image. Compilers, dev tools and source code stay
behind.
**Non-root:** the app runs as an ordinary user (`node`) and its files belong to `root`, so even
if an attacker breaks into the process, they cannot change the program or take over the
container.

### Supply-chain security
**What:** protecting against attacks that come through the code we *use*, not the code we write
(for example a hijacked npm package).
**How we do it:** pnpm refuses package versions younger than 24 hours (most malicious versions
are found and removed within hours) and blocks install scripts; every GitHub Action and Docker
base image is pinned to an exact, unchangeable hash, not a tag that someone could move; gitleaks
scans for leaked secrets; CodeQL and OpenSSF Scorecard check the code and the project setup.

### DCO (Developer Certificate of Origin)
**What:** a line `Signed-off-by: Name <email>` at the end of each commit (`git commit -s`). With
it the author states "I wrote this, or I have the right to submit it".
**Why:** a lightweight way to keep the project's legal history clean, used by the Linux kernel.
A check in CI rejects pull requests with unsigned commits.

### Design tokens
**What:** named design decisions (`text-secondary`, `bg-surface`, `radius-card`) instead of raw
values (`#56686A`, `8px`) scattered through the code.
**Why:** a colour is chosen once, in one place, and every screen follows. Dark mode becomes
"swap the values behind the names", not "restyle every page".
**In our code:** three layers: the brand palette (petrol, ink, …) → semantic tokens per theme
(`packages/ui/src/tokens.ts` and `theme.css`) → Tailwind utilities (`bg-surface`, `text-primary`).
Tailwind's own colours are switched off, so nobody can write `bg-red-500` by accident.

### Colour contrast (WCAG AA)
**What:** a number from 1 (same colour) to 21 (black on white) that says how readable one colour
is on another. WCAG AA asks for **4.5:1** for normal text and **3:1** for control borders, icons
and focus rings.
**Why:** grey-on-light-grey looks elegant but is unreadable for many people (low vision, bright
sunlight, cheap screens). Several colours of our first palette failed. Now every shade is
measured before it is used.
**In our code:** a unit test computes the ratio for every text colour on every background in both
themes. Changing a colour to one that fails breaks the build, not a user's eyes.

### Theme without a flash
**What:** the page must know "light or dark" *before* it draws anything. If React decided it
after loading, a dark-mode user would see a white flash on every page load.
**How:** a tiny script inside `<head>` reads the saved choice (or the OS setting) and sets
`data-theme` on `<html>` immediately; the CSS variables switch with that attribute. We proved it
in a real browser by blocking all of React: the saved dark theme still appeared.

### Component library (shadcn/ui and Radix)
**What:** **Radix** provides the hard, invisible part of interactive widgets: a dialog that traps
keyboard focus and gives it back on close, a tooltip that opens on keyboard focus, tabs that move
with the arrow keys. **shadcn/ui** is a set of example components built on Radix that you copy
into your own code instead of installing.
**Why:** accessibility done right is hard to build from scratch; owning the copied code means we
can restyle everything with our tokens and nobody's update can change our dashboard unexpectedly.
**In our code:** `packages/ui/src/primitives/` (Button, Dialog, Tooltip, …) and the Centrava
components built from them in `src/domain/` (StatusBadge, AmountDisplay, SecretReveal, …). Open
`/dev/ui` in development to see them all in both themes.

### Testing components like a user
**What:** component tests render a component into a simulated browser (jsdom) and use it the way
a person would: Tab to it, type, press Esc, click Copy, then check what is on screen. Testing
Library finds elements by their accessible name ("the button called Copy address"), the same way a
screen reader does.
**Why:** a test that finds things by accessible name also proves they *have* one. One of our tests
caught a code block whose label screen readers would never have announced.
**In our code:** `packages/ui/src/domain/*.test.tsx`. Example: after "Done", the secret is gone from
the page, and it never appeared in an HTML attribute.

### `disabled` versus `aria-disabled`
A `disabled` button can't be focused, so keyboard and screen-reader users can't find out *why*
they can't use it. For actions blocked by your role, `PermissionGate` uses `aria-disabled`
instead: the button stays focusable, is announced as dimmed, ignores clicks, and shows the reason
("Only admins and owners can revoke API keys"). The server still checks every permission.

### Same-origin proxy
**What:** the browser only ever talks to the dashboard's own address. Calls to `/api/v1/…` are
passed on by the dashboard's server to the API, and the answer comes back the same way.
**Analogy:** a hotel reception. Guests ask at the desk; they never walk into the kitchen.
**Why:** browsers restrict cookies sent to a *different* site. With one address, the sign-in cookie
simply works, and no other website needs permission to call the API.
**In our code:** `apps/web/lib/api-proxy.ts` passes on only the headers on a short list.

### Why the organization is in the URL
**What:** a page's address says which organization and environment it shows:
`/acme/testnet/deposits`. Every API call from that page names the same two.
**Why:** the alternative is one "current organization" remembered for the whole sign-in. Open Acme in
one tab, switch to Beta in another, and the Acme tab would quietly start acting on Beta. In financial
software that is dangerous. The name in the URL is only a *choice*, though: the API still checks on
every request that you are a member.

### Auth guard: a fast check and a real check
**What:** `proxy.ts` looks only for a sign-in cookie, and sends you to sign in if there is none. The
page layout then asks the API whether the session is valid and what you may do.
**Analogy:** a glance at whether you hold a ticket, then a scan of the ticket.
**Why:** the glance is fast but proves nothing (anyone can make up a cookie). Only the API decides.

### End-to-end browser test
**What:** a robot opens a real browser and does what a new customer does: signs up, clicks the emailed
link, creates an organization, registers a vault, and pays. The whole system runs for real, on a
private Stellar network with play money.
**Analogy:** test-driving the finished car, after testing each part on the bench.
**Why:** every part can pass its own tests while the parts do not fit together. These tests are
slower, so there are few, for the most important journeys.
**In our code:** `apps/web/e2e/`, run with `pnpm test:e2e`.

### Progress that is worked out, not stored
**What:** the setup guide saves no "step 2 done". It asks the API what exists: a vault? a customer
with an address? a credited deposit?
**Why:** a saved tick can become wrong (someone disables the vault, or does a step through the API).
What really exists cannot disagree with itself.

### Filters that live in the URL
**What:** when you filter deposits, the page's address changes to `…/deposits?status=unmatched`.
**Analogy:** a bookmark that opens the book at the right page, for anyone you hand it to.
**Why:** you can send a colleague exactly what you see, reload without losing it, and the Back button
undoes a filter. If an address has a filter we don't understand, the page says it was ignored:
silently showing *all* deposits when you asked for *some* would mislead you.
**In our code:** `apps/web/lib/list-filters.ts`.

### Pages by cursor, not by number
**What:** lists have "Older" instead of "page 1, 2, 3". The link says "continue after this deposit".
**Why:** new deposits arrive all the time. With numbered pages, everything shifts down when one
arrives, so page 2 repeats a row you already saw. Continuing after a known record can't repeat or
skip any.

### Totals are never added across assets
**What:** the overview shows "125 XLM" and "40 USDC" separately, not one number.
**Why:** adding them needs an exchange rate, which changes every second and is somebody's opinion.
The database adds whole numbers of the smallest unit, so each total is exact.
**In our code:** `GET /v1/deposit-totals`.

### A secret shown once
**What:** a new API key or webhook secret appears one time. After you press "Done", nobody can show it
again, not even us.
**Analogy:** a hotel safe code you choose at the desk: the hotel can reset it, but cannot tell it to you.
**Why:** if the dashboard could show it later, so could anyone who got into your account. Losing it is
no disaster: make a new one and revoke the old one.
**In our code:** `apps/web/components/developers/secret-dialog.tsx`. The secret lives only in that
dialog's memory, and the dialog refuses to close before you confirm you stored it.

### Signing in again for sensitive actions
**What:** creating an API key asks for your password if you signed in more than 10 minutes ago.
**Why:** if someone finds your laptop open, or steals an old session cookie, they still cannot make a
key that keeps working after you sign out.

### Rotating a secret without missing a message
**What:** for up to 24 hours after a rotation, each webhook carries two signatures: one made with the
old secret, one with the new.
**Why:** your server can switch at any moment in that time, and every message still checks out. If the
old secret leaked, choose "Now" and it stops at once.

### Two-factor authentication (2FA)
**What:** signing in needs two things: your password (something you know) and a 6-digit code from an
app on your phone (something you have). The code changes every 30 seconds.
**Analogy:** a bank locker that needs both your key and the bank's key.
**Why:** passwords leak. With 2FA, a leaked password alone opens nothing.
**How the app knows the code:** the QR code gives your phone a secret that our server also has. Both
mix it with the current time and get the same 6 digits, so the phone needs no internet.
**Backup codes** are for the day you lose the phone: each works once.

### Roles, and why one owner must always remain
**What:** each member has one role (owner, admin, developer, operator, viewer) that decides what they
may do. Only owners can make or remove owners, and the last owner cannot leave.
**Why:** people should have only the access their work needs, so a mistake or a stolen account does
less damage. Without any owner, nobody could ever manage the organization again.
**In our code:** the dashboard explains what you may not do, but the API and the database refuse it.
Hiding a button is a courtesy, not security.

### The audit log
**What:** a list of who did what and when, which nobody can edit, not even an owner.
**Analogy:** the visitors' book at a security desk, written in ink.
**Why:** when something looks wrong, you can find out what happened, and nobody can hide it.

### Accessibility (WCAG, axe)
**What:** people who use only a keyboard, a screen reader or large text can use the dashboard too. WCAG
is the international rule book for this; "AA" is the level most laws and companies ask for. Axe is a
program that checks a page against the rules a computer can judge.
**Analogy:** a ramp next to the stairs. It is built for wheelchairs, and everyone with a suitcase uses it.
**Why:** a finance team works in this screen all day, and larger customers often ask for it before they
buy. Many of the fixes help everyone, like the cursor returning to where you were after a dialog closes.
**What it does not prove:** axe finds only part of the problems. A person who uses a screen reader finds
the rest, so we say "checked automatically", not "certified".
**In our code:** `apps/web/e2e/accessibility.spec.ts`.

### Asking the network for a balance
**What:** Centrava can ask Stellar "how much does this vault hold?" and gets two things back: the amount
and the ledger number it was true for.
**Analogy:** a bank statement. "Balance: 500" says little; "Balance on 5 March: 500" can be checked
against your own books for 5 March.
**Why the ledger number matters:** payments arrive all the time. If we compared the network's balance
from now with our records from a few seconds ago, we would see differences that are not real.
**Simulation:** we ask a Stellar node to run the token's `balance` function without recording anything.
It costs nothing and needs no key, so it fits our rule of never holding keys.
**A failed question is not a zero:** if the node cannot answer, we report an error. Showing 0 would look
like the money is gone.
**In our code:** `packages/stellar/src/chain/rpc-balance-reader.ts`.

### The reconciliation job
**What:** a background job that compares each vault's real balance with our ledger and writes down the
result.
**Analogy:** an accountant who counts the cash drawer. They wait until every receipt of the day is in
the book, then compare the drawer with the book. If they differ, they do not change the book. They
write a report with the exact difference.
**Why it waits:** the balance may already include a payment that our indexer has not read yet. Comparing
too early would raise a false alarm.
**"I could not check" is its own answer:** if the network does not answer or the indexer is behind, the
run ends as `incomplete` or `failed` with a reason. It never says "matched" without having compared.
**What it catches:** a posting for money that never arrived, or a withdrawal that the node forgot to tell
us about. Each side looks healthy alone; only the comparison shows the problem.

### Lease and fence (when a worker dies halfway)
**What:** a worker that takes a job gets a *lease*: "mine for 60 seconds", renewed while it works. If it
dies, the lease runs out and another worker takes the job.
**Analogy:** a library book with a due date. If you do not renew it, someone else may borrow it.
**Why a fence too:** a worker can be frozen, not dead, and wake up after its job was given away. Each claim
gets a higher number, and the database accepts a result only from the highest one, so the late worker
cannot write anything.
**In our code:** `packages/db/src/reconciliation.ts` (`attempts` is the fence).

### Asking for work and collecting it later
**What:** starting a reconciliation answers at once with "accepted, running". The result comes later: you
ask again with the run's ID, or a webhook tells you.
**Analogy:** a dry cleaner. You get a ticket now and your clothes later; nobody waits at the counter.
**Why:** the comparison may wait up to two minutes for the indexer. A web request held open that long
often breaks, and then you would not know whether the work was done.
**Who may write what:** the API can write only the request. The database refuses if it tries to write a
result, so even a bug in the API cannot produce a false "matched".
**In our code:** `apps/api/src/reconciliation` takes the request, `apps/worker/src/reconciliation` does the
work.

### Alarm floods (why 5,000 problems become one)
**What:** anyone can send tiny payments ("dust") to a public address. If each opened its own alarm, a real
problem would drown among thousands. So after 20 open alarms of one kind for a vault, one collective alarm
counts the rest.
**Analogy:** a post office that gets a sack of junk mail for you. It does not ring your bell 5,000 times;
it leaves one note: "5,000 letters, here is the list."
**What is not lost:** every payment is still in the ledger, and each one is linked to the collective alarm.
Only the number of alarms shrinks.
**Why it keeps collecting until you close it:** otherwise the attacker could refill the queue as fast as
you empty it.
**In our code:** `openOrCollectException` in `packages/db/src/exceptions.ts`.

### Telling only the people concerned
**What:** when our indexer stops, we keep a detailed technical alarm for ourselves and give every affected
organization a short one of its own.
**Analogy:** a power cut. The engineers get the fault report; each household gets "your street has no
power". Nobody is told about other streets, or which cable broke.
**Why in the same transaction:** either the stop and all its notices are saved, or none of them. We can
never stop silently.
**In our code:** `packages/db/src/indexer/halt.ts`.

### "Matched", "different" and "we do not know"
**What:** a reconciliation has three kinds of answer, not two. Either everything is equal, or something
differs, or nothing could be compared (for example because our reader was behind).
**Analogy:** a smoke detector with an empty battery is silent. Silence then does not mean "no fire".
**Why it matters:** if the page showed "could not compare" like "all good", people would trust a check that
never happened. So it says: "This says nothing about whether your balances match."
**In our code:** `Outcome` in `apps/web/components/operations/reconciliation.tsx`.

### Where to look when a balance is wrong
**What:** if a balance matched on Monday and differs on Tuesday, the cause lies between the two. The page
finds the last match and links to exactly the deposits and outflows after it.
**Analogy:** you lost your keys. You had them at the bakery, so you search from the bakery onwards, not the
whole city.
**A common harmless cause:** the vault already held money before you added it. Centrava records only what
came later, so that old money is the difference.
**In our code:** `SinceLastMatch` in the same file.

### What an SDK adds to an API
**What:** a small library that calls our API for the customer's developer. Instead of building web requests
by hand, they write `centrava.customers.create({ … })`, and their editor knows every field.
**Analogy:** the API is a bank counter with forms; the SDK is a clerk who fills in the forms correctly.
**Why it matters:** the hard parts (retries, paging, exact money, checking signatures) are written once, by
us, and tested. Every customer would otherwise write them again, and some would get them wrong.
**In our code:** `packages/sdk`.

### When the answer gets lost
**What:** a program asks for a new customer, our server creates it, and then the connection breaks. The
program does not know whether it worked. The SDK asks again with the same *idempotency key*, and the server
recognises the key and returns the first answer instead of creating a second customer.
**Analogy:** you post an order with number 57 and hear nothing. You send order 57 again. The shop sees the
number and does not ship twice.
**The exception:** a webhook secret is shown only once and we do not keep the answer, so that call is not
repeated. The developer gets an error and looks at the list first.
**In our code:** `packages/sdk/src/transport.ts`; the proof is "a lost answer" in
`apps/api/test/integration/sdk.test.ts`.

### Why a forgotten filter is an error
**What:** if a developer asks for the deposits of customer `undefined` (a bug in their code), many libraries
drop the empty filter and return the deposits of *everyone*. Our SDK stops with an error.
**Analogy:** a clerk asked for "the file of …" with no name should ask again, not hand over the whole cabinet.
**In our code:** `packages/sdk/src/query.ts`.

### Contract tests
**What:** the SDK's own tests use a pretend server, which is fast but only as right as our idea of the API.
Contract tests run the SDK against the real API and a real database, so the two cannot drift apart.
**In our code:** `apps/api/test/integration/sdk.test.ts`.

### Documentation that cannot quietly go wrong
**What:** documentation usually becomes wrong without anyone noticing: a command changes and the page does not.
We connect the pages to the code. The API reference and the error list are generated from it. A test reads the
commands out of the quick start and runs them, from sign-up to a credited deposit. Another check follows every link inside our own pages and repository.
**Analogy:** a recipe book whose recipes are cooked after every change. If one fails, we hear it before the reader does.
**In our code:** `apps/web/e2e/docs-quick-start.spec.ts` and `apps/docs/scripts/check-links.ts`.

### Why the API pages have no "try it" button
**What:** many documentation sites let you paste your API key and send a request from the page. Ours does not.
**Why:** an API key opens your business's data. If people get used to pasting it into web pages, one day they paste
it into a false one. The pages show a command to run in your own terminal instead.
**In our code:** `playground: { enabled: false }` in `apps/docs/components/api-operation.tsx`.

### Saving a webhook and its work together
**What:** a webhook can arrive twice, and our program can crash halfway. The example shop saves two things in one
database transaction: the event's ID, and the work it causes (a new payment). Either both are saved or neither.
**Why it is safe:** if it arrives twice, the ID is already there and nothing happens. If the program crashes in the
middle, nothing was saved, Centrava gets no "OK" and sends it again.
**Analogy:** a shopkeeper who writes the receipt number and the sale on the same line, in one stroke. A second copy
of the receipt is recognised at once.
**In our code:** `receive()` in `examples/merchant-node/src/store.ts`.

### Webhooks are news, the ledger is the truth
**What:** the shop does not add up webhooks to know a balance. It asks Centrava's ledger. The webhook only says
"something happened, look".
**Why:** a message can be late or lost. A total built from messages would then be wrong, and nobody would notice.
**In our code:** `GET /users/:id` in `examples/merchant-node/src/app.ts`.

### Why a brand colour should have one job
**What:** petrol appears only on things you can press and on what is measured. Green, amber and red appear only for
statuses.
**Why:** when a colour is used everywhere, the eye learns nothing from it. When it has one job, a page is understood
before it is read. This is also why the dashboard has no gradients or glow: they draw attention to nothing.
**In our code:** `packages/ui/src/tokens.ts`; the rules are in `docs/design/design-system.md` §0.

### The double line under a total
**What:** accountants draw one line above a sum and a double line under it when it has been checked and is final.
**Why we use it:** the overview shows what the network holds, what our ledger says, and the difference. The double
line says: these two were compared, to the last unit.
**In our code:** `ComparedTotals` in `apps/web/components/operations/overview.tsx`.

### Charts and whole days
**What:** "the last 7 days" can mean "exactly 168 hours ago until now", or "today and the six days before". The first
gives a chart whose first bar is half a day, which looks like a bad day although it is not.
**What we do:** a bar is always a whole UTC day (or hour), and the total above the chart covers the same days.
**In our code:** `barStarts` in `apps/web/lib/deposit-chart.ts`; the API adds up with `interval=day` in PostgreSQL, so
that thousands of deposits need not travel to the browser.

### An alarm must be tested like code
**What:** an alert is a small program: "if the indexer is more than 60 ledgers behind for 5 minutes, write to me".
**What can go wrong:** if it asks for a number that nobody measures, it never fires, and that looks exactly like "all is
well". One of our alerts had such a mistake for weeks: Prometheus had silently renamed a label.
**What we do:** each alert has a test with invented numbers, and every night a real server stops its indexer and must
receive the message. On the dashboards "no data" is grey, never green, for the same reason.
**In our code:** `infra/monitoring/alerts.test.yml`, `scripts/check-monitoring.ts`.

### A backup is only real after a restore
**What:** a backup is a copy of the data. Whether it works is known only when somebody has restored it.
**What our test found:** the safety copy made before a restore could get the same file name as the backup being
restored, and overwrite it, and it could delete the oldest backup, perhaps the one needed. Nobody would have seen that
by reading the backup files; the test that really loses data and brings it back did.
**In our code:** `scripts/check-selfhost.sh`, every night.

### Why speed is measured on a full database
**What:** a database index is like the index of a book: without it, PostgreSQL reads every page to find one line.
**Why it hides:** with two customers, reading everything is instant, so slow code looks fast. We fill a test database
with 50,000 customers and 100,000 deposits and measure there. That is how we found that each deposit loaded every
customer of the business to find one: 15 payments per second instead of 153.
**p95:** 95 of 100 requests are at least this fast. An average hides the few people who wait; p95 shows them.
**In our code:** `pnpm test:performance`; `loadVolume` in `packages/db/src/testing/volume.ts`.

### Why a browser needs to be told what is allowed
**What:** a Content-Security-Policy is a list the server sends with a page: only these scripts may run, no other site
may show this page in a frame.
**Why:** if an attacker ever gets a script into a page, the browser refuses to run it, because it does not carry the
random number (the "nonce") made for this one request. It is a second lock behind the first.
**A lesson from our review:** our document said we had this, and we did not. A security document is a claim. A test
turns it into a fact: now every browser test fails if a page breaks the policy.
**In our code:** `apps/web/lib/security-headers.ts`, `apps/web/e2e/support/test.ts`.

### "Done" needs evidence
**What:** a Definition of Done is a list of promises written before the work. At the end each one needs a proof that
somebody else can repeat: a test, a measurement or a recording. "I believe it works" does not count.
**What our check found:** two promises that everybody thought were kept were not. The documents said that every log line has
a trace ID, and none had. And "the indexer survives a crash" was tested by simulating failures inside it, never by killing
the real program.
**In our code:** [MVP acceptance](../product/mvp-acceptance.md); the crash test in
`apps/indexer/test/integration/local-network.test.ts`.

### Trace ID
**What:** a number that travels with a request from one company's system to the next, in the header `traceparent`. Each
system writes it in its logs.
**Why:** a customer says "my call at 10:42 failed". With the same number in their logs and in ours, both look at the same
request. Our own request ID does this too, but only inside Centrava.
**In our code:** `packages/observability/src/request-tracing.ts`.
