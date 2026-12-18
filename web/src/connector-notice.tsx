// Settings → Claude Code access: a plain notice when a connector that connected lately is older than this planner
// expects. It gives one command that saves the newest connector over the old file, so no new token is needed.
// A connection set up by hand ignores that file: the notice then says to move to a new token and revoke the old one,
// because the server keeps a note per token and only revoking (or that token connecting with a current connector) clears it.
import { useState } from 'react';
import { NODE_NEEDED, guessShell, updateCommand } from '../../shared/connect.ts';
import type { Shell } from '../../shared/connect.ts';
import type { OldConnectors } from './api.ts';
import { api } from './api.ts';
import { CopyButton } from './copy-button.tsx';
import { fmtDate, useAsync } from './ui.tsx';

const SHELLS: { id: Shell; label: string; app: string }[] = [
  { id: 'posix', label: 'macOS or Linux', app: 'Terminal' },
  { id: 'powershell', label: 'Windows', app: 'PowerShell (not Command Prompt)' },
];

/** Nothing on screen unless an old connector was used lately (and nothing while it loads or if the check fails: it is only a hint). */
export function ConnectorNotice() {
  const r = useAsync<OldConnectors>(() => api.oldConnectors(), []);
  return Array.isArray(r.data?.old) ? <OldConnectorNotice old={r.data!.old} /> : null; // anything else (a failed or odd answer) shows nothing
}

export function OldConnectorNotice({ old }: { old: OldConnectors['old'] }) {
  const [shell, setShell] = useState<Shell>(() => guessShell(navigator.userAgent));
  if (old.length === 0) return null;
  const names = old.map((o) => `“${o.name}”`).join(', ');
  const cmd = updateCommand(shell, location.origin);
  return (
    <div role="status" aria-labelledby="connector-old" className="mb-3 rounded-lg bg-warn-soft p-3 text-sm">
      <p id="connector-old" className="mb-2 break-words text-warn"><strong>{old.length === 1 ? 'The Claude Code connection' : 'Some Claude Code connections'} for {names} {old.length === 1 ? 'is' : 'are'} out of date.</strong></p>
      <p className="mb-2">It still works, but an older saved copy can leave out newer details in what Claude Code sees. {old.length === 1 ? `It last connected ${fmtDate(old[0].last_used)}. ` : ''}Paste the command below on the computer that has Claude Code, then close Claude Code and open it again. You do not need a new token. This notice goes away once Claude Code has used the new connector (reload this page to check).</p>
      <fieldset className="mb-1 flex flex-wrap items-center gap-x-4">
        <legend className="font-medium">Which computer has Claude Code?</legend>
        {SHELLS.map((s) => (
          <label key={s.id} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="update-shell" className="!w-auto" checked={shell === s.id} onChange={() => setShell(s.id)} /> {s.label}
          </label>))}
      </fieldset>
      <p className="mb-2">Open <strong>{SHELLS.find((s) => s.id === shell)!.app}</strong>, paste the command and press Enter. It needs <strong>Node.js {NODE_NEEDED} or newer</strong> and replaces only the saved connector file in the <code>.kaiju-planner</code> folder in your home folder.</p>
      <CopyButton key={shell} className="mb-2 min-h-11" load={() => cmd}>Copy command</CopyButton>
      <pre tabIndex={0} role="group" aria-label="The command to update the connector" className="max-h-32 select-all overflow-y-auto whitespace-pre-wrap break-all rounded bg-panel p-2 text-xs">{cmd}</pre>
      <p className="mt-2 mb-1 font-medium">Still showing after you opened Claude Code again?</p>
      <p className="mb-1">Then the connection was set up by hand, and Claude Code keeps running the copy inside the folder you downloaded, not the file above. Either update the downloaded copy of <code>mcp/server.ts</code> and open Claude Code again, or move to a new connection:</p>
      <ol className="list-decimal space-y-1 pl-5">
        <li>Create a new token further down on this page and paste its full connect command.</li>
        <li>Remove the old connection: open {SHELLS.find((s) => s.id === shell)!.app} in the folder where you first set it up and run <code className="break-all">claude mcp remove kaiju-planner --scope local</code> (a connection made for one folder is used before the pasted one).</li>
        <li>When Claude Code works with the new token, press <strong>Revoke</strong> next to {names} in the list below. Anything else still using {old.length === 1 ? 'that token' : 'those tokens'} stops working, and this notice goes away.</li>
      </ol>
    </div>
  );
}
