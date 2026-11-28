export type Platform = 'facebook' | 'instagram' | 'whatsapp';

export type ChannelType =
  | 'messenger_dm'
  | 'page_comment'
  | 'instagram_dm'
  | 'instagram_comment'
  | 'whatsapp_dm';

export type WorkspaceRole = 'admin' | 'marketing' | 'support_agent' | 'analyst';

export type ConversationStatus = 'open' | 'pending' | 'resolved' | 'archived';

export type DeliveryStatus =
  | 'received'
  | 'sending'
  | 'sent'
  | 'delivered'
  | 'read'
  | 'failed'
  | 'uncertain';

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  support_email: string;
  website: string;
  description: string;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceMember {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  display_name: string;
  email: string;
  created_at: string;
}

export interface ConnectedAccount {
  id: string;
  workspace_id: string;
  platform: Platform;
  external_account_id: string;
  display_name: string;
  username: string | null;
  phone_number: string | null;
  waba_id: string | null;
  page_id: string | null;
  connection_mode: 'oauth' | 'embedded_signup' | 'sandbox_fallback';
  status: 'active' | 'expired' | 'disconnected' | 'error';
  granted_scopes: string[];
  token_expires_at: string | null;
  last_synced_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface Conversation {
  id: string;
  workspace_id: string;
  account_id: string;
  platform: Platform;
  channel_type: ChannelType;
  external_thread_id: string;
  customer_external_id: string;
  customer_name: string;
  customer_handle: string | null;
  subject: string | null;
  preview: string;
  status: ConversationStatus;
  priority: boolean;
  assigned_to: string | null;
  unread_count: number;
  answered: boolean;
  last_inbound_at: string | null;
  last_activity_at: string;
  uncertain_send: boolean;
  uncertain_operation_id: string | null;
  metadata: Record<string, unknown>;
}

export interface Message {
  id: string;
  workspace_id: string;
  account_id: string;
  conversation_id: string;
  external_message_id: string;
  direction: 'inbound' | 'outbound';
  sender_external_id: string;
  sender_name: string;
  body: string;
  media_url: string | null;
  media_type: string | null;
  delivery_status: DeliveryStatus;
  operation_id: string | null;
  sent_at: string;
}

export interface ConversationNote {
  id: string;
  workspace_id: string;
  conversation_id: string;
  author_id: string;
  author_name: string;
  body: string;
  created_at: string;
}

export interface SavedReply {
  id: string;
  workspace_id: string;
  title: string;
  category: string;
  body: string;
  created_at: string;
}

export interface WebhookEvent {
  id: string;
  workspace_id: string | null;
  account_id: string | null;
  platform: Platform | 'unknown';
  delivery_hash: string;
  signature_valid: boolean;
  object_type: string;
  event_summary: string;
  processed: boolean;
  processing_error: string | null;
  received_at: string;
}

export interface AuditLog {
  id: string;
  workspace_id: string;
  actor_id: string | null;
  action: string;
  target_type: string;
  target_id: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface DiscoveryCandidate {
  externalAccountId: string;
  displayName: string;
  subtitle: string;
  hasLinkedInstagram?: boolean;
  linkedPageId?: string;
  linkedPageName?: string;
  phoneNumber?: string;
  wabaId?: string;
  tasks?: string[];
}

export interface PendingDiscoverySession {
  discoveryId: string;
  platform: Platform;
  candidates: DiscoveryCandidate[];
  expiresAt: string;
}
