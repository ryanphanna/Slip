import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import Topbar from './components/Topbar.jsx';
import AddPurchase from './components/AddPurchase.jsx';
import ReceiptDetail from './components/ReceiptDetail.jsx';
import { auth, call, isConfigured } from './firebase.js';
import { CATEGORIES, isFlagged } from './format.js';
import ItemsView from './views/ItemsView.jsx';
import Login from './views/Login.jsx';
import NotificationsView from './views/NotificationsView.jsx';
import PointsView from './views/PointsView.jsx';
import RecapView from './views/RecapView.jsx';
import ReceiptsView, { EMPTY_FILTERS } from './views/ReceiptsView.jsx';
import SettingsView from './views/SettingsView.jsx';
import SpendingView from './views/SpendingView.jsx';
import SetupRequired from './views/SetupRequired.jsx';
import './styles.css';

const VIEW_PATHS = { receipts: '/', items: '/items', spending: '/spending', points: '/points', notifications: '/notifications', settings: '/settings' };
const RECAP_PATH = /^\/notifications\/recap\/(\d{4}-(?:0[1-9]|1[0-2]))\/?$/;
const recapPath = (month) => `/notifications/recap/${month}`;
function viewFromPath(pathname) {
  if (RECAP_PATH.test(pathname)) return 'recap';
  const match = Object.entries(VIEW_PATHS).find(([, path]) => path === pathname);
  return match ? match[0] : 'receipts';
}
const recapMonthFromPath = (pathname) => pathname.match(RECAP_PATH)?.[1] || null;

