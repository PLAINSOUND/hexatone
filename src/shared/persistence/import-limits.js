/**
 * Bound text imports before FileReader/JSON parsing can monopolise the tab.
 * library-io.js applies them to every library import.
 */
export const MAX_TEXT_IMPORT_BYTES = 4 * 1024 * 1024;
export const MAX_TEXT_BATCH_BYTES = 32 * 1024 * 1024;
