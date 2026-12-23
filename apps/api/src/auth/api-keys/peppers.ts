// Versioned peppers for API key hashes (security-architecture.md §1.2). The pepper lives outside
// the database, so a database dump alone cannot be used to check guessed keys. Each key row records
// the version that hashed it; new keys always use the newest configured version.
import type { ApiEnv } from "../../config/env.js";

export class ApiKeyPeppers {
  private readonly byVersion: ReadonlyMap<number, string>;
  readonly currentVersion: number;

  constructor(env: Pick<ApiEnv, "API_KEY_PEPPER_V1" | "API_KEY_PEPPER_V2">) {
    const entries: [number, string][] = [[1, env.API_KEY_PEPPER_V1]];
    if (env.API_KEY_PEPPER_V2 !== undefined) entries.push([2, env.API_KEY_PEPPER_V2]);
    this.byVersion = new Map(entries);
    this.currentVersion = Math.max(...this.byVersion.keys());
  }

  /** The pepper for a stored key's version; undefined if that version is no longer configured. */
  get(version: number): string | undefined {
    return this.byVersion.get(version);
  }

  /** The pepper new keys are hashed with. */
  current(): { version: number; pepper: string } {
    return { version: this.currentVersion, pepper: this.byVersion.get(this.currentVersion) as string };
  }
}
