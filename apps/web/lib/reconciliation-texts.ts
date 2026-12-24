// What a reconciliation result means, for people. A test keeps the reasons identical to the API's.

/** Why nothing was compared, and what to do. */
export const STATUS_REASONS = {
  indexer_behind: "Centrava had not read the network far enough within 2 minutes. Try again in a few minutes.",
  indexer_halted: "Centrava has stopped reading the network. Whoever runs this installation must act first.",
  balance_unreadable: "The network did not answer with a balance. Try again in a few minutes.",
  nothing_to_reconcile:
    "None of the chosen destinations accepts the chosen assets. Choose others, or compare everything.",
  internal_error:
    "Something went wrong in Centrava. Try again; if it happens again, tell whoever runs this installation.",
} as const;

/** Things to look at that do not change the result. */
const FLAGS: Record<string, string> = {
  suspense_debit_balance: "More left suspense than ever entered it.",
  unclassified_outflow_credit_balance: "More outflows were explained than ever happened.",
  customer_debit_balance: "At least one customer's balance is below zero.",
  suspense_aged: "A deposit has been in suspense for more than 7 days.",
  unclassified_outflow_aged: "An outflow has been unexplained for more than 7 days.",
};

/** A flag this version does not know is still shown, by its name. */
export const flagText = (flag: string) => (Object.hasOwn(FLAGS, flag) ? FLAGS[flag] : flag.replaceAll("_", " "));
