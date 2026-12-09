/**
 * NFC test (D31): an old Android phone reads/writes the tags (nfc/index.html on GitHub Pages) and reports
 * each scan to a separate test script (nfc/bridge.gs) that owns the NFC spreadsheet. The tablet polls that
 * spreadsheet here and links a new tag to a member. Off unless Script Property NFC_SHEET_ID is set.
 */
import type { NfcPoll } from '../shared/api';
import { AppError } from '../core/errors';
import { asText } from '../core/text';
import { audit } from './audit';
import type { Ctx } from './auth';
import { getProp, PROP } from './config';
import { readExternalMembers } from './external';
import { withLock } from './sheets';
import { toDate } from './util';

const TAGS = 'תגים';      // שם חבר | מזהה תג | יתרה | נוצר | מפתח חבר
const SCANS = 'סריקות';   // זמן | מזהה תג | מספר סידורי | תוצאה | שם
const KNOWN = 'מוכר';
const FRESH_MS = 60 * 1000; // older scans never open a popup (e.g. the first poll after the page loads)
export const TAG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const nfcEnabled = (): boolean => !!getProp(PROP.NFC_SHEET_ID);

function nfcSheet(name: string): GoogleAppsScript.Spreadsheet.Sheet {
  const id = getProp(PROP.NFC_SHEET_ID);
  if (!id) throw new AppError('NOT_CONFIGURED', 'NFC לא מוגדר (NFC_SHEET_ID חסר)');
  const sh = SpreadsheetApp.openById(id).getSheetByName(name);
  if (!sh) throw new AppError('NOT_CONFIGURED', 'בקובץ ה-NFC חסר הגיליון "' + name + '" – יש להריץ setup בסקריפט שלו');
  return sh;
}

const clean = (v: unknown): string => String(v == null ? '' : v).replace(/^'/, '').trim();

/** The latest scan, if it is newer than `after` (a row number). after < 0 = only learn the current position. */
export function pollScan(after: number): NfcPoll {
  const sh = nfcSheet(SCANS);
  const last = sh.getLastRow();
  if (!(after >= 0) || last <= after || last < 2) return { seq: last, scan: null };
  const v = sh.getRange(last, 1, 1, 5).getValues()[0];
  if (Date.now() - toDate(v[0]).getTime() > FRESH_MS) return { seq: last, scan: null };
  const tagId = clean(v[1]);
  if (clean(v[3]) === KNOWN) return { seq: last, scan: { tagId, status: 'known', name: clean(v[4]) } };
  // a tag linked since the scan was logged shows as known
  const linked = findTag(tagId);
  return { seq: last, scan: linked ? { tagId, status: 'known', name: linked.name } : { tagId, status: 'unlinked', name: '' } };
}

function tagRows(): { name: string; tagId: string; memberKey: string }[] {
  const sh = nfcSheet(TAGS);
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, 5).getValues().map(r => ({ name: clean(r[0]), tagId: clean(r[1]), memberKey: clean(r[4]) }));
}

function findTag(tagId: string) {
  return tagRows().find(t => t.tagId === tagId) || null;
}

/** Links a tag to a member with balance 0. One tag per member; a linked tag can't move to another member here. */
export function linkTag(ctx: Ctx, p: { tagId?: string; memberId?: string } | undefined): { name: string } {
  const tagId = String(p?.tagId || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new AppError('VALIDATION', 'מזהה תג לא תקין');
  const memberId = String(p?.memberId || '');
  const find = (force: boolean) => readExternalMembers(force).find(e => e.externalKey === memberId);
  const m = find(false) || find(true);
  if (!m) throw new AppError('NOT_FOUND', 'החבר לא נמצא ברשימה – רענן את הרשימה');
  const name = (m.first + ' ' + m.last).trim();

  return withLock(() => {
    const rows = tagRows();
    const byTag = rows.find(t => t.tagId === tagId);
    if (byTag && byTag.memberKey === m.externalKey) return { name }; // retry of the same link
    if (byTag) throw new AppError('CONFLICT', 'התג כבר משויך ל' + byTag.name);
    const byMember = rows.find(t => t.memberKey === m.externalKey);
    if (byMember) throw new AppError('CONFLICT', 'ל' + name + ' כבר יש תג');
    nfcSheet(TAGS).appendRow([asText(name), asText(tagId), 0, new Date(), asText(m.externalKey)]);
    audit('nfc.link', ctx, ctx.clientTxId, { tagId, memberKey: m.externalKey });
    return { name };
  });
}
