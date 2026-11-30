import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { Entity } from '../../shared/schema.ts';
import type { HistoryItem } from './api.ts';
import { Button, Card, Empty } from './ui.tsx';
import { HISTORY_LIMIT, filterChoices, historyView, timeOfDay } from './history-view.ts';

/** The search box, the filter and the entries under day headings. */
export function HistoryList({ items, entities }: { items: HistoryItem[]; entities: Entity[] }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('');
  if (!items.length) return <Empty>Nothing recorded yet. Changes to this project will show up here.</Empty>;
  const days = historyView(items, { entities, filter, query });
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <input type="search" aria-label="Search the history" placeholder="Search the history…" className="sm:!w-72" value={query} onChange={(e) => setQuery(e.target.value)} />
        <select aria-label="Show which changes" className="sm:!w-56" value={filter} onChange={(e) => setFilter(e.target.value)}>{filterChoices(items).map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>
      </div>
      {items.length >= HISTORY_LIMIT && <p className="mb-3 text-sm text-muted">This page lists the {HISTORY_LIMIT} newest changes. Search and the filter look through these only.</p>}
      {days.length === 0 && <Empty><p role="status">Nothing matches. Try other words, or show everything again.</p><Button className="mt-3" onClick={() => { setQuery(''); setFilter(''); }}>Show everything</Button></Empty>}
      {days.map((day) => (
        <section key={day.key} className="mb-5">
          <h2 className="mb-2 text-sm font-semibold text-muted">{day.heading}</h2>
          <Card>
            <ul className="divide-y divide-line">{day.entries.map((e) => (
              <li key={e.id} className="py-2 first:pt-0 last:pb-0">
                {e.path
                  ? <Link to={e.path} className="flex items-center wrap-anywhere text-accent underline pointer-coarse:min-h-11">{e.text}</Link>
                  : <div className="wrap-anywhere">{e.text}</div>}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                  <span className="rounded bg-sunken px-1.5 py-0.5">{e.label}</span>
                  <span className="min-w-0 wrap-anywhere">{e.who}</span>
                  <span>{e.count > 1 ? 'latest at ' : ''}<time dateTime={e.at}>{timeOfDay(e.at)}</time></span>
                </div>
              </li>))}</ul>
          </Card>
        </section>))}
    </>
  );
}
