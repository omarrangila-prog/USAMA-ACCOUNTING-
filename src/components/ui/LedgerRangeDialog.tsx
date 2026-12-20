import { useEffect, useMemo, useState } from 'react';
import { Modal } from './Modal';
import { Icon } from './Icon';
import { todayISO, formatDate } from '@/lib/utils';

export type LedgerAction = 'whatsapp' | 'print' | 'pdf';

/** A quick period: a number of days, weeks, months or years back from today. */
interface Preset { label: string; days?: number; months?: number; all?: boolean }

const PRESETS: Preset[] = [
  { label: 'Today', days: 1 },
  { label: '2 days', days: 2 },
  { label: '3 days', days: 3 },
  { label: '4 days', days: 4 },
  { label: '5 days', days: 5 },
  { label: '6 days', days: 6 },
  { label: '10 days', days: 10 },
  { label: '1 week', days: 7 },
  { label: '2 weeks', days: 14 },
  { label: '3 weeks', days: 21 },
  { label: '4 weeks', days: 28 },
  { label: '1 month', months: 1 },
  { label: '2 months', months: 2 },
  { label: '3 months', months: 3 },
  { label: '6 months', months: 6 },
  { label: '1 year', months: 12 },
  { label: 'From start', all: true },
];

const iso = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** First day of a preset's window, counting today as day one. */
function startOf(p: Preset, today: string, earliest: string): string {
  if (p.all) return earliest;
  const d = new Date(`${today}T12:00:00`);
  if (p.days) d.setDate(d.getDate() - (p.days - 1));
  if (p.months) { d.setMonth(d.getMonth() - p.months); d.setDate(d.getDate() + 1); }
  return iso(d);
}

const ACTION = {
  whatsapp: { verb: 'Send on WhatsApp', icon: 'whatsapp', cls: 'btn-wa' },
  print: { verb: 'Print', icon: 'print', cls: 'btn-primary' },
  pdf: { verb: 'Download PDF', icon: 'pdf', cls: 'btn-primary' },
} as const;

/**
 * Asks which period a party's ledger should cover before it is sent, printed or
 * downloaded, so a "last week" statement contains last week and nothing more.
 */
export function LedgerRangeDialog({
  action, partyName, earliest, countIn, onConfirm, onClose,
}: {
  action: LedgerAction | null;
  partyName: string;
  /** Date of the party's first entry — where "From start" begins. */
  earliest: string;
  /** How many entries fall in a range, shown live so the choice can be checked. */
  countIn: (from: string, to: string) => number;
  onConfirm: (from: string, to: string) => void;
  onClose: () => void;
}) {
  const today = todayISO();
  const [preset, setPreset] = useState<string>('1 week');
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);

  // Every time the dialog opens, start from "1 week" ending today.
  useEffect(() => {
    if (!action) return;
    setPreset('1 week');
    setFrom(startOf(PRESETS.find((p) => p.label === '1 week')!, today, earliest));
    setTo(today);
  }, [action, today, earliest]);

  const count = useMemo(() => (from && to && from <= to ? countIn(from, to) : 0), [from, to, countIn]);
  if (!action) return null;
  const a = ACTION[action];
  const valid = !!from && !!to && from <= to;

  const pick = (p: Preset) => {
    setPreset(p.label);
    setFrom(startOf(p, today, earliest));
    setTo(today);
  };

  return (
    <Modal
      open
      title={`${partyName} — choose period`}
      subtitle="Only the entries in this period go in the statement"
      width={520}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${a.cls}`} disabled={!valid} onClick={() => onConfirm(from, to)}>
            <Icon name={a.icon} size={15} /> {a.verb}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {PRESETS.map((p) => (
          <button
            key={p.label}
            className={`btn btn-sm ${preset === p.label ? 'btn-primary' : ''}`}
            onClick={() => pick(p)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, marginTop: 14 }}>
        <div className="field" style={{ flex: '1 1 140px' }}>
          <label>From</label>
          <input type="date" className="input" value={from} max={to || undefined}
            onChange={(e) => { setFrom(e.target.value); setPreset('custom'); }} />
        </div>
        <div className="field" style={{ flex: '1 1 140px' }}>
          <label>To</label>
          <input type="date" className="input" value={to} min={from || undefined}
            onChange={(e) => { setTo(e.target.value); setPreset('custom'); }} />
        </div>
      </div>

      <p className="muted" style={{ fontSize: 13, margin: '12px 0 0' }}>
        {valid
          ? <>{formatDate(from)}{from !== to && <> – {formatDate(to)}</>} · <strong>{count}</strong> {count === 1 ? 'entry' : 'entries'}</>
          : 'The From date must be on or before the To date.'}
      </p>
    </Modal>
  );
}
