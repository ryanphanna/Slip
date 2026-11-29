import { useEffect, useState } from 'react';
import AlsoSpent from '../components/AlsoSpent.jsx';
import CategoryBar from '../components/CategoryBar.jsx';
import { call } from '../firebase.js';
import { countLabel, formatMoney } from '../format.js';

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
  </section>;
}
