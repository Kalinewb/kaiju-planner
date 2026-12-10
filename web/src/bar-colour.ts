// The colour of the browser's top bar (and the installed app's title bar). index.html has one tag for
// light and one for dark devices; a light or dark choice made in the app must win over both.

/** The header colour of each look: `--panel` in styles.css. */
export const BAR_COLOURS = { light: '#ffffff', dark: '#1a1a21' } as const;

type Page = { querySelectorAll(selector: string): Iterable<{ setAttribute(name: string, value: string): void }> };

/** With no choice made (anything but light or dark), the tags keep following the device. */
export function paintBar(page: Page, choice: string | undefined): void {
  if (choice !== 'light' && choice !== 'dark') return;
  for (const tag of page.querySelectorAll('meta[name="theme-color"]')) tag.setAttribute('content', BAR_COLOURS[choice]);
}

type Device = { readonly matches: boolean; addEventListener(type: 'change', listener: () => void): void };

type DeviceTag = { getAttribute(name: string): string | null; setAttribute(name: string, value: string): void };
export type DevicePage = { querySelectorAll(selector: string): Iterable<DeviceTag> };

/** The colour each tag in index.html has by itself, by the device look it is for. */
const DEVICE_COLOURS: Record<string, string> = {
  '(prefers-color-scheme: light)': BAR_COLOURS.light,
  '(prefers-color-scheme: dark)': BAR_COLOURS.dark,
};

/** Hands the bar back to the device.
 *  With the page alone: after a choice is dropped, each tag gets its own device colour back.
 *  With the device too: some phones leave the bar behind when they switch by themselves, so while no choice
 *  is made it is painted again. Started once in main.tsx, so it also covers the login and offline screens. */
export function followDeviceBar(page: DevicePage): void;
export function followDeviceBar(page: Page & { documentElement: { dataset: { theme?: string } } }, dark: Device): void;
export function followDeviceBar(page: any, dark?: Device): void {
  if (!dark) {
    for (const tag of (page as DevicePage).querySelectorAll('meta[name="theme-color"]')) {
      const colour = DEVICE_COLOURS[tag.getAttribute('media') ?? ''];
      if (colour) tag.setAttribute('content', colour);
    }
    return;
  }
  dark.addEventListener('change', () => {
    const choice = page.documentElement.dataset.theme;
    if (choice !== 'light' && choice !== 'dark') paintBar(page, dark.matches ? 'dark' : 'light');
  });
}
