// The Tips line: one short, dismissible line the first time a project is opened.
import { useState } from 'react';
import { flagSet, setFlag } from './next-step.ts';
import { searchShortcut } from './phone-header.ts';

// localStorage is looked up inside each call, so a browser that refuses it throws where flagSet and setFlag catch it.
const storage = {
  getItem: (key: string) => localStorage.getItem(key),
  setItem: (key: string, value: string) => localStorage.setItem(key, value),
};

export const tipsKey = (pid: string) => `kaiju-tips-hidden:${pid}`;

/** Every action named here exists: Search is in the top bar, Table and Map are the views on Structure, and Move is a button on each component there. */
export const TIPS = 'Use Search to find anything. Structure shows your components as a Tree, a Table or a Map, and you can move a component inside another one.';

/** The shortcut is only worth naming where there is a keyboard, so touch screens and phones never see it. */
const shortcutHint = () => {
  try { return searchShortcut(navigator.platform, navigator.userAgent); } catch { return 'Ctrl K'; }
};

export function TipsView({ onClose, shortcut }: { onClose: () => void; shortcut: string }) {
  return (
    <div role="note" aria-label="Tips" className="mb-4 flex min-w-0 items-start gap-2 rounded-lg bg-accent-soft px-3 py-1 text-sm print:hidden">
      <p className="min-w-0 flex-1 break-words py-2.5">
        <span className="font-semibold">Tips: </span>{TIPS}
        <span className="max-sm:hidden pointer-coarse:hidden"> Press <kbd className="rounded border border-line px-1 text-xs">{shortcut}</kbd> to search.</span>
      </p>
      <button type="button" className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg hover:bg-sunken" onClick={onClose} aria-label="Close tips" title="Close tips"><span aria-hidden>✕</span></button>
    </div>
  );
}

function ProjectTips({ pid }: { pid: string }) {
  // Read once, so the line goes the moment it is closed even if the browser cannot keep that.
  const [hidden, setHidden] = useState(() => flagSet(storage, tipsKey(pid)));
  if (hidden) return null;
  return <TipsView shortcut={shortcutHint()} onClose={() => { setFlag(storage, tipsKey(pid)); setHidden(true); }} />;
}

export function TipsLine({ pid }: { pid: string }) {
  // Keyed, so moving to another project starts afresh.
  return <ProjectTips key={pid} pid={pid} />;
}
