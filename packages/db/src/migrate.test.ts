import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkMigrationFolder, MIGRATIONS_FOLDER, MigrationError } from "./migrate.js";

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function copyOfMigrations(): string {
  const folder = mkdtempSync(join(tmpdir(), "centrava-migrations-"));
  folders.push(folder);
  cpSync(MIGRATIONS_FOLDER, folder, { recursive: true });
  return folder;
}

describe("checkMigrationFolder", () => {
  it("accepts the repository's migrations", () => {
    expect(() => checkMigrationFolder()).not.toThrow();
  });

  it("rejects migrations whose timestamps do not increase (would be skipped by drizzle)", () => {
    const folder = copyOfMigrations();
    const journalPath = join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalPath, "utf8")) as { entries: { when: number }[] };
    const [first, second] = journal.entries;
    if (first === undefined || second === undefined) throw new Error("expected at least two migrations");
    second.when = first.when - 1;
    writeFileSync(journalPath, JSON.stringify(journal));
    expect(() => checkMigrationFolder(folder)).toThrow(MigrationError);
  });
});
