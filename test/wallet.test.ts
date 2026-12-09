import { describe, expect, it } from 'vitest';
import { checkWalletUndo, decideCharge, describeLines, parseCatalog, priceCart, topUpsNeeded } from '../src/core/wallet';
import { toAgorot } from '../src/shared/money';

const catalog = [
  { id: 'שתייה|בירה', category: 'שתייה', name: 'בירה', priceAgorot: 2000 },
  { id: 'אוכל|נקניקייה', category: 'אוכל', name: 'נקניקייה', priceAgorot: 1500 },
];

describe('W1 cart pricing', () => {
  it('uses server prices and merges the same item', () => {
    const r = priceCart([{ id: 'שתייה|בירה', qty: 1 }, { id: 'אוכל|נקניקייה', qty: 1 }, { id: 'שתייה|בירה', qty: 1 }], catalog);
    expect(r.totalAgorot).toBe(5500);
    expect(r.lines.map(l => [l.name, l.qty])).toEqual([['בירה', 2], ['נקניקייה', 1]]);
  });
  it('rejects an empty cart, unknown items and bad quantities', () => {
    expect(() => priceCart([], catalog)).toThrow('הסל ריק');
    expect(() => priceCart([{ id: 'x|y', qty: 1 }], catalog)).toThrow();
    for (const qty of [0, -1, 1.5, 21]) expect(() => priceCart([{ id: 'שתייה|בירה', qty }], catalog)).toThrow();
  });
});

describe('W2 top-ups', () => {
  it('smallest number of ₪50 that covers the order', () => {
    expect(topUpsNeeded(5000, 2000, false)).toBe(0);
    expect(topUpsNeeded(2000, 2000, false)).toBe(0);      // balance may reach exactly 0
    expect(topUpsNeeded(500, 7000, false)).toBe(2);       // ₪5 + ₪100 ≥ ₪70
    expect(topUpsNeeded(0, 5000, false)).toBe(1);
    expect(topUpsNeeded(0, 5001, false)).toBe(2);
  });
  it('a new tag always gets at least one top-up', () => {
    expect(topUpsNeeded(0, 1000, true)).toBe(1);
    expect(topUpsNeeded(0, 12000, true)).toBe(3);
  });
});

describe('W3 charge decision', () => {
  const base = { balance: 1000, total: 3000, newTag: false, active: true, approvedTopUps: 0 };
  it('charges when the balance is enough', () => {
    expect(decideCharge({ ...base, total: 1000 })).toEqual({ kind: 'ok', topUps: 0 });
  });
  it('asks before topping up, then tops up exactly what is needed', () => {
    expect(decideCharge(base)).toEqual({ kind: 'needTopUp', topUps: 1 });
    expect(decideCharge({ ...base, approvedTopUps: 1 })).toEqual({ kind: 'ok', topUps: 1 });
    expect(decideCharge({ ...base, approvedTopUps: 5 })).toEqual({ kind: 'ok', topUps: 1 });
  });
  it('an inactive member can spend the balance but never top up', () => {
    expect(decideCharge({ ...base, active: false, total: 1000 })).toEqual({ kind: 'ok', topUps: 0 });
    expect(decideCharge({ ...base, active: false, approvedTopUps: 1 }).kind).toBe('refused');
  });
});

describe('W4 catalog sheet', () => {
  it('skips inactive, empty and duplicate rows and sorts by order', () => {
    const rows = [
      ['שתייה', 'בירה', 20, true, 2],
      ['שתייה', 'יין', 25, true, 1],
      ['שתייה', 'מים', 5, false, 3],
      ['', 'בלי קטגוריה', 10, true, 1],
      ['אוכל', 'חינם', 0, true, 1],
      ['שתייה', 'בירה', 22, true, 5],
    ];
    const c = parseCatalog(rows, toAgorot);
    expect(c.map(x => x.name)).toEqual(['יין', 'בירה']);
    expect(c[1].priceAgorot).toBe(2000);
  });
});

describe('W5 undo', () => {
  const base = { role: 'bar' as const, voided: false, ageMinutes: 5, isLastOfMember: true, samePeriod: true };
  it('allows the last action within 30 minutes', () => expect(checkWalletUndo(base)).toBe('ok'));
  it('is a no-op the second time', () => expect(checkWalletUndo({ ...base, voided: true })).toBe('noop'));
  it('blocks late, closed-month and not-last actions', () => {
    expect(() => checkWalletUndo({ ...base, ageMinutes: 31 })).toThrow();
    expect(checkWalletUndo({ ...base, ageMinutes: 31, role: 'admin' })).toBe('ok');
    expect(() => checkWalletUndo({ ...base, samePeriod: false })).toThrow();
    expect(() => checkWalletUndo({ ...base, isLastOfMember: false })).toThrow();
  });
});

describe('W6 description', () => {
  it('lists items with quantities', () => {
    expect(describeLines([{ name: 'בירה', qty: 2 }, { name: 'נקניקייה', qty: 1 }])).toBe('2× בירה, נקניקייה');
  });
});
