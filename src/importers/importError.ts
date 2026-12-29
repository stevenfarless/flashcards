import { isQuotaError } from '../core/storage';
import { ImportLimitError } from './limits';

/**
 * Plain-language import failure for the Import screen (#272). The old
 * toast interpolated the raw exception — the reported case read
 * "Import failed: AbortError", with no cause and no next step. Every
 * category here says what kind of thing went wrong, that nothing was
 * imported (imports are atomic; see Collection.importAtomically), and
 * what to do next.
 *
 * Nothing raw reaches the user: no browser exception names, no parser
 * or library text, and no file-controlled interpolation. Importer
 * messages embed file content — a media file's name, a note type's
 * name, a backup's version value — so even a plain Error from our own
 * code is not shown as-is. Known importer failures are recognised by
 * shape and restated as category copy, keeping only the numbers and
 * sizes the message carried (counts, limits); anything unrecognised
 * falls through to the unknown-error category.
 */

/** IndexedDB failures where the browser interrupted the save. */
const SAVE_INTERRUPTED = new Set([
  'AbortError',
  'InvalidStateError',
  'TransactionInactiveError',
  'UnknownError',
]);

/**
 * Storage rejected the data itself (a key constraint, a value that
 * could not be stored). Retrying the same file unchanged is not the
 * fix the interrupted-save copy suggests; the file needs re-exporting.
 */
const SAVE_REJECTED = new Set(['ConstraintError', 'DataCloneError']);

/**
 * Storage is in a state that cannot accept the write at all (a version
 * mismatch, a read-only transaction). The file is not the problem;
 * restarting or updating the app is.
 */
const STORAGE_UNAVAILABLE = new Set(['VersionError', 'ReadOnlyError']);

/** The file itself could not be read from disk. */
const FILE_UNREADABLE = new Set(['NotReadableError', 'NotFoundError', 'SecurityError']);

function errorName(err: unknown): string {
  return typeof (err as { name?: unknown } | null | undefined)?.name === 'string'
    ? ((err as { name: string }).name as string)
    : '';
}

const DAMAGED =
  'Import failed: this file could not be read — it may be damaged, or not a supported import file. Nothing was imported. Re-export it from Anki (or this app, for a backup) and try again.';

const DAMAGED_BACKUP =
  'Import failed: this backup is damaged or incomplete, so the restore was stopped. Nothing was imported. Export a fresh backup and try again.';

/**
 * Restates a known importer failure as category copy, or returns null
 * when the message is not one of ours. Patterns capture only digits,
 * counts, and formatted sizes — never names or other file content —
 * so a hostile or merely odd file cannot put its own text on screen.
 */
