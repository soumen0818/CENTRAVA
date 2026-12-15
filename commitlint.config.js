// Conventional Commits (https://www.conventionalcommits.org), checked on every commit by lefthook
// and on every pull request in CI. Example: `feat(ledger): reject unbalanced entries`.
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // Long URLs and DCO trailers (`Signed-off-by:`) must not fail the check.
    "body-max-line-length": [0],
    "footer-max-line-length": [0],
    // Developer Certificate of Origin: commit with `git commit -s` (see CONTRIBUTING.md).
    "trailer-exists": [2, "always", "Signed-off-by:"],
  },
};
