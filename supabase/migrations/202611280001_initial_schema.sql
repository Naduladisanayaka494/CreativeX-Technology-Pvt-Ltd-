-- OmniConnect Multi-Tenant Schema, Row-Level Security, and Idempotency Primitives

create extension if not exists pgcrypto;

-- 1. Workspaces & Membership
create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 2 and 80),
  slug text not null unique check (length(trim(slug)) between 2 and 90),
  owner_id uuid not null references auth.users(id),
  support_email text not null default '',
  website text not null default '',
  description text not null default '' check (length(description) <= 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (role in ('admin', 'marketing', 'support_agent', 'analyst')),
  display_name text not null,
  email text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index idx_workspace_members_user on public.workspace_members(user_id);

-- 2. Connected Social Channels (Public Metadata Only — Zero Secrets)
create table public.connected_accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp')),
  external_account_id text not null,
  display_name text not null,
  username text,
  phone_number text,
  waba_id text,
  page_id text,
  connection_mode text not null default 'oauth' check (connection_mode in ('oauth', 'embedded_signup', 'sandbox_fallback')),
  status text not null default 'active' check (status in ('active', 'expired', 'disconnected', 'error')),
  granted_scopes text[] not null default '{}',
  token_expires_at timestamptz,
  connected_by uuid references auth.users(id),
  last_synced_at timestamptz,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, platform, external_account_id)
);

create index idx_connected_accounts_lookup on public.connected_accounts(platform, external_account_id);
create index idx_connected_accounts_workspace on public.connected_accounts(workspace_id);

