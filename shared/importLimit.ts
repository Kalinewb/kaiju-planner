// How large an export file may be and still be imported. The server enforces it, and Settings warns about it.

export const IMPORT_MAX_MB = 50;
export const IMPORT_MAX_BYTES = IMPORT_MAX_MB * 1024 * 1024;

/** True when a file of this many bytes is more than an import accepts. A file exactly at the limit is accepted. */
export const overImportLimit = (bytes: number, limit: number = IMPORT_MAX_BYTES): boolean => bytes > limit;

/** A size in MB, rounded up to one decimal, so a file just over a limit never reads as the limit itself. */
export const megabytes = (bytes: number): string => `${Math.ceil((bytes / (1024 * 1024)) * 10) / 10} MB`;
