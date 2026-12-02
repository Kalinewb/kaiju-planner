// The ☰ menu on a phone is a dialog while it is open: it says so to a screen reader, and Tab stays inside it.
// On md and wider the sidebar is part of the page, so none of this applies. No React here, so it is tested without a browser.
import { keepTabInside } from './panel.ts';

/** Tailwind's md starts at 48rem. The two queries are exact complements, so no width (767.3px at a zoom) falls between them. */
export const MD_REM = 48;
export const PHONE_QUERY = `(width < ${MD_REM}rem)`;

/** What the sidebar says about itself: a modal dialog named Menu, only while it is open on a phone. */
export function menuAttrs(open: boolean, phone: boolean): { role?: 'dialog'; 'aria-modal'?: 'true'; 'aria-label'?: string } {
  return open && phone ? { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Menu' } : {};
}

interface Focusable { focus(): void }

/**
 * Where Tab must go so that the keyboard stays in the open phone menu, or null to let the browser move on. It is null when
 * the menu is closed, on a desktop, or when a question, panel or search box is open above the menu: that one owns Tab.
 */
export function menuTab(e: { key: string; shiftKey: boolean }, o: { open: boolean; phone: boolean; covered: boolean }, stops: Focusable[], active: unknown): Focusable | null {
  if (!o.open || !o.phone || o.covered) return null;
  return keepTabInside(e, stops, active);
}
