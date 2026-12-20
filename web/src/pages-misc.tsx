import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KINDS, DOC_SECTIONS } from '../../shared/schema.ts';
import type { Entity } from '../../shared/schema.ts';
import { api, ApiError } from './api.ts';
import type { Experimental, TokenInfo } from './api.ts';
import { deleteForGood, trashLabel } from './purge-confirm.ts';
import type { Question } from './purge-confirm.ts';
import { Button, Card, Confirm, Drawer, Empty, LoadState, PageHeader, StatusBadge, fmtDate, useAsync, useNewest, useUnsaved, wasDeleted, DeletedElsewhere } from './ui.tsx';
import { unsaved } from './unsaved.ts';
import { toast } from './toast.tsx';
import { EntityEditor } from './EntityEditor.tsx';
import { DecisionPanel, decisionMode } from './read-decision.tsx';
import { useProject } from './App.tsx';
import { useScope } from './scope.tsx';
import { ConnectClaude, TOKEN_LEVELS, reason } from './connect-claude.tsx';
import { ConnectorNotice } from './connector-notice.tsx';
import { modelName } from './model-names.ts';
import { freshTokenName } from './token-names.ts';
import { InstallCard, PhoneLinkOn } from './install-card.tsx';
import { PlanCopiesCard } from './plan-copies-card.tsx';
import { HistoryList } from './history-list.tsx';
import { useLinkedItem, useLinkedRead } from './linked-item.ts';
import { LinkedNotice } from './linked-notice.tsx';
import { importChosenFile, importFailed } from './import-message.ts';
import { ExportButtons } from './export-buttons.tsx';
import { DailyCopiesCard } from './daily-copies.tsx';
import { lazyPage } from './lazy-page.tsx';

/** Loaded apart from Settings and the first screen, because the Overview loads the same file; both fetch it only while the switch is on. */
const RoomCard = lazyPage(() => import('./room-card.tsx'), 'RoomCard', null);
import { useInRouterContext, useLocation } from 'react-router-dom';
import { IMPORT_MAX_MB } from '../../shared/importLimit.ts';
import { matchesSearch } from '../../shared/search.ts';
import { applyChoice, subscribeTheme, themeChoice } from './theme.ts';
import type { ThemeChoice } from './theme.ts';

const HELP: Record<string, string> = {
  decision: 'Write down important choices so you can find out later what was decided and why. Nothing is marked decided until you approve it.',
  doc: 'Notes about how the application is built. Store whatever you know. You do not need to understand every detail.',
  debt: 'Things that work for now but may cause trouble later (like a temporary fix).',
};

/** What an empty Decisions, Documentation or Technical debt page says it is for and what to do next (the Add button sits under it). */
const EMPTY: Record<string, string> = {
  decision: 'No decisions yet. Write down your first one so you can find out later what was decided and why.',
  doc: 'No documentation yet. Add a page about how your software is built, so you and Claude can find it again.',
  debt: 'No technical debt yet. Note a quick fix or shortcut here so it is not forgotten.',
};

export function Collection({ kind }: { kind: 'decision' | 'doc' | 'debt' }) {
  const { project } = useProject();
  const scope = useScope();
  const def = KINDS[kind];
  const items = useAsync(() => api.list({ project: project.id, kind }), [project.id, kind]);
  const parts = useAsync(() => api.list({ project: project.id, kind: 'part' }), [project.id]);
  const feats = useAsync(() => api.list({ project: project.id, kind: 'feature' }), [project.id]);
  const phases = useAsync(() => api.list({ project: project.id, kind: 'phase' }), [project.id]);
  // Read first and Chat (Settings → Experimental) decide how a decision opens. Until they are known, it opens as the form, as it always did.
  const exp = useAsync(() => (kind === 'decision' ? api.experimental() : Promise.resolve(null)), [kind]);
  const [open, setOpen] = useState<Entity | 'new' | null>(null);
  const [q, setQ] = useState('');
  const searchBox = useRef<HTMLInputElement>(null);
  useLinkedItem(items.data, open, setOpen, items.reload);
  const linked = useLinkedRead(items, (e) => e.id);
  const opened = useNewest(open && open !== 'new' ? open : undefined, items.data);
  const inScope = (items.data ?? []).filter((e) => !scope.ids || scope.ids.has(e.data.part_id));
  const list = inScope.filter((e) => matchesSearch(e, q));
  const plural = def.plural.toLowerCase();
  const groups = kind === 'doc' ? DOC_SECTIONS.map((s) => ({ name: s, items: list.filter((e) => (e.data.section || 'General') === s) })).filter((g) => g.items.length) : [{ name: '', items: list }];
  const reload = () => { setOpen(null); items.reload(); };
  if (!items.data || !parts.data || !feats.data) return <LoadState error={items.error ?? parts.error ?? feats.error} onRetry={() => { for (const x of [items, parts, feats, phases]) x.reload(); }} />;
  if (!phases.data) return <LoadState error={phases.error} onRetry={phases.reload} />;
  return (
    <>
      <PageHeader title={def.plural} help={HELP[kind]} actions={<Button variant="primary" onClick={() => setOpen('new')}>Add {def.label.toLowerCase()}</Button>} />
      <LinkedNotice state={linked} what={def.label.toLowerCase()} onRetry={items.reload} />
      {inScope.length > 0 && <input ref={searchBox} aria-label={`Search ${plural}`} placeholder={`Search ${plural}`} className="mb-4 max-w-sm" value={q} onChange={(e) => setQ(e.target.value)} />}
      {inScope.length === 0 && (
        <Empty>
          <p role="status">{EMPTY[kind]}</p>
          <Button variant="primary" className="mt-3" onClick={() => setOpen('new')}>Add {def.label.toLowerCase()}</Button>
        </Empty>)}
      {inScope.length > 0 && list.length === 0 && (
        <Empty>
          <p role="status" className="wrap-anywhere">Nothing matches “{q.trim()}”.</p>
          <Button className="mt-3" onClick={() => { setQ(''); searchBox.current?.focus(); }}>Clear search</Button>
        </Empty>)}
      {groups.map((g) => (
        <div key={g.name} className="mb-5">
          {g.name && <h2 className="mb-2 text-sm font-semibold text-muted">{g.name}</h2>}
          <div className="grid gap-3 md:grid-cols-2">
            {g.items.map((e) => {
              // A web address has no spaces: the card must be able to shrink to the screen and break it anywhere.
              return (
                <button key={e.id} onClick={() => setOpen(e)} className="min-w-0 rounded-xl border border-line bg-panel p-4 text-left hover:border-accent">
                  <div className="flex items-start justify-between gap-2"><span className="min-w-0 font-semibold wrap-anywhere">{e.title || 'Untitled'}</span>{e.status && <StatusBadge status={e.status} />}</div>
                  <p className="mt-1 line-clamp-2 text-muted wrap-anywhere">{e.data.description || e.data.purpose || e.data.question || e.data.body || ''}</p>
                  {e.approved && <p className="mt-1 text-xs text-ok">Approved {fmtDate(e.approved_at)}</p>}
                </button>);
            })}
          </div>
        </div>))}
      {open && (() => {
        const editor = (
          <EntityEditor key={open === 'new' ? 'new' : open.id} kind={kind} entity={opened} initial={scope.nodeId ? { part_id: scope.nodeId } : undefined} projectId={project.id} options={{ part: parts.data ?? [], feature: feats.data ?? [], phase: phases.data ?? [] }}
            onSaved={(e) => { if (open === 'new') reload(); else { items.reload(); setOpen(e); } }} onDeleted={reload} />);
        const deleted = wasDeleted(opened, items.data);
        const mode = kind === 'decision' && open !== 'new' && opened ? decisionMode(exp.data?.read_first === true, exp.data?.chat === true, opened) : 'form';
        if (mode !== 'form' && opened) return <DecisionPanel key={opened.id} decision={opened} mode={mode} pid={project.id} editor={editor} deleted={deleted} quick={exp.data?.chat === true && exp.data?.quick_answers === true} onClose={() => setOpen(null)} onAnswered={items.reload} />;
        return (
          <Drawer key={open === 'new' ? 'new' : open.id} title={open === 'new' ? `New ${def.label.toLowerCase()}` : open.title || def.label} onClose={() => setOpen(null)}>
            {deleted && <DeletedElsewhere what={def.label.toLowerCase()} />}
            {editor}
          </Drawer>);
      })()}
    </>
  );
}

