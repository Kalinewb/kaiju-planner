// Shown right after a token is made: the command to paste (once), and whether Claude Code has connected. After
// "I have saved it" the command and token are gone, and only the connection check stays.
import { useEffect, useRef, useState } from 'react';
import { NODE_NEEDED, connectCommand, guessShell, sendsUnencrypted } from '../../shared/connect.ts';
import type { Shell } from '../../shared/connect.ts';
import { ApiError, api } from './api.ts';
import { CopyButton } from './copy-button.tsx';
import { Button } from './ui.tsx';

const SHELLS: { id: Shell; label: string; app: string }[] = [
  { id: 'posix', label: 'macOS or Linux', app: 'Terminal' },
  { id: 'powershell', label: 'Windows', app: 'PowerShell (not Command Prompt)' },
];
const CHECK_EVERY_MS = 3000;
/** The planner's own words for what went wrong, ready to put before the next step. Anything else (a raw exception) is left out. */
export function reason(x: unknown): string {
  const said = x instanceof ApiError ? x.message.trim() : '';
  return said && !/[.!?]$/.test(said) ? `${said}.` : said;
}
/** What each power level is called: in the list where you choose it, and on the box of the token made with it. */
export const TOKEN_LEVELS = [
  { scope: 'drafts', label: 'Read and add drafts only' },
  { scope: 'manager', label: 'Also change statuses, comment and delete' },
  { scope: 'admin', label: 'Admin: almost everything you can do' },
  { scope: 'full', label: 'Full: everything, including password and tokens' },
];

export function ConnectClaude({ tokenId, token, name, scope, onConnected, onRevoked, onSaved, onDone }: { tokenId: string; token: string; name: string; scope: string; onConnected: () => void; onRevoked?: () => void; onSaved: () => void; onDone: () => void }) {
  const [shell, setShell] = useState<Shell>(() => guessShell(navigator.userAgent));
  const [connected, setConnected] = useState(false);
  const [revoked, setRevoked] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const saved = !token; // the caller forgets the token once the command is marked as saved
  const cmd = connectCommand(shell, location.origin, token);
  // A new box can start below the screen, under the long admin or full warning: bring its top into view
  // and give it the keyboard. Once per token (the caller keys the box by token id), and again when the command
  // is hidden: the box gets much shorter and the pressed button is gone.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView?.({ block: 'start' });
    box.current?.focus({ preventScroll: true });
  }, [saved]);

  // The token gets a "last used" time the first time Claude Code reaches the planner with it.
  useEffect(() => {
    let live = true; let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const mine = (await api.tokens()).find((t) => t.id === tokenId);
        if (!live) return;
        setCheckError(null);
        if (!mine) { setRevoked(true); onRevoked?.(); return; } // revoked somewhere else
        if (mine.last_used) { setConnected(true); onConnected(); return; }
      } catch (x) { if (live) setCheckError(reason(x)); }
      if (live) timer = setTimeout(check, CHECK_EVERY_MS);
    };
    timer = setTimeout(check, CHECK_EVERY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [tokenId]); // one watch per token

  return (
    <div ref={box} tabIndex={-1} role="group" aria-labelledby="connect-new-token" aria-describedby="connect-token-for" className="mb-3 scroll-mt-16 rounded-lg border border-line bg-sunken p-3 text-sm">
      {saved
        ? <p id="connect-new-token" className="mb-2 break-words">The command for your token <strong id="connect-token-for">“{name}”</strong> is now hidden.</p>
        : <>
        <p id="connect-new-token" className="mb-2 rounded bg-warn-soft p-2 text-warn"><strong>Copy this now. It is shown only once</strong> and cannot be read back later.</p>
        <p id="connect-token-for" className="mb-2 break-words">This command is for your new token <strong>“{name}”</strong>, with the level <strong>“{TOKEN_LEVELS.find((l) => l.scope === scope)?.label}”</strong>.</p>
        </>}
      {!saved && <>
        <fieldset className="mb-1 flex flex-wrap items-center gap-x-4">
          <legend className="font-medium">Which computer has Claude Code?</legend>
          {SHELLS.map((s) => (
            <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-2">
              <input type="radio" name="connect-shell" className="!w-auto" checked={shell === s.id} onChange={() => setShell(s.id)} /> {s.label}
            </label>))}
        </fieldset>
        <p className="mb-2">On that computer, open <strong>{SHELLS.find((s) => s.id === shell)!.app}</strong>, paste this command and press Enter. It needs Claude Code and <strong>Node.js {NODE_NEEDED} or newer</strong> (from nodejs.org). It saves one small file from this planner in a <code>.kaiju-planner</code> folder in your home folder and connects Claude Code to it, replacing an earlier connection made this way.</p>
        {sendsUnencrypted(location.protocol, location.hostname) && <p className="mb-2 rounded bg-warn-soft p-2 text-warn">This page uses plain http, so your token travels unencrypted: use https if you reach your planner over the internet.</p>}
        {/* Above the command, and the command box is short, so a phone shows the button without scrolling past it. */}
        <CopyButton key={shell} className="mb-2 min-h-11" load={() => cmd}>Copy command</CopyButton>
        <p className="mb-2">This command contains a secret key, so do not share it. If you did, press <strong>Revoke</strong> next to this token below, then create a new one.</p>
        {/* It scrolls, so it takes the keyboard: arrow keys then reach the rest of the command. */}
        <pre tabIndex={0} role="group" aria-label="The command to paste" className="max-h-32 select-all overflow-y-auto whitespace-pre-wrap break-all rounded bg-panel p-2 text-xs">{cmd}</pre>
      </>}
      {(!saved || connected || revoked) && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button className="min-h-11" variant="ghost" onClick={connected || revoked ? onDone : onSaved}>{connected || revoked ? 'Done' : 'I have saved it'}</Button>
        </div>)}
      <div role="status" className="mt-3 rounded bg-panel p-2">
        {revoked
          ? <p className="text-bad"><strong>This token has been revoked</strong>, so {saved ? 'the command you saved' : 'the command above'} no longer works. Press “Done”, then “Create token” to get a new one.</p>
          : connected
          ? <p className="text-ok"><strong>✓ Connected.</strong> Claude Code reached your planner with this token. Open Claude Code and ask it to “list my Kaiju projects”.</p>
          : <><p><strong>Waiting for Claude Code to connect…</strong></p>
              {saved && <p>Run the command you saved, if you have not yet. Stay on this page to see it connect.</p>}
              <p className="text-muted">Still waiting after a minute? Look for an error where you pasted the command, check that computer can open <span className="break-all">{location.origin}</span>, then start Claude Code and ask it to “list my Kaiju projects”.</p></>}
      </div>
      {!connected && checkError !== null && <p role="alert" className="mt-2 text-bad">Could not check the connection. {checkError && `${checkError} `}It keeps checking on its own. Check that this computer can reach <span className="break-all">{location.origin}</span>, then start Claude Code again, or make a new token.</p>}
    </div>
  );
}
