// Reads the Markdown that shared/brief.ts writes, so it can be drawn as a page.
// Pure: it returns data, never markup. Whatever it does not know stays as plain text.

/** A run of text. A "\n" inside it is a line break. */
export interface Span { text: string; bold?: boolean; italic?: boolean }
/** `done` is set on task boxes only. */
export interface Item { spans: Span[]; done?: boolean; children: Item[] }
export type Block =
  | { type: 'heading'; level: 1 | 2 | 3; spans: Span[] }
  | { type: 'note' | 'paragraph'; spans: Span[] }
  | { type: 'list'; ordered: boolean; start?: number; items: Item[] }
  | { type: 'divider' };

type Style = Omit<Span, 'text'>;

function add(out: Span[], text: string, style: Style = {}) {
  if (!text) return;
  const last = out.at(-1);
  if (last && !last.bold === !style.bold && !last.italic === !style.italic) last.text += text;
  else out.push({ text, ...style });
}

// A marker counts only at a word boundary and next to a word, so expected_result, a**b and __init__ stay as written.
const opens = (s: string, i: number, m: string) =>
  s.startsWith(m, i) && (i === 0 || ' ('.includes(s[i - 1])) && /[^\s]/.test(s[i + m.length] ?? '') && s[i + m.length] !== m[0];
const closes = (s: string, i: number, m: string) =>
  s.startsWith(m, i) && /[^\s]/.test(s[i - 1]) && s[i - 1] !== m[0] && /^[\s.,:;!?)]?$/.test(s[i + m.length] ?? '');

function inline(s: string, style: Style = {}, out: Span[] = []): Span[] {
  let plain = 0;
  for (let i = 0; i < s.length; i++) {
    const m = ['**', '_'].find((x) => opens(s, i, x));
    if (!m) continue;
    let j = i + m.length + 1;
    while (j < s.length && !closes(s, j, m)) j++;
    if (j >= s.length) continue;
    add(out, s.slice(plain, i), style);
    inline(s.slice(i + m.length, j), { ...style, [m === '**' ? 'bold' : 'italic']: true }, out);
    plain = j + m.length;
    i = plain - 1;
  }
  add(out, s.slice(plain), style);
  return out;
}

const FENCE = /^(```|~~~)/;

export function parseBrief(markdown: string): Block[] {
  const blocks: Block[] = [];
  const rows = markdown.split(/\r?\n/);
  // What the next line may add to: the last list item, or the last paragraph or note.
  let item: Item | undefined;
  let text: Extract<Block, { type: 'note' | 'paragraph' }> | undefined;
  const close = () => { item = undefined; text = undefined; };

  const write = (type: 'note' | 'paragraph', spans: Span[]) => {
    if (text?.type !== type) { close(); text = { type, spans: [] }; blocks.push(text); }
    else add(text.spans, '\n');
    for (const { text: t, ...style } of spans) add(text.spans, t, style);
  };
  const listItem = (ordered: boolean, spans: Span[], more: { done?: boolean; start?: number } = {}) => {
    let list = blocks.at(-1);
    if (!item || list?.type !== 'list' || list.ordered !== ordered) {
      close();
      list = { type: 'list', ordered, ...(ordered && { start: more.start }), items: [] };
      blocks.push(list);
    }
    item = { spans, ...(more.done !== undefined && { done: more.done }), children: [] };
    list.items.push(item);
  };
  // The item a plain indented line belongs to: the newest child, else the item itself.
  const newest = () => item && (item.children.at(-1) ?? item);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    let m: RegExpExecArray | null;
    const fence = FENCE.exec(row)?.[1];
    // A fenced block is kept exactly as typed. A fence with no end is just a line.
    const end = fence ? rows.findIndex((r, n) => n > i && r.startsWith(fence)) : -1;
    if (end > i) {
      close();
      blocks.push({ type: 'paragraph', spans: [{ text: rows.slice(i, end + 1).join('\n') }] });
      i = end;
    } else if (!row.trim()) {
      // An indented empty line is a gap inside an item's notes, not the end of the list.
      const into = row && newest();
      if (into) add(into.spans, '\n');
      else close();
    } else if ((m = /^(#{1,3}) (.*)$/.exec(row))) {
      close();
      blocks.push({ type: 'heading', level: m[1].length as 1 | 2 | 3, spans: inline(m[2]) });
    } else if (row.trimEnd() === '---') {
      close();
      blocks.push({ type: 'divider' });
    } else if ((m = /^>(?: (.*))?$/.exec(row))) {
      write('note', inline(m[1] ?? ''));
    } else if ((m = /^- \[([ x])\] (.*)$/.exec(row))) {
      listItem(false, inline(m[2]), { done: m[1] === 'x' });
    } else if ((m = /^- (.*)$/.exec(row))) {
      listItem(false, inline(m[1]));
    } else if ((m = /^(\d+)\. (.*)$/.exec(row))) {
      listItem(true, inline(m[2]), { start: Number(m[1]) });
    } else if (item && (m = /^  - (.*)$/.exec(row))) {
      item.children.push({ spans: inline(m[1]), children: [] });
    } else if (item && /^\s/.test(row)) {
      const into = newest()!;
      add(into.spans, '\n');
      for (const { text: t, ...style } of inline(row.trim())) add(into.spans, t, style);
    } else {
      // Table rows keep their markers too.
      write('paragraph', row.startsWith('|') ? [{ text: row }] : inline(row));
    }
  }
  return blocks;
}
