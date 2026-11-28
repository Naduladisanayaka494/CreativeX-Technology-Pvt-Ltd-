import { useCallback, useEffect, useState } from 'react';
import {
  Inbox,
  Layers,
  Link2,
  LogOut,
  Plus,
  Shield,
  Users,
} from 'lucide-react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { WorkspaceProvider, useWorkspace } from './context/WorkspaceContext';
import { AuthScreen } from './components/AuthScreen';
import { WorkspaceGate } from './components/WorkspaceGate';
import { ChannelsView } from './components/ChannelsView';
import { InboxView } from './components/InboxView';
import { TeamSettingsView } from './components/TeamSettingsView';
import { SecurityWebhookView } from './components/SecurityWebhookView';

type ActiveTab = 'inbox' | 'channels' | 'team' | 'security';

function AppShell() {
  const { user, loading: authLoading, signOut } = useAuth();
  const {
    workspaces,
    activeWorkspace,
    currentRole,
    conversations,
    loading: wsLoading,
    selectWorkspace,
  } = useWorkspace();

  const [tab, setTab] = useState<ActiveTab>('inbox');
  const [creatingNewWorkspace, setCreatingNewWorkspace] = useState(false);
  const [oauthCallbackParams, setOAuthCallbackParams] = useState<{
    code: string;
    state: string;
  } | null>(null);

  // Detect Meta Channel OAuth redirect callback (?code=...&state=<csprng>) on root or /oauth/callback
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const isCallbackPath = window.location.pathname.endsWith('/oauth/callback');
    if (code && state && (isCallbackPath || state.length >= 32)) {
      setOAuthCallbackParams({ code, state });
      setTab('channels');
      window.history.replaceState({}, document.title, import.meta.env.BASE_URL || '/');
    }
  }, []);

  const clearOAuthCallback = useCallback(() => {
    setOAuthCallbackParams(null);
  }, []);

  if (authLoading) {
    return (
      <div className="splash-screen">
        <Layers size={28} />
        <span>Loading OmniConnect session...</span>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen />;
  }

  if (wsLoading && workspaces.length === 0) {
    return (
      <div className="splash-screen">
        <Layers size={28} />
        <span>Loading isolated workspaces...</span>
      </div>
    );
  }

  if (workspaces.length === 0 || creatingNewWorkspace) {
    return <WorkspaceGate />;
  }

  const unreadTotal = conversations.reduce((sum, c) => sum + (c.unread_count || 0), 0);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-inline">
            <div className="brand-icon small">
              <Layers size={16} />
            </div>
            <strong>OmniConnect</strong>
          </div>

          <div className="workspace-switcher">
            <select
              aria-label="Active workspace"
              value={activeWorkspace?.id ?? ''}
              onChange={(e) => {
                if (e.target.value === '__new__') {
                  setCreatingNewWorkspace(true);
                } else {
                  selectWorkspace(e.target.value);
                }
              }}
            >
              {workspaces.map((ws) => (
                <option key={ws.id} value={ws.id}>
                  {ws.name}
                </option>
              ))}
              <option value="__new__">+ New Isolated Workspace...</option>
            </select>
            {currentRole && <span className="role-badge">{currentRole}</span>}
          </div>
        </div>

        <nav className="main-nav" aria-label="Primary navigation">
          <button
            type="button"
            className={tab === 'inbox' ? 'active' : ''}
            onClick={() => setTab('inbox')}
          >
            <Inbox size={16} />
            Inbox
            {unreadTotal > 0 && <span className="nav-counter">{unreadTotal}</span>}
          </button>
          <button
            type="button"
            className={tab === 'channels' ? 'active' : ''}
            onClick={() => setTab('channels')}
          >
            <Link2 size={16} />
            Channels
          </button>
          <button
            type="button"
            className={tab === 'team' ? 'active' : ''}
            onClick={() => setTab('team')}
          >
            <Users size={16} />
            Team &amp; RBAC
          </button>
          <button
            type="button"
            className={tab === 'security' ? 'active' : ''}
            onClick={() => setTab('security')}
          >
            <Shield size={16} />
            Webhooks &amp; Security
          </button>
        </nav>

        <div className="topbar-right">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            title="Create new workspace"
            onClick={() => setCreatingNewWorkspace(true)}
          >
            <Plus size={15} />
          </button>
          <span className="user-email">{user.email}</span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => void signOut()}>
            <LogOut size={15} />
            Sign Out
          </button>
        </div>
      </header>

      <main className="app-main">
        {tab === 'inbox' && <InboxView />}
        {tab === 'channels' && (
          <ChannelsView
            oauthCallbackParams={oauthCallbackParams}
            onClearOAuthCallback={clearOAuthCallback}
          />
        )}
        {tab === 'team' && <TeamSettingsView />}
        {tab === 'security' && <SecurityWebhookView />}
      </main>
    </div>
  );
}

export function App() {
  return (
    <AuthProvider>
      <WorkspaceProvider>
        <AppShell />
      </WorkspaceProvider>
    </AuthProvider>
  );
}

export default App;
