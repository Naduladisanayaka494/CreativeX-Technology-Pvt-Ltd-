import { useState } from 'react';
import { Check, Copy, Lock, ShieldCheck, Webhook } from 'lucide-react';
import { getOAuthCallbackUrl, publicConfig } from '../lib/supabase';
import { useWorkspace } from '../context/WorkspaceContext';

export function SecurityWebhookView() {
  const { currentRole, webhookEvents, auditLogs } = useWorkspace();
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const webhookUrl = publicConfig.supabaseUrl
    ? `${publicConfig.supabaseUrl}/functions/v1/meta-webhook`
    : 'https://<project-ref>.supabase.co/functions/v1/meta-webhook';

  const dataDeletionUrl = publicConfig.supabaseUrl
    ? `${publicConfig.supabaseUrl}/functions/v1/data-deletion`
    : 'https://<project-ref>.supabase.co/functions/v1/data-deletion';

  const oauthRedirectUrl = getOAuthCallbackUrl();

  const copyValue = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Webhooks, HMAC Verification &amp; Audit Trail</h1>
          <p className="muted-copy">
            Register these endpoints in your Meta Developer App. Every POST webhook payload is
            verified against its raw unparsed body using timing-safe HMAC-SHA256.
          </p>
        </div>
      </div>

      <section className="panel">
        <div className="inline-heading">
          <Webhook size={18} />
          <h2>Meta Developer App Endpoint Configuration</h2>
        </div>

        <div className="endpoint-list">
          <div className="endpoint-row">
            <div>
              <strong>Meta Webhook Callback URL (FB / IG / WhatsApp)</strong>
              <code>{webhookUrl}</code>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void copyValue('webhook', webhookUrl)}
            >
              {copiedKey === 'webhook' ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === 'webhook' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="endpoint-row">
            <div>
              <strong>Valid OAuth Redirect URI</strong>
              <code>{oauthRedirectUrl}</code>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void copyValue('oauth', oauthRedirectUrl)}
            >
              {copiedKey === 'oauth' ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === 'oauth' ? 'Copied' : 'Copy'}
            </button>
          </div>

          <div className="endpoint-row">
            <div>
              <strong>Meta Data Deletion Callback URL</strong>
              <code>{dataDeletionUrl}</code>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-secondary"
              onClick={() => void copyValue('deletion', dataDeletionUrl)}
            >
              {copiedKey === 'deletion' ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === 'deletion' ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>

        <div className="security-checklist-grid">
          <div className="check-item">
            <ShieldCheck size={16} />
            <span>
              <strong>Raw-Body HMAC-SHA256</strong>: Verified via{' '}
              <code>x-hub-signature-256</code> before JSON parsing.
            </span>
          </div>
          <div className="check-item">
            <Lock size={16} />
            <span>
              <strong>Zero Client Secrets</strong>: <code>META_APP_SECRET</code>,{' '}
              <code>META_VERIFY_TOKEN</code>, and <code>channel_credentials</code> exist only in
              Edge Functions.
            </span>
          </div>
          <div className="check-item">
            <ShieldCheck size={16} />
            <span>
              <strong>Idempotent Ingestion</strong>: PostgreSQL{' '}
              <code>UNIQUE (account_id, external_message_id)</code> blocks duplicate webhook
              retries.
            </span>
          </div>
        </div>
      </section>

      <section className="panel">
        <h2>Recent Verified Webhook Deliveries ({webhookEvents.length})</h2>
        {currentRole !== 'admin' && currentRole !== 'analyst' ? (
          <p className="muted-copy">
            RLS restricts <code>webhook_events</code> inspection to workspace <strong>Admin</strong>{' '}
            and <strong>Analyst</strong> roles.
          </p>
        ) : webhookEvents.length === 0 ? (
          <div className="empty-state compact">
            No webhook deliveries recorded for this workspace yet.
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Platform</th>
                  <th>HMAC Signature</th>
                  <th>Summary</th>
                  <th>Delivery Hash</th>
                </tr>
              </thead>
              <tbody>
                {webhookEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td>{new Date(ev.received_at).toLocaleString()}</td>
                    <td>
                      <span className={`platform-chip tiny platform-${ev.platform}`}>
                        {ev.platform}
                      </span>
                    </td>
                    <td>
                      <span
                        className={`status-dot ${
                          ev.signature_valid ? 'status-active' : 'status-error'
                        }`}
                      >
                        {ev.signature_valid ? 'Valid HMAC' : 'Rejected'}
                      </span>
                    </td>
                    <td>{ev.event_summary}</td>
                    <td>
                      <code>{ev.delivery_hash.slice(0, 14)}…</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Workspace Audit Log ({auditLogs.length})</h2>
        {currentRole !== 'admin' ? (
          <p className="muted-copy">
            RLS restricts <code>audit_logs</code> exclusively to workspace <strong>Admin</strong>{' '}
            members.
          </p>
        ) : auditLogs.length === 0 ? (
          <div className="empty-state compact">No audit entries recorded yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Timestamp</th>
                  <th>Action</th>
                  <th>Target</th>
                  <th>Metadata</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td>{new Date(log.created_at).toLocaleString()}</td>
                    <td>
                      <code>{log.action}</code>
                    </td>
                    <td>
                      {log.target_type}: <code>{log.target_id.slice(0, 12)}</code>
                    </td>
                    <td>
                      <code className="meta-json">{JSON.stringify(log.metadata)}</code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
