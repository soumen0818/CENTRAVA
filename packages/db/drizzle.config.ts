// drizzle-kit configuration, used only to *generate* migrations from the schema
// (`pnpm db:generate`, `pnpm db:new-migration`). Migrations are *applied* by our own runner
// (src/migrate.ts, `pnpm db:migrate`), which adds locking and verification.
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/schema/index.ts",
  out: "./migrations",
  strict: true,
  verbose: true,
});
