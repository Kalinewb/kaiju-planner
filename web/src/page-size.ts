// A page's size as the designer holds it. w stays null until a width is chosen, so the written spec only
// states a width that is really saved. The preview and the Size controls show the usual 340 until then.

export interface PageSize { w: string | null; h: string }

export const DEFAULT_WIDTH = '340';
export const loadSize = (data: Record<string, string>): PageSize => ({ w: data.width || null, h: data.height || '' });
export const shownWidth = (size: PageSize) => size.w ?? DEFAULT_WIDTH;
/** The page fields to save, which are also what the spec is written from. */
export const sizeFields = (size: PageSize) => ({ width: size.w ?? '', height: size.h });
