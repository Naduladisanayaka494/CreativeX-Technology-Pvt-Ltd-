import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { getSupabaseClient } from '../lib/supabase';
import { runWorkspaceAction } from '../lib/api';
import { useAuth } from './AuthContext';
import type {
  AuditLog,
  ConnectedAccount,
  Conversation,
  SavedReply,
  WebhookEvent,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from '../types/domain';

const ACTIVE_WORKSPACE_KEY = 'omniconnect_active_workspace_id';

interface WorkspaceContextValue {
  workspaces: Workspace[];
  activeWorkspace: Workspace | null;
  currentRole: WorkspaceRole | null;
  members: WorkspaceMember[];
  accounts: ConnectedAccount[];
  conversations: Conversation[];
  savedReplies: SavedReply[];
  webhookEvents: WebhookEvent[];
  auditLogs: AuditLog[];
  loading: boolean;
  error: string | null;
  selectWorkspace: (id: string) => void;
  createWorkspace: (input: {
    name: string;
    supportEmail?: string;
    website?: string;
    description?: string;
  }) => Promise<void>;
  refreshWorkspaceData: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { user, configured } = useAuth();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [activeWorkspaceId, setActiveWorkspaceId] = useState<string | null>(() =>
    typeof window !== 'undefined' ? window.sessionStorage.getItem(ACTIVE_WORKSPACE_KEY) : null
  );
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [accounts, setAccounts] = useState<ConnectedAccount[]>([]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [savedReplies, setSavedReplies] = useState<SavedReply[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeWorkspace = workspaces.find((w) => w.id === activeWorkspaceId) ?? null;
  const currentRole =
    members.find((m) => m.workspace_id === activeWorkspaceId && m.user_id === user?.id)?.role ??
    null;

  const loadWorkspaces = useCallback(async () => {
    if (!user || !configured) {
      setWorkspaces([]);
      setActiveWorkspaceId(null);
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const supabase = getSupabaseClient();
      const { data, error: wsErr } = await supabase
        .from('workspaces')
        .select('*')
        .order('created_at', { ascending: true });

      if (wsErr) throw new Error(wsErr.message);

      const list = (data ?? []) as Workspace[];
      setWorkspaces(list);

      if (list.length > 0) {
        const stored = window.sessionStorage.getItem(ACTIVE_WORKSPACE_KEY);
        const match = list.find((w) => w.id === stored) ?? list[0];
        setActiveWorkspaceId(match.id);
        window.sessionStorage.setItem(ACTIVE_WORKSPACE_KEY, match.id);
      } else {
        setActiveWorkspaceId(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load workspaces');
    } finally {
      setLoading(false);
    }
  }, [user, configured]);

  const refreshWorkspaceData = useCallback(async () => {
    if (!user || !configured || !activeWorkspaceId) {
      setMembers([]);
      setAccounts([]);
      setConversations([]);
      setSavedReplies([]);
      setWebhookEvents([]);
      setAuditLogs([]);
      return;
    }

    const supabase = getSupabaseClient();
    const [
      membersRes,
      accountsRes,
      convRes,
      repliesRes,
      webhookRes,
      auditRes,
    ] = await Promise.all([
      supabase
        .from('workspace_members')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('created_at', { ascending: true }),
      supabase
        .from('connected_accounts')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('created_at', { ascending: false }),
      supabase
        .from('conversations')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('last_activity_at', { ascending: false })
        .limit(100),
      supabase
        .from('saved_replies')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('created_at', { ascending: false }),
      supabase
        .from('webhook_events')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('received_at', { ascending: false })
        .limit(40),
      supabase
        .from('audit_logs')
        .select('*')
        .eq('workspace_id', activeWorkspaceId)
        .order('created_at', { ascending: false })
        .limit(40),
    ]);

    if (membersRes.data) setMembers(membersRes.data as WorkspaceMember[]);
    if (accountsRes.data) setAccounts(accountsRes.data as ConnectedAccount[]);
    if (convRes.data) setConversations(convRes.data as Conversation[]);
    if (repliesRes.data) setSavedReplies(repliesRes.data as SavedReply[]);
    if (webhookRes.data) setWebhookEvents(webhookRes.data as WebhookEvent[]);
    if (auditRes.data) setAuditLogs(auditRes.data as AuditLog[]);
  }, [user, configured, activeWorkspaceId]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  useEffect(() => {
    void refreshWorkspaceData();
  }, [refreshWorkspaceData]);

  // Realtime subscription scoped to active workspace (RLS enforced by Supabase)
  useEffect(() => {
    if (!user || !configured || !activeWorkspaceId) return;

    const supabase = getSupabaseClient();
    const channel = supabase
      .channel(`workspace:${activeWorkspaceId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'conversations',
          filter: `workspace_id=eq.${activeWorkspaceId}`,
        },
        () => {
          void refreshWorkspaceData();
        }
      )
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'connected_accounts',
          filter: `workspace_id=eq.${activeWorkspaceId}`,
        },
        () => {
          void refreshWorkspaceData();
        }
      )
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'webhook_events',
          filter: `workspace_id=eq.${activeWorkspaceId}`,
        },
        () => {
          void refreshWorkspaceData();
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [user, configured, activeWorkspaceId, refreshWorkspaceData]);

  const selectWorkspace = (id: string) => {
    setActiveWorkspaceId(id);
    window.sessionStorage.setItem(ACTIVE_WORKSPACE_KEY, id);
  };

  const createWorkspace = async (input: {
    name: string;
    supportEmail?: string;
    website?: string;
    description?: string;
  }) => {
    const res = await runWorkspaceAction<{ id: string }>('create_workspace', input);
    if (res?.id) {
      window.sessionStorage.setItem(ACTIVE_WORKSPACE_KEY, res.id);
      setActiveWorkspaceId(res.id);
    }
    await loadWorkspaces();
  };

  return (
    <WorkspaceContext.Provider
      value={{
        workspaces,
        activeWorkspace,
        currentRole,
        members,
        accounts,
        conversations,
        savedReplies,
        webhookEvents,
        auditLogs,
        loading,
        error,
        selectWorkspace,
        createWorkspace,
        refreshWorkspaceData,
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider');
  return ctx;
}
