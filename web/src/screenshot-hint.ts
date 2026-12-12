/** The words that tell someone how to add pictures on the Screenshots page, fitted to the device. */

export interface PicturesDevice { platform: string; userAgent: string; touch: boolean }

/** The paste key: Command (⌘V) on Macs, iPhones and iPads (same detection as searchShortcut), Ctrl+V elsewhere. */
function pasteKey(platform: string, userAgent: string): string {
  return /Mac|iPhone|iPad|iPod/.test(`${platform} ${userAgent}`) ? '⌘V' : 'Ctrl+V';
}

/** Touch screens have no keyboard to paste with and nothing to drop from, so they are only told to tap the button. */
export function addPicturesHint({ platform, userAgent, touch }: PicturesDevice): { help: string; drop: string } {
  if (touch) {
    return {
      help: 'What it actually looks like. Tap Add pictures to choose photos or files, then compare them with the design.',
      drop: 'Tap Add pictures to choose photos or files.',
    };
  }
  const key = pasteKey(platform, userAgent);
  return {
    help: `What it actually looks like. Add screenshots (drop files here, choose them, or paste with ${key}) and compare them with the design.`,
    drop: `Drop pictures here, or press ${key} to paste a screenshot.`,
  };
}

/** Reads the browser; a plain computer where there is no window (tests, server). */
export function currentPicturesDevice(): PicturesDevice {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return { platform: '', userAgent: '', touch: false };
  const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return { platform: navigator.platform ?? '', userAgent: navigator.userAgent ?? '', touch };
}
