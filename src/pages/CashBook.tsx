import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useData } from '@/store/dataStore';
import { PageHeader } from '@/components/ui/PageHeader';
import { Icon } from '@/components/ui/Icon';
import { Modal, ConfirmDialog } from '@/components/ui/Modal';
import { Combo } from '@/components/ui/Combo';
import { TradeModal, CashModal } from '@/components/TransactionModals';
import { EditTransactionModal } from '@/pages/EditTransactionModal';
import { usePrintConfirm } from '@/components/ui/PrintConfirm';
import { useWhatsAppSend } from '@/components/ui/WhatsAppSend';
import { buildPartyLedgerRangeDoc } from '@/lib/reportBuilder';
import { LedgerRangeDialog, type LedgerAction } from '@/components/ui/LedgerRangeDialog';
import type { CashDirection, Purchase, Sale } from '@/types';
import {
  computeTransactionBook,
  computeCashBookSummary,
  computeBondMovement,
  computeLedger,
  computeLedgerRange,
  partyTradeTotals,
  type TxnBookType,
  type TxnBookRow,
} from '@/lib/accounting';
import { formatMoney, formatNumber, formatDate, monthName, defaultDateForPeriod, cx } from '@/lib/utils';
import { toast } from '@/store/toast';
import './statement.css';
import './cashbook.css';

/**
 * Cash Book — the central, unified transaction screen. It is a pure projection
 * over the EXISTING Firebase collections (computeTransactionBook): every
 * Purchase, Sale, Cash Receipt/Payment, Expense and Adjustment already written
 * to Firestore shows up here automatically, with a running physical-cash
 * balance. "New Transaction" reuses the existing forms/modals — no new write
 * logic, no schema or collection changes.
 */
/** Signed cash effect of a row under the CLIENT formula:
 *  Cash in Hand = (Sales − Purchases) + (Received − Paid).
 *  Only those four types move cash; Adjustment / Expense / Income do not. */
function cashSign(type: TxnBookType, amount: number): number {
  switch (type) {
    case 'Sale': case 'Receivable': return amount;
    case 'Purchase': case 'Payable': return -amount;
    default: return 0; // Adjustment, Expense, Income
  }
}

/** Map a party-ledger entry to the minimal row shape edit/delete need. */
function ledgerEntryToRow(e: { refType: string; refId: string }): Pick<TxnBookRow, 'collection' | 'refId' | 'type'> | null {
  switch (e.refType) {
    case 'purchase': return { collection: 'purchases', refId: e.refId, type: 'Purchase' };
    case 'sale': return { collection: 'sales', refId: e.refId, type: 'Sale' };
    case 'cash': return { collection: 'cashTransactions', refId: e.refId, type: 'Receivable' };
    case 'adjustment': return { collection: 'partyAdjustments', refId: e.refId, type: 'Adjustment' };
    default: return null; // opening / closing — not editable
  }
}

