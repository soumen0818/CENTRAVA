// Better Auth's own log lines, sent through our logger. By default it prints errors to the console with
// everything they carry, and a failed query carries its values: session and reset tokens among them.
import { Logger } from "@nestjs/common";
import type { BetterAuthOptions } from "better-auth";

const logger = new Logger("BetterAuth");

export const authLog: NonNullable<BetterAuthOptions["logger"]> = {
  level: "warn",
  log: (level, message: unknown, ...details: unknown[]) => {
    const error = [message, ...details].find((detail) => detail instanceof Error);
    // Other details are objects made for a console, such as the whole request: left out.
    const line = {
      msg: typeof message === "string" && message !== "" ? message : "error in Better Auth",
      ...(error === undefined ? {} : { err: error }),
    };
    if (level === "error") logger.error(line);
    else logger.warn(line);
  },
};
