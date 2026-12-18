// The one command that connects Claude Code to this planner (Settings shows it with a new token).

/** Where the planner serves its own mcp/server.ts: this one fixed file, and nothing else. */
export const CONNECTOR_PATH = '/mcp/server.ts';
/** Oldest Node.js major version that can run that file. */
export const NODE_NEEDED = 24;
/** How that file begins, and its last line. The command keeps a download only when it has both. */
export const CONNECTOR_START = '// Kaiju Planner MCP server';
export const CONNECTOR_END = '// End of the Kaiju connector';

/**
 * The connector sends this header with every request. Its value is CONNECTOR_REVISION as written in mcp/server.ts
 * (test/connector-version.test.ts keeps the two equal). Bump both when a connector change makes an older saved copy
 * miss something (a new answer field, say): Settings then tells the owner to save the connector again.
 * An older connector sends no header at all. The header is optional: a request without it works as it always did.
 */
export const CONNECTOR_HEADER = 'x-kaiju-connector';
export const CONNECTOR_REVISION = 1;
/** A connector counts as "connected recently" when its token was used in the last this-many days. */
export const CONNECTOR_RECENT_DAYS = 7;

export type Shell = 'posix' | 'powershell';

/** A first guess from the browser. The person can switch: Claude Code may be on another computer. */
export const guessShell = (userAgent: string): Shell => (/windows/i.test(userAgent) ? 'powershell' : 'posix');

/** True when the page, and so the token, crosses a network without encryption. */
export const sendsUnencrypted = (protocol: string, hostname: string): boolean =>
  protocol === 'http:' && !/^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/i.test(hostname);

/**
 * One line to paste: check Claude Code and Node, download the connector, register it for every folder (replacing
 * an earlier registration of the same name), then let Claude Code start it once. KAIJU_CHECK makes that one start
 * contact the planner, which is how Settings knows it worked. The token is only given to "claude mcp add";
 * "claude mcp get" would print it again, so its output is hidden. That start runs from the connector's own folder,
 * so an older connection made by hand in the current folder is not started instead (it is left as it is).
 * The saved file ends in .mts so Node reads it the same way whatever else is in the home folder.
 * The download goes to a temporary file, which replaces the saved connector only if it is complete and really is the
 * connector (not, say, a sign-in page answered with 200). Anything else stops the line before Claude Code is touched,
 * so an earlier connector and connection survive it.
 */
export function connectCommand(shell: Shell, origin: string, token: string): string { return build(shell, origin, token); }

/**
 * The same download and checks as connectCommand, but it only replaces the saved connector file and leaves the
 * Claude Code connection (and so the token) alone. For a connector that is out of date and was connected with the
 * connect command: that connection runs this saved file, so no token is needed and Claude Code reads the new file
 * when it next starts. A connection made by hand (`claude mcp add ... -- node <clone>/mcp/server.ts`) runs the cloned
 * copy instead and ignores this file: the Settings notice says so in plain words (web/src/connector-notice.tsx).
 */
export const updateCommand = (shell: Shell, origin: string): string => build(shell, origin, null);

