import { useState, type FormEvent } from 'react';
import { Building2, LogOut, Plus, Shield, AlertTriangle } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useWorkspace } from '../context/WorkspaceContext';

export function WorkspaceGate() {
  const { user, signOut } = useAuth();
  const { createWorkspace } = useWorkspace();
  const [name, setName] = useState('');
  const [supportEmail, setSupportEmail] = useState(user?.email ?? '');
  const [website, setWebsite] = useState('');
  const [description, setDescription] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await createWorkspace({
        name: name.trim(),
        supportEmail: supportEmail.trim(),
        website: website.trim(),
        description: description.trim(),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create workspace');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="gate-shell">
      <div className="gate-card">
        <div className="gate-header">
          <div className="gate-icon">
            <Building2 size={22} />
          </div>
          <div>
            <h1>Create your isolated workspace</h1>
            <p className="muted-copy">
              Signed in as <strong>{user?.email}</strong>. Workspaces enforce strict tenant
              isolation in PostgreSQL before any social channels can be authorized.
            </p>
          </div>
        </div>

        <div className="info-banner">
          <Shield size={16} />
          <span>
            You will be provisioned as workspace <strong>Admin</strong> with isolated RLS policies
            for connected channels, conversations, webhook logs, and audit events.
          </span>
        </div>

        {error && (
          <div className="alert alert-error">
            <AlertTriangle size={16} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleCreate} className="stack-form">
          <label className="field">
            <span>Workspace / Organization Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Retail Support"
              required
              minLength={2}
              maxLength={80}
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Support Email</span>
              <input
                type="email"
                value={supportEmail}
                onChange={(e) => setSupportEmail(e.target.value)}
                placeholder="support@company.com"
              />
            </label>

            <label className="field">
              <span>Website</span>
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                placeholder="https://company.com"
              />
            </label>
          </div>

          <label className="field">
            <span>Description (optional)</span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Customer engagement inbox for Facebook Pages, Instagram, and WhatsApp."
              maxLength={1000}
            />
          </label>

          <div className="gate-actions">
            <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>
              <LogOut size={16} />
              Sign Out
            </button>
            <button type="submit" className="btn btn-primary" disabled={submitting}>
              <Plus size={16} />
              {submitting ? 'Creating Workspace...' : 'Create Isolated Workspace'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
