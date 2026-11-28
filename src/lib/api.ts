import { getSupabaseClient } from './supabase';
import type {
  ConnectedAccount,
  PendingDiscoverySession,
  Platform,
  WorkspaceRole,
} from '../types/domain';

async function invokeFunction<T>(name: string, body: Record<string, unknown>): Promise<T> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.functions.invoke<T & { error?: string }>(name, {
    body,
  });

  if (error) {
    let detail = error.message;
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const errJson = (await context.json()) as { error?: string };
        if (errJson?.error) detail = errJson.error;
      } catch {
        // Keep base message
      }
    }
    throw new Error(detail);
  }

  if (data && typeof data === 'object' && 'error' in data && data.error && !('status' in data)) {
    throw new Error(String(data.error));
  }

  return data as T;
}

export async function runWorkspaceAction<T = { ok: boolean; id?: string }>(
  action: string,
  payload: Record<string, unknown>
): Promise<T> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc('workspace_action', {
    action,
    payload,
  });
  if (error) {
    throw new Error(error.message);
  }
  return data as T;
}

export async function startChannelOAuth(params: {
  workspaceId: string;
  platform: Platform;
  redirectUri: string;
  flowType?: 'oauth_redirect' | 'embedded_signup';
}): Promise<{
  platform: Platform;
  flowType: 'oauth_redirect' | 'embedded_signup';
  state: string;
  authorizationUrl?: string;
  appId?: string;
  graphVersion?: string;
  configId?: string;
  scopes: string[];
}> {
  return invokeFunction('meta-oauth', {
    action: 'start',
    ...params,
  });
}

export async function exchangeChannelOAuthCode(params: {
  workspaceId: string;
  state: string;
  code: string;
  phoneNumberId?: string;
  wabaId?: string;
}): Promise<PendingDiscoverySession> {
  return invokeFunction('meta-oauth', {
    action: 'exchange',
    ...params,
  });
}

export async function confirmDiscoveredChannels(params: {
  workspaceId: string;
  discoveryId: string;
  selectedExternalIds: string[];
}): Promise<{ connected: ConnectedAccount[] }> {
  return invokeFunction('meta-oauth', {
    action: 'confirm',
    ...params,
  });
}

export async function verifyWhatsAppSandbox(params: {
  workspaceId: string;
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
}): Promise<{ account: ConnectedAccount }> {
  return invokeFunction('meta-oauth', {
    action: 'verify_whatsapp_sandbox',
    ...params,
  });
}

export async function disconnectChannel(params: {
  workspaceId: string;
  accountId: string;
}): Promise<{ ok: boolean }> {
  return invokeFunction('meta-oauth', {
    action: 'disconnect',
    ...params,
  });
}

export async function syncConnectedAccount(params: {
  workspaceId: string;
  accountId: string;
}): Promise<{ ok: boolean; syncedCount: number; dedupedCount: number }> {
  return invokeFunction('inbox-actions', {
    action: 'sync_account',
    ...params,
  });
}

export async function sendConfirmedReply(params: {
  workspaceId: string;
  conversationId: string;
  operationId: string;
  body: string;
  confirmed: true;
}): Promise<{
  status: 'sent' | 'uncertain' | 'failed';
  operationId: string;
  externalMessageId?: string;
  replayed?: boolean;
  error?: string;
}> {
  return invokeFunction('inbox-actions', {
    action: 'send_reply',
    ...params,
  });
}

export async function resolveUncertainSend(params: {
  workspaceId: string;
  conversationId: string;
  resolution: 'delivered' | 'not_delivered';
}): Promise<{ ok: boolean }> {
  return invokeFunction('inbox-actions', {
    action: 'resolve_uncertain',
    ...params,
  });
}

export async function updateWorkspaceMember(params: {
  workspaceId: string;
  email: string;
  role?: WorkspaceRole;
  remove?: boolean;
}): Promise<{ ok: boolean }> {
  return runWorkspaceAction('manage_member', params);
}
