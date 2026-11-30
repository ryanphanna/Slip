import { useEffect, useState } from 'react';
import AlsoSpent from '../components/AlsoSpent.jsx';
import CategoryBar from '../components/CategoryBar.jsx';
import { call } from '../firebase.js';
import { accountGapsLabel, countLabel, formatListDate, formatMoney, monthLabel } from '../format.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// CAD spent each month as bars; the amount shows on hover or focus.
function MonthChart({ months }) {
  const max = Math.max(...months.map((month) => month.total));
  return <div className="points-chart spending-chart" role="list">
    {months.map((month, index) => {
      const amount = month.total > 0 ? formatMoney(month.total) : 'None';
      return <div key={month.monthKey} className="points-chart-month" role="listitem" tabIndex={0} aria-label={`${month.month}: ${amount}`} data-value={amount}>
        <div className="points-chart-track">
          {month.total > 0 && <div className="points-chart-bar" style={{ height: `${Math.max(4, (month.total / max) * 100)}%` }} />}
        </div>
        <span className="points-chart-label">{MONTHS[index]}</span>
      </div>;
    })}
  </div>;
}

// "Monthly", "Every 12 days", "Monthly (1 charge so far)".
function howOften(s) {
  const label = s.frequency === 'irregular' ? `Every ${s.everyDays} days` : s.frequency[0].toUpperCase() + s.frequency.slice(1);
  return s.chargeCount === 1 ? `${label} (1 charge so far)` : label;
}

function SubscriptionRow({ s }) {
  const money = (value) => formatMoney(value, s.currency || 'CAD');
  return <li>
    <span className="recap-store-name">
      {s.merchant}
      <small className="muted">{howOften(s)} · typically {money(s.typicalAmount)} · last charged {formatListDate(s.lastBilled)}</small>
    </span>
    <span className="subscription-cost">
      <strong>{money(s.monthlyCost)}/mo</strong>
      <small className="muted">{money(s.yearlyCost)}/yr</small>
    </span>
  </li>;
}

// Recurring charges from receipts and statements (RYN-867), dated by the
// printed date. Ones that seem to have stopped sit apart, out of the totals.
function Subscriptions({ version }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    call('getSubscriptions')
      .then((data) => { if (current) setResult(data); })
      .catch((err) => { if (current) setError(err.message || 'Could not load subscriptions.'); });
    return () => { current = false; };
  }, [version]);

  if (error) return <p className="error">{error}</p>;
  if (!result) return null;
  const { subscriptions, endedSubscriptions = [] } = result;
  const others = Object.entries(result.overheadByCurrency || {});
  return <article className="card section-card">
    <h3>Subscriptions</h3>
    {subscriptions.length === 0
      ? <p className="muted">No recurring charges found.</p>
      : <>
        <p className="subscription-total"><strong>{formatMoney(result.totalMonthlyOverhead)} a month</strong> <span className="muted">· {formatMoney(result.totalYearlyCost)} a year</span></p>
        {others.length > 0 && <p className="muted">Also: {others.map(([code, amount]) => `${formatMoney(amount, code)} a month`).join(', ')}</p>}
        <ul className="recap-stores">{subscriptions.map((s) => <SubscriptionRow key={s.merchant} s={s} />)}</ul>
      </>}
    {endedSubscriptions.length > 0 && <details className="subscriptions-ended">
      <summary>{countLabel(endedSubscriptions.length, 'subscription')} may have ended</summary>
      <ul className="recap-stores">{endedSubscriptions.map((s) => <SubscriptionRow key={s.merchant} s={s} />)}</ul>
    </details>}
  </article>;
}

// Cards and bank accounts seen in imported statements (RYN-871), with the
// dates each covers. Flags one with nothing since before last month.
function Accounts({ version }) {
  const [accounts, setAccounts] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    call('getAccounts')
      .then((data) => { if (current) setAccounts(data.accounts || []); })
      .catch((err) => { if (current) setError(err.message || 'Could not load cards and accounts.'); });
    return () => { current = false; };
  }, [version]);

  if (error) return <p className="error">{error}</p>;
  if (!accounts) return null;
  return <article className="card section-card">
    <h3>Cards &amp; accounts</h3>
    {accounts.length === 0
      ? <p className="muted">No statements imported yet.</p>
      : <ul className="recap-stores">{accounts.map((a) => {
        const gaps = accountGapsLabel(a.gaps);
        return <li key={`${a.name} ${a.last4 || ''}`}>
          <span className="recap-store-name">
            {a.name}{a.last4 && <span className="muted"> ····{a.last4}</span>}
            <small className="muted">{a.kind === 'chequing' ? 'Chequing' : 'Credit card'} · {formatListDate(a.firstDate)} to {formatListDate(a.lastDate)}</small>
            {gaps && <small className="muted">{gaps}</small>}
            {a.noStatementSince && <small className="budget-over">No statement since {monthLabel(a.noStatementSince)}</small>}
          </span>
          <span className="muted">{countLabel(a.chargeCount, 'charge')}</span>
        </li>;
      })}</ul>}
  </article>;
}

// A year of spending (RYN-869): the total, each month, categories and top
// stores, by the date printed on each receipt. CAD only, like the recap.
export default function SpendingView({ version }) {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setError('');
    call('getYearSummary', { year })
      .then((result) => { if (current) setSummary(result); })
      .catch((err) => { if (current) setError(err.message || 'Could not load this year.'); });
    return () => { current = false; };
  }, [year, version]);

  const years = [...new Set([new Date().getFullYear(), year, ...(summary?.years || [])])].sort((a, b) => b - a);
  const picker = <label className="year-picker">
    <span className="muted">Year</span>
    <select value={year} onChange={(e) => setYear(Number(e.target.value))}>
      {years.map((option) => <option key={option} value={option}>{option}</option>)}
    </select>
  </label>;

  if (error) return <section className="page-column card-stack">{picker}<p className="error">{error}</p></section>;
  if (!summary || summary.year !== year) return <section className="page-column card-stack">{picker}<p className="empty">Loading…</p></section>;

  const hasSpending = summary.count > 0 || Object.keys(summary.byCurrency || {}).length > 0;
  return <section className="page-column card-stack">
    {picker}
    <article className="card notification-card">
      <div>
        <p className="eyebrow">Yearly spending</p>
        <h3>{summary.year}</h3>
        <strong>{formatMoney(summary.total)} <span className="muted">across {countLabel(summary.count, 'receipt')}</span></strong>
        <AlsoSpent byCurrency={summary.byCurrency} />
      </div>
      {hasSpending ? <MonthChart months={summary.months} /> : <p className="muted">No spending recorded in {summary.year}.</p>}
      <CategoryBar categories={summary.categories} showAll />
    </article>

    {summary.topMerchants.length > 0 && <article className="card section-card">
      <h3>Top stores</h3>
      <ol className="recap-stores">
        {summary.topMerchants.map((store) => <li key={store.name}>
          <span className="recap-store-name">{store.name}<small className="muted">{countLabel(store.count, 'receipt')}</small></span>
          <strong>{formatMoney(store.total)}</strong>
        </li>)}
      </ol>
    </article>}

    <Subscriptions version={version} />
    <Accounts version={version} />
  </section>;
}
