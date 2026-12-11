// Build order (experimental): the order of the list is the order approved and planned features are to be built in.
// Kept apart from experimental.ts so the store can use it: experimental.ts imports the store.
import type { DatabaseSync } from 'node:sqlite';
import { getS } from './settings.ts';

export const BUILD_ORDER_KEY = 'exp_build_order';
export const buildOrderIsOn = (db: DatabaseSync) => getS(db, BUILD_ORDER_KEY) === '1';
