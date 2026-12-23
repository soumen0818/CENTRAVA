// The API's tenant database (`centrava_app`, row-level security). Every query on tenant data goes
// through `tenantTx` with the principal's organization and environment (coding-standards.md §3).
import { type AppDatabase, createAppDatabase } from "@centrava/db";
import { type DynamicModule, Global, Inject, Injectable, Module, type OnApplicationShutdown } from "@nestjs/common";
import type { ApiEnv } from "../config/env.js";

/** Injection token for the `AppDatabase`. */
export const APP_DATABASE = Symbol("APP_DATABASE");

@Injectable()
class AppDatabaseCloser implements OnApplicationShutdown {
  constructor(@Inject(APP_DATABASE) private readonly database: AppDatabase) {}

  async onApplicationShutdown(): Promise<void> {
    await this.database.close();
  }
}

@Global()
@Module({})
export class DatabaseModule {
  static register(env: ApiEnv): DynamicModule {
    return {
      module: DatabaseModule,
      providers: [
        {
          provide: APP_DATABASE,
          // Connections open lazily, on the first query.
          useFactory: () => createAppDatabase({ url: env.DATABASE_URL_APP, applicationName: "centrava-api" }),
        },
        AppDatabaseCloser,
      ],
      exports: [APP_DATABASE],
    };
  }
}
