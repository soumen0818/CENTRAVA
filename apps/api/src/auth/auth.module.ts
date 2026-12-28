import { type AuthDatabase, createAuthDatabase } from "@centrava/db";
import { type DynamicModule, Inject, Injectable, Module, type OnApplicationShutdown } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { AuditService } from "../audit/audit.service.js";
import { API_ENV, type ApiEnv } from "../config/env.js";
import { RateLimiter } from "../http/rate-limit/rate-limiter.js";
import { AccessGuard } from "./access.guard.js";
import { ApiKeyUsageRecorder } from "./api-keys/api-key-usage.js";
import { AuthController } from "./auth.controller.js";
import { createAuth } from "./better-auth.js";
import { EmailOutbox } from "./email/email-outbox.js";
import { EMAIL_SENDER, type EmailSender, LogEmailSender, SmtpEmailSender } from "./email/email-sender.js";
import { HibpPasswordChecker, type PasswordBreachChecker } from "./password-breach.js";
import { PrincipalResolver } from "./principal-resolver.js";
import { AUTH, AUTH_DATABASE } from "./tokens.js";

@Injectable()
class AuthResources implements OnApplicationShutdown {
  constructor(@Inject(AUTH_DATABASE) private readonly database: AuthDatabase) {}

  async onApplicationShutdown(): Promise<void> {
    await this.database.close();
  }
}

export interface AuthModuleOptions {
  /** Replaces the email sender (tests capture messages instead of sending them). */
  emailSender?: EmailSender | undefined;
  /** Replaces the breached-password checker (tests never call Have I Been Pwned). */
  passwordBreachChecker?: PasswordBreachChecker | undefined;
}

@Module({})
export class AuthModule {
  static register(env: ApiEnv, options: AuthModuleOptions = {}): DynamicModule {
    return {
      module: AuthModule,
      controllers: [AuthController],
      providers: [
        { provide: API_ENV, useValue: env },
        {
          provide: AUTH_DATABASE,
          // Connections open lazily, on the first query.
          useFactory: () =>
            createAuthDatabase({ url: env.DATABASE_URL_AUTH, applicationName: "centrava-api-auth", max: 5 }),
        },
        {
          provide: EMAIL_SENDER,
          useFactory: (): EmailSender =>
            options.emailSender ??
            (env.SMTP_URL === undefined
              ? new LogEmailSender()
              : new SmtpEmailSender(env.SMTP_URL, env.EMAIL_FROM, { requireTls: env.NODE_ENV === "production" })),
        },
        {
          provide: AUTH,
          inject: [AUTH_DATABASE, EmailOutbox, AuditService],
          useFactory: (database: AuthDatabase, email: EmailOutbox, audit: AuditService) =>
            createAuth({
              env,
              database: database.drizzle,
              email,
              audit,
              passwordBreachChecker:
                options.passwordBreachChecker ??
                (env.PASSWORD_BREACH_CHECK === "hibp" ? new HibpPasswordChecker() : undefined),
            }),
        },
        // Not as a class provider: Nest would try to inject the test clock.
        { provide: EmailOutbox, inject: [EMAIL_SENDER], useFactory: (sender: EmailSender) => new EmailOutbox(sender) },
        AuthResources,
        ApiKeyUsageRecorder,
        PrincipalResolver,
        RateLimiter,
        AuditService,
        // Deny by default: every route of the application goes through this guard.
        { provide: APP_GUARD, useClass: AccessGuard },
      ],
      exports: [AUTH, AUTH_DATABASE, AuditService, EmailOutbox],
    };
  }
}
