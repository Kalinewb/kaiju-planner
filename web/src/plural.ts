/** "1 question", "2 questions": the number with the right singular or plural word. */
export function counted(n: number, one: string, many: string = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
