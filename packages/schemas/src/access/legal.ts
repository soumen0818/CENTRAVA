// The Terms of Service and the Privacy Policy: which version is in force. The dashboard shows it and
// sends it with a sign-up; the API refuses a sign-up without it and stores it with the account.

/** The date of the version in force. Change it whenever the text of either page changes in meaning. */
export const LEGAL_VERSION = "2026-12-25";

/** The field of `POST /v1/auth/sign-up/email` that says which version the person accepted. */
export const ACCEPTED_TERMS_FIELD = "acceptedTermsVersion";
