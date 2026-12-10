/**
 * NFC cashier (D32). Sheets in the system spreadsheet:
 *   מוצרים – the catalog, edited by hand in Google Sheets
 *   תגים   – tag → member (a member's newer tag replaces the older one)
 *   ארנק   – one row per top-up / charge; balance = sum of active rows; undo sets status בוטל
 * A top-up is also written to יומן מכירות as ticket type "טעינה ₪50", so the monthly report keeps billing it.
 * Every charge line also goes to a monthly analytics spreadsheet (קופה – yyyy-MM) in its own folder. To keep the
 * charge fast, that copy is made by the daily job (syncPosLog) from the item lines stored in the wallet row.
 */
import type { PosChargeInput, PosChargeResult, PosItem, PosLookup, PosRecent, Role } from '../shared/api';
import { toAgorot, toShekels } from '../shared/money';
import { AppError } from '../core/errors';
import { asText, cleanText, fromText } from '../core/text';
import { minutesBetween, shiftDate } from '../core/time';
import { checkWalletUndo, decideCharge, describeLines, parseCatalog, priceCart, TOPUP_AGOROT, TOPUP_TYPE } from '../core/wallet';
import { alreadyDone, audit, markDone } from './audit';
import type { Ctx } from './auth';
import { getProp, PUB_NAME, PROP, SHIFT_OFFSET_HOURS, setProps } from './config';
import { readExternalMembers } from './external';
import { ensureFolder } from './jobs';
import { TAG_RE } from './nfc';
import { requireOpenPeriod } from './periods';
import { addMissingHeaders, dataRows, ensureSheet, findRow, sheet, ss, tailRows, withLock } from './sheets';
import { ACTIVE, S, SHEETS, VOIDED } from './schema';
import { dayOf, fmt, keyOf, toDate } from './util';

export const POS_SHEETS = { PRODUCTS: 'מוצרים', TAGS: 'תגים', WALLET: 'ארנק' } as const;

const PRODUCT_HEADERS = ['קטגוריה', 'פריט', 'מחיר', 'פעיל', 'סדר'];
const TAG_HEADERS = ['מזהה תג', 'מפתח חבר', 'שם משפחה', 'שם פרטי', 'סטטוס', 'שויך', 'שויך ע"י', 'הוחלף'];
const G = { ID: 0, KEY: 1, LAST: 2, FIRST: 3, STATUS: 4, LINKED: 5, BY: 6, REPLACED: 7 } as const;
const TAG_REPLACED = 'הוחלף';
const TAG_UNLINKED = 'נותק';
const WALLET_HEADERS = ['מזהה', 'מזהה פעולה', 'זמן', 'חודש', 'תאריך משמרת', 'מפתח חבר', 'שם', 'סוג', 'סכום',
  'פירוט', 'מזהה תג', 'נרשם ע"י', 'סטטוס', 'בוטל בזמן', 'בוטל ע"י', 'שורות'];
const W = { ID: 0, ACTION: 1, TS: 2, PERIOD: 3, SHIFT: 4, KEY: 5, NAME: 6, TYPE: 7, AMOUNT: 8, DESC: 9, TAG: 10,
  BY: 11, STATUS: 12, VOID_AT: 13, VOID_BY: 14, LINES: 15 } as const;
const SYNCED_PROP = 'POSLOG_SYNCED_ROW'; // last wallet row copied to the monthly files
const TOPUP = 'טעינה';
const CHARGE = 'חיוב';
const LOG_HEADERS = ['זמן', 'תאריך משמרת', 'מזהה פעולה', 'מפתח חבר', 'שם', 'קטגוריה', 'פריט', 'כמות', 'מחיר יחידה', 'סה"כ', 'סטטוס'];
const LOG_ACTION_COL = 3;
const LOG_STATUS_COL = 11;

const EXAMPLE_PRODUCTS = [
  ['שתייה', 'בירה', 20, true, 1], ['שתייה', 'יין', 25, true, 2], ['שתייה', 'קוקה-קולה', 8, true, 3],
  ['קוקטיילים', 'פינה קולדה', 35, true, 1],
  ['אוכל', 'נקניקייה', 15, true, 1],
  ['מיוחדים', 'צ\'ייסר', 15, true, 1],
];

/* ---------- sheets ---------- */

