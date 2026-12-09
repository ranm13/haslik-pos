/** Handlers added after stage 1 (members, products). Each stage adds its actions here. */
import type { InitData } from '../shared/api';
import type { Ctx } from './auth';
import { linkTag, nfcEnabled, pollScan } from './nfc';
import type { Handlers } from './router';

export const extraHandlers: Handlers = {
  'nfc.poll': (_ctx, p) => pollScan(Number(p?.after)),
  'nfc.link': (ctx, p) => linkTag(ctx, p),
};

export function initExtras(_ctx: Ctx): Partial<InitData> {
  return nfcEnabled() ? { nfc: true } : {};
}