-- 3. Server-Only Encrypted Channel Credentials (Strictly Blocked from Client Sessions)
create table public.channel_credentials (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null unique references public.connected_accounts(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp')),
  external_account_id text not null,
  encrypted_access_token text not null,
  encryption_iv text not null,
  encryption_version integer not null default 1,
  token_type text not null default 'long_lived',
  token_expires_at timestamptz,
  rotated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index idx_channel_credentials_external on public.channel_credentials(platform, external_account_id);

-- 4. Single-Use Server-Side OAuth State & Pending Discovery Store (Server-Only)
create table public.oauth_states (
  state_token text primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp')),
  flow_type text not null default 'oauth_redirect' check (flow_type in ('oauth_redirect', 'embedded_signup')),
  redirect_uri text not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index idx_oauth_states_expiry on public.oauth_states(expires_at);

create table public.oauth_pending_discoveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp')),
  encrypted_payload text not null,
  encryption_iv text not null,
  candidates jsonb not null default '[]'::jsonb,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

-- 5. Conversations & Messages
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.connected_accounts(id) on delete cascade,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp')),
  channel_type text not null check (channel_type in ('messenger_dm', 'page_comment', 'instagram_dm', 'instagram_comment', 'whatsapp_dm')),
  external_thread_id text not null,
  customer_external_id text not null,
  customer_name text not null,
  customer_handle text,
  subject text,
  preview text not null default '',
  status text not null default 'open' check (status in ('open', 'pending', 'resolved', 'archived')),
  priority boolean not null default false,
  assigned_to uuid references auth.users(id),
  unread_count integer not null default 0 check (unread_count >= 0),
  answered boolean not null default false,
  last_inbound_at timestamptz,
  last_activity_at timestamptz not null default now(),
  uncertain_send boolean not null default false,
  uncertain_operation_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (account_id, external_thread_id)
);

create index idx_conversations_workspace_activity on public.conversations(workspace_id, last_activity_at desc);
create index idx_conversations_assignee on public.conversations(workspace_id, assigned_to);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  account_id uuid not null references public.connected_accounts(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  external_message_id text not null,
  direction text not null check (direction in ('inbound', 'outbound')),
  sender_external_id text not null default '',
  sender_name text not null default '',
  body text not null default '',
  media_url text,
  media_type text,
  delivery_status text not null default 'received' check (delivery_status in ('received', 'sending', 'sent', 'delivered', 'read', 'failed', 'uncertain')),
  operation_id uuid,
  sent_at timestamptz not null default now(),
  raw_metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  unique (account_id, external_message_id)
);

create index idx_messages_conversation_time on public.messages(conversation_id, sent_at asc);

-- 6. Webhook Audit Log & Outbound Send Lock Table
create table public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces(id) on delete cascade,
  account_id uuid references public.connected_accounts(id) on delete set null,
  platform text not null check (platform in ('facebook', 'instagram', 'whatsapp', 'unknown')),
  delivery_hash text not null,
  signature_valid boolean not null,
  object_type text not null default '',
  event_summary text not null default '',
  payload jsonb not null default '{}'::jsonb,
  processed boolean not null default false,
  processing_error text,
  received_at timestamptz not null default now()
);

create index idx_webhook_events_workspace on public.webhook_events(workspace_id, received_at desc);
create index idx_webhook_events_hash on public.webhook_events(delivery_hash);

create table public.send_operations (
  operation_id uuid primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  account_id uuid not null references public.connected_accounts(id) on delete cascade,
  initiated_by uuid references auth.users(id),
  status text not null default 'sending' check (status in ('sending', 'sent', 'failed', 'uncertain')),
  http_status integer,
  external_message_id text,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Guarantee at most one in-flight or unresolved uncertain outbound send per conversation
create unique index idx_one_active_send_per_conversation
  on public.send_operations(workspace_id, conversation_id)
  where status in ('sending', 'uncertain');

-- 7. Supporting Collaboration & Governance Tables
create table public.conversation_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  author_id uuid not null references auth.users(id),
  author_name text not null,
  body text not null check (length(trim(body)) between 1 and 4000),
  created_at timestamptz not null default now()
);

create table public.saved_replies (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 100),
  category text not null default 'General',
  body text not null check (length(trim(body)) between 1 and 4000),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  actor_id uuid references auth.users(id),
  action text not null,
  target_type text not null,
  target_id text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index idx_audit_logs_workspace on public.audit_logs(workspace_id, created_at desc);

-- ============================================================================
-- Enable Row-Level Security on EVERY table
-- ============================================================================
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.connected_accounts enable row level security;
alter table public.channel_credentials enable row level security;
alter table public.oauth_states enable row level security;
alter table public.oauth_pending_discoveries enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.webhook_events enable row level security;
alter table public.send_operations enable row level security;
alter table public.conversation_notes enable row level security;
alter table public.saved_replies enable row level security;
alter table public.audit_logs enable row level security;

-- Lock down privileges: revoke everything from anon & authenticated first
revoke all on
  public.workspaces,
  public.workspace_members,
  public.connected_accounts,
  public.channel_credentials,
  public.oauth_states,
  public.oauth_pending_discoveries,
  public.conversations,
  public.messages,
  public.webhook_events,
  public.send_operations,
  public.conversation_notes,
  public.saved_replies,
  public.audit_logs
from public, anon, authenticated;

-- Client sessions only receive SELECT on non-secret tables (mutations go through audited RPCs/Edge Functions)
grant select on
  public.workspaces,
  public.workspace_members,
  public.connected_accounts,
  public.conversations,
  public.messages,
  public.webhook_events,
  public.conversation_notes,
  public.saved_replies,
  public.audit_logs
to authenticated;

-- Service role (Edge Functions) has full access to manage tokens, webhooks, and sends
grant all on
  public.workspaces,
  public.workspace_members,
  public.connected_accounts,
  public.channel_credentials,
  public.oauth_states,
  public.oauth_pending_discoveries,
  public.conversations,
  public.messages,
  public.webhook_events,
  public.send_operations,
  public.conversation_notes,
  public.saved_replies,
  public.audit_logs
to service_role;

-- ============================================================================
-- Helper Security Functions
-- ============================================================================
create or replace function public.current_member_role(wid uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select wm.role
  from public.workspace_members wm
  where wm.workspace_id = wid
    and wm.user_id = auth.uid()
$$;

create or replace function public.can_read_conversation(wid uuid, cid uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.conversations c
    where c.workspace_id = wid
      and c.id = cid
      and (
        public.current_member_role(wid) in ('admin', 'marketing', 'analyst')
        or (
          public.current_member_role(wid) = 'support_agent'
          and c.assigned_to = auth.uid()
        )
      )
  )
$$;

-- ============================================================================
-- Row-Level Security Policies (Zero policies on channel_credentials / oauth_states / send_operations)
-- ============================================================================
create policy workspaces_select on public.workspaces
  for select to authenticated
  using (public.current_member_role(id) is not null);

create policy workspace_members_select on public.workspace_members
  for select to authenticated
  using (public.current_member_role(workspace_id) is not null);

create policy connected_accounts_select on public.connected_accounts
  for select to authenticated
  using (public.current_member_role(workspace_id) is not null);

create policy conversations_select on public.conversations
  for select to authenticated
  using (
    public.current_member_role(workspace_id) in ('admin', 'marketing', 'analyst')
    or (
      public.current_member_role(workspace_id) = 'support_agent'
      and assigned_to = auth.uid()
    )
  );

create policy messages_select on public.messages
  for select to authenticated
  using (public.can_read_conversation(workspace_id, conversation_id));

create policy conversation_notes_select on public.conversation_notes
  for select to authenticated
  using (public.can_read_conversation(workspace_id, conversation_id));

create policy saved_replies_select on public.saved_replies
  for select to authenticated
  using (public.current_member_role(workspace_id) is not null);

create policy webhook_events_select on public.webhook_events
  for select to authenticated
  using (
    workspace_id is not null
    and public.current_member_role(workspace_id) in ('admin', 'analyst')
  );

create policy audit_logs_select on public.audit_logs
  for select to authenticated
  using (public.current_member_role(workspace_id) = 'admin');

-- ============================================================================
-- Audited Client Action RPC (Enforces RBAC + Audit Trail)
-- ============================================================================
create or replace function public.workspace_action(action text, payload jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  wid uuid;
  member_role text;
  cid uuid;
  target_uid uuid;
  slug_val text;
  reply_id uuid;
  author_label text;
begin
  if uid is null then
    raise exception 'Authentication required';
  end if;

  if action = 'create_workspace' then
    if coalesce(length(trim(payload->>'name')), 0) not between 2 and 80 then
      raise exception 'Workspace name must be between 2 and 80 characters';
    end if;

    slug_val := lower(regexp_replace(trim(payload->>'name'), '[^a-zA-Z0-9]+', '-', 'g'));
    slug_val := trim(both '-' from slug_val) || '-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 6);

    insert into public.workspaces(name, slug, owner_id, support_email, website, description)
    values (
      trim(payload->>'name'),
      slug_val,
      uid,
      coalesce(trim(payload->>'supportEmail'), ''),
      coalesce(trim(payload->>'website'), ''),
      coalesce(trim(payload->>'description'), '')
    )
    returning id into wid;

    insert into public.workspace_members(workspace_id, user_id, role, display_name, email)
    select
      wid,
      u.id,
      'admin',
      coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), nullif(u.raw_user_meta_data->>'name', ''), u.email, 'Workspace Owner'),
      coalesce(u.email, '')
    from auth.users u
    where u.id = uid;

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id, metadata)
    values (wid, uid, action, 'workspace', wid::text, jsonb_build_object('name', trim(payload->>'name')));

    return jsonb_build_object('id', wid, 'slug', slug_val);
  end if;

  wid := (payload->>'workspaceId')::uuid;
  member_role := public.current_member_role(wid);

  if member_role is null then
    raise exception 'Workspace access denied';
  end if;

  if action = 'update_workspace' then
    if member_role <> 'admin' then
      raise exception 'Admin role required';
    end if;

    if coalesce(length(trim(payload->>'name')), 0) not between 2 and 80 then
      raise exception 'Workspace name must be between 2 and 80 characters';
    end if;

    update public.workspaces
    set
      name = trim(payload->>'name'),
      support_email = coalesce(trim(payload->>'supportEmail'), support_email),
      website = coalesce(trim(payload->>'website'), website),
      description = coalesce(trim(payload->>'description'), description),
      updated_at = now()
    where id = wid;

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id)
    values (wid, uid, action, 'workspace', wid::text);

    return jsonb_build_object('ok', true);

  elsif action = 'manage_member' then
    if member_role <> 'admin' then
      raise exception 'Admin role required';
    end if;

    select u.id into target_uid
    from auth.users u
    where lower(u.email) = lower(trim(payload->>'email'));

    if target_uid is null then
      raise exception 'User must sign up before being added to a workspace';
    end if;

    if target_uid = (select w.owner_id from public.workspaces w where w.id = wid) then
      raise exception 'Workspace owner role cannot be modified or removed';
    end if;

    if coalesce((payload->>'remove')::boolean, false) then
      delete from public.workspace_members
      where workspace_id = wid and user_id = target_uid;
    else
      if payload->>'role' not in ('admin', 'marketing', 'support_agent', 'analyst') then
        raise exception 'Invalid member role';
      end if;

      insert into public.workspace_members(workspace_id, user_id, role, display_name, email)
      select
        wid,
        u.id,
        payload->>'role',
        coalesce(nullif(u.raw_user_meta_data->>'full_name', ''), u.email),
        coalesce(u.email, '')
      from auth.users u
      where u.id = target_uid
      on conflict (workspace_id, user_id)
      do update set role = excluded.role;
    end if;

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id, metadata)
    values (wid, uid, action, 'member', target_uid::text, jsonb_build_object('role', payload->>'role', 'remove', coalesce((payload->>'remove')::boolean, false)));

    return jsonb_build_object('ok', true);

  elsif action = 'update_conversation' then
    cid := (payload->>'conversationId')::uuid;

    if member_role = 'analyst' or not public.can_read_conversation(wid, cid) then
      raise exception 'Conversation write access denied';
    end if;

    if payload ? 'assignedTo' then
      if member_role not in ('admin', 'marketing') then
        raise exception 'Only admin or marketing roles can reassign conversations';
      end if;

      if payload->>'assignedTo' is not null and payload->>'assignedTo' <> '' then
        if not exists (
          select 1 from public.workspace_members wm
          where wm.workspace_id = wid and wm.user_id = (payload->>'assignedTo')::uuid
        ) then
          raise exception 'Assignee must be a member of this workspace';
        end if;
      end if;
    end if;

    if payload ? 'status' and payload->>'status' not in ('open', 'pending', 'resolved', 'archived') then
      raise exception 'Invalid conversation status';
    end if;

    update public.conversations
    set
      status = coalesce(nullif(payload->>'status', ''), status),
      priority = case when payload ? 'priority' then (payload->>'priority')::boolean else priority end,
      unread_count = case when payload ? 'markRead' and (payload->>'markRead')::boolean then 0 else unread_count end,
      assigned_to = case
        when payload ? 'assignedTo' then nullif(payload->>'assignedTo', '')::uuid
        else assigned_to
      end,
      updated_at = now()
    where workspace_id = wid and id = cid;

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id, metadata)
    values (wid, uid, action, 'conversation', cid::text, payload - 'workspaceId' - 'conversationId');

    return jsonb_build_object('ok', true);

  elsif action = 'add_note' then
    cid := (payload->>'conversationId')::uuid;

    if member_role = 'analyst' or not public.can_read_conversation(wid, cid) then
      raise exception 'Conversation note access denied';
    end if;

    if coalesce(length(trim(payload->>'body')), 0) not between 1 and 4000 then
      raise exception 'Note body must be between 1 and 4000 characters';
    end if;

    select wm.display_name into author_label
    from public.workspace_members wm
    where wm.workspace_id = wid and wm.user_id = uid;

    insert into public.conversation_notes(workspace_id, conversation_id, author_id, author_name, body)
    values (wid, cid, uid, coalesce(author_label, 'Team Member'), trim(payload->>'body'));

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id)
    values (wid, uid, action, 'conversation', cid::text);

    return jsonb_build_object('ok', true);

  elsif action = 'save_reply_template' then
    if member_role not in ('admin', 'marketing') then
      raise exception 'Admin or marketing role required';
    end if;

    if coalesce((payload->>'remove')::boolean, false) then
      delete from public.saved_replies
      where workspace_id = wid and id = (payload->>'templateId')::uuid;
    else
      if coalesce(length(trim(payload->>'title')), 0) not between 1 and 100
        or coalesce(length(trim(payload->>'body')), 0) not between 1 and 4000 then
        raise exception 'Invalid saved reply template';
      end if;

      reply_id := coalesce(nullif(payload->>'templateId', '')::uuid, gen_random_uuid());

      insert into public.saved_replies(id, workspace_id, title, category, body, created_by)
      values (
        reply_id,
        wid,
        trim(payload->>'title'),
        coalesce(nullif(trim(payload->>'category'), ''), 'General'),
        trim(payload->>'body'),
        uid
      )
      on conflict (id) do update
      set
        title = excluded.title,
        category = excluded.category,
        body = excluded.body,
        updated_at = now()
      where public.saved_replies.workspace_id = wid;
    end if;

    insert into public.audit_logs(workspace_id, actor_id, action, target_type, target_id)
    values (wid, uid, action, 'saved_reply', coalesce(reply_id::text, payload->>'templateId', wid::text));

    return jsonb_build_object('ok', true);

  else
    raise exception 'Unsupported workspace action: %', action;
  end if;
