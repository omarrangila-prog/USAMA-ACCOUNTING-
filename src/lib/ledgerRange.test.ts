import { describe, it, expect } from 'vitest';
import { computeLedgerRange, computePartyBalances, type DataSet } from './accounting';
import { buildPartyLedgerRangeDoc } from './reportBuilder';
import type { CashTransaction, Sale, Settings } from '@/types';

/**
 * Statements for a chosen period. Print, PDF and WhatsApp used to send the whole
 * year whatever was selected; now a "last 7 days" statement holds exactly those
 * 7 days, starting from the balance carried in.
 */
const now = Date.now();
const c = (id: string, date: string, dir: 'received' | 'paid', amount: number): CashTransaction =>
  ({ id, partyId: 'Y', direction: dir, amount, date, month: Number(date.slice(5, 7)), year: Number(date.slice(0, 4)), createdAt: now, updatedAt: now });
const data: DataSet = {
  parties: [{ id: 'Y', name: 'Yameen', openingBalance: 1000, createdAt: now, updatedAt: now }],
  bondTypes: [{ id: 'b1', name: '1500', faceValue: 1500, createdAt: now, updatedAt: now }],
  purchases: [],
  sales: [{ id: 's1', partyId: 'Y', bondTypeId: 'b1', quantity: 1, rate: 500, amount: 500, receipt: 'credit', costOfGoods: 0, profit: 0, date: '2026-12-15', month: 12, year: 2026, createdAt: now, updatedAt: now } as Sale],
  cash: [
    c('a', '2026-11-28', 'received', 5000),   // before the range
    c('b', '2026-12-10', 'paid', 2000),
    c('d', '2026-12-14', 'received', 300),
    c('e', '2026-12-20', 'paid', 100),
    c('f', '2026-12-21', 'received', 9999),   // after the range
  ],
  partyAdjustments: [], expenses: [], closings: [], opening: null,
};

describe('Ledger for a chosen period', () => {
  const r = computeLedgerRange(data, 'Y', '2026-12-10', '2026-12-20');

  it('holds only entries dated inside the range', () => {
    expect(r.entries.map((e) => e.date)).toEqual(['2026-12-10', '2026-12-14', '2026-12-15', '2026-12-20']);
    expect(r.entries.every((e) => e.date >= '2026-12-10' && e.date <= '2026-12-20')).toBe(true);
  });

  it('opens with the balance carried in before the first day', () => {
    expect(r.opening).toBe(6000);   // 1,000 opening + 5,000 received on 28 Nov
  });

  it('closes on the same balance the full ledger has on the last day', () => {
    const close = r.opening + r.entries.reduce((a, e) => a + e.debit - e.credit, 0);
    expect(close).toBe(4200);
    // Matches the month balance once later entries are excluded.
    const upTo20 = { ...data, cash: data.cash.filter((x) => x.date <= '2026-12-20') };
    expect(computePartyBalances(upTo20, { month: 12, year: 2026 })[0].balance).toBe(4200);
  });

  it('a single day is just that day', () => {
    expect(computeLedgerRange(data, 'Y', '2026-12-14', '2026-12-14').entries.map((e) => e.date)).toEqual(['2026-12-14']);
  });

  it('a range spanning two months works', () => {
    const two = computeLedgerRange(data, 'Y', '2026-11-01', '2026-12-31');
    expect(two.opening).toBe(1000);
    expect(two.entries).toHaveLength(6);
  });

  it('a reversed range returns nothing rather than everything', () => {
    expect(computeLedgerRange(data, 'Y', '2026-12-20', '2026-12-10').entries).toHaveLength(0);
  });

  it('builds a one-page PDF for a short period', () => {
    const doc = buildPartyLedgerRangeDoc(data, { businessName: 'T', currency: 'Rs' } as Settings, 'Y', '2026-12-10', '2026-12-20');
    expect(doc.getNumberOfPages()).toBe(1);
  });
});