function productsSheet(): GoogleAppsScript.Spreadsheet.Sheet {
  const existing = ss().getSheetByName(POS_SHEETS.PRODUCTS);
  if (existing) return existing;
  // Edited by hand, so: no "don't edit" protection, numbers and checkboxes instead of text cells.
  const sh = ss().insertSheet(POS_SHEETS.PRODUCTS);
  sh.setRightToLeft(true);
  sh.getRange(1, 1, 1, PRODUCT_HEADERS.length).setValues([PRODUCT_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange('D2:D200').insertCheckboxes();
  sh.getRange(2, 1, EXAMPLE_PRODUCTS.length, 5).setValues(EXAMPLE_PRODUCTS);
  sh.getRange('C2:C').setNumberFormat('₪#,##0.##');
  return sh;
}

const tagsSheet = () => ss().getSheetByName(POS_SHEETS.TAGS) ||
  ensureSheet(POS_SHEETS.TAGS, TAG_HEADERS, [], { 6: 'dd/MM/yyyy HH:mm', 8: 'dd/MM/yyyy HH:mm' });
const walletSheet = () => ss().getSheetByName(POS_SHEETS.WALLET) ||
  ensureSheet(POS_SHEETS.WALLET, WALLET_HEADERS, [W.AMOUNT], { 3: 'dd/MM/yyyy HH:mm:ss', 14: 'dd/MM/yyyy HH:mm' });

/** For setup(): creates the three sheets. */
export function ensurePosSheets(): string[] {
  productsSheet(); tagsSheet(); addMissingHeaders(walletSheet(), WALLET_HEADERS);
  return ['✔ קופה: מוצרים, תגים, ארנק'];
}

/* ---------- reads ---------- */

export function getCatalog(): PosItem[] {
  return parseCatalog(dataRows(productsSheet(), 5), toAgorot);
}

interface TagRow { row: number; tagId: string; key: string; last: string; first: string; active: boolean }
function tagRows(): TagRow[] {
  return dataRows(tagsSheet(), TAG_HEADERS.length).map((r, i) => ({
    row: i + 2, tagId: fromText(r[G.ID]).toLowerCase(), key: fromText(r[G.KEY]),
    last: fromText(r[G.LAST]), first: fromText(r[G.FIRST]), active: fromText(r[G.STATUS]) === ACTIVE,
  }));
}

/** On the external list now? A miss is re-checked against a fresh read (the list is cached for 6 h). */
function onList(key: string): { last: string; first: string } | null {
  const find = (force: boolean) => readExternalMembers(force).find(e => e.externalKey === key);
  const e = find(false) || find(true);
  return e ? { last: e.last, first: e.first } : null;
}

interface WalletRow { row: number; values: unknown[] }
function walletRows(): WalletRow[] {
  return dataRows(walletSheet(), WALLET_HEADERS.length).map((values, i) => ({ row: i + 2, values }));
}
const isActive = (r: unknown[]) => fromText(r[W.STATUS]) !== VOIDED;

function balanceOf(key: string, rows: WalletRow[]): number {
  let b = 0;
  for (const { values } of rows) if (fromText(values[W.KEY]) === key && isActive(values)) b += toAgorot(values[W.AMOUNT] as number);
  return b;
}

/* ---------- tags ---------- */

function retireTag(row: number, status: string, now: Date): void {
  const t = tagsSheet();
  t.getRange(row, G.STATUS + 1).setValue(status);
  t.getRange(row, G.REPLACED + 1).setValue(now);
}

/** One active tag per member and one member per tag: older rows for either are retired. Call inside the lock. */
function linkTagRow(ctx: Ctx, tags: TagRow[], tagId: string, key: string, last: string, first: string, now: Date): void {
  tags.filter(x => x.active && (x.key === key || x.tagId === tagId)).forEach(x => retireTag(x.row, TAG_REPLACED, now));
  tagsSheet().appendRow([asText(tagId), asText(key), asText(last), asText(first), ACTIVE, now, asText(ctx.who), '']);
}

/** Tag management: give a tag to another member (or a first owner) without a top-up. Balances stay with members. */
export function assignTag(ctx: Ctx, p: { tagId?: string; memberId?: string } | undefined): { name: string } {
  const tagId = String(p?.tagId || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new AppError('VALIDATION', 'מזהה תג לא תקין');
  const key = String(p?.memberId || '');
  const m = onList(key);
  if (!m) throw new AppError('NOT_FOUND', 'החבר לא נמצא ברשימה – רענן את הרשימה');
  const name = (m.first + ' ' + m.last).trim();
  return withLock(() => {
    const tags = tagRows();
    const current = tags.find(t => t.tagId === tagId && t.active);
    if (current && current.key === key) return { name }; // already theirs (or a retry)
    linkTagRow(ctx, tags, tagId, key, m.last, m.first, new Date());
    audit('pos.assignTag', ctx, ctx.clientTxId, { tagId, key, from: current ? current.key : '' });
    return { name };
  });
}

/** The tag stops working; the member keeps the balance and can get another tag. */
export function unlinkTag(ctx: Ctx, tagIdRaw: unknown): { ok: true } {
  const tagId = String(tagIdRaw || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new AppError('VALIDATION', 'מזהה תג לא תקין');
  withLock(() => {
    const current = tagRows().find(t => t.tagId === tagId && t.active);
    if (!current) return;
    retireTag(current.row, TAG_UNLINKED, new Date());
    audit('pos.unlinkTag', ctx, ctx.clientTxId, { tagId, key: current.key });
  });
  return { ok: true };
}

/* ---------- actions ---------- */

export function lookupTag(tagIdRaw: unknown): PosLookup {
  const tagId = String(tagIdRaw || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new AppError('VALIDATION', 'מזהה תג לא תקין');
  const tag = tagRows().find(t => t.tagId === tagId && t.active);
  if (!tag) return { known: false };
  const m = onList(tag.key);
  const name = ((m ? m.first : tag.first) + ' ' + (m ? m.last : tag.last)).trim();
  return { known: true, name, balanceAgorot: balanceOf(tag.key, walletRows()), active: !!m };
}

export function charge(ctx: Ctx, p: PosChargeInput | undefined): PosChargeResult {
  if (!ctx.clientTxId) throw new AppError('VALIDATION', 'בקשה לא תקינה (חסר מזהה)');
  const tagId = String(p?.tagId || '').toLowerCase();
  if (!TAG_RE.test(tagId)) throw new AppError('VALIDATION', 'מזהה תג לא תקין');
  const cart = priceCart(p?.items, getCatalog());
  const actionId = ctx.clientTxId;

  return withLock((): PosChargeResult => {
    const wallet = walletSheet();
    const tags = tagRows();
    const tag = tags.find(t => t.tagId === tagId && t.active);

    if (alreadyDone(actionId) || findRow(wallet, actionId, W.ACTION + 1)) { // retry of a charge that already went through
      return { status: 'done', name: tag ? (tag.first + ' ' + tag.last).trim() : '', desc: describeLines(cart.lines),
        totalAgorot: cart.totalAgorot, topUpAgorot: 0, balanceAgorot: tag ? balanceOf(tag.key, walletRows()) : 0, recent: [] };
    }

    let key: string, last: string, first: string, active: boolean;
    const newTag = !tag;
    if (tag) {
      const m = onList(tag.key);
      key = tag.key; active = !!m;
      last = m ? m.last : tag.last; first = m ? m.first : tag.first;
    } else {
      if (!p?.memberId) return { status: 'needMember' };
      const m = onList(String(p.memberId));
      if (!m) throw new AppError('NOT_FOUND', 'החבר לא נמצא ברשימה – רענן את הרשימה');
      key = String(p.memberId); last = m.last; first = m.first; active = true;
    }
    const name = (first + ' ' + last).trim();
    const balance = balanceOf(key, walletRows());
    // a first tag always opens with a top-up; a replacement tag for a member who still has money does not
    const d = decideCharge({ balance, total: cart.totalAgorot, newTag: newTag && balance === 0, active, approvedTopUps: Number(p?.topUps) || 0 });
    if (d.kind === 'refused') throw new AppError('CONFLICT', d.message);
    if (d.kind === 'needTopUp') {
      return { status: 'needTopUp', name, balanceAgorot: balance, totalAgorot: cart.totalAgorot, topUps: d.topUps, topUpAgorot: d.topUps * TOPUP_AGOROT };
    }

    const now = new Date();
    const period = requireOpenPeriod().key;
    const shift = shiftDate(fmt, now, SHIFT_OFFSET_HOURS);
    if (newTag) linkTagRow(ctx, tags, tagId, key, last, first, now);
    const topUpAgorot = d.topUps * TOPUP_AGOROT;
    const desc = describeLines(cart.lines);
    const base = (id: string) => [asText(id), asText(actionId), now, asText(period), asText(shift), asText(key), asText(name)];
    const newRows: unknown[][] = [];
    if (d.topUps > 0) {
      sheet(SHEETS.SALES).appendRow([
        asText(actionId + '-T'), now, asText(period), asText(shift), asText(last), asText(first), asText(key), 'כן',
        asText(TOPUP_TYPE), d.topUps, toShekels(TOPUP_AGOROT), toShekels(topUpAgorot), asText('קופה'), asText(ctx.who), ACTIVE, '', '',
      ]);
      newRows.push([...base(actionId + '-T'), TOPUP, toShekels(topUpAgorot), asText(d.topUps + ' × ' + TOPUP_TYPE), asText(tagId), asText(ctx.who), ACTIVE, '', '', '']);
    }
    const lines = cart.lines.map(l => ({ c: l.category, n: l.name, q: l.qty, p: l.priceAgorot }));
    newRows.push([...base(actionId + '-C'), CHARGE, -toShekels(cart.totalAgorot), asText(desc), asText(tagId), asText(ctx.who), ACTIVE, '', '', asText(JSON.stringify(lines))]);
    wallet.getRange(wallet.getLastRow() + 1, 1, newRows.length, WALLET_HEADERS.length).setValues(newRows); // one write for both rows
    markDone(actionId);
    audit('pos.charge', ctx, actionId, { key, tagId, newTag, totalAgorot: cart.totalAgorot, topUps: d.topUps });
    // the page refreshes "פעולות במשמרת" by itself after showing the result
    return { status: 'done', name, desc, totalAgorot: cart.totalAgorot, topUpAgorot, balanceAgorot: balance + topUpAgorot - cart.totalAgorot, recent: [] };
  });
}

export function undo(ctx: Ctx, actionIdRaw: unknown): PosRecent[] {
  const actionId = cleanText(actionIdRaw, 80);
  let period = '';
  withLock(() => {
    const rows = walletRows();
    const mine = rows.filter(r => fromText(r.values[W.ACTION]) === actionId);
    if (!mine.length) throw new AppError('NOT_FOUND', 'הפעולה לא נמצאה');
    const first = mine[0].values;
    const key = fromText(first[W.KEY]);
    const lastRow = Math.max(...mine.map(r => r.row));
    const laterOfMember = rows.some(r => r.row > lastRow && fromText(r.values[W.KEY]) === key && isActive(r.values));
    const p = keyOf(first[W.PERIOD]);
    const res = checkWalletUndo({
      role: ctx.role, voided: !mine.some(r => isActive(r.values)), ageMinutes: minutesBetween(toDate(first[W.TS]), new Date()),
      isLastOfMember: !laterOfMember, samePeriod: p === requireOpenPeriod().key,
    });
    if (res === 'noop') return;
    const now = new Date();
    const w = walletSheet();
    mine.forEach(r => w.getRange(r.row, W.STATUS + 1, 1, 3).setValues([[VOIDED, now, asText(ctx.who)]]));
    const sales = sheet(SHEETS.SALES);
    const saleRow = findRow(sales, actionId + '-T');
    if (saleRow) sales.getRange(saleRow, S.STATUS + 1, 1, 3).setValues([[VOIDED, now, asText(ctx.who)]]);
    audit('pos.undo', ctx, ctx.clientTxId, { actionId });
    period = p;
  });
  if (period && Number(getProp(SYNCED_PROP) || 0) >= 2) markMonthLogVoided(period, actionId); // rows not copied yet get בוטל at sync
  return getRecent(ctx.role);
}

/** This shift's actions, newest first (one entry per action: a charge and its top-up). */
export function getRecent(role: Role): PosRecent[] {
  const today = shiftDate(fmt, new Date(), SHIFT_OFFSET_HOURS);
  const now = new Date();
  const byAction = new Map<string, PosRecent & { ts: Date }>();
  const order: string[] = [];
  for (const { values: r } of tailRows(walletSheet(), 300, WALLET_HEADERS.length)) {
    if (dayOf(r[W.SHIFT]) !== today) continue;
    const id = fromText(r[W.ACTION]);
    let e = byAction.get(id);
    if (!e) {
      const ts = toDate(r[W.TS]);
      e = { id, time: fmt(ts, 'HH:mm'), name: fromText(r[W.NAME]), desc: '', totalAgorot: 0, topUpAgorot: 0, voided: !isActive(r), canUndo: false, ts };
      byAction.set(id, e); order.push(id);
    }
    const amount = toAgorot(r[W.AMOUNT] as number);
    if (fromText(r[W.TYPE]) === TOPUP) e.topUpAgorot += amount;
    else { e.totalAgorot += -amount; e.desc = fromText(r[W.DESC]); }
  }
  return order.reverse().slice(0, 30).map(id => {
    const { ts, ...e } = byAction.get(id)!;
    e.canUndo = !e.voided && (role === 'admin' || minutesBetween(ts, now) <= 30);
    return e;
  });
}

/* ---------- monthly analytics log ---------- */

function monthLog(period: string, create: boolean): GoogleAppsScript.Spreadsheet.Sheet | null {
  const prop = 'POSLOG_' + period;
  const id = getProp(prop);
  if (id) {
    try { return SpreadsheetApp.openById(id).getSheets()[0]; } catch { /* deleted – make a new one */ }
  }
  if (!create) return null;
  const parents = DriveApp.getFileById(ss().getId()).getParents();
  const base = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  const folder = ensureFolder(PROP.POS_LOG_FOLDER_ID, base, PUB_NAME + ' – יומן מכירות קופה');
  const book = SpreadsheetApp.create('קופה – ' + period);
  DriveApp.getFileById(book.getId()).moveTo(folder);
  const sh = book.getSheets()[0];
  sh.setName('מכירות').setRightToLeft(true);
  sh.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange('A2:A').setNumberFormat('dd/MM/yyyy HH:mm:ss');
  setProps({ [prop]: book.getId() });
  return sh;
}

/**
 * Daily job: copies charge rows added since the last run into the monthly files (one row per item line).
 * The wallet is the source of truth; this is only the analytics copy, so a failure is logged and retried next day.
 */
export function syncPosLog(): string {
  const w = ss().getSheetByName(POS_SHEETS.WALLET);
  if (!w) return 'קופה: אין עדיין ארנק';
  const last = w.getLastRow();
  const from = Math.max(2, Number(getProp(SYNCED_PROP) || 0) + 1);
  if (last < from) return 'קופה: אין שורות חדשות';
  addMissingHeaders(w, WALLET_HEADERS);
  const rows = w.getRange(from, 1, last - from + 1, WALLET_HEADERS.length).getValues();
  const byPeriod = new Map<string, unknown[][]>();
  for (const r of rows) {
    if (fromText(r[W.TYPE]) !== CHARGE) continue;
    let lines: { c: string; n: string; q: number; p: number }[] = [];
    try { lines = JSON.parse(fromText(r[W.LINES]) || '[]'); } catch { lines = []; }
    const period = keyOf(r[W.PERIOD]);
    const status = isActive(r) ? ACTIVE : VOIDED;
    const out = byPeriod.get(period) || [];
    lines.forEach(l => out.push([toDate(r[W.TS]), asText(fromText(r[W.SHIFT])), asText(fromText(r[W.ACTION])), asText(fromText(r[W.KEY])),
      asText(fromText(r[W.NAME])), asText(l.c), asText(l.n), l.q, toShekels(l.p), toShekels(l.p * l.q), status]));
    byPeriod.set(period, out);
  }
  let n = 0;
  byPeriod.forEach((out, period) => {
    if (!out.length) return;
    const sh = monthLog(period, true)!;
    sh.getRange(sh.getLastRow() + 1, 1, out.length, LOG_HEADERS.length).setValues(out);
    n += out.length;
  });
  setProps({ [SYNCED_PROP]: String(last) });
  return 'קופה: נוספו ' + n + ' שורות ליומן החודשי';
}

function markMonthLogVoided(period: string, actionId: string): void {
  try {
    const sh = monthLog(period, false);
    if (!sh || sh.getLastRow() < 2) return;
    sh.getRange(2, LOG_ACTION_COL, sh.getLastRow() - 1, 1).createTextFinder(actionId).matchEntireCell(true).findAll()
      .forEach(c => sh.getRange(c.getRow(), LOG_STATUS_COL).setValue(VOIDED));
  } catch (e) {
    console.error('POS month log void failed for ' + actionId + ': ' + ((e as Error)?.stack || e));
  }
}
