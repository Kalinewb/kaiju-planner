/** "1 question", "2 questions": the number with the right singular or plural word. */
export function counted(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "1 feature · 1 open task": the line under a component's name. */
export function componentCounts(features: number, openTasks: number): string {
  return `${counted(features, 'feature')} · ${counted(openTasks, 'open task')}`;
}

/** Under a component's figures: it has no features of its own, but some are in the components inside it. */
export function featuresInsideNote(title: string, inside: number): string {
  return `${title} has no features of its own. ${counted(inside, 'feature')} ${inside === 1 ? 'is' : 'are'} in the components inside it. To see ${inside === 1 ? 'it' : 'them'}, tick "Also show what is in the components inside this one" at the top of the page.`;
}