end;
$$;

revoke all on function public.workspace_action(text, jsonb) from public, anon;
grant execute on function public.workspace_action(text, jsonb) to authenticated;

-- ============================================================================
-- Server-Only Atomic Primitives (Called Exclusively by Edge Functions)
-- ============================================================================

-- Single-use atomic OAuth state verification and invalidation
create or replace function public.consume_oauth_state(p_state_token text)
returns table (
  workspace_id uuid,
  user_id uuid,
  platform text,
  flow_type text,
  redirect_uri text
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  update public.oauth_states os
  set consumed_at = now()
  where os.state_token = p_state_token
    and os.consumed_at is null
    and os.expires_at > now()
  returning os.workspace_id, os.user_id, os.platform, os.flow_type, os.redirect_uri;
end;
$$;

revoke all on function public.consume_oauth_state(text) from public, anon, authenticated;
grant execute on function public.consume_oauth_state(text) to service_role;

-- Atomic, duplicate-safe message & conversation ingestion
create or replace function public.ingest_channel_message(
  p_workspace_id uuid,
  p_account_id uuid,
  p_platform text,
  p_channel_type text,
  p_external_thread_id text,
  p_customer_external_id text,
  p_customer_name text,
  p_customer_handle text,
  p_subject text,
  p_external_message_id text,
  p_direction text,
  p_sender_external_id text,
  p_sender_name text,
  p_body text,
  p_media_url text,
  p_media_type text,
  p_sent_at timestamptz,
  p_raw_metadata jsonb default '{}'::jsonb
)
returns table (
  conversation_id uuid,
  message_id uuid,
  inserted boolean
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_conv_id uuid;
  v_msg_id uuid;
  v_is_inbound boolean := p_direction = 'inbound';
begin
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text || ':' || p_external_thread_id, 0));

  -- Check if message already exists via unique (account_id, external_message_id)
  select m.id, m.conversation_id into v_msg_id, v_conv_id
  from public.messages m
  where m.account_id = p_account_id
    and m.external_message_id = p_external_message_id;

  if v_msg_id is not null then
    return query select v_conv_id, v_msg_id, false;
    return;
  end if;

  insert into public.conversations(
    workspace_id,
    account_id,
    platform,
    channel_type,
    external_thread_id,
    customer_external_id,
    customer_name,
    customer_handle,
    subject,
    preview,
    unread_count,
    answered,
    last_inbound_at,
    last_activity_at
  )
  values (
    p_workspace_id,
    p_account_id,
    p_platform,
    p_channel_type,
    p_external_thread_id,
    p_customer_external_id,
    p_customer_name,
    p_customer_handle,
    p_subject,
    left(coalesce(p_body, ''), 240),
    case when v_is_inbound then 1 else 0 end,
    not v_is_inbound,
    case when v_is_inbound then p_sent_at else null end,
    p_sent_at
  )
  on conflict (account_id, external_thread_id)
  do update set
    customer_name = coalesce(nullif(excluded.customer_name, ''), public.conversations.customer_name),
    customer_handle = coalesce(excluded.customer_handle, public.conversations.customer_handle),
    preview = case
      when excluded.last_activity_at >= public.conversations.last_activity_at then excluded.preview
      else public.conversations.preview
    end,
    last_activity_at = greatest(public.conversations.last_activity_at, excluded.last_activity_at),
    last_inbound_at = case
      when v_is_inbound then greatest(coalesce(public.conversations.last_inbound_at, '-infinity'::timestamptz), p_sent_at)
      else public.conversations.last_inbound_at
    end,
    unread_count = case
      when v_is_inbound then public.conversations.unread_count + 1
      else public.conversations.unread_count
    end,
    answered = case
      when v_is_inbound and p_sent_at >= public.conversations.last_activity_at then false
      when not v_is_inbound and p_sent_at >= coalesce(public.conversations.last_inbound_at, '-infinity'::timestamptz) then true
      else public.conversations.answered
    end,
    updated_at = now()
  returning id into v_conv_id;

  insert into public.messages(
    workspace_id,
    account_id,
    conversation_id,
    external_message_id,
    direction,
    sender_external_id,
    sender_name,
    body,
    media_url,
    media_type,
    delivery_status,
    sent_at,
    raw_metadata
  )
  values (
    p_workspace_id,
    p_account_id,
    v_conv_id,
    p_external_message_id,
    p_direction,
    p_sender_external_id,
    p_sender_name,
    p_body,
    p_media_url,
    p_media_type,
    case when v_is_inbound then 'received' else 'sent' end,
    p_sent_at,
    coalesce(p_raw_metadata, '{}'::jsonb)
  )
  on conflict (account_id, external_message_id) do nothing
  returning id into v_msg_id;

  if v_msg_id is null then
    select m.id into v_msg_id
    from public.messages m
    where m.account_id = p_account_id
      and m.external_message_id = p_external_message_id;
    return query select v_conv_id, v_msg_id, false;
    return;
  end if;

  return query select v_conv_id, v_msg_id, true;
end;
$$;

revoke all on function public.ingest_channel_message(
  uuid, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, timestamptz, jsonb
) from public, anon, authenticated;
grant execute on function public.ingest_channel_message(
  uuid, uuid, text, text, text, text, text, text, text, text, text, text, text, text, text, text, timestamptz, jsonb
) to service_role;
