import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export const publicConfig = {
  supabaseUrl: (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim() || '',
  supabaseAnonKey: (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || '',
  metaAppId: (import.meta.env.VITE_META_APP_ID as string | undefined)?.trim() || '',
  metaGraphVersion: (import.meta.env.VITE_META_GRAPH_VERSION as string | undefined)?.trim() || 'v21.0',
  metaWaEmbeddedConfigId:
    (import.meta.env.VITE_META_WA_EMBEDDED_CONFIG_ID as string | undefined)?.trim() || '',
  appUrl:
    (import.meta.env.VITE_APP_URL as string | undefined)?.trim() ||
    (typeof window !== 'undefined' ? window.location.origin : ''),
};

export function getAppBaseUrl(): string {
  if (typeof window === 'undefined') {
    return publicConfig.appUrl;
  }
  const basePath = import.meta.env.BASE_URL || '/';
  const normalizedBase = basePath.endsWith('/') ? basePath : `${basePath}/`;
  return `${window.location.origin}${normalizedBase}`;
}

export function getOAuthCallbackUrl(): string {
  if (typeof window === 'undefined') {
    return publicConfig.appUrl;
  }
  const basePath = import.meta.env.BASE_URL || '/';
  // On subpath hosts like GitHub Pages, redirect directly to the app base URL to avoid static 404s.
  if (basePath !== '/') {
    return getAppBaseUrl();
  }
  return `${window.location.origin}/oauth/callback`;
}

export function isMetaChannelOAuthCallback(): boolean {
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  return Boolean(code && state && state.length >= 32);
}

export const isSupabaseConfigured = Boolean(
  publicConfig.supabaseUrl &&
    publicConfig.supabaseAnonKey &&
    !publicConfig.supabaseUrl.includes('your-project-ref')
);

let clientInstance: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in .env.local.'
    );
  }
  if (!clientInstance) {
    clientInstance = createClient(publicConfig.supabaseUrl, publicConfig.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // Prevent Supabase Auth PKCE handler from consuming Meta Channel OAuth ?code=&state= callbacks
        detectSessionInUrl: !isMetaChannelOAuthCallback(),
      },
    });
  }
  return clientInstance;
}