function Inbox({ user }) {
  const [receipts, setReceipts] = useState([]);
  const [flaggedReceipts, setFlaggedReceipts] = useState([]);
  const [catalogItems, setCatalogItems] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [settings, setSettings] = useState({ monthlyDigestEnabled: true });
  const [failures, setFailures] = useState([]);
  const [selected, setSelected] = useState(null);
  const [addingPurchase, setAddingPurchase] = useState(false);
  const [view, setViewState] = useState(() => viewFromPath(window.location.pathname));
  const [recapMonth, setRecapMonth] = useState(() => recapMonthFromPath(window.location.pathname));
  const [recapVersion, setRecapVersion] = useState(0);

  function setView(next) {
    setViewState(next);
    const path = VIEW_PATHS[next] || '/';
    if (window.location.pathname !== path) window.history.pushState({ view: next }, '', path);
  }

  function openRecap(month) {
    setRecapMonth(month);
    setViewState('recap');
    window.history.pushState({ view: 'recap', month, fromNotifications: true }, '', recapPath(month));
  }

  // Opened from Notifications: step back in history so browser Back and this control agree.
  function closeRecap() {
    if (window.history.state?.fromNotifications) window.history.back();
    else setView('notifications');
  }

  useEffect(() => {
    const onPopState = () => {
      setViewState(viewFromPath(window.location.pathname));
      setRecapMonth(recapMonthFromPath(window.location.pathname));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const [showSearch, setShowSearch] = useState(false);
  const [search, setSearch] = useState('');
  const [showItemSearch, setShowItemSearch] = useState(false);
  const [itemSearch, setItemSearch] = useState('');
  const [sortOrder, setSortOrder] = useState('newest');
  const [showFilters, setShowFilters] = useState(false);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [nextCursor, setNextCursor] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load({ append = false, cursor = null } = {}) {
    if (append) setLoadingMore(true); else setLoading(true);
    try {
      const [result, failureResult, itemResult, settingsResult, notificationResult, flaggedResult] = await Promise.all([
        call('listReceipts', { limit: 20, ...(cursor ? { cursor } : {}) }),
        call('listProcessingFailures', {}),
        call('listItems', {}).catch(() => ({ items: [] })),
        call('getSettings').catch(() => ({ monthlyDigestEnabled: true })),
        call('listNotifications').catch(() => ({ notifications: [] })),
        append ? null : call('listFlaggedReceipts').catch(() => null),
      ]);
      setReceipts((current) => append ? [...current, ...(result.receipts || [])] : (result.receipts || []));
      setNextCursor(result.nextCursor || null);
      setHasMore(result.hasMore === true);
      setCatalogItems(itemResult.items || []);
      setSettings(settingsResult);
      setNotifications(notificationResult.notifications || []);
      setFailures(failureResult.failures || []);
      if (flaggedResult) setFlaggedReceipts(flaggedResult.receipts || []);
      setError('');
    }
    catch (err) { setError(err.message || 'Could not load receipts.'); }
    finally { setLoading(false); setLoadingMore(false); }
  }
  useEffect(() => { load(); }, []);

  // Statement-only spending (RYN-868) is a long list, so it loads only when
  // its filter is picked; saves and deletes then update it in place.
  const [statementCharges, setStatementCharges] = useState(null);
  const [statementError, setStatementError] = useState('');
  useEffect(() => {
    if (filters.show !== 'statement' || statementCharges) return;
    call('listStatementCharges')
      .then((result) => { setStatementCharges(result.receipts || []); setStatementError(''); })
      .catch((err) => setStatementError(err.message || 'Could not load statement charges.'));
  }, [filters.show, statementCharges]);

  const categories = [...new Set([...CATEGORIES, ...receipts.map((receipt) => receipt.category).filter(Boolean)])].sort();
  const ready = !loading && !error;

  async function retryFailure(id) {
    try {
      await call('retryProcessing', { id });
      setFailures((all) => all.filter((item) => item.id !== id));
      await load();
    } catch (err) { setError(err.message || 'Could not retry receipt.'); }
  }

  function receiptUpdated(updated) {
    if (updated) setReceipts((all) => all.map((receipt) => receipt.id === updated.id ? { ...receipt, ...updated } : receipt));
    load();
  }

  // Opens a receipt that may not be loaded yet, such as the earlier receipt of
  // a possible duplicate. Resolves false when it can't be found.
  async function openReceipt(id) {
    const loaded = [...receipts, ...flaggedReceipts, ...(statementCharges || [])].find((receipt) => receipt.id === id);
    if (loaded) { setSelected(loaded); return true; }
    try { setSelected(await call('getReceipt', { id })); return true; }
    catch { return false; }
  }

  async function changeDigest(monthlyDigestEnabled) {
    const updated = await call('updateSettings', { patch: { monthlyDigestEnabled } });
    setSettings(updated);
  }

  // Cleared check marks come back as null, which reads as not flagged.
  function receiptSaved(updated) {
    setReceipts((all) => all.map((r) => r.id === updated.id ? { ...r, ...updated } : r));
    setFlaggedReceipts((all) => all.map((r) => r.id === updated.id ? { ...r, ...updated } : r).filter(isFlagged));
    setStatementCharges((all) => all && all.map((r) => r.id === updated.id ? { ...r, ...updated } : r));
    setSelected((current) => ({ ...current, ...updated }));
    setRecapVersion((version) => version + 1);
  }

  // A purchase added by hand (RYN-870) joins the list and opens.
  function receiptAdded(receipt) {
    setReceipts((all) => [receipt, ...all]);
    if (isFlagged(receipt)) setFlaggedReceipts((all) => [receipt, ...all]);
    setAddingPurchase(false);
    setSelected(receipt);
    setRecapVersion((version) => version + 1);
  }

  // A deleted receipt leaves every list; the panel closes back to where it was opened.
  function receiptDeleted(id) {
    setReceipts((all) => all.filter((r) => r.id !== id));
    setFlaggedReceipts((all) => all.filter((r) => r.id !== id));
    setStatementCharges((all) => all && all.filter((r) => r.id !== id));
    setSelected(null);
    setRecapVersion((version) => version + 1);
  }

  return <main className="app-shell">
    <Topbar
      view={view === 'recap' ? 'notifications' : view}
      onNavigate={setView}
      receiptSearch={{ open: showSearch, onToggle: () => setShowSearch((visible) => !visible), value: search, onChange: setSearch }}
      itemSearch={{ open: showItemSearch, onToggle: () => setShowItemSearch((visible) => !visible), value: itemSearch, onChange: setItemSearch }}
      notificationCount={failures.length + notifications.length}
      onSignOut={() => signOut(auth)}
    />
    {loading && <p className="empty">Loading…</p>}
    {!loading && error && <p className="error">{error}</p>}
    {ready && view === 'items' && <ItemsView receipts={receipts} catalogItems={catalogItems} search={itemSearch} onReceiptUpdated={receiptUpdated} />}
    {ready && view === 'notifications' && <NotificationsView failures={failures} notifications={notifications} onRetry={retryFailure} onOpenRecap={openRecap} />}
    {ready && view === 'recap' && recapMonth && <RecapView month={recapMonth} version={recapVersion} onBack={closeRecap} onSelect={setSelected} />}
    {ready && view === 'spending' && <SpendingView version={recapVersion} />}
    {ready && view === 'points' && <PointsView version={recapVersion} onSelect={setSelected} />}
    {ready && view === 'settings' && <SettingsView settings={settings} onDigestChange={changeDigest} />}
    {ready && view === 'receipts' && <ReceiptsView
      receipts={receipts}
      flaggedReceipts={flaggedReceipts}
      statementCharges={statementCharges}
      statementError={statementError}
      categories={categories}
      search={search}
      sortOrder={sortOrder}
      onSortChange={setSortOrder}
      showFilters={showFilters}
      onToggleFilters={() => setShowFilters((visible) => !visible)}
      filters={filters}
      onFiltersChange={setFilters}
      hasMore={hasMore}
      loadingMore={loadingMore}
      onLoadMore={() => load({ append: true, cursor: nextCursor })}
      onSelect={setSelected}
      onAddPurchase={() => { setSelected(null); setAddingPurchase(true); }}
    />}
    {addingPurchase && <>
      <div className="detail-backdrop" onClick={() => setAddingPurchase(false)} />
      <AddPurchase onClose={() => setAddingPurchase(false)} onAdded={receiptAdded} />
    </>}
    {selected && <>
      <div className="detail-backdrop" onClick={() => setSelected(null)} />
      <ReceiptDetail receipt={selected} categories={categories} onClose={() => setSelected(null)} onSaved={receiptSaved} onDeleted={receiptDeleted} onOpenReceipt={openReceipt} />
    </>}
  </main>;
}

function App() {
  const [user, setUser] = useState(undefined);
  useEffect(() => isConfigured ? onAuthStateChanged(auth, setUser) : undefined, []);
  if (!isConfigured) return <SetupRequired />;
  if (user === undefined) return <p className="loading">Loading Slip…</p>;
  return user ? <Inbox user={user} /> : <Login />;
}

createRoot(document.getElementById('root')).render(<App />);
