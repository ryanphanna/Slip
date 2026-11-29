import { useState } from 'react';
import ReceiptRow from '../components/ReceiptRow.jsx';
import { receiptsCsv } from '../csv.js';
import { call } from '../firebase.js';
import { countLabel, isFlagged } from '../format.js';

export const EMPTY_FILTERS = { show: '', category: '', startDate: '', endDate: '', minAmount: '', maxAmount: '' };

export function filterReceipts(receipts, search, filters, sortOrder) {
  return [...receipts]
    .filter((receipt) => `${receipt.merchant} ${receipt.category} ${receipt.items?.map((i) => i.name).join(' ')}`.toLowerCase().includes(search.toLowerCase()))
    .filter((receipt) => !filters.category || receipt.category === filters.category)
    .filter((receipt) => !filters.startDate || (receipt.date || '') >= filters.startDate)
    .filter((receipt) => !filters.endDate || (receipt.date || '') <= filters.endDate)
    .filter((receipt) => filters.minAmount === '' || Number(receipt.total) >= Number(filters.minAmount))
    .filter((receipt) => filters.maxAmount === '' || Number(receipt.total) <= Number(filters.maxAmount))
    .sort((a, b) => {
      const aDate = a.date || '';
      const bDate = b.date || '';
      if (!aDate && bDate) return 1;
      if (aDate && !bDate) return -1;
      const comparison = aDate.localeCompare(bDate);
      return sortOrder === 'oldest' ? comparison : -comparison;
    });
}

export default function ReceiptsView({ receipts, flaggedReceipts = [], statementCharges = null, statementError = '', categories, search, sortOrder, onSortChange, showFilters, onToggleFilters, filters, onFiltersChange, hasMore, loadingMore, onLoadMore, onSelect, onAddPurchase }) {
  // Flagged comes from its own complete list, not the pages loaded so far.
  // So do statement charges with no receipt (RYN-868).
  const flaggedOnly = filters.show === 'flagged';
  const statementOnly = filters.show === 'statement';
  const fullList = flaggedOnly || statementOnly;
  const source = flaggedOnly ? flaggedReceipts : statementOnly ? (statementCharges || []) : receipts;
  const filtered = filterReceipts(source, search, filters, sortOrder);
  const setFilter = (field, value) => onFiltersChange((current) => ({ ...current, [field]: value }));
  const [exportStatus, setExportStatus] = useState('');

  // Every receipt matching the current search and filters, not only the
  // pages loaded so far, so the export comes from the server (RYN-864).
  async function exportCsv() {
    setExportStatus('Preparing CSV…');
    try {
      // The statement list is already complete, so it exports as shown.
      const { receipts: all = [], truncated } = statementOnly ? { receipts: statementCharges || [] } : await call('exportReceipts');
      const rows = filterReceipts(flaggedOnly ? all.filter(isFlagged) : all, search, filters, sortOrder);
      const blob = new Blob([receiptsCsv(rows, isFlagged)], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `slip-receipts-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      const count = countLabel(rows.length, 'receipt');
      setExportStatus(truncated ? `Exported ${count} from your ${all.length} newest receipts.` : `Exported ${count}.`);
    } catch (error) { setExportStatus(error.message || 'Could not export receipts.'); }
  }

  return <>
    <section className="toolbar">
      {exportStatus && <span className="status">{exportStatus}</span>}
      {onAddPurchase && <button className="toolbar-link" onClick={onAddPurchase}>Add cash purchase</button>}
      <button className="toolbar-link" disabled={exportStatus === 'Preparing CSV…' || (statementOnly && !statementCharges)} onClick={exportCsv}>Export CSV</button>
      <label className="sort-control">Sort<select aria-label="Sort receipts" value={sortOrder} onChange={(e) => onSortChange(e.target.value)}>
        <option value="newest">Newest</option>
        <option value="oldest">Oldest</option>
      </select></label>
      <button className="toolbar-link" onClick={onToggleFilters}>{showFilters ? 'Hide filters' : 'Filter receipts'}</button>
    </section>
    {showFilters && <section className="receipt-filters">
      <label>Show<select value={filters.show} onChange={(e) => setFilter('show', e.target.value)}>
        <option value="">All receipts</option>
        <option value="flagged">Flagged ({flaggedReceipts.length})</option>
        <option value="statement">From statements, no receipt{statementCharges ? ` (${statementCharges.length})` : ''}</option>
      </select></label>
      <label>Category<select value={filters.category} onChange={(e) => setFilter('category', e.target.value)}>
        <option value="">All categories</option>
        {categories.map((category) => <option key={category} value={category}>{category}</option>)}
      </select></label>
      <label>From<input type="date" value={filters.startDate} onChange={(e) => setFilter('startDate', e.target.value)} /></label>
      <label>To<input type="date" value={filters.endDate} onChange={(e) => setFilter('endDate', e.target.value)} /></label>
      <label>Minimum<input inputMode="decimal" type="number" min="0" step="0.01" value={filters.minAmount} onChange={(e) => setFilter('minAmount', e.target.value)} placeholder="$0" /></label>
      <label>Maximum<input inputMode="decimal" type="number" min="0" step="0.01" value={filters.maxAmount} onChange={(e) => setFilter('maxAmount', e.target.value)} placeholder="Any amount" /></label>
      <button className="clear-filters" onClick={() => onFiltersChange(EMPTY_FILTERS)}>Clear</button>
    </section>}
    {filtered.length === 0 && flaggedOnly && <div className="empty">
      <h2>Nothing flagged.</h2>
      <p>Receipts that need a second look will show here.</p>
    </div>}
    {statementOnly && statementError && <p className="error">{statementError}</p>}
    {statementOnly && !statementCharges && !statementError && <p className="empty">Loading…</p>}
    {filtered.length === 0 && statementOnly && statementCharges && <div className="empty">
      <h2>No statement charges here.</h2>
      <p>Card and bank charges with no receipt show here after a statement import.</p>
    </div>}
    {filtered.length === 0 && !fullList && <div className="empty">
      <h2>No receipts here yet.</h2>
      <p>Text a receipt photo to Slip and it will appear in this inbox.</p>
    </div>}
    <div className="receipt-list">{filtered.map((receipt) => <ReceiptRow key={receipt.id} receipt={receipt} onSelect={onSelect} />)}</div>
    <div className="list-footer">
      <span className="count">{flaggedOnly ? `${countLabel(filtered.length, 'flagged receipt')}`
        : statementOnly ? countLabel(filtered.length, 'charge') + ' with no receipt'
        : `${countLabel(filtered.length, 'receipt')} loaded`}</span>
      {hasMore && !fullList && <button className="load-more" disabled={loadingMore} onClick={onLoadMore}>{loadingMore ? 'Loading…' : 'Load more'}</button>}
    </div>
  </>;
}
