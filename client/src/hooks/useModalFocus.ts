import { useLayoutEffect, useRef, type KeyboardEvent, type RefObject, type SyntheticEvent } from "react";

function isAvailable(element: HTMLElement | null): element is HTMLElement {
  return Boolean(
    element?.isConnected &&
    !element.matches(":disabled, [aria-disabled='true']") &&
    !element.closest("[hidden], [inert]") &&
    (element.checkVisibility?.({ visibilityProperty: true }) ?? true),
  );
}

function focus(element: HTMLElement | null): boolean {
  if (!isAvailable(element)) return false;
  element.focus();
  return element.ownerDocument.activeElement === element;
}

function tabStops(dialog: HTMLDialogElement): HTMLElement[] {
  return Array.from(
    dialog.querySelectorAll<HTMLElement>("button, input, a[href], select, textarea, [tabindex]"),
  ).filter((element) => element.tabIndex >= 0 && isAvailable(element));
}

export function useModalFocus({
  initialFocus,
  trigger,
  fallback,
  busy,
  onDismiss,
}: {
  initialFocus: RefObject<HTMLButtonElement | null>;
  trigger?: RefObject<HTMLButtonElement | null>;
  fallback?: RefObject<HTMLElement | null>;
  busy: boolean;
  onDismiss: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const active = dialog.ownerDocument.activeElement;
    const opener = trigger?.current ?? (active instanceof HTMLElement ? active : null);
    const fallbackTarget = fallback?.current ?? null;

    // A top-layer dialog must release the page when AuthGate hides its content.
    const syncVisibility = () => {
      if (dialog.closest("[hidden], [inert]")) {
        if (dialog.open) dialog.close();
      } else if (!dialog.open) {
        dialog.showModal();
        if (!focus(initialFocus.current)) focus(titleRef.current);
      }
    };
    syncVisibility();
    const observer = new MutationObserver(syncVisibility);
    for (let ancestor = dialog.parentElement; ancestor; ancestor = ancestor.parentElement) {
      observer.observe(ancestor, { attributes: true, attributeFilter: ["hidden", "inert"] });
    }

    return () => {
      observer.disconnect();
      if (dialog.open) dialog.close();
      // Let React re-enable or remove the opener before trying to focus it.
      queueMicrotask(() => {
        if (dialog.isConnected) return;
        if (!focus(opener)) focus(fallbackTarget);
      });
    };
  }, [initialFocus, trigger, fallback]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    if (!dialog.open) return;
    const active = dialog.ownerDocument.activeElement;
    if (active === titleRef.current || !(active instanceof HTMLElement) ||
        !dialog.contains(active) || !isAvailable(active)) {
      if (!focus(initialFocus.current)) focus(titleRef.current);
    }
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab" || event.altKey || event.ctrlKey || event.metaKey) return;
    const dialog = event.currentTarget;
    if (!dialog.open) return;
    const stops = tabStops(dialog);
    const active = dialog.ownerDocument.activeElement;
    const boundary = event.shiftKey ? stops.at(0) : stops.at(-1);
    if (active !== boundary && stops.some((stop) => stop === active)) return;

    event.preventDefault();
    focus((event.shiftKey ? stops.at(-1) : stops.at(0)) ?? titleRef.current);
  };

  const onCancel = (event: SyntheticEvent<HTMLDialogElement>) => {
    event.preventDefault();
    if (!busy) onDismiss();
  };

  return { dialogRef, titleRef, onKeyDown, onCancel };
}