function build(shell: Shell, origin: string, token: string | null): string {
  const url = `'${origin}${CONNECTOR_PATH}'`;
  const add = `claude mcp add --scope user kaiju-planner --env 'KAIJU_URL=${origin}' --env 'KAIJU_TOKEN=${token ?? ''}'`;
  const remove = 'claude mcp remove --scope user kaiju-planner';
  const start = 'claude mcp get kaiju-planner';
  const noClaude = 'Claude Code was not found. Install it on this computer and paste this command again.';
  const noCurl = 'The program curl was not found. Install curl on this computer and paste this command again. Claude Code was not changed.';
  const noDownload = 'Could not download from your planner. Check that this computer can open it in a web browser, then paste this command again. Claude Code was not changed.';
  const notConnector = 'What arrived was not the complete Kaiju connector: the download was cut off, or another page (such as a sign-in page) answered instead of your planner. Check that this computer reaches your planner without an extra sign-in, then paste this command again. Claude Code was not changed.';
  const noReplace = 'Could not save the connector in the .kaiju-planner folder in your home folder. Read the message above, fix that and paste this command again. Claude Code was not changed.';
  const noAdd = 'Claude Code could not save the connection. Read the message above.';
  const done = token === null ? 'Done. Close Claude Code and open it again so it uses the new connector.' : 'Done. Go back to your planner: it shows Connected when this worked.';
  const tooOld = `Kaiju needs Node.js ${NODE_NEEDED} or newer. Get it from https://nodejs.org and paste this command again.`;
  if (shell === 'powershell') {
    // Works in Windows PowerShell 5.1 (no "&&"). '--' is quoted so PowerShell passes it on to claude.
    const discard = 'Remove-Item -Force -ErrorAction SilentlyContinue -LiteralPath $t';
    return [
      ...(token === null ? [] : [`if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { throw '${noClaude}' }`]),
      '$v = 0', '$v = [int](node -p "parseInt(process.versions.node)")', `if ($v -lt ${NODE_NEEDED}) { throw '${tooOld}' }`,
      '$d = "$HOME\\.kaiju-planner"', '$t = "$d\\server.mts.download"', discard,
      // A failed cmdlet does not end a ";" line by itself, even with -ErrorAction Stop: only "throw" does.
      `try { New-Item -ItemType Directory -Force -ErrorAction Stop $d | Out-Null; Invoke-WebRequest -UseBasicParsing -ErrorAction Stop -Uri ${url} -OutFile $t } catch { Write-Host $_; ${discard}; throw '${noDownload}' }`,
      // [string] turns a missing or empty file into '', which does not match.
      `if ([string](Get-Content -Raw -ErrorAction SilentlyContinue -LiteralPath $t) -notmatch '\\A${CONNECTOR_START}[\\s\\S]*\\n${CONNECTOR_END}\\s*\\z') { ${discard}; throw '${notConnector}' }`,
      `try { Move-Item -Force -ErrorAction Stop -LiteralPath $t -Destination "$d\\server.mts" } catch { Write-Host $_; ${discard}; throw '${noReplace}' }`,
      ...(token === null ? [`Write-Host '${done}'`] : [
      // If "claude mcp add" cannot even start, the exit code must not be left over from the Node.js check.
      `${remove} *> $null`, '$global:LASTEXITCODE = 1', `${add} '--' node "$d\\server.mts"`,
      `if ($LASTEXITCODE -ne 0) { throw '${noAdd}' }`,
      'Push-Location $d', "$env:KAIJU_CHECK = '1'", `${start} | Out-Null`, 'Remove-Item Env:KAIJU_CHECK', 'Pop-Location', `Write-Host '${done}'`,
      ]),
    ].join('; ');
  }
  const file = '"$HOME/.kaiju-planner/server.mts"';
  const fresh = '"$HOME/.kaiju-planner/server.mts.download"';
  return [
    ...(token === null ? [] : [`{ command -v claude >/dev/null || { echo '${noClaude}'; false; }; }`]),
    `{ node -e 'process.exit(parseInt(process.versions.node) >= ${NODE_NEEDED} ? 0 : 1)' || { echo '${tooOld}'; false; }; }`,
    `{ command -v curl >/dev/null || { echo '${noCurl}'; false; }; }`,
    'mkdir -p "$HOME/.kaiju-planner"',
    `{ rm -f ${fresh}; curl -fsSL ${url} -o ${fresh} || { rm -f ${fresh}; echo '${noDownload}'; false; }; }`,
    `{ { head -n 1 ${fresh} | grep -q '^${CONNECTOR_START}' && tail -n 1 ${fresh} | grep -q '^${CONNECTOR_END}'; } 2>/dev/null || { rm -f ${fresh}; echo '${notConnector}'; false; }; }`,
    `{ mv -f ${fresh} ${file} || { rm -f ${fresh}; echo '${noReplace}'; false; }; }`,
    ...(token === null ? [`echo '${done}'`] : [
    `{ ${remove} >/dev/null 2>&1; ${add} -- node ${file} || { echo '${noAdd}'; false; }; }`,
    `(cd "$HOME/.kaiju-planner" && KAIJU_CHECK=1 ${start} >/dev/null)`,
    `echo '${done}'`,
    ]),
  ].join(' && ');
}
