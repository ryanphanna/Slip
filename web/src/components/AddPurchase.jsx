import { useState } from 'react';
import { call } from '../firebase.js';
import { localToday, manualPurchase, SPENDING_CATEGORIES } from '../format.js';

const EMPTY = () => ({ merchant: '', date: localToday(), total: '', category: '', note: '' });

// Add a purchase by hand, such as one paid in cash (RYN-870). Saved through
// addReceipt with the same checks as any receipt, then opened.
export default function AddPurchase({ onClose, onAdded }) {
  const [draft, setDraft] = useState(EMPTY);
  const [status, setStatus] = useState('');
  const saving = status === 'Saving…';
  const update = (field, value) => setDraft((current) => ({ ...current, [field]: value }));

  async function save(event) {
    event.preventDefault();
    setStatus('Saving…');
    try {
      const result = await call('addReceipt', manualPurchase(draft));
      onAdded(result);
    } catch (error) { setStatus(error.message || 'Could not save.'); }
  }

  return <aside className="detail-panel add-purchase">
    <div className="detail-header">
      <div><p className="eyebrow">Entered by hand</p><h2>Add a cash purchase</h2></div>
      <div className="detail-actions">
        <button className="icon-button" onClick={onClose} aria-label="Close">×</button>
      </div>
    </div>
    <form onSubmit={save} className="detail-form">
      <div className="field-grid">
        <label>Merchant<input required maxLength="120" value={draft.merchant} onChange={(e) => update('merchant', e.target.value)} /></label>
        <label>Date<input required type="date" max={localToday()} value={draft.date} onChange={(e) => update('date', e.target.value)} /></label>
        <label>Total (CAD)<input required inputMode="decimal" type="number" min="0.01" step="0.01" value={draft.total} onChange={(e) => update('total', e.target.value)} /></label>
        <label>Category<select required value={draft.category} onChange={(e) => update('category', e.target.value)}>
          <option value="">Select category</option>
          {SPENDING_CATEGORIES.map((category) => <option key={category} value={category}>{category}</option>)}
        </select></label>
        <label className="field-wide">Note (optional)<textarea rows="2" maxLength="300" placeholder="For example, farmers market, split with Sam" value={draft.note} onChange={(e) => update('note', e.target.value)} /></label>
      </div>
      <div className="actions">
        <button type="submit" disabled={saving}>Save purchase</button>
        <button type="button" className="secondary" disabled={saving} onClick={onClose}>Cancel</button>
      </div>
      {status && <p className="status">{status}</p>}
    </form>
  </aside>;
}
