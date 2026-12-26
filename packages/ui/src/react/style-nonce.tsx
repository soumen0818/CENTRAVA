"use client";

import { setNonce } from "get-nonce";
import { useLayoutEffect } from "react";

/**
 * Lets menus and dialogs work under a strict Content-Security-Policy. While one is open, Radix adds a
 * small <style> that stops the page behind it from scrolling; without the nonce the browser blocks it.
 * Render it once, in the root layout, with the nonce of the page's policy.
 */
export function StyleNonce({ nonce }: { readonly nonce: string | undefined }) {
  // In the browser only: on the server this module is shared by the requests of all visitors.
  useLayoutEffect(() => {
    if (nonce !== undefined) setNonce(nonce);
  }, [nonce]);
  return null;
}
