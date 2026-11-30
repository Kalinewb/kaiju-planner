// The browser's offer to install Kaiju as an app (Chrome and Edge, only on secure addresses).
// It can arrive before anyone opens Settings, so main.tsx listens for it from the start.

/** The `beforeinstallprompt` event, which TypeScript does not describe. */
export interface InstallOffer extends Event {
  prompt(): Promise<unknown>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

/** `none` means the browser has not offered anything, so there is no button to show. */
export type InstallStep = 'none' | 'offered' | 'asking' | 'installed' | 'declined' | 'failed';

export function createInstall() {
  let offer: InstallOffer | null = null;
  let step: InstallStep = 'none';
  const subs = new Set<() => void>();
  const set = (next: InstallStep) => { step = next; subs.forEach((f) => f()); };
  return {
    step: () => step,
    subscribe: (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; },
    listen(target: EventTarget) {
      target.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault(); // keeps the offer for the button in Settings
        offer = e as InstallOffer;
        set('offered');
      });
      target.addEventListener('appinstalled', () => { offer = null; set('installed'); });
    },
    /** Opens the browser's own install question. Call it straight from the click. Each offer works once. */
    async ask(): Promise<void> {
      const current = offer;
      if (!current) return;
      offer = null;
      set('asking');
      let result: InstallStep;
      try {
        await current.prompt();
        result = (await current.userChoice).outcome === 'accepted' ? 'installed' : 'declined';
      } catch {
        result = 'failed';
      }
      if (step === 'asking') set(result); // a newer offer, or "installed", has the last word
    },
  };
}

export const install = createInstall();
