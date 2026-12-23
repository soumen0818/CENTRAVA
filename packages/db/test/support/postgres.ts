// The test database helper lives in src/testing (also exported as `@centrava/db/testing` for the
// indexer's end-to-end test); integration tests keep importing it from here.
export { startTestDatabase, type TestDatabase } from "../../src/testing/postgres.js";
