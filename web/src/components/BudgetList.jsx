import { useState } from 'react';
import { call } from '../firebase.js';
import { SPENDING_CATEGORIES, budgetLabel, formatMoney } from '../format.js';

function BudgetRow({ category, row, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  function start() {
    setValue(row ? String(row.limit) : '');
    setMessage('');
    setEditing(true);
  }

  async function save(event) {
    event.preventDefault();
    setSaving(true);
    setMessage('');
    try {
      await call('setCategoryBudget', { category, limit: value.trim() === '' ? 0 : value });
      setEditing(false);
      onSaved();
    } catch (err) {
      setMessage(err.message || 'Could not save this budget.');
    } finally {
      setSaving(false);
    }
  }

  return <li className="budget-row">
    <span className="recap-store-name">
      {category}
      {row
        ? <small className={row.remaining < 0 ? 'budget-over' : 'muted'}>{formatMoney(row.spent)} of {formatMoney(row.limit)} · {budgetLabel(row)}</small>
        : <small className="muted">No budget</small>}
    </span>
    {editing
      ? <form className="budget-form" onSubmit={save}>
        <input aria-label={`${category} monthly budget`} inputMode="decimal" placeholder="0 for none" value={value} autoFocus onChange={(e) => setValue(e.target.value)} />
        <button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
        <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
        {message && <p className="status">{message}</p>}
      </form>
      : <button className="toolbar-link" onClick={start}>{row ? 'Change' : 'Set budget'}</button>}
  </li>;
}

// Monthly budget per spending category, set the same way as the BUDGET text
// (RYN-866). Clearing the amount removes the budget.
export default function BudgetList({ budgets, onSaved }) {
  const byCategory = Object.fromEntries((budgets || []).map((row) => [row.category.toLowerCase(), row]));
  return <article className="card section-card">
    <h3>Budgets</h3>
    <p className="muted budget-note">Monthly limits in CAD. Changing one changes it for every month.</p>
    <ul className="recap-stores budget-list">
      {SPENDING_CATEGORIES.map((category) => <BudgetRow key={category} category={category} row={byCategory[category.toLowerCase()]} onSaved={onSaved} />)}
    </ul>
  </article>;
}
