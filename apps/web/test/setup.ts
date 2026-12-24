import { afterEach } from "vitest";

// Component tests opt into jsdom with `// @vitest-environment jsdom`; the rest run in Node.
if (typeof window !== "undefined") {
  const { cleanup } = await import("@testing-library/react");
  // Testing Library unmounts between tests only when test globals are on; ours are off.
  afterEach(() => cleanup());

  // jsdom lacks APIs that Radix's positioning and pointer handling use.
  if (!("ResizeObserver" in globalThis)) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  for (const method of ["hasPointerCapture", "setPointerCapture", "releasePointerCapture", "scrollIntoView"] as const) {
    if (!(method in Element.prototype)) {
      Object.defineProperty(Element.prototype, method, { value: () => false, configurable: true });
    }
  }
}
