/** Plain names for the assistant's models. The saved value stays the model id; only what is shown changes. */
const FAMILIES: Record<string, string> = {
  sonnet: 'good balance of quality and cost (recommended)',
  haiku: 'fastest and cheapest',
  opus: 'most capable, costs more',
};

/** "claude-sonnet-5-5" shows as "Sonnet 5.5: good balance of quality and cost (recommended)". An id it does not know is shown as it is, so nothing is hidden. */
export function modelName(id: string): string {
  const m = /^claude-([a-z]+)-(\d+)-(\d+)$/.exec(id);
  const about = m && FAMILIES[m[1]];
  if (!m || !about) return id;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}: ${about}`;
}
