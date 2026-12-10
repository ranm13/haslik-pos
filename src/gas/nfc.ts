/**
 * NFC scans (D31/D32): the phone (nfc/index.html on GitHub Pages) reports each tag to a separate small script
 * (nfc/bridge.gs) that logs it in the NFC spreadsheet. The tablet reads the latest scan here while it waits
 * for a tag. Linking, balances and charges live in the system spreadsheet (pos.ts).
 * Off unless Script Property NFC_SHEET_ID is set.
 */
import type { NfcPoll } from '../shared/api';
import { AppError } from '../core/errors';
import { getProp, PROP } from './config';
import { toDate } from './util';

const SCANS = 'סריקות';   // זמן | מזהה תג | מספר סידורי | תוצאה | שם
const FRESH_MS = 30 * 1000; // older scans are ignored (a tag tapped long before "charge" was pressed)
export const TAG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const nfcEnabled = (): boolean => !!getProp(PROP.NFC_SHEET_ID);

function scansSheet(): GoogleAppsScript.Spreadsheet.Sheet {
  const id = getProp(PROP.NFC_SHEET_ID);
  if (!id) throw new AppError('NOT_CONFIGURED', 'NFC לא מוגדר (NFC_SHEET_ID חסר)');
  const sh = SpreadsheetApp.openById(id).getSheetByName(SCANS);
  if (!sh) throw new AppError('NOT_CONFIGURED', 'בקובץ ה-NFC חסר הגיליון "' + SCANS + '" – יש להריץ setup בסקריפט שלו');
  return sh;
}

function latest(sh: GoogleAppsScript.Spreadsheet.Sheet, after: number): NfcPoll {
  const last = sh.getLastRow();
  if (!(after >= 0) || last <= after || last < 2) return { seq: last, scan: null };
  const v = sh.getRange(last, 1, 1, 2).getValues()[0];
  if (Date.now() - toDate(v[0]).getTime() > FRESH_MS) return { seq: last, scan: null };
  const tagId = String(v[1] == null ? '' : v[1]).replace(/^'/, '').trim().toLowerCase();
  return { seq: last, scan: TAG_RE.test(tagId) ? { tagId } : null };
}

/** The latest scan, if it is newer than `after` (a row number) and recent. after < 0 = only learn the current position. */
export function pollScan(after: number): NfcPoll {
  return latest(scansSheet(), after);
}

const WAIT_MS = 20 * 1000;
const STEP_MS = 250;

/**
 * Long wait (D32 speed-up): one call from the tablet stays on the server and checks the scans sheet every
 * ~¼ s, returning as soon as a new scan arrives (or after 20 s with scan = null; the page then calls again).
 * The sheet is opened again on each check so a row written meanwhile by the bridge script is always seen.
 */
export function waitScan(after: number): NfcPoll {
  if (!(after >= 0)) return pollScan(after);
  const end = Date.now() + WAIT_MS;
  let seen = after;
  for (;;) {
    const r = latest(scansSheet(), seen);
    if (r.scan) return r;
    seen = Math.max(seen, r.seq); // a stale or unreadable row: skip it
    if (Date.now() > end) return { seq: seen, scan: null };
    Utilities.sleep(STEP_MS);
  }
}