export function HistoryPage() {
  const { project } = useProject();
  const h = useAsync(() => api.history(project.id), [project.id]);
  // The project's records, to link each entry to the item it is about while that item exists.
  const items = useAsync(() => api.list({ project: project.id }), [project.id]);
  return (
    <>
      <PageHeader title="Change history" help="Every important change, who made it, and when. Previous approved versions are kept on each feature page." />
      {h.data && items.data
        ? <HistoryList key={project.id} items={h.data} entities={[project, ...items.data]} />
        : <LoadState error={h.error ?? items.error} onRetry={() => { h.reload(); items.reload(); }} />}
    </>
  );
}

/** Asked before a command that was not marked as saved would be lost. */
// The planner keeps at most this many characters of a token's name (`server/auth.ts`); the box stops there and says so.
const TOKEN_NAME_MAX = 60;
const COMMAND_QUESTION = {
  title: 'Have you saved the command?',
  body: 'The Claude Code command for your new token cannot be shown again. To keep it, choose “Keep the command”, copy it and paste it somewhere safe, then press “I have saved it”.',
  stay: 'Keep the command',
  leave: 'Continue and lose it',
};

/** The level list's names, as the sentences say them: "Admin" and "Full" stop at the colon. */
const [DRAFTS_LEVEL, MANAGER_LEVEL, ADMIN_LEVEL, FULL_LEVEL] = TOKEN_LEVELS.map((l) => l.label.split(':')[0]);

/** The levels kept under "Advanced" in the list: the ones that can approve or change settings. */
const ADVANCED_SCOPES = ['admin', 'full'];

