import { useState, type FormEvent } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Trash2, Users } from 'lucide-react';
import { runWorkspaceAction, updateWorkspaceMember } from '../lib/api';
import { useWorkspace } from '../context/WorkspaceContext';
import type { WorkspaceRole } from '../types/domain';

const ROLE_MATRIX: Array<{
  role: WorkspaceRole;
  channels: string;
  conversations: string;
  outboundSend: string;
  webhooksAudit: string;
}> = [
  {
    role: 'admin',
    channels: 'Connect, sync, disconnect',
    conversations: 'All workspace threads + assign',
    outboundSend: 'Allowed (24h + lock enforced)',
    webhooksAudit: 'Webhook events + Audit logs',
  },
  {
    role: 'marketing',
    channels: 'Connect, sync, disconnect',
    conversations: 'All workspace threads + assign',
    outboundSend: 'Allowed (24h + lock enforced)',
    webhooksAudit: 'Blocked by RLS',
  },
  {
    role: 'support_agent',
    channels: 'Read metadata + sync only',
    conversations: 'Assigned threads only (RLS)',
    outboundSend: 'Assigned threads only',
    webhooksAudit: 'Blocked by RLS',
  },
  {
    role: 'analyst',
    channels: 'Read metadata only',
    conversations: 'Read-only across workspace',
    outboundSend: 'Blocked by RBAC & Edge Function',
    webhooksAudit: 'Webhook events read-only',
  },
];

