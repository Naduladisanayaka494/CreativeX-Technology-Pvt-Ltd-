import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ADMIN_ID = '00000000-0000-0000-0000-000000000001';
const MARKETING_ID = '00000000-0000-0000-0000-000000000002';
const AGENT_ID = '00000000-0000-0000-0000-000000000003';
const ANALYST_ID = '00000000-0000-0000-0000-000000000004';
const OUTSIDER_ID = '00000000-0000-0000-0000-000000000005';

let db: PGlite;
let workspaceId: string;
let accountId: string;
let assignedConvId: string;
let unassignedConvId: string;

async function asAuthenticated<T = Record<string, unknown>>(
  uid: string,
  sql: string,
  params: unknown[] = []
) {
  await db.exec(`set role authenticated; set request.jwt.claim.sub = '${uid}';`);
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec(`reset role; set request.jwt.claim.sub = '';`);
  }
}

async function asAnon<T = Record<string, unknown>>(sql: string, params: unknown[] = []) {
  await db.exec(`set role anon; set request.jwt.claim.sub = '';`);
  try {
    return await db.query<T>(sql, params);
  } finally {
    await db.exec(`reset role;`);
  }
}

beforeAll(async () => {
  db = new PGlite();

  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb default '{}'::jsonb
    );
    create function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated, anon;
    grant execute on function auth.uid() to authenticated, anon;
  `);

  const migrationsDir = resolve(process.cwd(), 'supabase/migrations');
  const sqlFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  for (const file of sqlFiles) {
    await db.exec(readFileSync(resolve(migrationsDir, file), 'utf8'));
  }

  for (const [id, email, fullName] of [
    [ADMIN_ID, 'admin@omniconnect.test', 'Admin User'],
    [MARKETING_ID, 'marketing@omniconnect.test', 'Marketing Lead'],
    [AGENT_ID, 'agent@omniconnect.test', 'Support Agent'],
    [ANALYST_ID, 'analyst@omniconnect.test', 'Data Analyst'],
    [OUTSIDER_ID, 'outsider@other.test', 'External Tenant'],
  ]) {
    await db.query(
      `insert into auth.users(id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)`,
      [id, email, JSON.stringify({ full_name: fullName })]
    );
  }

  const wsRes = await asAuthenticated<{ result: { id: string } }>(
    ADMIN_ID,
    `select public.workspace_action('create_workspace', $1::jsonb) as result`,
    [JSON.stringify({ name: 'Creativex Primary Workspace', supportEmail: 'support@creativex.test' })]
  );
  workspaceId = wsRes.rows[0].result.id;

  await asAuthenticated(
    ADMIN_ID,
    `select public.workspace_action('manage_member', $1::jsonb)`,
    [JSON.stringify({ workspaceId, email: 'marketing@omniconnect.test', role: 'marketing' })]
  );
  await asAuthenticated(
    ADMIN_ID,
    `select public.workspace_action('manage_member', $1::jsonb)`,
    [JSON.stringify({ workspaceId, email: 'agent@omniconnect.test', role: 'support_agent' })]
  );
  await asAuthenticated(
    ADMIN_ID,
    `select public.workspace_action('manage_member', $1::jsonb)`,
    [JSON.stringify({ workspaceId, email: 'analyst@omniconnect.test', role: 'analyst' })]
  );

  // Seed connected account + server-only credential as service_role
  const accRes = await db.query<{ id: string }>(
    `insert into public.connected_accounts(
       workspace_id, platform, external_account_id, display_name, connection_mode, status
     ) values ($1, 'whatsapp', '106540352242922', 'Support WhatsApp', 'embedded_signup', 'active')
     returning id`,
    [workspaceId]
  );
  accountId = accRes.rows[0].id;

  await db.query(
    `insert into public.channel_credentials(
       workspace_id, account_id, platform, external_account_id, encrypted_access_token, encryption_iv
     ) values ($1, $2, 'whatsapp', '106540352242922', 'ciphertext-secret', 'iv-value')`,
    [workspaceId, accountId]
  );

  // Ingest two conversations via service_role RPC
  const ingest1 = await db.query<{ conversation_id: string }>(
    `select conversation_id from public.ingest_channel_message(
       $1, $2, 'whatsapp', 'whatsapp_dm', 'wa_dm:106540352242922:94771112222',
       '94771112222', 'Nimal Silva', '+94771112222', 'WhatsApp Business',
       'wamid.msg-1', 'inbound', '94771112222', 'Nimal Silva',
       'Hello, where is my order?', null, null, now(), '{}'::jsonb
     )`,
    [workspaceId, accountId]
  );
  assignedConvId = ingest1.rows[0].conversation_id;

  const ingest2 = await db.query<{ conversation_id: string }>(
    `select conversation_id from public.ingest_channel_message(
       $1, $2, 'whatsapp', 'whatsapp_dm', 'wa_dm:106540352242922:94773334444',
       '94773334444', 'Kasun Perera', '+94773334444', 'WhatsApp Business',
       'wamid.msg-2', 'inbound', '94773334444', 'Kasun Perera',
       'Can I exchange my size?', null, null, now(), '{}'::jsonb
     )`,
    [workspaceId, accountId]
  );
  unassignedConvId = ingest2.rows[0].conversation_id;

  // Assign first conversation to support agent
  await asAuthenticated(
    MARKETING_ID,
    `select public.workspace_action('update_conversation', $1::jsonb)`,
    [JSON.stringify({ workspaceId, conversationId: assignedConvId, assignedTo: AGENT_ID })]
  );

  // Seed webhook event
  await db.query(
    `insert into public.webhook_events(
       workspace_id, account_id, platform, delivery_hash, signature_valid, object_type, event_summary, processed
     ) values ($1, $2, 'whatsapp', 'abc123hash', true, 'whatsapp_business_account', '1 message', true)`,
    [workspaceId, accountId]
  );
});

afterAll(async () => {
  await db?.close();
});

describe('PostgreSQL Multi-Tenant RLS & Security Guarantees', () => {
  it('completely blocks anon sessions from reading any workspace or credential table', async () => {
    await expect(asAnon('select * from public.workspaces')).rejects.toThrow();
    await expect(asAnon('select * from public.channel_credentials')).rejects.toThrow();
    await expect(asAnon('select * from public.conversations')).rejects.toThrow();
  });

  it('isolates all tenant records from authenticated non-members', async () => {
    const ws = await asAuthenticated(OUTSIDER_ID, 'select * from public.workspaces');
    const acc = await asAuthenticated(OUTSIDER_ID, 'select * from public.connected_accounts');
    const convs = await asAuthenticated(OUTSIDER_ID, 'select * from public.conversations');
    const msgs = await asAuthenticated(OUTSIDER_ID, 'select * from public.messages');
    const webhooks = await asAuthenticated(OUTSIDER_ID, 'select * from public.webhook_events');

    expect(ws.rows).toHaveLength(0);
    expect(acc.rows).toHaveLength(0);
    expect(convs.rows).toHaveLength(0);
    expect(msgs.rows).toHaveLength(0);
    expect(webhooks.rows).toHaveLength(0);
  });

  it('completely blocks channel_credentials, oauth_states, and send_operations even for workspace admins', async () => {
    await expect(asAuthenticated(ADMIN_ID, 'select * from public.channel_credentials')).rejects.toThrow();
    await expect(asAuthenticated(ADMIN_ID, 'select * from public.oauth_states')).rejects.toThrow();
    await expect(asAuthenticated(ADMIN_ID, 'select * from public.send_operations')).rejects.toThrow();
    await expect(asAuthenticated(ADMIN_ID, "update public.conversations set status = 'resolved'")).rejects.toThrow();
  });

  it('enforces RBAC visibility across admin, marketing, support_agent, and analyst roles', async () => {
    const adminConvs = await asAuthenticated(ADMIN_ID, 'select id from public.conversations');
    const agentConvs = await asAuthenticated<{ id: string }>(
      AGENT_ID,
      'select id from public.conversations'
    );
    const analystConvs = await asAuthenticated(ANALYST_ID, 'select id from public.conversations');

    expect(adminConvs.rows).toHaveLength(2);
    expect(analystConvs.rows).toHaveLength(2);
    expect(agentConvs.rows).toEqual([{ id: assignedConvId }]);

    // Webhook events readable by admin and analyst only
    expect((await asAuthenticated(ADMIN_ID, 'select id from public.webhook_events')).rows).toHaveLength(1);
    expect((await asAuthenticated(ANALYST_ID, 'select id from public.webhook_events')).rows).toHaveLength(1);
    expect((await asAuthenticated(MARKETING_ID, 'select id from public.webhook_events')).rows).toHaveLength(0);
    expect((await asAuthenticated(AGENT_ID, 'select id from public.webhook_events')).rows).toHaveLength(0);

    // Audit logs readable by admin only
    expect((await asAuthenticated(ADMIN_ID, 'select id from public.audit_logs')).rows.length).toBeGreaterThan(0);
    expect((await asAuthenticated(ANALYST_ID, 'select id from public.audit_logs')).rows).toHaveLength(0);
    expect((await asAuthenticated(MARKETING_ID, 'select id from public.audit_logs')).rows).toHaveLength(0);
  });

  it('blocks analysts from mutating conversations and agents from reassigning threads', async () => {
    await expect(
      asAuthenticated(
        ANALYST_ID,
        `select public.workspace_action('update_conversation', $1::jsonb)`,
        [JSON.stringify({ workspaceId, conversationId: assignedConvId, priority: true })]
      )
    ).rejects.toThrow(/denied/i);

    await expect(
      asAuthenticated(
        AGENT_ID,
        `select public.workspace_action('update_conversation', $1::jsonb)`,
        [JSON.stringify({ workspaceId, conversationId: assignedConvId, assignedTo: ADMIN_ID })]
      )
    ).rejects.toThrow(/reassign/i);

    await expect(
      asAuthenticated(
        AGENT_ID,
        `select public.workspace_action('add_note', $1::jsonb)`,
        [JSON.stringify({ workspaceId, conversationId: unassignedConvId, body: 'Unauthorized note' })]
      )
    ).rejects.toThrow(/denied/i);
  });

  it('enforces single-use, short-lived OAuth state consumption', async () => {
    await db.query(
      `insert into public.oauth_states(state_token, workspace_id, user_id, platform, flow_type, redirect_uri, expires_at)
       values ('fresh-state-123', $1, $2, 'facebook', 'oauth_redirect', 'https://app.test/oauth/callback', now() + interval '10 minutes'),
              ('expired-state-456', $1, $2, 'facebook', 'oauth_redirect', 'https://app.test/oauth/callback', now() - interval '1 minute')`,
      [workspaceId, ADMIN_ID]
    );

    const firstUse = await db.query(`select * from public.consume_oauth_state('fresh-state-123')`);
    expect(firstUse.rows).toHaveLength(1);

    const replayUse = await db.query(`select * from public.consume_oauth_state('fresh-state-123')`);
    expect(replayUse.rows).toHaveLength(0);

    const expiredUse = await db.query(`select * from public.consume_oauth_state('expired-state-456')`);
    expect(expiredUse.rows).toHaveLength(0);
  });

  it('deduplicates repeated webhook messages via unique (account_id, external_message_id)', async () => {
    const first = await db.query<{ inserted: boolean }>(
      `select inserted from public.ingest_channel_message(
         $1, $2, 'whatsapp', 'whatsapp_dm', 'wa_dm:106540352242922:94771112222',
         '94771112222', 'Nimal Silva', '+94771112222', 'WhatsApp Business',
         'wamid.dedup-999', 'inbound', '94771112222', 'Nimal Silva',
         'Duplicate retry test', null, null, now(), '{}'::jsonb
       )`,
      [workspaceId, accountId]
    );
    expect(first.rows[0].inserted).toBe(true);

    const beforeRetry = await db.query<{ unread_count: number }>(
      `select unread_count from public.conversations where id = $1`,
      [assignedConvId]
    );

    const retry = await db.query<{ inserted: boolean }>(
      `select inserted from public.ingest_channel_message(
         $1, $2, 'whatsapp', 'whatsapp_dm', 'wa_dm:106540352242922:94771112222',
         '94771112222', 'Nimal Silva', '+94771112222', 'WhatsApp Business',
         'wamid.dedup-999', 'inbound', '94771112222', 'Nimal Silva',
         'Duplicate retry test', null, null, now(), '{}'::jsonb
       )`,
      [workspaceId, accountId]
    );
    expect(retry.rows[0].inserted).toBe(false);

    const afterRetry = await db.query<{ unread_count: number }>(
      `select unread_count from public.conversations where id = $1`,
      [assignedConvId]
    );
    expect(afterRetry.rows[0].unread_count).toBe(beforeRetry.rows[0].unread_count);
  });

  it('prevents concurrent or double sends while an operation is sending or uncertain', async () => {
    const op1 = '11111111-1111-4111-8111-111111111111';
    const op2 = '22222222-2222-4222-8222-222222222222';
    const op3 = '33333333-3333-4333-8333-333333333333';

    await db.query(
      `insert into public.send_operations(operation_id, workspace_id, conversation_id, account_id, initiated_by, status)
       values ($1, $2, $3, $4, $5, 'sending')`,
      [op1, workspaceId, assignedConvId, accountId, ADMIN_ID]
    );

    // Concurrent send blocked
    await expect(
      db.query(
        `insert into public.send_operations(operation_id, workspace_id, conversation_id, account_id, initiated_by, status)
         values ($1, $2, $3, $4, $5, 'sending')`,
        [op2, workspaceId, assignedConvId, accountId, ADMIN_ID]
      )
    ).rejects.toThrow();

    // Transition to uncertain still blocks auto-resend
    await db.query(`update public.send_operations set status = 'uncertain' where operation_id = $1`, [op1]);
    await expect(
      db.query(
        `insert into public.send_operations(operation_id, workspace_id, conversation_id, account_id, initiated_by, status)
         values ($1, $2, $3, $4, $5, 'sending')`,
        [op2, workspaceId, assignedConvId, accountId, ADMIN_ID]
      )
    ).rejects.toThrow();

    // Resolving uncertain to sent releases the lock for future replies
    await db.query(`update public.send_operations set status = 'sent' where operation_id = $1`, [op1]);
    await expect(
      db.query(
        `insert into public.send_operations(operation_id, workspace_id, conversation_id, account_id, initiated_by, status)
         values ($1, $2, $3, $4, $5, 'sending')`,
        [op3, workspaceId, assignedConvId, accountId, ADMIN_ID]
      )
    ).resolves.toBeTruthy();
  });
});
