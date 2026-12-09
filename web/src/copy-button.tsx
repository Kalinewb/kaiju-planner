// Every "Copy" button in the app. It says "Copied" only when that is true, and otherwise
// shows the text, already selected, to copy by hand.
import { useEffect, useRef, useState } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import { copyText, selectAll } from './clipboard.ts';
import { toast } from './toast.tsx';
import { Button, cx, useLayer, useTabInside } from './ui.tsx';
import { holdFocus } from './panel.ts';
import { isOnTop } from './layers.ts';

type Props = Omit<ComponentProps<typeof Button>, 'onClick' | 'children' | 'type'> & {
  /** The text to copy. Return it directly when it is already on screen, so every browser allows the copy. */
  load: () => string | Promise<string>;
  children: ReactNode;
};

export function CopyButton({ load, children, ...button }: Props) {
  const [copied, setCopied] = useState(false);
  const [byHand, setByHand] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(from: HTMLElement) {
    opener.current = from; setCopied(false);
    let text: string;
    try { const t = load(); text = typeof t === 'string' ? t : await t; }
    catch (x) { toast(`Nothing was copied. ${(x as Error).message}`, { tone: 'bad', ms: 8000 }); return; }
    if (await copyText(text)) setCopied(true); else setByHand(text);
  }
  // Closing it gives the keyboard back to the Copy button (CopyByHand does that as it goes).
  const close = () => setByHand(null);

  return (
    <>
      <Button {...button} type="button" onClick={(e) => copy(e.currentTarget)}>
        {/* Both words share one cell, so the button keeps its width. */}
        <span className="grid">
          <span className={cx('col-start-1 row-start-1', copied && 'invisible')}>{children}</span>
          <span className={cx('col-start-1 row-start-1', !copied && 'invisible')}>Copied</span>
        </span>
      </Button>
      <span role="status" className="sr-only">{copied ? 'Copied' : ''}</span>
      {byHand !== null && <CopyByHand text={byHand} opener={opener.current} onCopied={() => { close(); setCopied(true); }} onClose={close} />}
    </>
  );
}

function CopyByHand({ text, opener, onCopied, onClose }: { text: string; opener: HTMLElement | null; onCopied: () => void; onClose: () => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Tab stays in this box while it is on top (layers.ts).
  useLayer(dialog, opener);
  useTabInside(dialog);
  const [stillRefused, setStillRefused] = useState(false);
  // The keyboard goes into the box now, and back to the button that opened it on the way out, or to where that was taken from.
  useEffect(() => holdFocus<HTMLElement>({ contains: () => false, focus: () => field.current?.focus() }, opener), [opener]);
  useEffect(() => { if (field.current) selectAll(field.current); }, []);
  return (
    // Escape stops here, so it does not also close the panel underneath.
    <div ref={dialog} className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 text-left outline-none enter-layer" role="dialog" aria-modal="true" aria-label="Copy by hand" tabIndex={-1}
      onKeyDown={(e) => { if (e.nativeEvent.isComposing || !isOnTop(dialog.current)) return; if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <div className="enter-question max-h-full w-full max-w-md overflow-y-auto rounded-xl border border-line bg-panel p-5 text-sm text-fg shadow-xl">
        <h2 className="text-lg font-semibold">Copy by hand</h2>
        <p role="alert" className="mt-2">Your browser did not copy the text. It is selected below: <strong>press and hold to copy</strong>, or press Ctrl+C (⌘C on a Mac).</p>
        <textarea ref={field} readOnly rows={8} aria-label="Text to copy" value={text} className="mt-3 break-all font-mono text-xs" />
        {stillRefused && <p role="status" className="mt-2 text-warn">Still not copied. Press and hold the selected text and choose Copy.</p>}
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button type="button" onClick={async () => { setStillRefused(false); if (await copyText(text, field.current)) onCopied(); else setStillRefused(true); }}>Try again</Button>
          <Button type="button" variant="primary" onClick={onClose}>Close</Button>
        </div>
      </div>
    </div>
  );
}
