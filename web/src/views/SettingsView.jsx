import { useState } from 'react';
import ImportTokens from '../components/ImportTokens.jsx';

export default function SettingsView({ settings, onSettingChange }) {
  const [status, setStatus] = useState('');
  function toggle(key) {
    return async (event) => {
      setStatus('Saving…');
      try {
        await onSettingChange({ [key]: event.target.checked });
        setStatus('Saved.');
      } catch (error) {
        setStatus(error.message || 'Could not save settings.');
      }
    };
  }
  return <section className="settings-page card-stack">
    <div className="card settings-section">
      <label className="setting-row">
        <span>
          <strong>Monthly recap</strong>
          <small>Get a text at the start of each month with your previous month’s spending.</small>
        </span>
        <input className="setting-toggle" type="checkbox" checked={settings.monthlyDigestEnabled !== false} onChange={toggle('monthlyDigestEnabled')} />
      </label>
      {settings.receivesHealthAlerts && <label className="setting-row">
        <span>
          <strong>Receipt reading alerts</strong>
          <small>Get a text when receipt reading looks broken, such as a run of failed receipts or a Gemini key or quota problem.</small>
        </span>
        <input className="setting-toggle" type="checkbox" checked={settings.healthAlertEnabled !== false} onChange={toggle('healthAlertEnabled')} />
      </label>}
    </div>
    {status && <p className="status">{status}</p>}
    <ImportTokens />
  </section>;
}
