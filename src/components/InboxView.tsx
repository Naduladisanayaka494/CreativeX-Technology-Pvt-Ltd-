import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  Clock,
  MessageSquare,
  Search,
  Send,
  ShieldAlert,
  Star,
  StickyNote,
} from 'lucide-react';
import {
  resolveUncertainSend,
  runWorkspaceAction,
  sendConfirmedReply,
} from '../lib/api';
import {
  formatChannelLabel,
  formatRelativeTime,
  getReplyWindowStatus,
} from '../lib/reply-policy';
import { getSupabaseClient } from '../lib/supabase';
import { useWorkspace } from '../context/WorkspaceContext';
import type {
  Conversation,
  ConversationNote,
  ConversationStatus,
  Message,
  Platform,
} from '../types/domain';

export function InboxView() {
  const {
    activeWorkspace,
    currentRole,
    members,
    accounts,
    conversations,
    savedReplies,
    refreshWorkspaceData,
  } = useWorkspace();

  const [platformFilter, setPlatformFilter] = useState<'all' | Platform>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | ConversationStatus>('all');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [messages, setMessages] = useState<Message[]>([]);
  const [notes, setNotes] = useState<ConversationNote[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);

  const [replyText, setReplyText] = useState('');
  const [noteText, setNoteText] = useState('');
  const [showNotes, setShowNotes] = useState(false);
  const [showTemplates, setShowTemplates] = useState(false);

  // Explicit confirmation dialog state (with single-use UUID operation_id)
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    operationId: string;
    body: string;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(
    null
  );

  const canReply = currentRole !== null && currentRole !== 'analyst';
  const canAssign = currentRole === 'admin' || currentRole === 'marketing';

  const accountById = useMemo(
    () => new Map(accounts.map((acc) => [acc.id, acc])),
    [accounts]
  );

  const filteredConversations = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((conv) => {
      if (platformFilter !== 'all' && conv.platform !== platformFilter) return false;
      if (statusFilter !== 'all' && conv.status !== statusFilter) return false;
      if (q) {
        const hay = `${conv.customer_name} ${conv.customer_handle ?? ''} ${conv.preview} ${conv.subject ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [conversations, platformFilter, statusFilter, search]);

  const activeConversation: Conversation | null = useMemo(
    () => filteredConversations.find((c) => c.id === selectedId) ?? filteredConversations[0] ?? null,
    [filteredConversations, selectedId]
  );

  const loadThread = useCallback(async (conversationId: string) => {
    setLoadingThread(true);
    try {
      const supabase = getSupabaseClient();
      const [msgRes, noteRes] = await Promise.all([
        supabase
          .from('messages')
          .select('*')
          .eq('conversation_id', conversationId)
          .order('sent_at', { ascending: true }),
        supabase
          .from('conversation_notes')
          .select('*')
          .eq('conversation_id', conversationId)
          .order('created_at', { ascending: true }),
      ]);
      if (msgRes.data) setMessages(msgRes.data as Message[]);
      if (noteRes.data) setNotes(noteRes.data as ConversationNote[]);
    } finally {
      setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    if (!activeConversation) {
      setMessages([]);
      setNotes([]);
      return;
    }
    setSelectedId(activeConversation.id);
    void loadThread(activeConversation.id);

    // Mark unread conversations as read for writable roles
    if (activeConversation.unread_count > 0 && canReply && activeWorkspace) {
      void runWorkspaceAction('update_conversation', {
        workspaceId: activeWorkspace.id,
        conversationId: activeConversation.id,
        markRead: true,
      }).then(() => refreshWorkspaceData());
    }
  }, [activeConversation?.id]);

  // Realtime listener for new messages in the open thread
  useEffect(() => {
    if (!activeConversation) return;
    const supabase = getSupabaseClient();
    const channel = supabase
      .channel(`messages:${activeConversation.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'messages',
          filter: `conversation_id=eq.${activeConversation.id}`,
        },
        () => {
          void loadThread(activeConversation.id);
        }
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [activeConversation?.id, loadThread]);

  const windowStatus = activeConversation
    ? getReplyWindowStatus(activeConversation.channel_type, activeConversation.last_inbound_at)
    : null;

  const handleOpenConfirmModal = (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const trimmed = replyText.trim();
    if (!trimmed || !activeConversation) return;
    setPendingConfirmation({
      operationId: crypto.randomUUID(),
      body: trimmed,
    });
  };

  const handleExecuteSend = async () => {
    if (!activeWorkspace || !activeConversation || !pendingConfirmation) return;
    setSending(true);
    setFeedback(null);

    try {
      const res = await sendConfirmedReply({
        workspaceId: activeWorkspace.id,
        conversationId: activeConversation.id,
        operationId: pendingConfirmation.operationId,
        body: pendingConfirmation.body,
        confirmed: true,
      });

      setPendingConfirmation(null);

      if (res.status === 'sent') {
        setReplyText('');
        setFeedback({
          tone: 'ok',
          text: `Reply delivered via Meta Graph API (ID: ${res.externalMessageId ?? res.operationId}).`,
        });
      } else if (res.status === 'uncertain') {
        setReplyText('');
        setFeedback({
          tone: 'warn',
          text:
            res.error ||
            'Send outcome uncertain after timeout/5xx. Thread locked to prevent duplicate messages.',
        });
      } else {
        setFeedback({
          tone: 'err',
          text: res.error || 'Failed to deliver reply.',
        });
      }

      await Promise.all([loadThread(activeConversation.id), refreshWorkspaceData()]);
    } catch (err) {
      setPendingConfirmation(null);
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Outbound send failed',
      });
    } finally {
      setSending(false);
    }
  };

  const handleResolveUncertain = async (resolution: 'delivered' | 'not_delivered') => {
    if (!activeWorkspace || !activeConversation) return;
    setResolving(true);
    setFeedback(null);
    try {
      await resolveUncertainSend({
        workspaceId: activeWorkspace.id,
        conversationId: activeConversation.id,
        resolution,
      });
      setFeedback({
        tone: 'ok',
        text:
          resolution === 'delivered'
            ? 'Uncertain send marked as confirmed delivered. Thread unlocked.'
            : 'Uncertain send marked as failed. You may safely compose a new reply.',
      });
      await Promise.all([loadThread(activeConversation.id), refreshWorkspaceData()]);
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not resolve uncertain operation',
      });
    } finally {
      setResolving(false);
    }
  };

  const handleUpdateConversation = async (patch: Record<string, unknown>) => {
    if (!activeWorkspace || !activeConversation) return;
    setFeedback(null);
    try {
      await runWorkspaceAction('update_conversation', {
        workspaceId: activeWorkspace.id,
        conversationId: activeConversation.id,
        ...patch,
      });
      await refreshWorkspaceData();
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Update failed',
      });
    }
  };

  const handleAddNote = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace || !activeConversation || !noteText.trim()) return;
    try {
      await runWorkspaceAction('add_note', {
        workspaceId: activeWorkspace.id,
        conversationId: activeConversation.id,
        body: noteText.trim(),
      });
      setNoteText('');
      await loadThread(activeConversation.id);
    } catch (err) {
      setFeedback({
        tone: 'err',
        text: err instanceof Error ? err.message : 'Could not add note',
      });
    }
  };

  return (
    <div className="inbox-layout">
      {/* Conversation Sidebar */}
      <aside className="inbox-sidebar">
        <div className="inbox-controls">
          <div className="search-box">
            <Search size={15} />
            <input
              type="search"
              placeholder="Search customers or messages..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>

          <div className="filter-pills">
            {(['all', 'facebook', 'instagram', 'whatsapp'] as const).map((plat) => (
              <button
                key={plat}
                type="button"
                className={`pill-btn ${platformFilter === plat ? 'active' : ''}`}
                onClick={() => setPlatformFilter(plat)}
              >
                {plat === 'all' ? 'All' : plat}
              </button>
            ))}
          </div>

          <select
            aria-label="Filter by status"
            className="compact-select"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as 'all' | ConversationStatus)}
          >
            <option value="all">All statuses</option>
            <option value="open">Open</option>
            <option value="pending">Pending</option>
            <option value="resolved">Resolved</option>
            <option value="archived">Archived</option>
          </select>
        </div>

        <div className="conversation-list">
          {filteredConversations.length === 0 ? (
            <div className="empty-state compact">
              <MessageSquare size={22} />
              <p>No conversations match your filter.</p>
              <span>
                Connect a Facebook Page, Instagram account, or WhatsApp number and click Sync or
                deliver a webhook event.
              </span>
            </div>
          ) : (
            filteredConversations.map((conv) => {
              const win = getReplyWindowStatus(conv.channel_type, conv.last_inbound_at);
              const isSelected = activeConversation?.id === conv.id;
              return (
                <button
                  key={conv.id}
                  type="button"
                  className={`conv-item ${isSelected ? 'selected' : ''}`}
                  onClick={() => setSelectedId(conv.id)}
                >
                  <div className="conv-row-top">
                    <span className="conv-name">
                      {conv.priority && <Star size={13} className="star-filled" />}
                      {conv.customer_name}
                    </span>
                    <span className="conv-time">{formatRelativeTime(conv.last_activity_at)}</span>
                  </div>

                  <p className="conv-preview">{conv.preview || '(No text preview)'}</p>

                  <div className="conv-row-bottom">
                    <span className={`platform-chip tiny platform-${conv.platform}`}>
                      {formatChannelLabel(conv.channel_type)}
                    </span>
                    <div className="conv-badges">
                      {conv.uncertain_send && (
                        <span className="window-chip tone-warn">Uncertain</span>
                      )}
                      {win.requiresWindow && (
                        <span className={`window-chip tone-${win.tone}`}>{win.label}</span>
                      )}
                      {conv.unread_count > 0 && (
                        <span className="unread-badge">{conv.unread_count}</span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Thread Area */}
      <section className="inbox-thread">
        {!activeConversation ? (
          <div className="empty-state full-height">
            <MessageSquare size={32} />
            <h2>Unified Social Inbox</h2>
            <p>
              Select a conversation from the left, or navigate to <strong>Channels</strong> to
              connect Facebook Pages, Instagram Professional, or WhatsApp Cloud API.
            </p>
          </div>
        ) : (
          <>
            <header className="thread-header">
              <div>
                <div className="thread-title-row">
                  <h2>{activeConversation.customer_name}</h2>
                  <span className={`platform-chip platform-${activeConversation.platform}`}>
                    {formatChannelLabel(activeConversation.channel_type)}
                  </span>
                  {windowStatus && (
                    <span
                      className={`window-chip tone-${windowStatus.tone}`}
                      title={windowStatus.reason}
                    >
                      <Clock size={12} />
                      {windowStatus.label}
                    </span>
                  )}
                </div>
                <p className="thread-sub">
                  Account:{' '}
                  <strong>
                    {accountById.get(activeConversation.account_id)?.display_name ??
                      activeConversation.account_id}
                  </strong>
                  {activeConversation.subject ? ` · ${activeConversation.subject}` : ''}
                  {activeConversation.customer_handle
                    ? ` · ${activeConversation.customer_handle}`
                    : ''}
                </p>
              </div>

              <div className="thread-controls">
                <button
                  type="button"
                  className={`btn btn-sm ${activeConversation.priority ? 'btn-warn' : 'btn-ghost'}`}
                  disabled={!canReply}
                  onClick={() =>
                    void handleUpdateConversation({ priority: !activeConversation.priority })
                  }
                >
                  <Star size={14} />
                  {activeConversation.priority ? 'Priority' : 'Mark Priority'}
                </button>

                <select
                  aria-label="Conversation status"
                  className="compact-select"
                  value={activeConversation.status}
                  disabled={!canReply}
                  onChange={(e) => void handleUpdateConversation({ status: e.target.value })}
                >
                  <option value="open">Open</option>
                  <option value="pending">Pending</option>
                  <option value="resolved">Resolved</option>
                  <option value="archived">Archived</option>
                </select>

                <select
                  aria-label="Assign conversation"
                  className="compact-select"
                  value={activeConversation.assigned_to ?? ''}
                  disabled={!canAssign}
                  onChange={(e) =>
                    void handleUpdateConversation({
                      assignedTo: e.target.value || null,
                    })
                  }
                >
                  <option value="">Unassigned</option>
                  {members.map((m) => (
                    <option key={m.user_id} value={m.user_id}>
                      {m.display_name} ({m.role})
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  className={`btn btn-sm ${showNotes ? 'btn-secondary' : 'btn-ghost'}`}
                  onClick={() => setShowNotes((prev) => !prev)}
                >
                  <StickyNote size={14} />
                  Notes ({notes.length})
                </button>
              </div>
            </header>

            {feedback && (
              <div
                className={`thread-banner banner-${feedback.tone}`}
                role={feedback.tone === 'err' ? 'alert' : 'status'}
              >
                {feedback.tone === 'ok' ? (
                  <CheckCircle2 size={16} />
                ) : (
                  <AlertTriangle size={16} />
                )}
                <span>{feedback.text}</span>
              </div>
            )}

            {activeConversation.uncertain_send && (
              <div className="uncertain-banner">
                <div className="uncertain-copy">
                  <ShieldAlert size={18} />
                  <div>
                    <strong>Outbound send locked — Uncertain Delivery State</strong>
                    <p>
                      Operation <code>{activeConversation.uncertain_operation_id}</code> timed out
                      or received a 5xx response from Meta Graph API. Automatic retries are disabled
                      to prevent duplicate customer messages. Check the native channel inbox and
                      resolve below.
                    </p>
                  </div>
                </div>
                {canReply && (
                  <div className="uncertain-actions">
                    <button
                      type="button"
                      className="btn btn-sm btn-secondary"
                      disabled={resolving}
                      onClick={() => void handleResolveUncertain('delivered')}
                    >
                      Confirmed Delivered
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      disabled={resolving}
                      onClick={() => void handleResolveUncertain('not_delivered')}
                    >
                      Not Delivered — Unlock
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="thread-body-split">
              <div className="messages-scroll">
                {loadingThread ? (
                  <div className="empty-state compact">Loading messages...</div>
                ) : messages.length === 0 ? (
                  <div className="empty-state compact">No messages stored in this thread yet.</div>
                ) : (
                  messages.map((msg) => (
                    <div
                      key={msg.id}
                      className={`message-bubble ${msg.direction} status-${msg.delivery_status}`}
                    >
                      <div className="message-meta">
                        <strong>{msg.sender_name || (msg.direction === 'inbound' ? 'Customer' : 'Team')}</strong>
                        <span>{new Date(msg.sent_at).toLocaleString()}</span>
                      </div>
                      <p className="message-body">{msg.body}</p>
                      <div className="message-foot">
                        <span className="delivery-tag">{msg.delivery_status}</span>
                        <code className="ext-id" title={msg.external_message_id}>
                          {msg.external_message_id.slice(0, 18)}
                        </code>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {showNotes && (
                <aside className="notes-drawer">
                  <h3>Internal Team Notes</h3>
                  <div className="notes-list">
                    {notes.length === 0 ? (
                      <p className="muted-copy">No internal notes yet.</p>
                    ) : (
                      notes.map((n) => (
                        <div key={n.id} className="note-card">
                          <div className="note-head">
                            <strong>{n.author_name}</strong>
                            <span>{formatRelativeTime(n.created_at)}</span>
                          </div>
                          <p>{n.body}</p>
                        </div>
                      ))
                    )}
                  </div>
                  {canReply && (
                    <form onSubmit={handleAddNote} className="note-form">
                      <textarea
                        rows={2}
                        placeholder="Add private note (never sent to customer)..."
                        value={noteText}
                        onChange={(e) => setNoteText(e.target.value)}
                      />
                      <button type="submit" className="btn btn-sm btn-secondary">
                        Add Note
                      </button>
                    </form>
                  )}
                </aside>
              )}
            </div>

            {/* Reply Composer */}
            <form onSubmit={handleOpenConfirmModal} className="composer">
              {!canReply && (
                <div className="composer-notice">
                  Analysts have read-only access and cannot send outbound messages.
                </div>
              )}

              {windowStatus && !windowStatus.allowed && (
                <div className="composer-notice error">
                  <AlertTriangle size={15} />
                  <span>{windowStatus.reason}</span>
                </div>
              )}

              {showTemplates && savedReplies.length > 0 && (
                <div className="template-picker">
                  {savedReplies.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      className="template-chip"
                      onClick={() => {
                        setReplyText(tpl.body);
                        setShowTemplates(false);
                      }}
                    >
                      <strong>{tpl.title}</strong>
                      <span>{tpl.body.slice(0, 60)}</span>
                    </button>
                  ))}
                </div>
              )}

              <textarea
                rows={3}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder={
                  activeConversation.uncertain_send
                    ? 'Resolve uncertain delivery state above before composing a new reply...'
                    : windowStatus && !windowStatus.allowed
                    ? '24-hour Meta customer service window expired...'
                    : 'Write your reply... Explicit confirmation will be required before dispatching to Meta Graph API.'
                }
                disabled={
                  !canReply ||
                  activeConversation.uncertain_send ||
                  (windowStatus !== null && !windowStatus.allowed)
                }
              />

              <div className="composer-footer">
                <div className="composer-left">
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={savedReplies.length === 0 || !canReply}
                    onClick={() => setShowTemplates((prev) => !prev)}
                  >
                    <Bookmark size={14} />
                    Saved Replies ({savedReplies.length})
                  </button>
                  <span className="tiny-note">
                    Protected by 24h policy &amp; UUID <code>operation_id</code> lock
                  </span>
                </div>

                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={
                    !canReply ||
                    !replyText.trim() ||
                    activeConversation.uncertain_send ||
                    (windowStatus !== null && !windowStatus.allowed)
                  }
                >
                  <Send size={15} />
                  Review &amp; Send
                </button>
              </div>
            </form>
          </>
        )}
      </section>

      {/* Mandatory Explicit Outbound Send Confirmation Modal */}
      {pendingConfirmation && activeConversation && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal-card">
            <h2>Confirm Outbound Channel Reply</h2>
            <p className="muted-copy">
              Verify destination, Meta 24-hour window compliance, and message text before dispatching
              this live API request.
            </p>

            <div className="confirm-summary">
              <div>
                <span>Channel</span>
                <strong>{formatChannelLabel(activeConversation.channel_type)}</strong>
              </div>
              <div>
                <span>Recipient</span>
                <strong>
                  {activeConversation.customer_name} ({activeConversation.customer_external_id})
                </strong>
              </div>
              <div>
                <span>24h Window Status</span>
                <strong>{windowStatus?.label ?? 'Verified'}</strong>
              </div>
              <div>
                <span>Idempotency Key (operation_id)</span>
                <code>{pendingConfirmation.operationId}</code>
              </div>
            </div>

            <div className="confirm-preview">{pendingConfirmation.body}</div>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost"
                disabled={sending}
                onClick={() => setPendingConfirmation(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={sending}
                onClick={() => void handleExecuteSend()}
              >
                <Send size={15} />
                {sending ? 'Dispatching via Edge Function...' : 'Confirm & Send Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
