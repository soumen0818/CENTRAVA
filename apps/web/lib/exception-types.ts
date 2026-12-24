// What each exception type means and what to do about it, for people (ux §5). A test keeps the keys
// identical to the API's types.

export interface ExceptionTypeText {
  readonly label: string;
  /** What happened, and what it means for the money. */
  readonly meaning: string;
  /** What a person should do now. Only things that are possible today. */
  readonly next: string;
}

export const EXCEPTION_TYPES = {
  unmatched_deposit: {
    label: "Unmatched deposit",
    meaning:
      "Money arrived, but the payment did not name one of your customers' active addresses. It is in the ledger, held in suspense, and in nobody's balance.",
    next: "Find out whose payment it is, for example by asking the sender. Assigning it to a customer here is not possible yet, so settle it with them and write down what you did when you close this.",
  },
  unsupported_asset: {
    label: "Token not accepted",
    meaning:
      "A token that this destination does not accept moved in or out. Nothing was added to the ledger and nobody was credited. Often this is a worthless imitation.",
    next: "Do not credit anyone by its name: compare the token contract. If it is a real asset you want, accept it on the destination; only payments after that are credited. Otherwise dismiss this.",
  },
  decode_failed: {
    label: "Unreadable event",
    meaning: "An event of an accepted token could not be read, so a payment may be missing from the ledger.",
    next: "Whoever runs this installation must look at it.",
  },
  indexer_gap: {
    label: "Reading stopped: gap",
    meaning:
      "Centrava stopped reading the network, because some ledgers it still needed are no longer available. Payments after the last ledger read are not recorded.",
    next: "Whoever runs this installation must act. Until then, do not rely on balances shown here. Once reading works again, run a reconciliation to see whether a payment is missing.",
  },
  indexer_reset: {
    label: "Reading stopped: network reset",
    meaning: "The network was reset and started again from nothing. Testnets do this from time to time.",
    next: "Whoever runs this installation must set up the new network. Vaults on the old one no longer exist.",
  },
  reconciliation_discrepancy: {
    label: "Reconciliation discrepancy",
    meaning:
      "What the network says and what the ledger says are not equal. Centrava never changes the ledger by itself.",
    next: "Open the reconciliation run and look at the payments since the last match. If the address already held tokens before you added it here, that amount is the difference: Centrava only records what came later.",
  },
  posting_failed: {
    label: "Payment not processed",
    meaning: "A payment on the network could not be added to the ledger, so a balance here is missing it.",
    next: "Whoever runs this installation must look at it. After the fix, the payment is processed again and appears by itself. Then close this.",
  },
  webhook_dead_letter: {
    label: "Webhook not delivered",
    meaning: "Your endpoint did not accept an event after every attempt, so your system may not know about it.",
    next: "Fix the endpoint, then send the delivery again from the endpoint's page.",
  },
  webhook_endpoint_disabled: {
    label: "Webhook endpoint stopped",
    meaning: "Centrava stopped sending to an endpoint, because it refused events or failed for days.",
    next: "Fix the endpoint, then enable it again on its page.",
  },
  replay_divergence: {
    label: "Record contradicted",
    meaning:
      "Reading an old event again gave different facts than the ones recorded. The record and the ledger were left as they were.",
    next: "Whoever runs this installation must compare the two versions below with the transaction.",
  },
  clawback: {
    label: "Clawback",
    meaning: "The issuer of an asset took tokens back from your destination. The ledger records it as an outflow.",
    next: "Contact the issuer. Decide with your team who carries the loss; customers' balances were not changed.",
  },
} as const satisfies Record<string, ExceptionTypeText>;

export type ExceptionTypeName = keyof typeof EXCEPTION_TYPES;
