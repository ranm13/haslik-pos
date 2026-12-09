/**
 * NFC cashier (D32) – pure rules, tested in Node. The Apps Script layer (src/gas/pos.ts) reads/writes the sheets.
 */
import type { Agorot } from '../shared/money';
import { invalid } from './errors';
import { cleanText } from './text';

export const TOPUP_AGOROT: Agorot = 5000;      // one ticket = ₪50
export const TOPUP_TYPE = 'טעינה ₪50';         // ticket type written to יומן מכירות for a top-up
export const MAX_CART_LINES = 30;
export const MAX_LINE_QTY = 20;

export interface CatalogItem { id: string; category: string; name: string; priceAgorot: Agorot }
export interface CartLine { id: string; qty: number }
export interface PricedLine extends CatalogItem { qty: number; totalAgorot: Agorot }

/** Prices come from the catalog on the server, never from the page. Same item twice = one line. */
export function priceCart(lines: unknown, catalog: readonly CatalogItem[]): { lines: PricedLine[]; totalAgorot: Agorot } {
  if (!Array.isArray(lines) || !lines.length) invalid('הסל ריק');
  const list = lines as CartLine[];
  if (list.length > MAX_CART_LINES) invalid('יותר מדי פריטים בהזמנה אחת');
  const merged = new Map<string, number>();
  for (const l of list) {
    const id = cleanText(l && l.id, 120);
    const qty = Number(l && l.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_LINE_QTY) invalid('כמות לא תקינה');
    merged.set(id, (merged.get(id) || 0) + qty);
  }
  const out: PricedLine[] = [];
  let total = 0;
  merged.forEach((qty, id) => {
    const item = catalog.find(c => c.id === id);
    if (!item) invalid('פריט לא קיים או לא פעיל – רענן את המסך');
    if (qty > MAX_LINE_QTY) invalid('כמות לא תקינה');
    const t = item!.priceAgorot * qty;
    out.push({ ...item!, qty, totalAgorot: t });
    total += t;
  });
  return { lines: out, totalAgorot: total };
}

/** Smallest number of ₪50 top-ups that covers the order. A newly linked tag always gets at least one. */
export function topUpsNeeded(balance: Agorot, total: Agorot, newTag: boolean): number {
  const short = total - balance;
  const n = short > 0 ? Math.ceil(short / TOPUP_AGOROT) : 0;
  return newTag ? Math.max(1, n) : n;
}

export type ChargeDecision =
  | { kind: 'ok'; topUps: number }
  | { kind: 'needTopUp'; topUps: number }
  | { kind: 'refused'; message: string };

/**
 * What to do with a charge. `approvedTopUps` = how many top-ups the bartender confirmed in the popup.
 * An inactive member (no longer on the list) can only spend the balance (D32).
 */
export function decideCharge(c: { balance: Agorot; total: Agorot; newTag: boolean; active: boolean; approvedTopUps: number }): ChargeDecision {
  const need = topUpsNeeded(c.balance, c.total, c.newTag);
  if (need === 0) return { kind: 'ok', topUps: 0 };
  if (!c.active) return { kind: 'refused', message: 'החבר/ה כבר לא ברשימה – אפשר לחייב רק מהיתרה, ואין בה מספיק' };
  if (c.approvedTopUps >= need) return { kind: 'ok', topUps: need };
  return { kind: 'needTopUp', topUps: need };
}

/** "2× בירה, נקניקייה" for the ledger row and the result screen. */
export function describeLines(lines: readonly { name: string; qty: number }[]): string {
  return lines.map(l => (l.qty > 1 ? l.qty + '× ' : '') + l.name).join(', ');
}

/** Catalog rows from the `מוצרים` sheet: category, item, price (₪), active, order. Bad rows are skipped. */
export function parseCatalog(rows: readonly (readonly unknown[])[], toAgorot: (v: number | string) => Agorot): CatalogItem[] {
  const out: (CatalogItem & { order: number; row: number })[] = [];
  rows.forEach((r, i) => {
    const category = cleanText(r[0], 40);
    const name = cleanText(r[1], 60);
    const price = toAgorot(r[2] as number);
    const active = r[3] === true || String(r[3]).toUpperCase() === 'TRUE';
    if (!category || !name || !(price > 0) || !active) return;
    const order = Number(r[4]);
    out.push({ id: category + '|' + name, category, name, priceAgorot: price, order: Number.isFinite(order) ? order : 999, row: i });
  });
  out.sort((a, b) => a.order - b.order || a.row - b.row);
  const seen = new Set<string>();
  return out.filter(x => !seen.has(x.id) && !!seen.add(x.id))
    .map(({ id, category, name, priceAgorot }) => ({ id, category, name, priceAgorot }));
}

/** Undo of a whole action: bartender within 30 minutes, admin any time; never twice; only the member's last action. */
export function checkWalletUndo(c: { role: 'bar' | 'admin'; voided: boolean; ageMinutes: number; isLastOfMember: boolean; samePeriod: boolean }): 'ok' | 'noop' {
  if (c.voided) return 'noop';
  if (!c.samePeriod) invalid('החודש של הפעולה כבר נסגר – לא ניתן לבטל');
  if (c.role !== 'admin' && c.ageMinutes > 30) invalid('אפשר לבטל רק 30 דקות אחרי הפעולה. פנה למנהל');
  if (!c.isLastOfMember) invalid('אפשר לבטל רק את הפעולה האחרונה של החבר/ה');
  return 'ok';
}
