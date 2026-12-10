/** "1 question", "2 questions": the number with the right singular or plural word. */
export function counted(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "1 feature · 1 open task": the line under a component's name. */
export function componentCounts(features: number, openTasks: number): string {
  return `${counted(features, 'feature')} · ${counted(openTasks, 'open task')}`;
}
