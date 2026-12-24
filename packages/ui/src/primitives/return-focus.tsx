"use client";

import { type RefObject, useEffect, useRef, useState } from "react";

/**
 * Radix gives focus back only to its own `Trigger`. Most dialogs here are opened by code (a button
 * that also resets a form, ⌘K), and focus was lost to the page. This remembers what had focus.
 */
export function useReturnFocus(onCloseAutoFocus?: (event: Event) => void) {
  const opener = useRef<Element | null>(null);
  return {
    opener,
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event);
      const element = opener.current;
      if (event.defaultPrevented || !(element instanceof HTMLElement)) return;
      // Gone (a deleted row, a closed menu) or nothing in particular: leave it to Radix.
      if (!element.isConnected || element === document.body) return;
      event.preventDefault();
      element.focus();
    },
  };
}

/** Rendered inside the content, so it mounts on opening, and reads focus before anything moves it. */
export function RememberOpener({ opener }: { opener: RefObject<Element | null> }) {
  const [focused] = useState(() => document.activeElement);
  useEffect(() => {
    opener.current = focused;
  }, [opener, focused]);
  return null;
}
