import { isQuotaError } from '../core/storage';
import { ImportLimitError } from './limits';

/**
 * Plain-language import failure for the Import screen (#272). The old
 * toast interpolated the raw exception — the reported case read
 * "Import failed: AbortError", with no cause and no next step. Every
 * category here says what kind of thing went wrong, that nothing was
 * imported (imports are atomic; see Collection.importAtomically), and
 * what to do next. Raw browser exception names never reach the user.
 */

/** IndexedDB / storage failures where the browser interrupted the save. */
const SAVE_INTERRUPTED = new Set([
  'AbortError',
  'InvalidStateError',
  'TransactionInactiveError',
  'UnknownError',
  'ConstraintError',
  'DataCloneError',
  'VersionError',
  'ReadOnlyError',
]);

/** The file itself could not be read from disk. */
const FILE_UNREADABLE = new Set(['NotReadableError', 'NotFoundError', 'SecurityError']);

function errorName(err: unknown): string {
  return typeof (err as { name?: unknown } | null | undefined)?.name === 'string'
    ? ((err as { name: string }).name as string)
    : '';
}

/**
 * True for the importers' own validation errors, whose messages are
 * already written for the user ("No Anki collection found in this
 * package"). Anything else — a DOMException, a sql.js or JSON parser
 * error, an unexpected TypeError — is mapped to a category instead of
 * being shown raw.
 */
function isPlainImportError(err: unknown): err is Error {
  if (err instanceof ImportLimitError) return true;
  if (!(err instanceof Error) || err.constructor !== Error) return false;
  const message = err.message.trim();
  // A bare exception name ("AbortError") or an empty message is not
  // plain language, whatever class carried it.
  return message.length > 0 && !/^[A-Za-z]+Error$/.test(message);
}

export function importErrorMessage(err: unknown): string {
  if (isQuotaError(err)) {
    return 'Import failed: there is not enough storage space on this device to save it. Nothing was imported. Free up space, or delete unused decks or media, then try again.';
  }
  const name = errorName(err);
  if (SAVE_INTERRUPTED.has(name)) {
    return 'Import failed: the browser interrupted saving the import, so it was rolled back. Nothing was imported and your existing decks are unchanged. Close any other tabs with this app open, then try again. If it keeps happening, restart the app and retry.';
  }
  if (FILE_UNREADABLE.has(name)) {
    return 'Import failed: the file could not be read. Nothing was imported. Check the file is still on this device, then choose it again.';
  }
  if (err instanceof SyntaxError) {
    return 'Import failed: this file could not be read — it may be damaged, or not a supported import file. Nothing was imported. Re-export it from Anki (or this app, for a backup) and try again.';
  }
  if (isPlainImportError(err)) {
    const detail = err.message.trim().replace(/\.$/, '');
    const nextStep = /try again|split|re-export/i.test(detail)
      ? ''
      : ' Check the file and try again.';
    return `Import failed: ${detail}. Nothing was imported.${nextStep}`;
  }
  return 'Import failed: something went wrong while reading or saving this file. Nothing was imported and your existing decks are unchanged. Try again; if it keeps happening, re-export the file and retry.';
}
