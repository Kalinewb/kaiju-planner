// "Read your plans without a connection": the two names kept on this device. Small, as the first screen carries it.
export const COPIES = 'kaiju-plan-copies';
/** This device's own choice: there while it keeps plans. */
export const KEEPING = 'kaiju-plan-copies-on';

export const stored = (key: string): boolean => { try { return localStorage.getItem(key) !== null; } catch { return false; } };
export const drop = (...keys: string[]): void => { try { for (const k of keys) localStorage.removeItem(k); } catch { /* storage is blocked: nothing can be removed */ } };
