// The outline hint in the UI builder names the key that fits the device. No React here, so it is tested without a browser.

export type SelectPlatform = 'mac' | 'desktop' | 'touch';

/** Touch screens first (a phone's primary pointer is coarse), then Mac by its user agent, else any other computer. */
export function selectPlatform(o: { coarse: boolean; userAgent: string }): SelectPlatform {
  if (o.coarse) return 'touch';
  return /\b(Macintosh|Mac OS X)\b/i.test(o.userAgent) ? 'mac' : 'desktop';
}

/** Reads the browser. Falls back to a plain computer where there is no window (tests, server). */
export function currentSelectPlatform(): SelectPlatform {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return 'desktop';
  const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return selectPlatform({ coarse, userAgent: navigator.userAgent });
}

/**
 * The words after "Outline (n) ·". Touch has no way to select several (it needs a held key), so it says only what works:
 * tapping one element. Dragging to reorder is left out there too, because a finger cannot drag these rows.
 */
export function selectHint(platform: SelectPlatform): string {
  if (platform === 'touch') return 'tap an element to select it';
  if (platform === 'mac') return 'drag ⠿ to reorder, hold Cmd and click to select several, or hold Shift and click to select a range';
  return 'drag ⠿ to reorder, hold Ctrl and click to select several, or hold Shift and click to select a range';
}
