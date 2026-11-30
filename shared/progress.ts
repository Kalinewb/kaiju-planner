// The one progress rule: completed features out of all features that are not Rejected.
// Tasks and issues do not count. The project summary and every component use it.
import type { Entity } from './schema.ts';

export interface FeatureProgress { features: number; featuresCompleted: number; progress: number }

export function featureProgress(list: Entity[]): FeatureProgress {
  const counted = list.filter((f) => f.status !== 'Rejected');
  const done = counted.filter((f) => f.status === 'Completed').length;
  return { features: counted.length, featuresCompleted: done, progress: counted.length ? Math.round((done / counted.length) * 100) : 0 };
}

export const NO_FEATURES = 'No features yet';

/** The progress in plain words, for example "3 of 8 features done". */
export const progressText = (done: number, total: number) => total ? `${done} of ${total} feature${total === 1 ? '' : 's'} done` : NO_FEATURES;
