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
