import { describe, it, expect } from 'vitest';
import {
  computeStock, computePartyBalances, computeLedger, yearDataset, YEAR_PERIOD, type DataSet,
} from './accounting';
import { buildSections } from './reportBuilder';
import type { Purchase, Sale, CashTransaction, MonthlyClosing } from '@/types';

/**
 * Full-year views stamp every record of the year into December. They used to
 * open from the real November snapshot — which already contains the whole year
 * — and then add the whole year again, so once November was closed a party's
 * full-year ledger PDF showed exactly DOUBLE its balance (Ramish: 5,784,446
 * instead of 2,892,223). The year must open from the previous year's close.
 */
const now = Date.now();
const meta = (m: number) => ({ month: m, year: 2026, createdAt: now, updatedAt: now });
const cash = (id: string, m: number, dir: 'received' | 'paid', amount: number): CashTransaction =>
  ({ id, partyId: 'R', direction: dir, amount, date: `2026-${String(m).padStart(2, '0')}-10`, ...meta(m) });

const base: DataSet = {
  parties: [{ id: 'R', name: 'Ramish', openingBalance: 0, createdAt: now, updatedAt: now }],
  bondTypes: [{ id: 'b1', name: '1500', faceValue: 1500, createdAt: now, updatedAt: now }],
  purchases: [
    { id: 'p1', partyId: 'R', bondTypeId: 'b1', quantity: 10, rate: 1000, amount: 10000, payment: 'credit', date: '2026-08-05', ...meta(8) } as Purchase,
  ],
  sales: [
    { id: 's1', partyId: 'R', bondTypeId: 'b1', quantity: 4, rate: 1200, amount: 4800, receipt: 'credit', costOfGoods: 0, profit: 0, date: '2026-10-05', ...meta(10) } as Sale,
  ],
  cash: [cash('c1', 8, 'received', 500000), cash('c2', 10, 'paid', 900000), cash('c3', 11, 'paid', 100000)],
  partyAdjustments: [], expenses: [], closings: [], opening: null,
};
const NOV = { month: 11, year: 2026 };
// Every month closed the way the app does it, November included.
const closeAll = (d: DataSet): DataSet => {
  const closings: MonthlyClosing[] = [];
  for (const m of [7, 8, 9, 10, 11]) {
    const P = { month: m, year: 2026 };
    const cur = { ...d, closings: [...closings] };
    closings.push({
      id: `2026-${m}`, month: m, year: 2026, closedAt: now, closedBy: 't',
      stockSnapshot: computeStock(cur, P),
      partyBalances: computePartyBalances(cur, P).map((b) => ({ partyId: b.partyId, balance: b.balance })),
      summary: {} as MonthlyClosing['summary'],
    });
  }
  return { ...d, closings };
};

describe('Full-year views do not double-count when November is closed', () => {
  const closed = closeAll(base);
  const truth = computePartyBalances(closed, NOV)[0].balance;   // -500,000

  it('the true balance is -500,000', () => {
    expect(truth).toBe(-500000);
  });

  it('full-year party balance equals the true balance, not double', () => {
    const yd = yearDataset(closed, 2026);
    expect(computePartyBalances(yd, YEAR_PERIOD(2026))[0].balance).toBe(truth);
  });

  it('full-year ledger PDF ends on the true balance', () => {
    const sec = buildSections(yearDataset(closed, 2026), YEAR_PERIOD(2026), 'ledger', 'R')[0];
    expect(sec.foot![sec.foot!.length - 1]).toBe('500,000 (-)');
  });

  it('full-year ledger opens at zero for the first year', () => {
    const led = computeLedger(yearDataset(closed, 2026), 'R', YEAR_PERIOD(2026));
    const open = led.find((e) => e.refType === 'opening')!;
    expect(open.debit + open.credit).toBe(0);
  });

  it('full-year stock equals the real November close, not double', () => {
    const yd = yearDataset(closed, 2026);
    expect(computeStock(yd, YEAR_PERIOD(2026))[0].closingQty).toBe(computeStock(closed, NOV)[0].closingQty);
    expect(computeStock(yd, YEAR_PERIOD(2026))[0].closingQty).toBe(6);
  });

  it('same answers with nothing closed', () => {
    const yd = yearDataset(base, 2026);
    expect(computePartyBalances(yd, YEAR_PERIOD(2026))[0].balance).toBe(truth);
    expect(computeStock(yd, YEAR_PERIOD(2026))[0].closingQty).toBe(6);
  });

  it('the next year opens from this year’s close', () => {
    const yd27 = yearDataset(closed, 2027);
    const led = computeLedger(yd27, 'R', YEAR_PERIOD(2027));
    expect(led.find((e) => e.refType === 'opening')!.credit).toBe(500000);   // carried-in payable
    expect(computePartyBalances(yd27, YEAR_PERIOD(2027))[0].balance).toBe(truth);
  });
});

describe('Screen Full-Year running balance', () => {
  // Mirrors CashBook partyYear: each month STARTS from its opening.
  it('ends on the true balance, month after month', () => {
    const closed = closeAll(base);
    let run = 0;
    for (const m of [7, 8, 9, 10, 11]) {
      computeLedger(closed, 'R', { month: m, year: 2026 }).forEach((e) => {
        if (e.refType === 'opening') run = e.debit - e.credit; else run += e.debit - e.credit;
      });
    }
    expect(run).toBe(-500000);
  });
});
