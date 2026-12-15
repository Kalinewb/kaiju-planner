import { useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';

/** Where the arrow keys take a tab list: Left/Right step (and wrap round), Home and End jump. Null for any other key. */
export function nextTab(key: string, index: number, count: number): number | null {
  if (count < 1) return null;
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** The ids that tie each tab to the panel it shows. */
export const tabId = (base: string, value: string) => `${base}-tab-${value}`;
export const tabPanelId = (base: string) => `${base}-panel`;

interface TabsProps<V extends string> {
  /** What a screen reader calls the list, for example "View". */
  label: string;
  /** From React's useId, so each list has its own ids. */
  idBase: string;
  items: { value: V; label: ReactNode }[];
  value: V;
  onChange: (value: V) => void;
  className?: string;
  tabClass: (selected: boolean) => string;
}

/** A row of tabs that switch what the page below shows: one Tab stop (on the chosen tab), then Left/Right/Home/End to move. */
export function Tabs<V extends string>({ label, idBase, items, value, onChange, className, tabClass }: TabsProps<V>) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const chosen = Math.max(0, items.findIndex((i) => i.value === value));
  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const to = nextTab(e.key, index, items.length);
    if (to === null) return;
    e.preventDefault();
    onChange(items[to].value);
    buttons.current[to]?.focus();
  }
  return (
    <div role="tablist" aria-label={label} className={className}>
      {items.map((item, i) => (
        <button key={item.value} ref={(el) => { buttons.current[i] = el; }} type="button" role="tab" id={tabId(idBase, item.value)}
          aria-selected={i === chosen} aria-controls={tabPanelId(idBase)} tabIndex={i === chosen ? 0 : -1}
          onClick={() => onChange(item.value)} onKeyDown={(e) => onKeyDown(e, i)} className={tabClass(i === chosen)}>{item.label}</button>))}
    </div>);
}
