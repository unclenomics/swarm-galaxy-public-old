import { isElementOfAnyWindow } from "./ownerWindow";

/** Forms whose typing must never reach a chat. */
export const PRIVATE_FORM_SELECTOR =
  '[data-v2-item-type="secret_request"], [data-tool-request="form"]';
/** The list of waiting requests looks after its own fields. */
const OWN_CARE_SELECTOR = "[data-needs-you-list]";
const TEXT_FIELD_SELECTOR = "input, textarea";
/** Typing that goes on has shorter pauses than this. */
const TYPING_PAUSE_MS = 1_000;

const MOVES: ReadonlySet<string> = new Set(["Tab", "Escape", "F6"]);

const cutOff = new WeakSet<Document>();

/**
 * Whether a private form closed under the user's typing, and they have not pressed or moved
 * anywhere since. Until then nothing typed or pasted may be led to the message box.
 */
export const privateTypingWasCutOff = (doc: Document) => cutOff.has(doc);

/** Whether focus is in a private form, also while its answer is on its way. */
export const isInPrivateForm = (element: Element | null) =>
  element !== null && element.closest(PRIVATE_FORM_SELECTOR) !== null;

/**
 * Keeps focus with a form while its answer is on its way and its fields are switched off, so
 * nothing typed meanwhile goes to a chat. Once the form is gone, focus moves on by itself.
 * Returns what a failed answer calls to put the caret back.
 */
export function keepFocusInForm(form: HTMLFormElement | null): () => void {
  const doc = form?.ownerDocument;
  const focused = doc?.activeElement ?? null;
  if (!form || !doc || !form.contains(focused) || form.closest(OWN_CARE_SELECTOR)) return () => {};
  form.focus({ preventScroll: true });
  return () => {
    // Someone who went on writing elsewhere stays there.
    if (!form.isConnected || (doc.activeElement !== form && doc.activeElement !== doc.body)) return;
    const field = focused?.matches("input:enabled, textarea:enabled")
      ? (focused as HTMLElement)
      : (form.querySelector<HTMLElement>('input[type="password"]:enabled') ??
        form.querySelector<HTMLElement>('input:enabled:not([aria-hidden="true"])'));
    field?.focus({ preventScroll: true });
  };
}

/**
 * Holds back the rest of a password when its form expires, is answered elsewhere or is cancelled
 * while the user types. A form the user sent is not cut off.
 */
export function watchPrivateTyping(doc: Document): () => void {
  let field: HTMLInputElement | HTMLTextAreaElement | null = null;
  let quietUntil = 0;
  const observer = new MutationObserver(() => {
    if (field === null || (field.isConnected && !field.disabled)) return;
    forgetField();
    cutOff.add(doc);
    quietUntil = performance.now() + TYPING_PAUSE_MS;
  });
  const forgetField = () => {
    field = null;
    observer.disconnect();
  };
  const release = () => {
    cutOff.delete(doc);
    quietUntil = 0;
  };
  const watchField = (target: HTMLInputElement | HTMLTextAreaElement) => {
    if (field === target) return;
    forgetField();
    release();
    field = target;
    observer.observe(doc, { childList: true, subtree: true, attributeFilter: ["disabled"] });
  };
  const isPrivateField = (target: EventTarget | null) =>
    isElementOfAnyWindow(target) &&
    target.matches(TEXT_FIELD_SELECTOR) &&
    target.closest(PRIVATE_FORM_SELECTOR) !== null &&
    target.closest(OWN_CARE_SELECTOR) === null;
  const onFocus = (event: Event) => {
    if (isPrivateField(event.target)) {
      watchField(event.target as HTMLInputElement | HTMLTextAreaElement);
    } else {
      forgetField();
    }
  };
  /** True when the event belongs to typing that was cut off, which goes on until a pause. */
  const holdBack = (event: Event) => {
    if (!cutOff.has(doc) || performance.now() >= quietUntil) return false;
    quietUntil = performance.now() + TYPING_PAUSE_MS;
    event.preventDefault();
    event.stopImmediatePropagation();
    return true;
  };
  const onKey = (event: KeyboardEvent) => {
    const typesCharacter =
      event.key.length === 1 &&
      ((!event.ctrlKey && !event.metaKey) || event.getModifierState("AltGraph"));
    if (typesCharacter || event.key === "Enter" || event.key === "Backspace") {
      // Enter sends the form, which then goes away because the user is done with it.
      if (!holdBack(event) && event.key === "Enter") forgetField();
      return;
    }
    // A shortcut or a move is the user's own, so what it closes was not cut off.
    if (event.key.length === 1 ? !/^[acvxyz]$/i.test(event.key) : MOVES.has(event.key)) {
      forgetField();
      release();
    }
  };
  const onInput = (event: Event) => {
    if (isPrivateField(event.target)) {
      watchField(event.target as HTMLInputElement | HTMLTextAreaElement);
    }
  };
  const view = doc.defaultView;
  // The window comes first, before the chats' own keyboard shortcuts.
  view?.addEventListener("keydown", onKey, true);
  view?.addEventListener("paste", holdBack, true);
  doc.addEventListener("focusin", onFocus);
  doc.addEventListener("input", onInput, true);
  doc.addEventListener("pointerdown", release, true);
  return () => {
    forgetField();
    release();
    view?.removeEventListener("keydown", onKey, true);
    view?.removeEventListener("paste", holdBack, true);
    doc.removeEventListener("focusin", onFocus);
    doc.removeEventListener("input", onInput, true);
    doc.removeEventListener("pointerdown", release, true);
  };
}
