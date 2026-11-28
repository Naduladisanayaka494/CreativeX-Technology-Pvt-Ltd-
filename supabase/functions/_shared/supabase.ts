import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4';

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      'Content-Type': 'application/json',
    },
  });
}

export function getRequiredEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value || !value.trim()) {
    throw new Error(`Missing required server environment secret: ${name}`);
  }
  return value.trim();
}

export function createServiceClient(): SupabaseClient {
  return createClient(
    getRequiredEnv('SUPABASE_URL'),
    getRequiredEnv('SUPABASE_SERVICE_ROLE_KEY'),
    {
      auth: {
        autoRefreshToken: false,
        persistSession: false,
      },
    }
  );
}

export async function requireAuthenticatedUser(req: Request): Promise<{
  userId: string;
  email: string;
}> {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new Error('UNAUTHORIZED');
  }

  const client = createClient(
    getRequiredEnv('SUPABASE_URL'),
    getRequiredEnv('SUPABASE_ANON_KEY'),
    {
      global: { headers: { Authorization: authHeader } },
      auth: { autoRefreshToken: false, persistSession: false },
    }
  );

  const { data, error } = await client.auth.getUser();
  if (error || !data.user) {
    throw new Error('UNAUTHORIZED');
  }

  return {
    userId: data.user.id,
    email: data.user.email ?? '',
  };
}

export type WorkspaceRole = 'admin' | 'marketing' | 'support_agent' | 'analyst';

export async function requireWorkspaceRole(
  service: SupabaseClient,
  workspaceId: string,
  userId: string,
  allowedRoles: WorkspaceRole[]
): Promise<WorkspaceRole> {
  const { data, error } = await service
    .from('workspace_members')
    .select('role')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();

  if (error || !data) {
    throw new Error('FORBIDDEN_WORKSPACE');
  }

  const role = data.role as WorkspaceRole;
  if (!allowedRoles.includes(role)) {
    throw new Error('FORBIDDEN_ROLE');
  }

  return role;
}
