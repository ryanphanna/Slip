import { useEffect, useState } from 'react';
import { call } from '../firebase.js';
import { claudeLink } from '../mcpLink.js';

const ACCESS_LABELS = { import: 'Add receipts', read: 'Read only', readwrite: 'Read and add' };

export default function ImportTokens() {
  const [tokens, setTokens] = useState([]);
  const [label, setLabel] = useState('');
  const [access, setAccess] = useState('import');
  const [newToken, setNewToken] = useState('');
  const [message, setMessage] = useState('');
  const mcpUrl = import.meta.env.VITE_MCP_URL || '';
  const link = claudeLink(mcpUrl, newToken);
  const refresh = () => call('listImportTokens').then((result) => setTokens(result.tokens)).catch(() => setMessage('Could not load tokens.'));
  useEffect(() => { refresh(); }, []);

  async function create() {
    setMessage('');
    try {
      const created = await call('createImportToken', { label, access });
      setNewToken(created.token);
      setLabel('');
      refresh();
    } catch (error) {
      setMessage(error.message || 'Could not create a token.');
    }
  }

  async function revoke(id) {
    try {
      await call('revokeImportToken', { id });
      refresh();
    } catch (error) {
      setMessage(error.message || 'Could not revoke the token.');
    }
  }

  return <div className="card settings-section import-tokens">
    <div className="setting-row">
      <span>
        <strong>Connect your own AI assistant</strong>
        <small>An add-receipts token lets an assistant save receipts it reads, never see them. A read-only token lets it look up your receipts, monthly totals, budgets and points, never change them. A read and add token does both, so one connection covers your own Claude. Revoke access any time.</small>
      </span>
    </div>
    {mcpUrl && <p className="muted">Server address: <code>{mcpUrl}</code></p>}
    {newToken && <div className="new-token">
      <p><strong>Copy this token now. It won’t be shown again.</strong></p>
      <code>{newToken}</code> <button onClick={() => { navigator.clipboard?.writeText(newToken); }}>Copy</button> <button onClick={() => setNewToken('')}>Done</button>
      {link && <>
        <p><strong>Link for claude.ai</strong></p>
        <code>{link}</code> <button onClick={() => { navigator.clipboard?.writeText(link); }}>Copy link</button>
        <p className="muted">For apps that can’t send a token separately. Treat this link like a password; revoking the token turns it off.</p>
      </>}
    </div>}
    <div className="setting-row">
      <input aria-label="Token name" placeholder="Name, e.g. Claude" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
      <select aria-label="Token access" value={access} onChange={(e) => setAccess(e.target.value)}>
        <option value="import">Add receipts</option>
        <option value="read">Read only</option>
        <option value="readwrite">Read and add (for your own Claude)</option>
      </select>
      <button onClick={create}>Create token</button>
    </div>
    {tokens.map((token) => <div className="setting-row" key={token.id}>
      <span>
        <strong>{token.label}</strong>
        <small>{ACCESS_LABELS[token.access] || 'Add receipts'} · {token.revoked ? 'Revoked' : token.lastUsedAt ? `Last used ${new Date(token.lastUsedAt).toLocaleString()}` : 'Never used'}</small>
      </span>
      {!token.revoked && <button className="token-revoke" onClick={() => revoke(token.id)}>Revoke</button>}
    </div>)}
    {message && <p className="status">{message}</p>}
  </div>;
}