export function CashBook() {
  const [params, setParams] = useSearchParams();
  const store = useData();
  const { period, dataset, settings } = store;
  const data = dataset();
  const cur = settings.currency;

  const [tradeModal, setTradeModal] = useState<'purchase' | 'sale' | null>(null);
  const [cashModal, setCashModal] = useState<CashDirection | null>(null);
  const [selParty, setSelParty] = useState('');   // person selector for the 4 buttons
  const [viewParty, setViewParty] = useState(params.get('party') ?? ''); // view ONE party's ledger
  const [ledgerYearView, setLedgerYearView] = useState(false); // full-year grouped ledger
  const [filter, setFilter] = useState<TxnBookType | 'all'>('all');
  const [dateFrom, setDateFrom] = useState(''); // optional date-range filter
  const [dateTo, setDateTo] = useState('');
  // Edit / delete a single transaction row.
  const [editCashId, setEditCashId] = useState<string | null>(null);
  const [editRecord, setEditRecord] = useState<{ kind: 'purchase' | 'sale'; rec: Purchase | Sale | null } | null>(null);
  const printConfirm = usePrintConfirm();
  const whatsapp = useWhatsAppSend();
  const [toDelete, setToDelete] = useState<Pick<TxnBookRow, 'collection' | 'refId'> | null>(null);
  // Tabbing on the Cash Book starts on the Purchase button, so Tab walks
  // Purchase → Sale → Cash Receivable → Cash Payable in order.
  const purchaseBtnRef = useRef<HTMLButtonElement>(null);

  // Deep-links open the SAME small entry modals the Cash Book buttons open, so
  // the F-key shortcuts (F1–F4) and the buttons are identical:
  //   ?cash=received|paid  → Cash Receivable / Cash Payable modal (F3 / F4)
  //   ?trade=sale|purchase → New Sale / New Purchase modal        (F1 / F2)
  // Entries made from any page still appear here automatically.
  useEffect(() => {
    const c = params.get('cash');
    const trade = params.get('trade');
    if (c === 'received' || c === 'paid') {
      setCashModal(c);
      params.delete('cash');
      setParams(params, { replace: true });
    } else if (trade === 'sale' || trade === 'purchase') {
      setTradeModal(trade);
      params.delete('trade');
      setParams(params, { replace: true });
    }
  }, [params]);

  // Land keyboard focus on the Purchase button when the Cash Book opens, so the
  // first Tab moves Purchase → Sale → Cash Receivable → Cash Payable. Skip it if
  // a modal is being opened via a deep-link (?cash/?trade) or a party ledger is
  // being viewed, so we never steal focus from an entry form.
  useEffect(() => {
    if (params.get('cash') || params.get('trade') || params.get('party')) return;
    const id = setTimeout(() => purchaseBtnRef.current?.focus(), 60);
    return () => clearTimeout(id);
    // Run once on mount for this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Per-month view: each month (Cash Book, lists, stock, summary) shows only its
  // OWN entries, so a new month starts fresh. Stock quantity & avg-cost still
  // carry physically via the prior month's closing snapshot (computeStock).
  const rows = useMemo(() => computeTransactionBook(data, period), [data, period]);
  const sum = useMemo(() => computeCashBookSummary(data, period), [data, period]);
  const movement = useMemo(() => computeBondMovement(data, period), [data, period]);

  // Running cash balance under the client formula (Sale +, Purchase −,
  // Received +, Paid −; adjustments/expense don't move cash). The balance is
  // accumulated in CHRONOLOGICAL order, then the list is reversed so the newest
  // entry shows on top (each row still carries its correct running balance).
  const withRunning = useMemo(() => {
    let run = 0;
    return rows
      .map((r) => {
        const delta = cashSign(r.type, r.amount);
        run += delta;
        return { row: r, running: run, delta };
      })
      .reverse();
  }, [rows]);

  // Optional date-range filter on the transaction list (empty = whole month).
  const shown = withRunning.filter((x) =>
    (filter === 'all' || x.row.type === filter) &&
    (!dateFrom || x.row.date >= dateFrom) &&
    (!dateTo || x.row.date <= dateTo)
  );

  const partyOptions = data.parties.map((p) => ({ id: p.id, label: p.name, sub: p.phone }));

  // Per-party ledger view (when a party is picked in the "View party" dropdown).
  // Running balance is RECEIVABLE (+) / PAYABLE (−) — same as the party ledger:
  // opening + cash + manual adjustments; sale/purchase are reference (memo) only.
  const partyLedger = useMemo(() => {
    if (!viewParty) return null;
    const entries = computeLedger(data, viewParty, period);
    // Seed the running balance from the carried-forward opening, but DON'T show
    // the "Opening Balance" row itself (the client doesn't want that line in the
    // ledger). The balance still continues correctly across months.
    let run = 0;
    const rows = entries
      .filter((e) => {
        if (e.refType === 'opening') { run += e.debit - e.credit; return false; }
        return true;
      })
      .map((e) => {
        run += e.debit - e.credit;            // debit => receivable, credit => payable
        return { entry: e, running: run };
      })
      .reverse();
    const trade = partyTradeTotals(data, viewParty, period);
    const name = data.parties.find((p) => p.id === viewParty)?.name ?? '';
    return { rows, trade, name, balance: run };
  }, [viewParty, data, period]);

  // FULL-YEAR ledger for the selected party: every month that has activity,
  // grouped under a month heading (newest month first), each month's rows in
  // date order with a running balance. Gives the complete yearly history for the
  // account without losing prior months.
  const partyYear = useMemo(() => {
    if (!viewParty) return null;
    // Which months (this year) actually have transactions for this party?
    const forParty = (r: { partyId?: string; month: number; year: number }) =>
      r.partyId === viewParty && r.year === period.year;
    const monthsSet = new Set<number>();
    data.purchases.filter(forParty).forEach((r) => monthsSet.add(r.month));
    data.sales.filter(forParty).forEach((r) => monthsSet.add(r.month));
    data.cash.filter(forParty).forEach((r) => monthsSet.add(r.month));
    (data.partyAdjustments ?? []).filter(forParty).forEach((r) => monthsSet.add(r.month));
    const months = [...monthsSet].sort((a, b) => a - b); // chronological for running balance
    let run = 0;
    const groups = months.map((m) => {
      const p = { month: m, year: period.year };
      // Start each month FROM its opening (the balance carried in), but NEVER
      // show the "Opening Balance" row (the client doesn't want that line). The
      // opening already contains every earlier month, so it must replace `run`,
      // not be added to it — adding counted all prior months again each month.
      const rows = computeLedger(data, viewParty, p)
        .filter((e) => {
          if (e.refType === 'opening') { run = e.debit - e.credit; return false; }
          return true;
        })
        .map((e) => {
          run += e.debit - e.credit;
          return { entry: e, running: run };
        });
      return { month: m, rows: rows.reverse() };   // newest-first within the month
    });
    // Hide months that have no real transactions (only an opening) so an empty
    // month doesn't render a blank ledger section.
    const nonEmpty = groups.filter((g) => g.rows.length > 0);
    return { groups: nonEmpty.reverse(), name: data.parties.find((p) => p.id === viewParty)?.name ?? '', balance: run };
  }, [viewParty, data, period]);

  const typeClass = (t: TxnBookType) =>
    t === 'Sale' || t === 'Receivable' || t === 'Income' ? 'pos'
    : t === 'Purchase' || t === 'Payable' || t === 'Expense' ? 'neg'
    : '';

  const FILTERS: (TxnBookType | 'all')[] = ['all', 'Purchase', 'Sale', 'Receivable', 'Payable'];

  /** Open the right edit modal for a transaction row (by its collection). */
  const startEdit = (r: Pick<TxnBookRow, 'collection' | 'refId'>) => {
    switch (r.collection) {
      case 'cashTransactions': {
        const dir = data.cash.find((c) => c.id === r.refId)?.direction ?? 'received';
        setEditCashId(r.refId); setCashModal(dir);
        break;
      }
      case 'purchases': setEditRecord({ kind: 'purchase', rec: data.purchases.find((p) => p.id === r.refId) ?? null }); break;
      case 'sales': setEditRecord({ kind: 'sale', rec: data.sales.find((s) => s.id === r.refId) ?? null }); break;
    }
  };

  /** Delete a transaction row via the matching store method. */
  const doDelete = async () => {
    const r = toDelete;
    setToDelete(null);
    if (!r) return;
    if (r.collection === 'purchases' || r.collection === 'sales' || r.collection === 'cashTransactions') {
      await store.deleteRecord(r.collection, r.refId);
    } else if (r.collection === 'expenses') {
      await store.deleteExpense(r.refId);
    } else if (r.collection === 'partyAdjustments') {
      await store.deletePartyAdjustment(r.refId);
    }
  };

  /** Print / download / WhatsApp the selected party's ledger. Each opens the
   *  period picker first, and the statement then holds ONLY the dates chosen —
   *  these used to send the whole year whatever was selected. */
  const [ledgerAction, setLedgerAction] = useState<LedgerAction | null>(null);
  const partyEarliest = useMemo(() => {
    if (!viewParty) return defaultDateForPeriod(period);
    const dates = [
      ...data.cash.filter((r) => r.partyId === viewParty).map((r) => r.date),
      ...(data.partyAdjustments ?? []).filter((r) => r.partyId === viewParty).map((r) => r.date),
      ...data.sales.filter((r) => r.partyId === viewParty).map((r) => r.date),
      ...data.purchases.filter((r) => r.partyId === viewParty).map((r) => r.date),
    ].sort();
    return dates[0] ?? defaultDateForPeriod(period);
  }, [viewParty, data, period]);
  const ledgerCount = useMemo(
    () => (from: string, to: string) => (viewParty ? computeLedgerRange(data, viewParty, from, to).entries.length : 0),
    [viewParty, data]
  );
  const runLedgerAction = (from: string, to: string) => {
    const action = ledgerAction;
    setLedgerAction(null);
    if (!viewParty || !action) return;
    const party = data.parties.find((p) => p.id === viewParty);
    const span = from === to ? formatDate(from) : `${formatDate(from)} – ${formatDate(to)}`;
    const fileName = `ledger-${party?.name ?? 'party'}-${from}_to_${to}.pdf`;
    const makeDoc = () => buildPartyLedgerRangeDoc(data, settings, viewParty, from, to);
    if (action === 'print') printConfirm.print({ makeDoc, fileName });
    else if (action === 'pdf') { makeDoc().save(fileName); toast.success('Ledger PDF downloaded'); }
    else whatsapp.send({
      makeDoc, fileName,
      message: `${party?.name ?? 'Party'} — Ledger (${span})\n${settings.businessName || 'USAMA RAZA'}`,
      toName: party?.name,
      toPhone: party?.phone,
    });
  };

  return (
    <div>
      <PageHeader
        title="Cash Book"
        subtitle={`${monthName(period.month)} ${period.year} · every transaction in one place`}
      />

      {/* Summary cards — everything the old Dashboard showed, on this one page. */}
      <div className="cb-cards">
        <div className={cx('cb-card hero', sum.cashInHand >= 0 ? 'pos' : 'neg')}>
          <span className="cb-card-label">Cash in Hand</span>
          <span className="cb-card-value">{formatMoney(sum.cashInHand, cur)}</span>
          <span className="cb-card-sub">(Sales − Purchase) + (Received − Paid)</span>
        </div>
        <div className="cb-card">
          <span className="cb-card-label">{sum.profit >= 0 ? 'Profit' : 'Loss'}</span>
          <span className={cx('cb-card-value', sum.profit >= 0 ? 'pos' : 'neg')}>{formatMoney(Math.abs(sum.profit), cur)}</span>
          <span className="cb-card-sub">Sales − Cost of Sales</span>
        </div>
        <div className="cb-card">
          <span className="cb-card-label">Total Sales</span>
          <span className="cb-card-value">{formatMoney(sum.totalSales, cur)}</span>
        </div>
        <div className="cb-card">
          <span className="cb-card-label">Total Purchases</span>
          <span className="cb-card-value">{formatMoney(sum.totalPurchases, cur)}</span>
        </div>
      </div>

      {/* Entry box: pick a person, then one of 4 buttons opens a fill-in form. */}
      <div className="card cb-entry">
        <div className="cb-entry-title"><Icon name="plus" size={16} /> New Entry</div>
        <div className="cb-entry-row">
          <div className="field cb-entry-party">
            <label>Person / Party <span className="faint">(optional for Sale/Purchase)</span></label>
            <Combo
              value={selParty}
              options={partyOptions}
              placeholder="Select or create a party"
              allowCreate
              onChange={setSelParty}
            />
          </div>
          <div className="cb-entry-buttons">
            <button ref={purchaseBtnRef} className="btn btn-danger" onClick={() => setTradeModal('purchase')}>
              <Icon name="purchase" size={16} /> Purchase
            </button>
            <button className="btn btn-green" onClick={() => setTradeModal('sale')}>
              <Icon name="sale" size={16} /> Sale
            </button>
            <button className="btn btn-green" onClick={() => setCashModal('received')}>
              <Icon name="arrow-down" size={16} /> Cash Receivable
            </button>
            <button className="btn btn-danger" onClick={() => setCashModal('paid')}>
              <Icon name="arrow-up" size={16} /> Cash Payable
            </button>
          </div>
        </div>
      </div>

      <div className="card statement-card">
        <div className="cb-txn-head">
          <div className="stmt-title" style={{ margin: 0 }}>
            {partyLedger ? `${partyLedger.name} — Ledger` : `Transactions · ${formatNumber(sum.txnCount)}`}
          </div>
          {/* Dropdown to view ONE party's ledger (transactions + running balance). */}
          <div className="cb-viewparty no-print">
            <label className="faint">View party</label>
            <Combo
              value={viewParty}
              options={[{ id: '', label: 'All parties (Cash Book)' }, ...partyOptions]}
              placeholder="All parties"
              onChange={setViewParty}
            />
          </div>
          {partyLedger && (
            <div className="row no-print" style={{ gap: 6 }}>
              <div className="segment" title="Show only the selected month, or the whole year grouped by month">
                <button className={cx(!ledgerYearView && 'active')} onClick={() => setLedgerYearView(false)}>This Month</button>
                <button className={cx(ledgerYearView && 'active')} onClick={() => setLedgerYearView(true)}>Full Year</button>
              </div>
              <button className="btn btn-sm" title="Print this party's ledger" onClick={() => setLedgerAction('print')}>
                <Icon name="print" size={15} /> Print
              </button>
              <button className="btn btn-sm" title="Download this party's ledger PDF" onClick={() => setLedgerAction('pdf')}>
                <Icon name="pdf" size={15} /> PDF
              </button>
              <button className="btn btn-sm btn-wa" title="Send this party's ledger on WhatsApp" onClick={() => setLedgerAction('whatsapp')}>
                <Icon name="whatsapp" size={15} /> WhatsApp
              </button>
            </div>
          )}
        </div>

        {partyLedger ? (
          /* ---- Per-party ledger view: receivable/payable running balance ---- */
          <>
            <div className="stmt-summary">
              <div className="stmt-sum-item">
                <span className="stmt-sum-label">Total Purchased</span>
                <span className="stmt-sum-value">{formatMoney(partyLedger.trade.purchased, cur)}</span>
              </div>
              <div className="stmt-sum-item">
                <span className="stmt-sum-label">Total Sold</span>
                <span className="stmt-sum-value">{formatMoney(partyLedger.trade.sold, cur)}</span>
              </div>
              {/* Sign is applied automatically: Receivable is +, Payable is −. */}
              <div className="stmt-sum-item">
                <span className="stmt-sum-label">Receivable</span>
                <span className="stmt-sum-value pos">
                  {partyLedger.balance > 0 ? `+${formatMoney(partyLedger.balance, cur)}` : formatMoney(0, cur)}
                </span>
              </div>
              <div className="stmt-sum-item">
                <span className="stmt-sum-label">Payable</span>
                <span className="stmt-sum-value neg">
                  {partyLedger.balance < 0 ? `−${formatMoney(Math.abs(partyLedger.balance), cur)}` : formatMoney(0, cur)}
                </span>
              </div>
              <div className="stmt-sum-item">
                <span className="stmt-sum-label">Status</span>
                <span className={cx('stmt-sum-value', partyLedger.balance > 0 ? 'pos' : partyLedger.balance < 0 ? 'neg' : '')}>
                  {partyLedger.balance > 0 ? 'Receivable' : partyLedger.balance < 0 ? 'Payable' : 'Settled'}
                </span>
              </div>
            </div>
            {ledgerYearView ? (
              /* ---- Full-year ledger: grouped under month headings ---- */
              !partyYear || partyYear.groups.length === 0 ? (
                <div className="empty">No transactions for this party this year.</div>
              ) : (
                <div className="table-wrap">
                  {partyYear.groups.map((g) => (
                    <div key={g.month} style={{ marginBottom: 14 }}>
                      <div className="section-title" style={{ marginBottom: 6 }}>
                        <Icon name="calendar" size={15} /> {monthName(g.month)} {period.year} · {g.rows.length} entr{g.rows.length === 1 ? 'y' : 'ies'}
                      </div>
                      <table className="grid stmt-grid stack-sm">
                        <thead>
                          <tr>
                            <th>Date</th><th>Details</th>
                            <th className="num">Debit (+)</th><th className="num">Credit (−)</th><th className="num">Receivable / Payable</th>
                          </tr>
                        </thead>
                        <tbody>
                          {g.rows.map(({ entry: e, running }) => (
                            <tr key={e.id}>
                              <td data-label="Date">{formatDate(e.date)}</td>
                              <td data-label="Details">
                                {e.memo ? <>{e.description} — {formatMoney(e.memo, cur)} <span className="faint">(reference)</span></> : e.description}
                              </td>
                              <td data-label="Debit (+)" className="num mono">{e.debit ? formatMoney(e.debit, cur) : e.memo ? <span className="faint">ref</span> : '—'}</td>
                              <td data-label="Credit (−)" className="num mono">{e.credit ? formatMoney(e.credit, cur) : e.memo ? <span className="faint">ref</span> : '—'}</td>
                              <td data-label="Receivable / Payable" className={cx('num mono stmt-bal', running > 0 ? 'pos' : running < 0 ? 'neg' : '')}>
                                {running === 0 ? formatMoney(0, cur) : running > 0 ? `+${formatMoney(running, cur)} Receivable` : `−${formatMoney(Math.abs(running), cur)} Payable`}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ))}
                </div>
              )
            ) : partyLedger.rows.length === 0 ? (
              <div className="empty">No transactions for this party this month.</div>
            ) : (
              <div className="table-wrap">
                <table className="grid stmt-grid stack-sm">
                  <thead>
                    <tr>
                      <th>Date</th><th>Details</th>
                      <th className="num">Debit (+)</th><th className="num">Credit (−)</th><th className="num">Receivable / Payable</th>
                      <th className="no-print"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {partyLedger.rows.map(({ entry: e, running }) => {
                      const row = ledgerEntryToRow(e);
                      return (
                      <tr key={e.id}>
                        <td data-label="Date">{formatDate(e.date)}</td>
                        <td data-label="Details">
                          {e.memo
                            ? <>{e.description} — {formatMoney(e.memo, cur)} <span className="faint">(reference)</span></>
                            : e.description}
                        </td>
                        <td data-label="Debit (+)" className="num mono">
                          {e.debit ? formatMoney(e.debit, cur) : e.memo ? <span className="faint">ref</span> : '—'}
                        </td>
                        <td data-label="Credit (−)" className="num mono">
                          {e.credit ? formatMoney(e.credit, cur) : e.memo ? <span className="faint">ref</span> : '—'}
                        </td>
                        <td data-label="Receivable / Payable" className={cx('num mono stmt-bal', running > 0 ? 'pos' : running < 0 ? 'neg' : '')}>
                          {running === 0 ? formatMoney(0, cur)
                            : running > 0 ? `+${formatMoney(running, cur)} Receivable`
                            : `−${formatMoney(Math.abs(running), cur)} Payable`}
                        </td>
                        <td className="no-print actions-cell">
                          {row && (
                            <div className="row" style={{ gap: 2, justifyContent: 'flex-end' }}>
                              <button className="btn btn-ghost btn-icon btn-sm" title="Edit" onClick={() => startEdit(row)}>
                                <Icon name="settings" size={14} />
                              </button>
                              <button className="btn btn-ghost btn-icon btn-sm del-btn" title="Delete" onClick={() => setToDelete(row)}>
                                <Icon name="trash" size={14} />
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );})}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : (
          /* ---- Full Cash Book view (all parties) ---- */
          <>
            <div className="cashbook-filters no-print" style={{ alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
              {FILTERS.map((f) => (
                <button
                  key={f}
                  className={cx('chip', filter === f && 'chip-done')}
                  onClick={() => setFilter(f)}
                >
                  {f === 'all' ? 'All' : f}
                </button>
              ))}
              <span className="spacer" style={{ flex: 1 }} />
              <label className="faint" style={{ fontSize: 12 }}>From</label>
              <input type="date" className="input" style={{ width: 'auto', height: 32 }} value={dateFrom} onChange={(e) => setDateFrom(e.target.value)} aria-label="From date" />
              <label className="faint" style={{ fontSize: 12 }}>To</label>
              <input type="date" className="input" style={{ width: 'auto', height: 32 }} value={dateTo} onChange={(e) => setDateTo(e.target.value)} aria-label="To date" />
              {(dateFrom || dateTo) && (
                <button className="btn btn-sm btn-ghost" onClick={() => { setDateFrom(''); setDateTo(''); }} title="Clear date range">Clear</button>
              )}
            </div>

            {shown.length === 0 ? (
              <div className="empty">
                No transactions yet this month. Pick a person and press <strong>Sale</strong>, <strong>Purchase</strong>,
                <strong> Received</strong> or <strong>Paid</strong> above — it will appear here instantly.
              </div>
            ) : (
              <div className="table-wrap">
                <table className="grid stmt-grid stack-sm">
                  <thead>
                    <tr>
                      <th>Date</th><th>Voucher #</th><th>Type</th><th>Party</th><th>Details</th>
                      <th className="num">Qty</th><th className="num">Rate</th>
                      <th className="num">Amount</th><th className="num">Cash Balance</th>
                      <th className="no-print"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(({ row: r, running, delta }) => (
                      <tr key={r.id}>
                        <td data-label="Date">{formatDate(r.date)}</td>
                        <td data-label="Voucher #" className="mono">{r.voucher}</td>
                        <td data-label="Type"><span className={typeClass(r.type)}>{r.type}</span></td>
                        <td data-label="Party">{r.partyName}</td>
                        <td data-label="Details">{r.description}</td>
                        <td data-label="Qty" className="num mono">{r.qty ? formatNumber(r.qty) : '-'}</td>
                        <td data-label="Rate" className="num mono">{r.rate ? formatNumber(r.rate) : '-'}</td>
                        <td data-label="Amount" className={cx('num mono', typeClass(r.type))}>
                          {delta > 0 ? '+' : delta < 0 ? '−' : ''}{formatMoney(r.amount, cur)}
                        </td>
                        <td data-label="Cash Balance" className={cx('num mono stmt-bal', running >= 0 ? 'pos' : 'neg')}>
                          {delta === 0 ? '—' : formatMoney(running, cur)}
                        </td>
                        <td className="no-print actions-cell">
                          <div className="row" style={{ gap: 2, justifyContent: 'flex-end' }}>
                            <button className="btn btn-ghost btn-icon btn-sm" title="Edit" onClick={() => startEdit(r)}>
                              <Icon name="settings" size={14} />
                            </button>
                            <button className="btn btn-ghost btn-icon btn-sm del-btn" title="Delete" onClick={() => setToDelete(r)}>
                              <Icon name="trash" size={14} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>

      <TradeModal kind={tradeModal} defaultParty={selParty} onClose={() => setTradeModal(null)} />
      <CashModal direction={cashModal} defaultParty={selParty} editId={editCashId} onClose={() => { setCashModal(null); setEditCashId(null); }} />
      <EditTransactionModal
        kind={editRecord?.kind ?? 'purchase'}
        record={editRecord?.rec ?? null}
        onClose={() => setEditRecord(null)}
      />
      <ConfirmDialog
        open={!!toDelete}
        title="Delete this transaction?"
        message="This permanently removes the transaction and updates all balances."
        confirmLabel="Delete" danger
        onConfirm={doDelete}
        onCancel={() => setToDelete(null)}
      />
      <LedgerRangeDialog
        action={ledgerAction}
        partyName={data.parties.find((p) => p.id === viewParty)?.name ?? ''}
        earliest={partyEarliest}
        countIn={ledgerCount}
        onConfirm={runLedgerAction}
        onClose={() => setLedgerAction(null)}
      />
      {printConfirm.dialog}
      {whatsapp.dialog}
    </div>
  );
}