function TokenSettings() {
  const t = useAsync(() => api.tokens(), []);
  // Until the person types a name, the box shows one that no token in the list has; what they type is never replaced.
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? freshTokenName((t.data ?? []).map((x) => x.name));
  const setName = setTyped;
  const [scope, setScope] = useState('drafts'); const [fresh, setFresh] = useState<{ id: string; token: string; name: string; scope: string; spent?: boolean } | null>(null); const [err, setErr] = useState('');
  const [understood, setUnderstood] = useState(false);
  const strong = scope === 'admin' || scope === 'full';
  const [revoking, setRevoking] = useState<TokenInfo | null>(null);
  // Leaving Settings, closing the tab or making another token asks first while the command could still be lost.
  // `spent`: Claude Code has connected with it, or its token is gone.
  const unsavedCommand = useUnsaved(!!fresh && !fresh.spent, undefined, COMMAND_QUESTION);
  const spent = () => { setFresh((f) => f && { ...f, spent: true }); t.reload(); };
  // Saved: forget the token, so it is nowhere on screen; the box stays to say when Claude Code connects.
  const saved = () => setFresh((f) => f && { ...f, token: '', spent: true });
  // One request at a time: a second press would replace a command nobody has seen yet.
  const creating = useRef(false);
  const [sending, setSending] = useState(false); // the same fact, for the button to show
  async function create() {
    if (creating.current) return;
    creating.current = true; setSending(true); setErr('');
    try { const r = await api.createToken(name, scope); setFresh({ ...r, name: name.trim().slice(0, TOKEN_NAME_MAX) }); setUnderstood(false); setTyped(null); if (strong) setScope('drafts'); t.reload(); }
    catch (x) { setErr(`Could not create the token, so nothing was made. ${reason(x) && `${reason(x)} `}Press “Create token” to try again. If it keeps failing, check that this computer can reach your planner, then reload this page.`); }
    finally { creating.current = false; setSending(false); }
  }
  // The message is above the list of tokens; bring it into view when the button pressed was far below it.
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (err) alert.current?.scrollIntoView({ block: 'nearest' }); }, [err]);
  async function revoke({ id, name }: TokenInfo) {
    setRevoking(null); setErr(''); // close first, so a second tap cannot send it twice
    try { await api.revokeToken(id); if (fresh?.id === id) setFresh(null); t.reload(); }
    catch (x) { setErr(`Could not revoke “${name}”. ${x instanceof ApiError ? `${x.message} ` : ''}Press Revoke to try again.`); }
  }
  return (
    <Card className="lg:col-span-2"><h2 className="mb-1 font-semibold">Claude Code access (import and manage from your computer)</h2>
      <p className="mb-3 text-sm text-muted">Lets Claude Code on your computer read your projects and add drafts for you to approve: create a token here, then paste the one command it gives you on that computer.</p>
      <p id="token-where" className="mb-3 text-sm text-muted">Easiest on the computer that has Claude Code: open your planner there and create the token.</p>
      <form className="mb-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); unsaved.leave({ by: 'replacing a form', form: unsavedCommand }, create); }}>
        <label htmlFor="token-name" className="w-full font-medium">Token name</label>
        <input id="token-name" aria-label="Token name" aria-describedby="token-name-limit" maxLength={TOKEN_NAME_MAX} className="w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Laptop" />
        {/* Always on the page, so a screen reader announces the words when they appear; hidden while empty. */}
        <p id="token-name-limit" role="status" className="w-full text-sm text-muted empty:hidden">{name.length >= TOKEN_NAME_MAX ? `Names can be up to ${TOKEN_NAME_MAX} characters.` : ''}</p>
        <select aria-label="What this token may do" className="w-full" value={scope} onChange={(e) => { setScope(e.target.value); setUnderstood(false); }}>
          {TOKEN_LEVELS.filter((l) => !ADVANCED_SCOPES.includes(l.scope)).map((l) => <option key={l.scope} value={l.scope}>{l.label}</option>)}
          <optgroup label="Advanced (rarely needed)">
            {TOKEN_LEVELS.filter((l) => ADVANCED_SCOPES.includes(l.scope)).map((l) => <option key={l.scope} value={l.scope}>{l.label}</option>)}
          </optgroup>
        </select>
        <Button variant="primary" disabled={sending || !name.trim() || (strong && !understood)}>{sending ? 'Creating token…' : 'Create token'}</Button>
      </form>
      <p id="token-level-chosen" className="mb-3 break-words text-sm">Chosen level: <strong>{TOKEN_LEVELS.find((l) => l.scope === scope)?.label}</strong></p>
      <p className="mb-3 text-sm text-muted">The recommended level, “{DRAFTS_LEVEL}”, is already chosen. A token with the level “{DRAFTS_LEVEL}” cannot change statuses, comment or delete; one with “{MANAGER_LEVEL}” can. Only an {ADMIN_LEVEL} or {FULL_LEVEL} token can approve or change settings: they are under Advanced in the list, and you should rarely need one.</p>
      {scope === 'manager' && <p className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">With this power Claude can mark things completed, comment, and delete records (including approved ones, never whole projects) and restore them from the Trash. Every status change and deletion needs a stated reason and shows as Claude Code in the history. It still cannot approve, set an issue to Verified or Won't fix, or touch settings, passwords, keys or tokens.</p>}
      {strong && (
        <div role="note" className="mb-3 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">
          <p className="mb-1"><strong>{scope === 'full' ? `A ${FULL_LEVEL} token is the same as giving someone your password.` : `An ${ADMIN_LEVEL} token can do almost everything you can.`}</strong></p>
          <p className="mb-1">Whoever has it can approve anything, mark issues Verified or Won't fix, confirm relationships, create briefs, change settings and the AI key, import files, delete whole projects and empty the Trash (which cannot be undone){scope === 'full' ? <>, <strong>and</strong> change your password and create or revoke tokens</> : <>. It cannot change your password or create, see or revoke tokens</>}.</p>
          <p className="mb-1">Only give it to a tool you trust completely, on a computer you control. For importing and day-to-day updates, a token with the level “{DRAFTS_LEVEL}” or “{MANAGER_LEVEL}” is enough.</p>
          <p className="mb-2">Everything it does is shown in the Change history with this token's name. If something looks wrong, come back here and press <strong>Revoke</strong> next to it: it stops working at once. Changing your password does <strong>not</strong> switch tokens off, so if you change it because something leaked, revoke the tokens here too.</p>
          <label className="flex items-center gap-2"><input type="checkbox" className="!w-auto" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand and I trust the tool I am giving this to</label>
        </div>)}
      {err && <div ref={alert} role="alert" className="mb-2 break-words text-bad">{err}</div>}
      <ConnectorNotice />
      {fresh && <ConnectClaude key={fresh.id} tokenId={fresh.id} token={fresh.token} name={fresh.name} scope={fresh.scope} onConnected={spent} onRevoked={spent} onSaved={saved} onDone={() => setFresh(null)} />}
      {t.data && t.data.length > 0 && (
        <ul className="divide-y divide-line text-sm">{t.data.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 py-2"><div><strong>{x.name}</strong> <span className={x.scope === 'admin' || x.scope === 'full' ? 'inline-block rounded bg-bad-soft px-1.5 text-xs text-bad' : x.scope === 'manager' ? 'inline-block rounded bg-warn-soft px-1.5 text-xs text-warn' : 'inline-block rounded bg-sunken px-1.5 text-xs text-muted'}>{TOKEN_LEVELS.find((l) => l.scope === x.scope)?.label}</span>
            <div className="text-muted">created {fmtDate(x.created_at)} · {x.last_used ? `last used ${fmtDate(x.last_used)}` : 'never used'}</div></div>
            <Button variant="danger" onClick={() => setRevoking(x)}>Revoke</Button></li>))}</ul>)}
      {t.data?.length === 0 && !fresh && <p className="text-sm text-muted">No tokens yet.</p>}
      {!t.data && <LoadState error={t.error === null ? null : `Could not load your access tokens. ${t.error} Check your connection, then press Try again.`} onRetry={t.reload} />}
      {revoking && (
        <Confirm danger title="Revoke this token?" confirmLabel="Revoke"
          body={<>
            <p className="break-words">Anything using “{revoking.name}” stops working at once. To connect it again you will need a new token.</p>
            <p className="mt-2 break-words text-sm text-muted">Level: {TOKEN_LEVELS.find((l) => l.scope === revoking.scope)?.label ?? revoking.scope}. Created {fmtDate(revoking.created_at)}.</p>
          </>}
          onConfirm={() => revoke(revoking)} onCancel={() => setRevoking(null)} />
      )}
    </Card>
  );
}

function AiSettings() {
  const st = useAsync(() => api.aiStatus(), []);
  const [key, setKey] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [removing, setRemoving] = useState(false);
  const a = st.data;
  const run = async (b: { apiKey?: string; enabled?: boolean; model?: string }, ok: string) => { setErr(''); setMsg(''); try { await api.aiSettings(b); setMsg(ok); setKey(''); st.reload(); } catch (x) { setErr((x as Error).message); } };
  return (
    <Card className="lg:col-span-2"><h2 className="mb-1 font-semibold">Claude planning assistant (optional)</h2>
      <p className="mb-3 text-sm text-muted">The planner works fully without it. When on, Claude asks questions and makes <strong>suggestions</strong>. It cannot approve, complete, or change anything. You decide what to keep.</p>
      <div className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-sm text-warn">
        <strong>What leaves your server:</strong> the messages you write to the assistant plus a summary of the current project (definition, components, feature names and descriptions) go to Anthropic to get an answer.
        <strong> The key:</strong> it is stored in this app's database file on your server and never shown in the browser again. Anyone who can read the database or a backup of it could read it, so use a key with a spending limit and delete it here if you stop using the assistant.
      </div>
      {!a && <LoadState error={st.error === null ? null : `Could not load the assistant settings. ${st.error} Check your connection, then press Try again.`} onRetry={st.reload} />}
      {a && (
        <div className="grid gap-4 md:grid-cols-2">
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); run({ apiKey: key }, 'Key saved. Now switch the assistant on.'); }}>
            <label htmlFor="aikey" className="font-medium">Anthropic API key</label>
            <p className="text-xs text-muted">Create one at console.anthropic.com. This is separate from a Claude subscription and is billed by use. {a.hasKey && <>Saved key ends in <code>{a.keyHint}</code>.</>}</p>
            <input id="aikey" type="password" autoComplete="off" placeholder={a.hasKey ? 'Paste a new key to replace it' : 'sk-ant-…'} value={key} onChange={(e) => setKey(e.target.value)} />
            <div className="flex flex-wrap gap-2"><Button variant="primary" disabled={!key.trim()}>Save key</Button>{a.hasKey && <Button type="button" variant="danger" onClick={() => setRemoving(true)}>Remove key</Button>}</div>
          </form>
          <div className="space-y-2">
            <label className="flex items-center gap-2 font-medium"><input type="checkbox" className="!w-auto" checked={a.enabled} disabled={!a.hasKey} onChange={(e) => run({ enabled: e.target.checked }, e.target.checked ? 'Assistant switched on.' : 'Assistant switched off.')} /> Use the Claude assistant</label>
            <label htmlFor="aimodel" className="block font-medium">Model</label>
            <select id="aimodel" value={a.model} onChange={(e) => run({ model: e.target.value }, 'Model saved.')}>{a.models.map((m) => <option key={m} value={m}>{modelName(m)}</option>)}</select>
            <p className="text-xs text-muted">Sonnet is the usual choice. Haiku is cheaper and quicker; Opus is the most capable and costs more.</p>
          </div>
        </div>)}
      {err && <div role="alert" className="mt-2 text-bad">{err}</div>}{msg && <div role="status" className="mt-2 text-ok">{msg}</div>}
      {removing && (
        <Confirm danger focusCancel title="Remove the Anthropic API key?" confirmLabel="Remove key"
          body={<p className="break-words">The key is deleted from this planner and cannot be shown again, and the assistant switches off. Your saved conversations stay. To use the assistant again you will need to paste a key.</p>}
          onConfirm={() => { setRemoving(false); run({ apiKey: '' }, 'Key removed and assistant switched off.'); }} onCancel={() => setRemoving(false)} />
      )}
    </Card>
  );
}

/** Says what happened to the switch that was just pressed, right under that switch, so it is seen on a phone however far down the list it is. */
type SwitchNote = { id: keyof Experimental; text: string; bad: boolean } | null;
// Only the Experimental card provides this; a switch drawn on its own has nowhere to put a message.
const SwitchNoteOf = createContext<{ note: SwitchNote } | null>(null);
function SwitchMessage({ id }: { id: keyof Experimental }) {
  const here = useContext(SwitchNoteOf);
  if (!here) return null;
  const mine = here.note?.id === id ? here.note : null;
  // The status region is on the page before it has words, so a screen reader announces them when they arrive. An alert is announced as it appears.
  return (
    <>
      <div role="status" className="break-words pb-1 pl-8 text-ok empty:hidden">{mine && !mine.bad ? mine.text : ''}</div>
      {mine?.bad && <div role="alert" className="break-words pb-1 pl-8 text-bad">{mine.text}</div>}
    </>
  );
}

export function TeamPageSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>AI team page.</strong> For people who run an AI build loop on a project: adds an “AI team” page to each project, showing what each AI helper is doing and how much the loop has used. Turning it off deletes the last update it received.</span>
      </label>
      <SwitchMessage id="team_page" />
    </>
  );
}

export function TeamLiveSwitch({ on, teamPage, busy, onChange }: { on: boolean; teamPage: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className={`flex min-h-11 items-start gap-3 py-2.5 ${teamPage ? 'cursor-pointer' : ''}`}>
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer disabled:cursor-default" checked={teamPage && on} disabled={busy || !teamPage} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>AI team right now:</strong> the AI team page updates every 30 seconds and shows what each helper is doing at this moment. Needs the AI team page turned on too.
          {!teamPage && <span className="block text-sm text-muted">Turn on the AI team page first.</span>}</span>
      </label>
      <SwitchMessage id="team_live" />
    </>
  );
}

export function ChatSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Chat.</strong> Adds a Chat page, first in each project’s menu: your AI team’s questions become cards you answer with one tap, and you can send Claude Code a message. Turning it off deletes nothing.</span>
      </label>
      <SwitchMessage id="chat" />
    </>
  );
}

export function ReadFirstSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Read first.</strong> Opens a feature as a short page you can read, with an Edit button for the form. Turning it off brings back the form as the first view.</span>
      </label>
      <SwitchMessage id="read_first" />
    </>
  );
}

export function FourPlacesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Four places.</strong> Show each project as four places (Chat, Progress, Issues and Project) with a bottom bar on phones. Everything else stays one tap away.</span>
      </label>
      <SwitchMessage id="four_places" />
    </>
  );
}

export function TeamSpendSwitch({ on, teamPage, busy, onChange }: { on: boolean; teamPage: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className={`flex min-h-11 items-start gap-3 py-2.5 ${teamPage ? 'cursor-pointer' : ''}`}>
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer disabled:cursor-default" checked={teamPage && on} disabled={busy || !teamPage} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>AI team spend by day:</strong> shows what each AI helper spent on each of the last 7 days, on the AI team page. Needs the AI team page turned on too.
          {!teamPage && <span className="block text-sm text-muted">Turn on the AI team page first.</span>}</span>
      </label>
      <SwitchMessage id="team_spend" />
    </>
  );
}

export function ChatReceiptsSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Read and done marks in Chat:</strong> see when Claude Code has read your reply and when it has acted on it. Works only while Chat is on.</span>
      </label>
      <SwitchMessage id="chat_receipts" />
    </>
  );
}

export function KeepMineSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Keep as mine.</strong> Adds a “Keep as mine” button under each field Claude wrote in an edit form, so the text counts as yours without typing it again.</span>
      </label>
      <SwitchMessage id="keep_mine" />
    </>
  );
}

export function OneProjectListSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>One project list.</strong> Show your projects only on the Overview, with search, and take My projects out of the menu.</span>
      </label>
      <SwitchMessage id="one_project_list" />
    </>
  );
}

export function QuickAnswersSwitch({ on, chat, busy, onChange }: { on: boolean; chat: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className={`flex min-h-11 items-start gap-3 py-2.5 ${chat ? 'cursor-pointer' : ''}`}>
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer disabled:cursor-default" checked={chat && on} disabled={busy || !chat} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Ask Claude Code from a question:</strong> adds Suggest an answer and Explain it more simply to each waiting question in Chat. Each button sends Claude Code a ready-made request, and Claude Code answers in Chat the next time it reads it. Needs Chat turned on too.
          {!chat && <span className="block text-sm text-muted">Turn on Chat first.</span>}</span>
      </label>
      <SwitchMessage id="quick_answers" />
    </>
  );
}

export function LightOrDarkSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Light or dark in Settings:</strong> lets each phone or computer choose Same as this device, Always light or Always dark. The choice stays on that device.</span>
      </label>
      <SwitchMessage id="theme_choice" />
    </>
  );
}

export function OfflineNotesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Write ideas without a connection.</strong> When your planner can't be reached, write ideas down on this device and add them to a project later. To write them while Kaiju can't open at all, install it as an app from an https address.</span>
      </label>
      <SwitchMessage id="offline_notes" />
    </>
  );
}

export function BriefPageSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Brief as a page.</strong> Shows the instructions for Claude Code as a readable page, with Approve as the main button. Editing the text is one press away. What Claude Code receives does not change.</span>
      </label>
      <SwitchMessage id="brief_page" />
    </>
  );
}

export function NextStepSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Next step.</strong> Each project shows what to do next, with one button that takes you there. It shows once you have approved the project's description.</span>
      </label>
      <SwitchMessage id="next_step" />
    </>
  );
}

export function AwaySwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>While you were away.</strong> Shows on the Overview what Claude Code changed since you last looked, on this device.</span>
      </label>
      <SwitchMessage id="away_summary" />
    </>
  );
}

export function BuildOrderSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Build order.</strong> Lets you choose on the Progress page which approved or planned feature gets built first.</span>
      </label>
      <SwitchMessage id="build_order" />
    </>
  );
}

export function PagesFromCodeSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Pages from code.</strong> Claude Code can draw a component’s screens from your plugin’s code, as new pages on its Design tab. It never changes a page that is already there.</span>
      </label>
      <SwitchMessage id="pages_from_code" />
    </>
  );
}

export function PasteListSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Paste a list.</strong> Paste several lines into Quick add and each line becomes its own idea, issue or task. You choose which ones first.</span>
      </label>
      <SwitchMessage id="paste_list" />
    </>
  );
}

export function DailyCopiesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Daily safety copies.</strong> Kaiju keeps the last 7 copies of your projects, made about once a day on your planner, so you can bring a project back as it was. Pictures are not in these copies.</span>
      </label>
      <SwitchMessage id="daily_copies" />
    </>
  );
}

export function WhatChangedSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>What changed.</strong> Is for people who want to see exactly what was edited before approving it again.</span>
      </label>
      <SwitchMessage id="what_changed" />
    </>
  );
}

export function PhoneLinkSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Open on your phone.</strong> Shows a code to scan in Install as an app, so you can open Kaiju on your phone without typing its address.</span>
      </label>
      <SwitchMessage id="phone_link" />
    </>
  );
}

export function PlanCopiesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Read your plans without a connection.</strong> Projects you open are saved on the devices you choose, to read when your planner can't be reached. This works in Kaiju installed as an app from an https address.</span>
      </label>
      <SwitchMessage id="plan_copies" />
    </>
  );
}

export function CommentEditSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Let assistants correct their own comments.</strong> Claude Code can fix a comment it wrote itself. The comment shows “edited”, and the earlier text stays in the Change history. Your comments are never changed.</span>
      </label>
      <SwitchMessage id="comment_edit" />
    </>
  );
}

export function IdeaBoxSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Idea box.</strong> Puts a box on the Overview: type a sentence, press Enter, and it is saved as a new idea. Without a connection it is kept on this device and added later. Press I on the Overview to jump to it.</span>
      </label>
      <SwitchMessage id="idea_box" />
    </>
  );
}

export function IdeaRepliesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Answers to your ideas.</strong> Shows what your AI team decided about each idea you wrote: taken on, set aside with the reason, or a question for you. It needs Claude Code connected with the level “{MANAGER_LEVEL}”.</span>
      </label>
      <SwitchMessage id="idea_replies" />
    </>
  );
}

export function IssuePicturesSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Pictures on issues.</strong> Add screenshots or photos to an issue, so you can show what is wrong instead of describing it. Claude Code can look at them when it reads the issue; connect it again to get this.</span>
      </label>
      <SwitchMessage id="issue_pictures" />
    </>
  );
}

export function TryItSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Try it.</strong> Needs you gets a button that shows the fixes and features Claude Code has finished one at a time, each with what to try. Press “It works”, “Something is wrong” or “Not now”. What you send back waits under Issues for Claude Code.</span>
      </label>
      <SwitchMessage id="try_it" />
    </>
  );
}

export function PlannerRoomSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Room on your planner.</strong> Settings shows how much room your planner has left and how much its old copies take, and the Overview warns you when room runs low. You can remove old copies there; Kaiju always asks first and keeps the newest.</span>
      </label>
      <SwitchMessage id="planner_room" />
    </>
  );
}

export function ShareToSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Send to Kaiju from other apps.</strong> Share text or a link from another app and save it as an idea. Works on Android phones, and on some computers, with Kaiju installed from an https address. iPhones and iPads do not allow it. If Kaiju is already installed, it can take a while to appear; installing it again is quicker.</span>
      </label>
      <SwitchMessage id="share_to" />
    </>
  );
}

export function PrintPlanSwitch({ on, busy, onChange }: { on: boolean; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <>
      <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2.5">
        <input type="checkbox" role="switch" className="mt-0.5 !h-5 !w-5 shrink-0 cursor-pointer" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} />
        <span><strong>Print your plan.</strong> Each project gets a page with the whole plan, to print or save as a PDF.</span>
      </label>
      <SwitchMessage id="print_plan" />
    </>
  );
}

const THEME_CHOICES: [ThemeChoice, string][] = [['auto', 'Same as this device'], ['light', 'Always light'], ['dark', 'Always dark']];

function ThemeChoices() {
  const choice = useSyncExternalStore(subscribeTheme, themeChoice, themeChoice);
  return (
    <Card className="lg:col-span-2">
      <fieldset>
        <legend className="mb-1 font-semibold">Light or dark</legend>
        {THEME_CHOICES.map(([value, label]) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3">
            <input type="radio" name="theme-choice" value={value} className="!h-5 !w-5 shrink-0 cursor-pointer" checked={choice === value} onChange={() => applyChoice(value)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <p className="mt-1 text-sm text-muted">Saved on this phone or computer only. Your other devices keep their own choice.</p>
    </Card>
  );
}

/** Shown only once the settings are read and 'Light or dark in Settings' is on. */
export function ThemeChoiceCard({ settings }: { settings: { data: Experimental | null; error: string | null } }) {
  return !settings.error && settings.data?.theme_choice === true ? <ThemeChoices /> : null;
}

/** An address ending in #experimental scrolls to the Experimental heading and puts the keyboard on it. */
function FocusExperimental({ heading }: { heading: { current: HTMLElement | null } }) {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash !== '#experimental' || !heading.current) return;
    heading.current.scrollIntoView({ block: 'start' });
    heading.current.focus();
  }, [hash, heading]);
  return null;
}

export function ExperimentalSettings() {
  const heading = useRef<HTMLHeadingElement>(null); const routed = useInRouterContext(); // the address is read only where there is one
  const st = useAsync(() => api.experimental(), []);
  const [busy, setBusy] = useState(false); const [note, setNote] = useState<SwitchNote>(null);
  async function save(change: { team_page: boolean } | { chat: boolean } | { read_first: boolean } | { four_places: boolean } | { chat_receipts: boolean } | { team_live: boolean } | { team_spend: boolean } | { theme_choice: boolean } | { brief_page: boolean } | { next_step: boolean } | { away_summary: boolean }, name: string) {
    const on = Object.values(change)[0]; const id = Object.keys(change)[0] as keyof Experimental;
    setBusy(true); setNote(null);
    try { await api.setExperimental(change); setNote({ id, bad: false, text: `${name} switched ${on ? 'on' : 'off'}.${on && 'build_order' in change ? ' Move features on the Progress page, in Next.' : ''}` }); }
    catch (x) { setNote({ id, bad: true, text: `Could not save the change. ${(x as Error).message} Check the switch, then press it again if needed.` }); }
    finally { st.reload(); setBusy(false); }
  }
  const saveSwitch = save as (change: Partial<Experimental>, name: string) => Promise<void>; // the same save, for any one switch
  return (
    <SwitchNoteOf.Provider value={{ note }}><Card className="lg:col-span-2">{routed && <FocusExperimental heading={heading} />}<h2 id="experimental" ref={heading} tabIndex={-1} className="mb-1 font-semibold">Experimental</h2>
      <p className="mb-3 text-sm text-muted">Features that are still being tried out. They are off until you switch them on.</p>
      {st.data && !st.error ? <div className="space-y-2"><TeamPageSwitch on={st.data.team_page} busy={busy} onChange={(team_page) => save({ team_page }, 'AI team page')} /><TeamLiveSwitch on={st.data.team_live} teamPage={st.data.team_page} busy={busy} onChange={(team_live) => save({ team_live }, 'AI team right now')} /><ChatSwitch on={st.data.chat} busy={busy} onChange={(chat) => save({ chat }, 'Chat')} /><ChatReceiptsSwitch on={st.data.chat_receipts} busy={busy} onChange={(chat_receipts) => save({ chat_receipts }, 'Read and done marks')} /><ReadFirstSwitch on={st.data.read_first} busy={busy} onChange={(read_first) => save({ read_first }, 'Read first')} /><FourPlacesSwitch on={st.data.four_places} busy={busy} onChange={(four_places) => save({ four_places }, 'Four places')} /><TeamSpendSwitch on={st.data.team_spend} teamPage={st.data.team_page} busy={busy} onChange={(team_spend) => save({ team_spend }, 'AI team spend by day')} /></div> : <LoadState error={st.error} onRetry={st.reload} />}
      {st.data && !st.error && <div className="mt-2"><KeepMineSwitch on={st.data.keep_mine} busy={busy} onChange={(keep_mine) => saveSwitch({ keep_mine }, 'Keep as mine')} /></div>}
      {st.data && !st.error && <OneProjectListSwitch on={st.data.one_project_list} busy={busy} onChange={(one_project_list) => saveSwitch({ one_project_list }, 'One project list')} />}
      {st.data && !st.error && <QuickAnswersSwitch on={st.data.quick_answers} chat={st.data.chat} busy={busy} onChange={(quick_answers) => saveSwitch({ quick_answers }, 'Ask Claude Code from a question')} />}
      {st.data && !st.error && <LightOrDarkSwitch on={st.data.theme_choice} busy={busy} onChange={(theme_choice) => save({ theme_choice }, 'Light or dark in Settings')} />}
      {st.data && !st.error && <OfflineNotesSwitch on={st.data.offline_notes} busy={busy} onChange={(offline_notes) => saveSwitch({ offline_notes }, 'Write ideas without a connection')} />}
      {st.data && !st.error && <BriefPageSwitch on={st.data.brief_page} busy={busy} onChange={(brief_page) => save({ brief_page }, 'Brief as a page')} />}
      {st.data && !st.error && <NextStepSwitch on={st.data.next_step} busy={busy} onChange={(next_step) => save({ next_step }, 'Next step')} />}
      {st.data && !st.error && <AwaySwitch on={st.data.away_summary} busy={busy} onChange={(away_summary) => save({ away_summary }, 'While you were away')} />}
      {st.data && !st.error && <PrintPlanSwitch on={st.data.print_plan} busy={busy} onChange={(print_plan) => saveSwitch({ print_plan }, 'Print your plan')} />}
      {st.data && !st.error && <BuildOrderSwitch on={st.data.build_order} busy={busy} onChange={(build_order) => saveSwitch({ build_order }, 'Build order')} />}
      {st.data && !st.error && <PagesFromCodeSwitch on={st.data.pages_from_code} busy={busy} onChange={(pages_from_code) => saveSwitch({ pages_from_code }, 'Pages from code')} />}
      {st.data && !st.error && <PasteListSwitch on={st.data.paste_list} busy={busy} onChange={(paste_list) => saveSwitch({ paste_list }, 'Paste a list')} />}
      {st.data && !st.error && <DailyCopiesSwitch on={st.data.daily_copies} busy={busy} onChange={(daily_copies) => saveSwitch({ daily_copies }, 'Daily safety copies')} />}
      {st.data && !st.error && <WhatChangedSwitch on={st.data.what_changed} busy={busy} onChange={(what_changed) => saveSwitch({ what_changed }, 'What changed')} />}
      {st.data && !st.error && <PhoneLinkSwitch on={st.data.phone_link} busy={busy} onChange={(phone_link) => saveSwitch({ phone_link }, 'Open on your phone')} />}
      {st.data && !st.error && <PlanCopiesSwitch on={st.data.plan_copies} busy={busy} onChange={(plan_copies) => saveSwitch({ plan_copies }, 'Read your plans without a connection')} />}
      {st.data && !st.error && <CommentEditSwitch on={st.data.comment_edit} busy={busy} onChange={(comment_edit) => saveSwitch({ comment_edit }, 'Let assistants correct their own comments')} />}
      {st.data && !st.error && <IdeaBoxSwitch on={st.data.idea_box} busy={busy} onChange={(idea_box) => saveSwitch({ idea_box }, 'Idea box')} />}
      {st.data && !st.error && <IdeaRepliesSwitch on={st.data.idea_replies} busy={busy} onChange={(idea_replies) => saveSwitch({ idea_replies }, 'Answers to your ideas')} />}
      {st.data && !st.error && <IssuePicturesSwitch on={st.data.issue_pictures} busy={busy} onChange={(issue_pictures) => saveSwitch({ issue_pictures }, 'Pictures on issues')} />}
      {st.data && !st.error && <TryItSwitch on={st.data.try_it} busy={busy} onChange={(try_it) => saveSwitch({ try_it }, 'Try it')} />}
      {st.data && !st.error && <PlannerRoomSwitch on={st.data.planner_room} busy={busy} onChange={(planner_room) => saveSwitch({ planner_room }, 'Room on your planner')} />}
      {st.data && !st.error && <ShareToSwitch on={st.data.share_to} busy={busy} onChange={(share_to) => saveSwitch({ share_to }, 'Send to Kaiju from other apps')} />}
    </Card></SwitchNoteOf.Provider>
  );
}

export function SettingsPage() {
  const [cur, setCur] = useState(''); const [next, setNext] = useState(''); const [again, setAgain] = useState(''); const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const [changing, setChanging] = useState(false); const changeLock = useRef(false);
  const [imp, setImp] = useState(''); const [importing, setImporting] = useState(false); const importLock = useRef(false); const file = useRef<HTMLInputElement>(null);
  const status = useAsync(() => api.authStatus(), []);
  const experimental = useAsync(() => api.experimental(), []);
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-4 lg:grid-cols-2">
        <TokenSettings />
        <PhoneLinkOn.Provider value={experimental.data?.phone_link === true}><InstallCard /></PhoneLinkOn.Provider>
        {experimental.data?.plan_copies === true && <PlanCopiesCard />}
        <Card><h2 className="mb-2 font-semibold">Change password</h2>
          <form className="space-y-2" onSubmit={async (e) => {
            e.preventDefault(); if (changeLock.current) return; // a second press while sending sends nothing
            setMsg(''); setErr('');
            if (next !== again) { setErr('The two new passwords are not the same. Nothing was changed. Type them again.'); return; }
            changeLock.current = true; setChanging(true);
            try { await api.changePassword(cur, next); setMsg('Password changed. Other devices were logged out.'); setCur(''); setNext(''); setAgain(''); } catch (x) { setErr((x as Error).message); }
            finally { changeLock.current = false; setChanging(false); }
          }}>
            <label htmlFor="current-password" className="block font-medium">Current password</label>
            <input id="current-password" type="password" aria-label="Current password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} />
            <label htmlFor="new-password" className="block font-medium">New password</label>
            <input id="new-password" type="password" aria-label="New password" aria-describedby="new-password-hint" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            <p id="new-password-hint" className="text-xs text-muted">At least {status.data?.minPassword ?? 12} characters</p>
            <label htmlFor="repeat-new-password" className="block font-medium">Repeat new password</label>
            <input id="repeat-new-password" type="password" aria-label="Repeat new password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} />
            {err && <div role="alert" className="text-bad">{err}</div>}{msg && <div role="status" className="text-ok">{msg}</div>}
            <Button variant="primary" disabled={changing || !cur || !next || !again}>{changing ? 'Changing…' : 'Change password'}</Button>
          </form>
        </Card>
        <Card><h2 className="mb-2 font-semibold">Export and import</h2>
          <p className="mb-3 text-sm text-muted">Export saves your projects, with their screenshots, into a file you can keep. Import takes files up to {IMPORT_MAX_MB} MB and adds the projects from such a file <strong>as new projects</strong>. It never replaces or merges with what you already have, and a safety copy of your database is saved first.</p>
          <ExportButtons>
            <Button disabled={importing} onClick={() => file.current?.click()}>{importing ? 'Importing…' : 'Import a file…'}</Button>
            <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={async (e) => {
              const input = e.target; const f = input.files?.[0]; if (!f || importLock.current) return;
              importLock.current = true; setImporting(true); setImp('');
              try { setImp(await importChosenFile(f, (d) => api.importFile(d))); } catch (x) { setImp(importFailed(x)); }
              finally { importLock.current = false; setImporting(false); input.value = ''; }
            }} />
            {imp && <p role="status" className="w-full text-sm [overflow-wrap:anywhere]">{imp}</p>}
          </ExportButtons>
          <p className="mt-3 text-xs text-muted">Exports are your own copies, for moving or safekeeping. Keep one somewhere safe, or use your server’s own backups if it has them.</p>
        </Card>
        <AiSettings />
        <ThemeChoiceCard settings={experimental} />
        <ExperimentalSettings />
        <DailyCopiesCard settings={experimental} />
        {experimental.data?.planner_room === true && <RoomCard settings={experimental} />}
      </div>
    </>
  );
}

/** The whole text of a removed comment, behind a button, because the title in the Trash is cut short. */
function FullComment({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-1">
      <button type="button" aria-expanded={open} className="min-h-11 rounded px-1 text-sm text-accent underline" onClick={() => setOpen(!open)}>{open ? 'Hide the whole comment' : 'Show the whole comment'}</button>
      {open && <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{text}</p>}
    </div>
  );
}

/** What the message says after a restore: that it worked and, if a connection has to wait for another deleted record, which one. */
export function restoredSentence(title: string | null | undefined, waiting?: string[]): string {
  const done = `Restored “${title || 'Untitled'}”.`;
  return waiting?.length ? `${done} Still waiting: ${waiting.join(' ')} Restore that from this page too.` : done;
}

export function TrashPage() {
  const rows = useAsync(() => api.trash(), []);
  const ps = useAsync(() => api.list({ kind: 'project' }), []);
  const [err, setErr] = useState('');
  const [asking, setAsking] = useState<Question | null>(null);
  // Rows whose Restore was pressed. The ref answers a second press at once; the state greys the button. A restored row stays in the ref until it leaves the list.
  const restoring = useRef(new Set<string>());
  const [restoringNow, setRestoringNow] = useState<ReadonlySet<string>>(new Set());
  const restore = async (t: { id: string; title?: string | null }) => {
    if (restoring.current.has(t.id)) return;
    restoring.current.add(t.id); setRestoringNow(new Set(restoring.current)); setErr('');
    try {
      const back = await api.restore(t.id);
      toast(restoredSentence(t.title, back.waiting), back.waiting?.length ? { ms: 20000 } : {});
    }
    catch (x) { setErr((x as Error).message); restoring.current.delete(t.id); setRestoringNow(new Set(restoring.current)); }
  };
  const [forGood] = useState(() => deleteForGood({ ask: setAsking, fail: setErr, reload: rows.reload }));
  // The message is at the top of the page; bring it into view when the button was far down a long list.
  const alert = useRef<HTMLDivElement>(null);
  useEffect(() => { if (err) alert.current?.scrollIntoView({ block: 'center' }); }, [err]);
  const name = (id: string | null) => ps.data?.find((p) => p.id === id)?.title ?? '';
  // Project names only label the rows, so a failure to load them does not hide what can be restored.
  if (!rows.data) return <LoadState error={rows.error} onRetry={() => { rows.reload(); ps.reload(); }} />;
  return (
    <>
      <PageHeader title="Trash" help="Everything deleted lands here first: records with their comments, relationships and the links that pointed at them, single comments and relationships you removed, and Planning assistant conversations you cleared. Restore puts it back exactly where it was."
        actions={rows.data.length > 0 && <Button variant="danger" onClick={() => forGood.ask('everything')}>Empty trash</Button>} />
      {asking && <Confirm danger title={asking.title} confirmLabel={asking.confirmLabel} body={<p className="[overflow-wrap:anywhere]">{asking.body}</p>} onConfirm={forGood.confirm} onCancel={forGood.cancel} />}
      {err && <div ref={alert} role="alert" className="mb-3 text-bad [overflow-wrap:anywhere]">{err}</div>}
      {rows.data.length === 0 ? <Empty>The trash is empty.</Empty> : <Card className="!p-0"><ul className="divide-y divide-line">{rows.data.map((t) => (
        <li key={t.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="min-w-0"><div className="font-medium [overflow-wrap:anywhere]">{t.title || 'Untitled'} <span className="text-xs font-normal text-muted">{trashLabel(t.kind)}{t.kind !== 'project' && name(t.project_id) ? ` · ${name(t.project_id)}` : ''}</span></div>
            <div className="text-xs text-muted">Deleted by {t.deleted_by} · {fmtDate(t.deleted_at)}{t.reason ? ` · ${t.reason}` : ''}</div>
            {t.full_text && !t.title.includes(`“${t.full_text.replace(/\s+/g, ' ').trim()}”`) && <FullComment text={t.full_text} />}</div>
          <div className="flex gap-2"><Button variant="primary" disabled={restoringNow.has(t.id)} aria-busy={restoringNow.has(t.id) || undefined} onClick={() => restore(t)}>{restoringNow.has(t.id) ? 'Restoring…' : 'Restore'}</Button>
            <Button variant="ghost" onClick={() => forGood.ask(t)}>Delete for good</Button></div>
        </li>))}</ul></Card>}
    </>
  );
}
