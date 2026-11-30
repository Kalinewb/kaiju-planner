// The one way to copy text. navigator.clipboard only exists over https and on localhost,
// so on a plain-http home network the browser's older copy command does the work.
// The text is often an access token: never log it or put it in an address.

/**
 * True only if the text really was copied. Pass `field`, a read-only field on screen that holds
 * the text, to have it left selected for copying by hand when this returns false.
 * Call it straight from the click: some browsers refuse to copy once anything else was waited for.
 */
export async function copyText(text: string, field?: HTMLTextAreaElement | null): Promise<boolean> {
  if (navigator.clipboard) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* refused: try the older way */ }
  }
  return copySelected(text, field ?? null);
}

function copySelected(text: string, shown: HTMLTextAreaElement | null): boolean {
  const focused = document.activeElement as HTMLElement | null;
  const field = shown ?? hiddenField(text);
  try {
    selectAll(field);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (!shown) { field.remove(); focused?.focus({ preventScroll: true }); }
  }
}

/** Puts the cursor in the field with all of its text selected. */
export function selectAll(field: HTMLTextAreaElement): void {
  field.focus({ preventScroll: true });
  field.select();
  field.setSelectionRange(0, field.value.length); // iPhones and iPads need the explicit range
}

/** A read-only field nobody sees, only there to be selected. */
function hiddenField(text: string): HTMLTextAreaElement {
  const field = document.createElement('textarea');
  field.value = text;
  field.readOnly = true;
  field.setAttribute('aria-hidden', 'true');
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px'; // 16px: iPhones do not zoom in
  document.body.appendChild(field);
  return field;
}
