import { useLayoutEffect, useRef } from "react";

/** Native modal focus containment, including effect replay and removal while open. */
export function useNativeDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current;
    const opener = document.activeElement;
    if (el && !el.open) el.showModal?.();
    return () => {
      if (el?.open) el.close();
      const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected && !opener.closest("[inert],[hidden]")
        ? opener : document.querySelector<HTMLElement>(".hb-mark-btn");
      target?.focus({ preventScroll: true });
    };
  }, []);
  return dialog;
}
