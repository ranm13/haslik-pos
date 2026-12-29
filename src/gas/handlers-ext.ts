/** Handlers added after stage 1 (members, products). Each stage adds its actions here. */
import type { InitData } from '../shared/api';
import type { Ctx } from './auth';
import { nfcEnabled, pollScan, waitScan } from './nfc';
import { assignTag, charge, getCatalog, getRecent, lookupTag, undo, unlinkTag } from './pos';
import type { Handlers } from './router';

export const extraHandlers: Handlers = {
  'nfc.poll': (_ctx, p) => pollScan(Number(p?.after)),
  'nfc.wait': (_ctx, p) => waitScan(Number(p?.after)),
  'pos.charge': (ctx, p) => charge(ctx, p),
  'pos.undo': (ctx, p) => undo(ctx, p?.actionId),
  'pos.lookup': (_ctx, p) => lookupTag(p?.tagId),
  'pos.recent': ctx => getRecent(ctx.role),
  'pos.catalog': () => getCatalog(),
  'pos.assignTag': (ctx, p) => assignTag(ctx, p),
  'pos.unlinkTag': (ctx, p) => unlinkTag(ctx, p?.tagId),
};

/** The POS tab (D32) appears once NFC is configured. */
export function initExtras(ctx: Ctx): Partial<InitData> {
  if (!nfcEnabled() || ctx.role !== 'admin') return {}; // cashier is manager-only (D33)
  return { nfc: true, pos: { catalog: getCatalog(), recent: getRecent(ctx.role) } };
}
