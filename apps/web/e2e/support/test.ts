// Playwright's `test`, plus one rule for every page of every test: it must respect our
// Content-Security-Policy. A blocked script or style is only a console message otherwise, and the
// page may look right in the test while something on it is broken.
import { test as base, expect } from "@playwright/test";

const violations: string[] = [];

export const test = base.extend<{ policy: undefined }>({
  policy: [
    async ({ browser }, use) => {
      violations.length = 0;
      const watched = new WeakSet<object>();
      const watch = (context: ReturnType<typeof browser.contexts>[number]) => {
        if (watched.has(context)) return;
        watched.add(context);
        context.on("console", (message) => {
          if (message.type() === "error" && /Content.Security.Policy/i.test(message.text())) {
            violations.push(`${message.page()?.url()}: ${message.text()}`);
          }
        });
      };
      for (const context of browser.contexts()) watch(context);
      browser.on("context", watch);
      await use(undefined);
      browser.off("context", watch);
      expect(violations).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };
