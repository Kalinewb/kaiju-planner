import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { KINDS } from '../../shared/schema.ts';
import { api } from './api.ts';
import type { Proposal } from './api.ts';
import { Button, Card, Confirm, PageHeader, useAsync, useUnsaved, LoadState } from './ui.tsx';
import { useProject } from './App.tsx';
import { dismiss as closeToast, toast } from './toast.tsx';
import { offerUndo } from './undo.ts';
import { sendShortcut } from './phone-header.ts';

/** `proposals` keeps its places: a dismissed one becomes null, so the cards after it keep what they know. */
interface Msg { id: string; role: 'user' | 'assistant'; content: string; proposals?: (Proposal | null)[] }
/** Only worth naming where there is a keyboard, so the line is hidden on touch screens and phones (see SendHint). */
const sendKey = () => {
  try { return sendShortcut(navigator.platform, navigator.userAgent); } catch { return 'Ctrl+Enter'; }
};
export function SendHint({ shortcut }: { shortcut: string }) {
  return <p className="mt-1 text-xs text-muted max-sm:hidden pointer-coarse:hidden">{shortcut} sends.</p>;
}
const NOTE = '\n\n[Proposal shown: ';
/** The planner saves "[Proposal shown: names]" at the very end of a reply that had cards. Said plainly, only at that exact place. */
export function plainNote(content: string): string {
  const at = content.lastIndexOf(NOTE);
  if (at < 0 || !content.endsWith(']')) return content;
  const names = content.slice(at + NOTE.length, -1);
  if (!names) return content;
  return `${content.slice(0, at)}\n\nShown here as a draft proposal: ${names}. The card is not shown again. If you saved it, you can find it in Features.`;
}
const label = (k: string) => KINDS.feature.fields.find((f) => f.key === k)?.label ?? k;

function ProposalCard({ p, pid, onDismiss }: { p: Proposal; pid: string; onDismiss: () => void }) {
  const [saved, setSaved] = useState<string | null>(null); const [err, setErr] = useState('');
  // The ref answers at once, before the screen is drawn again, so a double press sends one request.
  const [busy, setBusy] = useState(false); const keeping = useRef(false);
  const shown = Object.entries(p.data).filter(([k]) => k !== 'name');
  async function keep() {
    if (keeping.current) return;
    keeping.current = true; setBusy(true); setErr('');
    try { setSaved((await api.aiAccept(pid, p)).id); }
    catch (x) { setErr(`The draft was not saved. ${(x as Error).message} Press "Keep as a draft feature" to try again.`); }
    finally { keeping.current = false; setBusy(false); }
  }

  return (
    <div className="ai-suggestion mt-2 rounded-xl p-4 text-sm">
      <div className="mb-1 flex items-center justify-between"><span className="rounded bg-ai-soft px-1.5 py-0.5 text-xs font-medium text-ai">AI suggestion: draft feature</span></div>
      <div className="text-base font-semibold">{p.data.name}</div>
      {p.user_said && <p className="mt-1"><span className="text-muted">Based on what you said:</span> “{p.user_said}”</p>}
      <dl className="mt-2 space-y-1">{shown.map(([k, v]) => <div key={k}><dt className="inline text-muted">{label(k)}: </dt><dd className="inline whitespace-pre-wrap">{v}</dd></div>)}</dl>
      {p.unclear_fields.length > 0 && <p className="mt-2 text-warn">Still unclear: {p.unclear_fields.map(label).join(', ')}</p>}
      {p.open_questions.length > 0 && <div className="mt-2"><div className="font-medium">Questions still open</div><ul className="list-disc pl-5">{p.open_questions.map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
      {p.my_suggestions.length > 0 && <div className="mt-2"><div className="font-medium">Claude's own ideas (suggestions only, not part of the feature)</div><ul className="list-disc pl-5">{p.my_suggestions.map((q, i) => <li key={i}>{q}</li>)}</ul></div>}
      <p className="mt-2 text-xs text-muted">Keeping it saves a <strong>draft</strong> with status "Proposed". It is not approved. You can edit it and approve it later.</p>
      {err && <div role="alert" className="mt-2 text-bad">{err}</div>}
      {saved ? <p className="mt-2 text-ok">Saved as a draft. <Link className="underline" to={`/p/${pid}/features/${saved}`}>Open it</Link></p> : (
        <div className="mt-3 flex gap-2">
          <Button variant="primary" disabled={busy} onClick={keep}>{busy ? 'Saving…' : 'Keep as a draft feature'}</Button>
          <Button variant="ghost" disabled={busy} onClick={onDismiss}>Dismiss</Button>
        </div>)}
    </div>
  );
}

export function Assistant() {
  const { project } = useProject();
  // Another project starts afresh, so nothing held on screen can show under it.
  return <Conversation key={project.id} />;
}

function Conversation() {
  const { project } = useProject();
  const st = useAsync(() => api.aiStatus(), []);
  const hist = useAsync(() => api.aiHistory(project.id), [project.id]);
  // What was sent since this page opened. The planner saves it too, under the same ids.
  const [local, setLocal] = useState<Msg[]>([]);
  // Cleared messages stay hidden even if reading the history again fails: `from` is the history read before clearing.
  // A history read after it is the truth, so messages that Undo or the Trash brought back show again.
  const [cleared, setCleared] = useState<{ ids: ReadonlySet<string>; from: Msg[] | null }>({ ids: new Set(), from: null });
  const unsentCount = useRef(0);
  const [text, setText] = useState(''); const [busy, setBusy] = useState(false); const [err, setErr] = useState('');
  const [askClear, setAskClear] = useState(false);
  const clearing = useRef(false); const clearFailure = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  useUnsaved(!!text.trim());
  // Each message once: the saved history sets the order, and the copy held here wins, as it has the proposals.
  const saved: Msg[] = hist.data ?? [];
  const held = new Map(local.map((m) => [m.id, m]));
  const savedIds = new Set(saved.map((m) => m.id));
  const stale = hist.data === cleared.from;
  // The latest read, also one that arrived while the clearing was on its way.
  const latest = useRef(hist.data); latest.current = hist.data;
  const msgs = [...saved.filter((m) => !(stale && cleared.ids.has(m.id))).map((m) => held.get(m.id) ?? m), ...local.filter((m) => !savedIds.has(m.id) && !cleared.ids.has(m.id))];
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, busy]);

  async function send() {
    const m = text.trim(); if (!m || busy) return;
    setBusy(true); setErr(''); setText('');
    const unsent: Msg = { id: `unsent-${++unsentCount.current}`, role: 'user', content: m };
    setLocal((l) => [...l, unsent]);
    try {
      const r = await api.aiChat(project.id, m);
      setLocal((l) => [...l.filter((x) => x !== unsent), { ...unsent, id: r.user_id }, { id: r.reply_id, role: 'assistant', content: r.reply, proposals: r.proposals }]);
    } catch (x) { setErr((x as Error).message); setLocal((l) => l.filter((y) => y !== unsent)); setText(m); }
    finally { setBusy(false); }
  }

  /** If it fails, the question stays open and every message stays on screen. */
  async function clear() {
    if (clearing.current) return;
    clearing.current = true;
    closeToast(clearFailure.current); // the message about an earlier try
    try {
      const r = await api.aiClear(project.id);
      const from = latest.current;
      setCleared((c) => ({ ids: new Set([...c.ids, ...msgs.map((m) => m.id)]), from })); hist.reload(); setAskClear(false);
      if (r.trash_id) offerUndo('Conversation moved to the Trash.', r.trash_id, 'Conversation restored.');
    } catch (x) {
      clearFailure.current = toast(`The conversation was not cleared. ${(x as Error).message} If it keeps happening, reload the page and try again.`, { tone: 'bad' });
    } finally { clearing.current = false; }
  }

  const dismiss = (id: string, n: number) => setLocal((l) => l.map((x) => (x.id === id ? { ...x, proposals: x.proposals!.map((p, i) => (i === n ? null : p)) } : x)));

  if (!st.data) return <LoadState error={st.error} onRetry={() => { st.reload(); hist.reload(); }} />;
  return (
    <>
      <PageHeader title="Planning assistant" help="Talk through an idea with Claude. It asks questions and makes suggestions. It cannot approve or change anything. You decide what to keep."
        actions={msgs.length > 0 && <Button variant="ghost" onClick={() => setAskClear(true)}>Clear conversation</Button>} />
      {!st.data.enabled ? (
        <Card><p className="mb-2">The assistant is switched off. The planner works fully without it.</p><p className="text-sm text-muted">To use it you need your own Anthropic API key. Add it in <Link className="text-accent underline" to="/settings">Settings</Link>, where you can also see what is sent to Anthropic.</p></Card>
      ) : (
        <>
          {!hist.data ? (hist.error
            ? <LoadState error={`Could not load the conversation. ${hist.error} Check your connection, then press Try again.`} onRetry={hist.reload} />
            : <p role="status" className="text-muted">Loading the conversation…</p>
          ) : <>
          <p className="mb-3 rounded-lg bg-sunken px-3 py-2 text-xs text-muted">Your messages and a summary of this project are sent to Anthropic to get an answer. Claude's replies are suggestions, not decisions. Draft proposals that you do not keep disappear when you leave this page.</p>
          <div className="mb-4 space-y-3">
            {msgs.length === 0 && <Card><p className="text-muted">Try: "I want to add a notification system." Claude will ask what you have in mind before suggesting anything.</p></Card>}
            {msgs.map((m) => (
              <div key={m.id} className={m.role === 'user' ? 'ml-8' : 'mr-8'}>
                <div className="mb-0.5 text-xs text-muted">{m.role === 'user' ? 'You' : 'Claude (suggestions only)'}</div>
                <div className={m.role === 'user' ? 'whitespace-pre-wrap rounded-xl bg-accent-soft px-4 py-2.5' : 'whitespace-pre-wrap rounded-xl border border-line bg-panel px-4 py-2.5'}>{m.role === 'assistant' ? plainNote(m.content) : m.content}</div>
                {m.proposals?.map((p, j) => p && <ProposalCard key={j} p={p} pid={project.id} onDismiss={() => dismiss(m.id, j)} />)}
              </div>))}
            {busy && <p className="mr-8 text-sm text-muted" role="status">Claude is thinking…</p>}
            <div ref={end} />
          </div>
          {err && <div role="alert" className="mb-2 rounded-lg bg-bad-soft px-3 py-2 text-sm text-bad">{err}</div>}
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
            <textarea aria-label="Your message" className="min-h-[68px]" placeholder="Describe an idea or answer Claude's question…" value={text} onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
            <Button variant="primary" disabled={busy || !text.trim()}>Send</Button>
          </form>
          <SendHint shortcut={sendKey()} />
          </>}
        </>)}
      {askClear && <Confirm danger title="Clear this conversation?" confirmLabel="Clear" body="The conversation goes to the Trash, where you can restore it. Features you kept as drafts stay." onConfirm={clear} onCancel={() => setAskClear(false)} />}
    </>
  );
}
