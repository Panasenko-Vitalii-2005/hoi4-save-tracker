// jsdom implements the open attribute but has no native modal or top layer.
if (typeof HTMLDialogElement !== "undefined" &&
    typeof HTMLDialogElement.prototype.showModal !== "function") {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value(this: HTMLDialogElement) { this.open = true; },
    },
    close: {
      configurable: true,
      value(this: HTMLDialogElement) { this.open = false; },
    },
  });
}

export function tabFromFocus(shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  document.activeElement?.dispatchEvent(event);
  return event;
}

export function requestDialogCancel(dialog: HTMLDialogElement): Event {
  // Escape generates this event in browsers. jsdom does not perform keyboard defaults.
  const event = new Event("cancel", { cancelable: true });
  dialog.dispatchEvent(event);
  return event;
}