function knownImportFailure(message: string): string | null {
  const msg = message.trim();

  // Exact messages already written for the user, with no interpolation.
  if (msg === 'No Anki collection found in this package') {
    return 'Import failed: no Anki collection was found in this package. Nothing was imported. Check the file and try again.';
  }
  if (msg === 'This JSON file is not a backup from this app') {
    return 'Import failed: this JSON file is not a backup from this app. Nothing was imported. Choose a backup exported from this app, or a supported import file.';
  }
  if (
    msg ===
    'This package uses Zip64, which the import pre-check does not support. Split the deck and try again.'
  ) {
    return 'Import failed: this package is too large for the import check to read. Nothing was imported. Split the deck and try again.';
  }
  if (msg === 'Unknown note type') {
    return 'Import failed: the chosen note type no longer exists. Nothing was imported. Choose a note type and try again.';
  }

  // Backup validation. The label in the invalid-list message comes
  // from a fixed list in backup.ts, and the version value and media
  // name in the others come from the file: none of them are echoed.
  if (/^Unsupported backup version:/.test(msg)) {
    return 'Import failed: this backup was made by a version of the app that this version cannot read. Nothing was imported. Update the app, or export the backup again, and try again.';
  }
  if (
    /^This backup has an invalid (note types|decks|deck options|notes|cards|review history) list; restore was stopped\.$/.test(
      msg,
    ) ||
    msg === 'This backup has invalid settings; restore was stopped.' ||
    msg === 'This backup has an invalid media list; restore was stopped.' ||
    msg === 'This backup has an invalid review event list; restore was stopped.' ||
    msg === 'This backup contains a malformed media entry; restore was stopped.' ||
    /^Backup media ".+" contains invalid base64 data; restore was stopped\.$/.test(msg)
  ) {
    return DAMAGED_BACKUP;
  }

  // Package/database structure failures: technical detail (table
  // names, protobuf, zip internals, decompression) becomes the
  // damaged-file category. The label prefix in several of these can
  // carry a note type, deck, or media name from the file.
  if (
    msg.startsWith('Not an Anki collection:') ||
    msg.startsWith('Not a valid zip file:') ||
    msg.startsWith('Not a valid SQLite database:') ||
    msg.startsWith('Not a card store database') ||
    msg === 'Could not unzip this package (corrupt or unsupported zip file)' ||
    /truncated or malformed protobuf data/.test(msg) ||
    msg.startsWith('Truncated protobuf data:') ||
    / is malformed JSON and could not be read; the import was stopped$/.test(msg) ||
    / is not the JSON object this package should contain; the import was stopped$/.test(msg) ||
    / could not be decompressed \(corrupt compressed data\)$/.test(msg)
  ) {
    return DAMAGED;
  }

  // Limit failures: keep the counts and sizes, drop any name the
  // message interpolated (the file's name, a media file's name).
  let m: RegExpExecArray | null;
  if ((m = /^".+" is ([\d.]+ [A-Z]+), over the ([\d.]+ [A-Z]+) import limit\./.exec(msg))) {
    return `Import failed: this file is ${m[1]}, over the ${m[2]} import limit. Nothing was imported. Split the deck or export a smaller file and try again.`;
  }
  if ((m = / expands to over ([\d.]+ [A-Z]+); the import was stopped$/.exec(msg))) {
    return `Import failed: part of this package expands to over ${m[1]}, so the import was stopped. Nothing was imported. Split the deck or export a smaller file and try again.`;
  }
  if (
    /^This (package|backup|database|file|text file)\b/.test(msg) &&
    /^[\w ,.:()/-]+$/.test(msg) &&
    /\bover the\b/.test(msg)
  ) {
    // Count/size limit messages built only from numbers and fixed
    // words (notes/cards/rows/files/entries over a limit). The
    // character whitelist keeps any interpolated name out.
    const detail = msg.replace(/\.$/, '');
    const nextStep = /try again|split/i.test(detail) ? '' : ' Split it or export a smaller file and try again.';
    return `Import failed: ${detail.charAt(0).toLowerCase()}${detail.slice(1)}. Nothing was imported.${nextStep}`;
  }
  if ((m = /^(The collection database|This database file) is ([\d.]+ [A-Z]+), over the ([\d.]+ [A-Z]+) limit\.$/.exec(msg))) {
    return `Import failed: ${m[1].charAt(0).toLowerCase()}${m[1].slice(1)} is ${m[2]}, over the ${m[3]} limit. Nothing was imported. Split the deck or export a smaller file and try again.`;
  }
  if ((m = /^One file in this package expands to ([\d.]+ [A-Z]+), over the ([\d.]+ [A-Z]+) per-file limit\.$/.exec(msg))) {
    return `Import failed: one file in this package expands to ${m[1]}, over the ${m[2]} per-file limit. Nothing was imported. Split the deck or export a smaller file and try again.`;
  }

  return null;
}

export function importErrorMessage(err: unknown): string {
  if (isQuotaError(err)) {
    return 'Import failed: there is not enough storage space on this device to save it. Nothing was imported. Free up space, or delete unused decks or media, then try again.';
  }
  const name = errorName(err);
  if (name === 'ImportInProgressError') {
    return 'Import failed: another import is already in progress. Nothing was imported from this file. Wait for the other import to finish, then try again.';
  }
  if (SAVE_INTERRUPTED.has(name)) {
    return 'Import failed: the browser interrupted saving the import, so it was rolled back. Nothing was imported and your existing decks are unchanged. Close any other tabs with this app open, then try again. If it keeps happening, restart the app and retry.';
  }
  if (SAVE_REJECTED.has(name)) {
    return 'Import failed: this device\'s storage rejected part of this file, so the import was rolled back. Nothing was imported and your existing decks are unchanged. The file may be damaged; re-export it from Anki (or this app, for a backup) and try again.';
  }
  if (STORAGE_UNAVAILABLE.has(name)) {
    return 'Import failed: this device\'s storage could not accept the import, so it was rolled back. Nothing was imported and your existing decks are unchanged. Restart the app and try again; if it keeps happening, update the app before retrying.';
  }
  if (FILE_UNREADABLE.has(name)) {
    return 'Import failed: the file could not be read. Nothing was imported. Check the file is still on this device, then choose it again.';
  }
  if (err instanceof SyntaxError) {
    return DAMAGED;
  }
  // Our own importer/limit failures, restated without their raw text.
  // A plain Error that is not a known importer failure — a library
  // error, an unexpected bug — is not shown raw either.
  if (err instanceof Error) {
    const known = knownImportFailure(err.message);
    if (known) return known;
    if (err instanceof ImportLimitError) {
      return 'Import failed: this file is over an import size limit. Nothing was imported. Split the deck or export a smaller file and try again.';
    }
  }
  return 'Import failed: something went wrong while reading or saving this file. Nothing was imported and your existing decks are unchanged. Try again; if it keeps happening, re-export the file and retry.';
}
