import { useState, type FormEvent } from 'react';
import { ShieldCheck, Lock, Layers, AlertTriangle, ArrowRight } from 'lucide-react';
import { useAuth } from '../context/AuthContext';

export function AuthScreen() {
  const { configured, signInWithPassword, signUpWithPassword, signInWithFacebook } = useAuth();
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setSubmitting(true);

    try {
      if (mode === 'signin') {
        await signInWithPassword(email.trim(), password);
      } else {
        const msg = await signUpWithPassword(email.trim(), password, fullName.trim() || email.trim());
        setNotice(msg);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFacebookAuth = async () => {
    setError(null);
    setSubmitting(true);
    try {
      await signInWithFacebook();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Facebook sign-in failed');
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-layout">
      <section className="auth-brand-panel">
        <div className="brand-mark">
          <div className="brand-icon">
            <Layers size={22} />
          </div>
          <div>
            <span className="brand-title">OmniConnect</span>
            <span className="brand-sub">Multi-Tenant Social Inbox</span>
          </div>
        </div>

        <h1 className="auth-hero-title">
          Unify Facebook, Instagram, and WhatsApp Business conversations with strict tenant isolation.
        </h1>

        <p className="auth-hero-copy">
          Designed for multi-tenant customer engagement teams. Application sign-in establishes your
          user identity and workspace RBAC boundary, completely separate from business channel OAuth
          tokens stored server-side.
        </p>

        <div className="auth-security-list">
          <div className="auth-security-item">
            <ShieldCheck size={18} />
            <div>
              <strong>Strict PostgreSQL Row-Level Security</strong>
              <span>Every workspace, thread, and message is scoped by verified membership and role.</span>
            </div>
          </div>
          <div className="auth-security-item">
            <Lock size={18} />
            <div>
              <strong>Zero Client-Side Channel Tokens</strong>
              <span>
                Page, Instagram, and WhatsApp tokens are exchanged and encrypted inside Supabase Edge
                Functions only.
              </span>
            </div>
          </div>
        </div>
      </section>

      <section className="auth-form-panel">
        <div className="auth-card">
          <div className="pill-badge">Application Sign-In · Supabase Auth</div>
          <h2>{mode === 'signin' ? 'Sign in to your workspace' : 'Create your OmniConnect account'}</h2>
          <p className="muted-copy">
            This signs you into the OmniConnect application. Business Facebook Pages, Instagram
            Professional accounts, and WhatsApp numbers are authorized separately inside your
            workspace.
          </p>

          {!configured && (
            <div className="alert alert-warning">
              <AlertTriangle size={18} />
              <div>
                <strong>Supabase environment not configured.</strong>
                <p>
                  Copy <code>.env.example</code> to <code>.env.local</code> and configure{' '}
                  <code>VITE_SUPABASE_URL</code> and <code>VITE_SUPABASE_ANON_KEY</code> to enable
                  live authentication and Edge Functions.
                </p>
              </div>
            </div>
          )}

          {error && (
            <div className="alert alert-error" role="alert">
              <AlertTriangle size={16} />
              <span>{error}</span>
            </div>
          )}

          {notice && (
            <div className="alert alert-success" role="status">
              <ShieldCheck size={16} />
              <span>{notice}</span>
            </div>
          )}

          <button
            type="button"
            className="btn btn-facebook btn-full"
            onClick={handleFacebookAuth}
            disabled={!configured || submitting}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
            </svg>
            Continue with Facebook
          </button>

          <div className="divider">
            <span>or continue with email</span>
          </div>

          <div className="segmented-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signin'}
              className={mode === 'signin' ? 'active' : ''}
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
            >
              Sign In
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              className={mode === 'signup' ? 'active' : ''}
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
            >
              Register
            </button>
          </div>

          <form onSubmit={handleSubmit} className="stack-form">
            {mode === 'signup' && (
              <label className="field">
                <span>Full Name</span>
                <input
                  type="text"
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Alex Perera"
                  required
                  minLength={2}
                />
              </label>
            )}

            <label className="field">
              <span>Work Email</span>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="engineer@company.com"
                required
                autoComplete="email"
              />
            </label>

            <label className="field">
              <span>Password</span>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                required
                minLength={6}
                autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              />
            </label>

            <button
              type="submit"
              className="btn btn-primary btn-full"
              disabled={!configured || submitting}
            >
              <span>{submitting ? 'Authenticating...' : mode === 'signin' ? 'Sign In' : 'Create Account'}</span>
              <ArrowRight size={16} />
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