export function TeamSettingsView() {
  const { activeWorkspace, currentRole, members, savedReplies, refreshWorkspaceData } =
    useWorkspace();

  const [wsName, setWsName] = useState(activeWorkspace?.name ?? '');
  const [supportEmail, setSupportEmail] = useState(activeWorkspace?.support_email ?? '');
  const [website, setWebsite] = useState(activeWorkspace?.website ?? '');
  const [description, setDescription] = useState(activeWorkspace?.description ?? '');

  const [memberEmail, setMemberEmail] = useState('');
  const [memberRole, setMemberRole] = useState<WorkspaceRole>('support_agent');

  const [tplTitle, setTplTitle] = useState('');
  const [tplCategory, setTplCategory] = useState('Support');
  const [tplBody, setTplBody] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const isAdmin = currentRole === 'admin';
  const canManageTemplates = currentRole === 'admin' || currentRole === 'marketing';

  const handleSaveWorkspace = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await runWorkspaceAction('update_workspace', {
        workspaceId: activeWorkspace.id,
        name: wsName,
        supportEmail,
        website,
        description,
      });
      setNotice('Workspace settings updated.');
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update workspace');
    }
  };

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError(null);
    setNotice(null);
    try {
      await updateWorkspaceMember({
        workspaceId: activeWorkspace.id,
        email: memberEmail.trim(),
        role: memberRole,
      });
      setMemberEmail('');
      setNotice('Workspace member added or role updated.');
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to manage member');
    }
  };

  const handleRemoveMember = async (email: string) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await updateWorkspaceMember({
        workspaceId: activeWorkspace.id,
        email,
        remove: true,
      });
      setNotice(`Removed ${email} from workspace.`);
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove member');
    }
  };

  const handleCreateTemplate = async (e: FormEvent) => {
    e.preventDefault();
    if (!activeWorkspace) return;
    setError(null);
    try {
      await runWorkspaceAction('save_reply_template', {
        workspaceId: activeWorkspace.id,
        title: tplTitle.trim(),
        category: tplCategory.trim(),
        body: tplBody.trim(),
      });
      setTplTitle('');
      setTplBody('');
      setNotice('Saved reply template created.');
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save template');
    }
  };

  const handleDeleteTemplate = async (templateId: string) => {
    if (!activeWorkspace) return;
    setError(null);
    try {
      await runWorkspaceAction('save_reply_template', {
        workspaceId: activeWorkspace.id,
        templateId,
        remove: true,
      });
      await refreshWorkspaceData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete template');
    }
  };

  return (
    <div className="page-container">
      <div className="page-header">
        <div>
          <h1>Team, Workspace &amp; RBAC Governance</h1>
          <p className="muted-copy">
            Role-based access controls enforced simultaneously in PostgreSQL Row-Level Security and
            Supabase Edge Functions.
          </p>
        </div>
      </div>

      {error && (
        <div className="alert alert-error">
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="alert alert-success">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      )}

      <div className="two-col-grid">
        <section className="panel">
          <h2>Workspace Profile</h2>
          <form onSubmit={handleSaveWorkspace} className="stack-form">
            <label className="field">
              <span>Organization Name</span>
              <input
                type="text"
                value={wsName}
                onChange={(e) => setWsName(e.target.value)}
                disabled={!isAdmin}
                required
              />
            </label>
            <label className="field">
              <span>Support Email</span>
              <input
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                disabled={!isAdmin}
              />
            </label>
            <label className="field">
              <span>Website</span>
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                disabled={!isAdmin}
              />
            </label>
            <label className="field">
              <span>Description</span>
              <textarea
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                disabled={!isAdmin}
              />
            </label>
            {isAdmin && (
              <button type="submit" className="btn btn-primary">
                Save Workspace Profile
              </button>
            )}
          </form>
        </section>

        <section className="panel">
          <div className="inline-heading">
            <Users size={18} />
            <h2>Workspace Members ({members.length})</h2>
          </div>

          {isAdmin && (
            <form onSubmit={handleAddMember} className="inline-form">
              <input
                type="email"
                placeholder="Registered user email"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                required
              />
              <select
                value={memberRole}
                onChange={(e) => setMemberRole(e.target.value as WorkspaceRole)}
              >
                <option value="support_agent">Support Agent</option>
                <option value="marketing">Marketing</option>
                <option value="analyst">Analyst</option>
                <option value="admin">Admin</option>
              </select>
              <button type="submit" className="btn btn-primary btn-sm">
                <Plus size={14} />
                Assign
              </button>
            </form>
          )}

          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Member</th>
                  <th>Role</th>
                  {isAdmin && <th>Action</th>}
                </tr>
              </thead>
              <tbody>
                {members.map((m) => (
                  <tr key={m.user_id}>
                    <td>
                      <strong>{m.display_name}</strong>
                      <div className="cell-sub">{m.email}</div>
                    </td>
                    <td>
                      <span className="mode-tag">{m.role}</span>
                    </td>
                    {isAdmin && (
                      <td>
                        {m.user_id !== activeWorkspace?.owner_id ? (
                          <button
                            type="button"
                            className="btn btn-sm btn-danger-ghost"
                            onClick={() => void handleRemoveMember(m.email)}
                          >
                            <Trash2 size={14} />
                            Remove
                          </button>
                        ) : (
                          <span className="tiny-note">Owner</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>

      <section className="panel">
        <h2>PostgreSQL RLS Permission Matrix</h2>
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>Channel OAuth &amp; Credentials</th>
                <th>Conversation Scope</th>
                <th>Outbound Replies</th>
                <th>Webhooks &amp; Audit Logs</th>
              </tr>
            </thead>
            <tbody>
              {ROLE_MATRIX.map((row) => (
                <tr key={row.role}>
                  <td>
                    <span className="mode-tag">{row.role}</span>
                  </td>
                  <td>{row.channels} (tokens always server-only)</td>
                  <td>{row.conversations}</td>
                  <td>{row.outboundSend}</td>
                  <td>{row.webhooksAudit}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <h2>Saved Reply Templates ({savedReplies.length})</h2>
        {canManageTemplates && (
          <form onSubmit={handleCreateTemplate} className="stack-form compact-form">
            <div className="field-row">
              <label className="field">
                <span>Template Title</span>
                <input
                  type="text"
                  placeholder="Order Status Follow-Up"
                  value={tplTitle}
                  onChange={(e) => setTplTitle(e.target.value)}
                  required
                />
              </label>
              <label className="field">
                <span>Category</span>
                <input
                  type="text"
                  value={tplCategory}
                  onChange={(e) => setTplCategory(e.target.value)}
                />
              </label>
            </div>
            <label className="field">
              <span>Message Body</span>
              <textarea
                rows={2}
                placeholder="Hi! Thank you for contacting us. Could you share your order number?"
                value={tplBody}
                onChange={(e) => setTplBody(e.target.value)}
                required
              />
            </label>
            <button type="submit" className="btn btn-secondary">
              <Plus size={15} />
              Save Template
            </button>
          </form>
        )}

        {savedReplies.length > 0 && (
          <div className="template-grid">
            {savedReplies.map((tpl) => (
              <div key={tpl.id} className="template-card">
                <div className="template-card-head">
                  <div>
                    <strong>{tpl.title}</strong>
                    <span className="mode-tag">{tpl.category}</span>
                  </div>
                  {canManageTemplates && (
                    <button
                      type="button"
                      className="btn btn-sm btn-danger-ghost"
                      onClick={() => void handleDeleteTemplate(tpl.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
                <p>{tpl.body}</p>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
