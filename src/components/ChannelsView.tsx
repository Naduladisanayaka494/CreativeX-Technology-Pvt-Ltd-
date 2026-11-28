import { useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import {
  confirmDiscoveredChannels,
  disconnectChannel,
  exchangeChannelOAuthCode,
  startChannelOAuth,
  syncConnectedAccount,
  verifyWhatsAppSandbox,
} from '../lib/api';
import { launchWhatsAppEmbeddedSignup } from '../lib/meta-sdk';
import { formatRelativeTime } from '../lib/reply-policy';
import { getOAuthCallbackUrl, publicConfig } from '../lib/supabase';
import { useWorkspace } from '../context/WorkspaceContext';
import type { PendingDiscoverySession, Platform } from '../types/domain';

interface ChannelsViewProps {
  oauthCallbackParams: { code: string; state: string } | null;
  onClearOAuthCallback: () => void;
}

export function ChannelsView({
  oauthCallbackParams,
  onClearOAuthCallback,
}: ChannelsViewProps) {
  const { activeWorkspace, currentRole, accounts, refreshWorkspaceData } = useWorkspace();

  const [busyPlatform, setBusyPlatform] = useState<Platform | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Explicit asset confirmation modal state (receives public candidates only — zero tokens)
  const [discovery, setDiscovery] = useState<PendingDiscoverySession | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  // Meta Sandbox Test Number fallback state (sent directly to Edge Function, cleared immediately)
  const [showSandbox, setShowSandbox] = useState(false);
  const [sandboxPhoneId, setSandboxPhoneId] = useState('');
  const [sandboxWabaId, setSandboxWabaId] = useState('');
  const [sandboxToken, setSandboxToken] = useState('');
  const [verifyingSandbox, setVerifyingSandbox] = useState(false);

  const canManageChannels = currentRole === 'admin' || currentRole === 'marketing';
  const redirectUri = getOAuthCallbackUrl();

  // Handle Meta OAuth redirect callback (?code=...&state=...)
  useEffect(() => {
    if (!oauthCallbackParams || !activeWorkspace) return;

    let cancelled = false;
    const runExchange = async () => {
      setError(null);
      setStatusMessage('Validating single-use OAuth state and exchanging code server-side...');
      try {
        const result = await exchangeChannelOAuthCode({
          workspaceId: activeWorkspace.id,
          state: oauthCallbackParams.state,
          code: oauthCallbackParams.code,
        });
        if (cancelled) return;
        setDiscovery(result);
        setSelectedIds(result.candidates.map((c) => c.externalAccountId));
        setStatusMessage(
          result.candidates.length > 0
            ? 'Assets discovered. Review and confirm which channels to save server-side.'
            : 'OAuth succeeded, but no eligible assets were returned by Meta for this account.'
        );
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'OAuth code exchange failed');
          setStatusMessage(null);
        }
      } finally {
        if (!cancelled) {
          onClearOAuthCallback();
        }
      }
    };

    void runExchange();
    return () => {
      cancelled = true;
    };
  }, [oauthCallbackParams, activeWorkspace, onClearOAuthCallback]);

  const handleStartOAuth = async (platform: 'facebook' | 'instagram') => {
    if (!activeWorkspace) return;
    setError(null);
    setStatusMessage(null);
    setBusyPlatform(platform);

    try {
      const startRes = await startChannelOAuth({
        workspaceId: activeWorkspace.id,
        platform,
        redirectUri,
        flowType: 'oauth_redirect',
      });

      if (!startRes.authorizationUrl) {
        throw new Error('Server did not return a Meta OAuth authorization URL.');
      }

      window.location.assign(startRes.authorizationUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : `Failed to launch ${platform} OAuth`);
      setBusyPlatform(null);
    }
  };

  const handleStartWhatsAppEmbeddedSignup = async () => {
    if (!activeWorkspace) return;
    setError(null);
    setStatusMessage(null);
    setBusyPlatform('whatsapp');

    try {
      const startRes = await startChannelOAuth({
        workspaceId: activeWorkspace.id,
        platform: 'whatsapp',
        redirectUri,
        flowType: 'embedded_signup',
      });

      const embeddedResult = await launchWhatsAppEmbeddedSignup({
        appId: startRes.appId || publicConfig.metaAppId,
        graphVersion: startRes.graphVersion || publicConfig.metaGraphVersion,
        configId: startRes.configId || publicConfig.metaWaEmbeddedConfigId,
      });

      setStatusMessage('Exchanging WhatsApp Embedded Signup authorization code server-side...');

      const exchangeRes = await exchangeChannelOAuthCode({
        workspaceId: activeWorkspace.id,
        state: startRes.state,
        code: embeddedResult.code,
        phoneNumberId: embeddedResult.phoneNumberId,
        wabaId: embeddedResult.wabaId,
      });

      setDiscovery(exchangeRes);
      setSelectedIds(exchangeRes.candidates.map((c) => c.externalAccountId));
      setStatusMessage('WhatsApp Business number verified. Confirm to persist credentials server-side.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'WhatsApp Embedded Signup failed');
    } finally {
      setBusyPlatform(null);
    }
  };

  const handleConfirmAssets = async () => {
    if (!activeWorkspace || !discovery || selectedIds.length === 0) return;
    setConfirming(true);
    setError(null);

    try {
      const res = await confirmDiscoveredChannels({
        workspaceId: activeWorkspace.id,
        discoveryId: discovery.discoveryId,
        selectedExternalIds: selectedIds,
      });
      setDiscovery(null);
      setSelectedIds([]);
      setStatusMessage(
        `Connected ${res.connected.length} channel(s). Access tokens encrypted and stored in server-only channel_credentials.`
      );
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm channel connection');
    } finally {
      setConfirming(false);
    }
  };

  const handleVerifySandbox = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError(null);
    setStatusMessage(null);
    setVerifyingSandbox(true);

    try {
      const res = await verifyWhatsAppSandbox({
        workspaceId: activeWorkspace.id,
        phoneNumberId: sandboxPhoneId.trim(),
        wabaId: sandboxWabaId.trim(),
        accessToken: sandboxToken.trim(),
      });
      // Immediately clear sensitive token from memory after server-side validation
      setSandboxToken('');
      setSandboxPhoneId('');
      setSandboxWabaId('');
      setShowSandbox(false);
      setStatusMessage(
        `Verified WhatsApp Sandbox number ${res.account.phone_number || res.account.external_account_id} against Meta Graph API and stored token server-side.`
      );
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Meta Sandbox verification failed');
    } finally {
      setVerifyingSandbox(false);
    }
  };

  const handleSync = async (accountId: string) => {
    if (!activeWorkspace) return;
    setSyncingId(accountId);
    setError(null);
    setStatusMessage(null);
    try {
      const res = await syncConnectedAccount({
        workspaceId: activeWorkspace.id,
        accountId,
      });
      setStatusMessage(
        `Sync complete: ${res.syncedCount} new item(s) ingested, ${res.dedupedCount} duplicate(s) skipped.`
      );
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Channel sync failed');
    } finally {
      setSyncingId(null);
    }
  };

  const handleDisconnect = async (accountId: string) => {
    if (!activeWorkspace) return;
    setDisconnectingId(accountId);
    setError(null);
    try {
      await disconnectChannel({
        workspaceId: activeWorkspace.id,
        accountId,
      });
      setStatusMessage('Channel disconnected and server-side token purged from channel_credentials.');
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect channel');
    } finally {
      setDisconnectingId(null);
    }
  };

  const toggleCandidate = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Business Channel Authorizations</h1>
          <p className="muted-copy">
            Connect company social assets using official Meta OAuth 2.0 and WhatsApp Embedded
            Signup. Tokens are exchanged and encrypted exclusively inside Supabase Edge Functions.
          </p>
        </div>
        <div className="security-pill">
          <KeyRound size={15} />
          <span>OAuth State: Single-Use CSRF · Token Storage: Server-Only AES-256-GCM</span>
        </div>
      </div>

      {!canManageChannels && (
        <div className="alert alert-warning">
          <AlertTriangle size={16} />
          <span>
            Your role is <strong>{currentRole}</strong>. Only workspace <strong>Admin</strong> or{' '}
            <strong>Marketing</strong> members can authorize or disconnect business channels.
          </span>
        </div>
      )}

      {error && (
        <div className="alert alert-error" role="alert">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {statusMessage && (
        <div className="alert alert-success" role="status">
          <CheckCircle2 size={16} />
          <span>{statusMessage}</span>
        </div>
      )}

      <div className="channel-connect-grid">
        <article className="channel-card">
          <div className="channel-card-top">
            <span className="platform-chip platform-facebook">Facebook Pages & Messenger</span>
            <span className="mode-tag">Meta OAuth 2.0</span>
          </div>
          <h3>Facebook Pages & Messenger</h3>
          <p className="muted-copy">
            Launches Meta <code>dialog/oauth</code> with Page scopes, exchanges code for a
            long-lived token server-side, discovers <code>/me/accounts</code>, and saves the
            confirmed Page token in <code>channel_credentials</code>.
          </p>
          <div className="scope-list">
            <code>pages_show_list</code>
            <code>pages_read_engagement</code>
            <code>pages_manage_posts</code>
            <code>pages_manage_messages</code>
            <code>pages_read_user_content</code>
          </div>
          <button
            type="button"
            className="btn btn-facebook btn-full"
            disabled={!canManageChannels || busyPlatform !== null}
            onClick={() => void handleStartOAuth('facebook')}
          >
            <ExternalLink size={16} />
            {busyPlatform === 'facebook' ? 'Redirecting to Meta...' : 'Connect with Facebook'}
          </button>
        </article>

        <article className="channel-card">
          <div className="channel-card-top">
            <span className="platform-chip platform-instagram">Instagram Professional</span>
            <span className="mode-tag">Meta OAuth 2.0</span>
          </div>
          <h3>Instagram Business / Creator</h3>
          <p className="muted-copy">
            Discovers linked <code>instagram_business_account</code> entities via managed Facebook
            Pages, confirms asset ownership, and enables IG media comment & Direct Message replies.
          </p>
          <div className="scope-list">
            <code>instagram_basic</code>
            <code>instagram_manage_comments</code>
            <code>instagram_manage_messages</code>
            <code>pages_show_list</code>
          </div>
          <button
            type="button"
            className="btn btn-instagram btn-full"
            disabled={!canManageChannels || busyPlatform !== null}
            onClick={() => void handleStartOAuth('instagram')}
          >
            <ExternalLink size={16} />
            {busyPlatform === 'instagram' ? 'Redirecting to Meta...' : 'Connect with Instagram'}
          </button>
        </article>

        <article className="channel-card">
          <div className="channel-card-top">
            <span className="platform-chip platform-whatsapp">WhatsApp Cloud API</span>
            <span className="mode-tag">Meta Embedded Signup</span>
          </div>
          <h3>WhatsApp Business Cloud API</h3>
          <p className="muted-copy">
            Uses official Facebook JS SDK <code>FB.login</code> with <code>config_id</code> and{' '}
            <code>response_type: &apos;code&apos;</code> to capture WABA & Phone Number ID and
            exchange credentials server-side.
          </p>
          <div className="scope-list">
            <code>whatsapp_business_management</code>
            <code>whatsapp_business_messaging</code>
          </div>
          <button
            type="button"
            className="btn btn-whatsapp btn-full"
            disabled={!canManageChannels || busyPlatform !== null}
            onClick={() => void handleStartWhatsAppEmbeddedSignup()}
          >
            <ExternalLink size={16} />
            {busyPlatform === 'whatsapp' ? 'Launching Meta Signup...' : 'Connect WhatsApp via Meta'}
          </button>
        </article>
      </div>

      {/* Clearly labeled Meta Sandbox Test Number Verification Fallback */}
      <section className="panel sandbox-panel">
        <div className="panel-header-row">
          <div className="inline-heading">
            <FlaskConical size={18} />
            <div>
              <h2>Meta Sandbox Test Number Verification Fallback (Development Mode)</h2>
              <p className="muted-copy">
                Full WhatsApp Embedded Signup requires Meta Business / Tech Provider verification.
                Use this fallback to validate a Meta Cloud API Sandbox Test Phone Number directly
                against Graph API and encrypt the test token server-side so live end-to-end messaging
                can be tested immediately.
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-secondary"
            disabled={!canManageChannels}
            onClick={() => setShowSandbox((prev) => !prev)}
          >
            {showSandbox ? 'Hide Fallback' : 'Configure Sandbox Fallback'}
          </button>
        </div>

        {showSandbox && (
          <form onSubmit={handleVerifySandbox} className="sandbox-form">
            <div className="field-row">
              <label className="field">
                <span>Meta Phone Number ID</span>
                <input
                  type="text"
                  value={sandboxPhoneId}
                  onChange={(e) => setSandboxPhoneId(e.target.value)}
                  placeholder="e.g. 106540352242922"
                  required
                />
              </label>
              <label className="field">
                <span>WhatsApp Business Account (WABA) ID</span>
                <input
                  type="text"
                  value={sandboxWabaId}
                  onChange={(e) => setSandboxWabaId(e.target.value)}
                  placeholder="e.g. 102290129340398"
                  required
                />
              </label>
            </div>
            <label className="field">
              <span>Temporary Meta Graph API Sandbox Token (transmitted once to Edge Function, never stored in browser)</span>
              <input
                type="password"
                value={sandboxToken}
                onChange={(e) => setSandboxToken(e.target.value)}
                placeholder="EAA..."
                required
                autoComplete="off"
              />
            </label>
            <div className="form-footer">
              <span className="tiny-note">
                Validated live via Graph API before persisting to server-only{' '}
                <code>channel_credentials</code>.
              </span>
              <button type="submit" className="btn btn-primary" disabled={verifyingSandbox}>
                <ShieldCheck size={16} />
                {verifyingSandbox ? 'Verifying with Meta Graph API...' : 'Verify & Save Sandbox Number'}
              </button>
            </div>
          </form>
        )}
      </section>

      {/* Connected Channels Table */}
      <section className="panel">
        <div className="panel-header-row">
          <div>
            <h2>Connected Workspace Channels ({accounts.length})</h2>
            <p className="muted-copy">
              Public channel metadata from <code>connected_accounts</code>. Credentials remain
              isolated in <code>channel_credentials</code>.
            </p>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="empty-state">
            <p>No business social channels connected to this workspace yet.</p>
            <span>Use one of the direct Meta connect buttons above to authorize your first asset.</span>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Asset & Identifier</th>
                  <th>Connection Mode</th>
                  <th>Status</th>
                  <th>Last Sync</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((acc) => (
                  <tr key={acc.id}>
                    <td>
                      <span className={`platform-chip platform-${acc.platform}`}>{acc.platform}</span>
                    </td>
                    <td>
                      <strong>{acc.display_name}</strong>
                      <div className="cell-sub">
                        ID: <code>{acc.external_account_id}</code>
                        {acc.phone_number ? ` · ${acc.phone_number}` : ''}
                        {acc.username ? ` · ${acc.username}` : ''}
                      </div>
                    </td>
                    <td>
                      <span className="mode-tag">{acc.connection_mode.replace('_', ' ')}</span>
                    </td>
                    <td>
                      <span className={`status-dot status-${acc.status}`}>{acc.status}</span>
                    </td>
                    <td>{formatRelativeTime(acc.last_synced_at)}</td>
                    <td>
                      <div className="action-row">
                        <button
                          type="button"
                          className="btn btn-sm btn-secondary"
                          disabled={acc.status !== 'active' || syncingId === acc.id}
                          onClick={() => void handleSync(acc.id)}
                        >
                          <RefreshCw size={14} className={syncingId === acc.id ? 'spin' : ''} />
                          {syncingId === acc.id ? 'Syncing' : 'Sync'}
                        </button>
                        {canManageChannels && acc.status === 'active' && (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-ghost"
                            disabled={disconnectingId === acc.id}
                            onClick={() => void handleDisconnect(acc.id)}
                          >
                            <Trash2 size={14} />
                            Disconnect
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Explicit Asset Confirmation Modal */}
      {discovery && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Confirm {discovery.platform} Assets to Connect</h2>
            <p className="muted-copy">
              Select the exact company assets you want to bind to{' '}
              <strong>{activeWorkspace?.name}</strong>. Access tokens remain server-side and are
              never exposed to this browser.
            </p>

            {discovery.candidates.length === 0 ? (
              <div className="alert alert-warning">
                <AlertTriangle size={16} />
                <span>
                  No managed assets were found on this Meta user account. Ensure you have Page admin
                  tasks or a linked Instagram Professional account.
                </span>
              </div>
            ) : (
              <div className="candidate-list">
                {discovery.candidates.map((cand) => {
                  const checked = selectedIds.includes(cand.externalAccountId);
                  return (
                    <label
                      key={cand.externalAccountId}
                      className={`candidate-item ${checked ? 'selected' : ''}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCandidate(cand.externalAccountId)}
                      />
                      <div>
                        <strong>{cand.displayName}</strong>
                        <span>{cand.subtitle}</span>
                        <code>ID: {cand.externalAccountId}</code>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  setDiscovery(null);
                  setSelectedIds([]);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={confirming || selectedIds.length === 0}
                onClick={() => void handleConfirmAssets()}
              >
                <ShieldCheck size={16} />
                {confirming ? 'Encrypting & Saving...' : `Confirm & Connect (${selectedIds.length})`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
