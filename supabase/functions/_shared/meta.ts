import type { ChannelType, Platform } from './policy.ts';

export const FACEBOOK_PAGE_SCOPES = [
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
  'pages_manage_messages',
  'pages_read_user_content',
] as const;

export const INSTAGRAM_PROFESSIONAL_SCOPES = [
  'instagram_basic',
  'instagram_manage_comments',
  'instagram_manage_messages',
  'pages_show_list',
  'pages_read_engagement',
] as const;

export const WHATSAPP_SCOPES = [
  'whatsapp_business_management',
  'whatsapp_business_messaging',
] as const;

export interface MetaGraphError {
  message: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

export class MetaApiError extends Error {
  status: number;
  code?: number;
  subcode?: number;

  constructor(message: string, status: number, code?: number, subcode?: number) {
    super(message);
    this.name = 'MetaApiError';
    this.status = status;
    this.code = code;
    this.subcode = subcode;
  }
}

export function getGraphBaseUrl(version = 'v21.0'): string {
  return `https://graph.facebook.com/${version}`;
}

async function fetchGraphJson<T>(
  url: string,
  init: RequestInit = {},
  timeoutMs = 12000
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      parsed = {};
    }

    if (!response.ok) {
      const errObj = parsed.error as MetaGraphError | undefined;
      throw new MetaApiError(
        errObj?.message || `Meta Graph API returned HTTP ${response.status}`,
        response.status,
        errObj?.code,
        errObj?.error_subcode
      );
    }

    return parsed as T;
  } finally {
    clearTimeout(timer);
  }
}

export async function exchangeCodeForLongLivedToken(params: {
  code: string;
  redirectUri?: string;
  appId: string;
  appSecret: string;
  graphVersion: string;
}): Promise<{ accessToken: string; expiresIn: number | null; tokenType: string }> {
  const base = getGraphBaseUrl(params.graphVersion);

  const shortUrl = new URL(`${base}/oauth/access_token`);
  shortUrl.searchParams.set('client_id', params.appId);
  shortUrl.searchParams.set('client_secret', params.appSecret);
  shortUrl.searchParams.set('code', params.code);
  if (params.redirectUri) {
    shortUrl.searchParams.set('redirect_uri', params.redirectUri);
  }

  const shortRes = await fetchGraphJson<{
    access_token: string;
    token_type?: string;
    expires_in?: number;
  }>(shortUrl.toString());

  // Attempt exchange to long-lived user token (60 days); Embedded Signup business tokens may already be long-lived
  try {
    const longUrl = new URL(`${base}/oauth/access_token`);
    longUrl.searchParams.set('grant_type', 'fb_exchange_token');
    longUrl.searchParams.set('client_id', params.appId);
    longUrl.searchParams.set('client_secret', params.appSecret);
    longUrl.searchParams.set('fb_exchange_token', shortRes.access_token);

    const longRes = await fetchGraphJson<{
      access_token: string;
      token_type?: string;
      expires_in?: number;
    }>(longUrl.toString());

    return {
      accessToken: longRes.access_token,
      expiresIn: longRes.expires_in ?? 60 * 24 * 3600,
      tokenType: longRes.token_type ?? 'long_lived',
    };
  } catch {
    return {
      accessToken: shortRes.access_token,
      expiresIn: shortRes.expires_in ?? null,
      tokenType: shortRes.token_type ?? 'bearer',
    };
  }
}

export interface DiscoveredPage {
  id: string;
  name: string;
  category?: string;
  access_token: string;
  tasks?: string[];
  instagram_business_account?: {
    id: string;
    username?: string;
    name?: string;
    profile_picture_url?: string;
  };
}

export async function fetchManagedPages(
  userAccessToken: string,
  graphVersion: string
): Promise<DiscoveredPage[]> {
  const base = getGraphBaseUrl(graphVersion);
  const url = new URL(`${base}/me/accounts`);
  url.searchParams.set(
    'fields',
    'id,name,category,access_token,tasks,instagram_business_account{id,username,name,profile_picture_url}'
  );
  url.searchParams.set('limit', '50');

  const res = await fetchGraphJson<{ data?: DiscoveredPage[] }>(url.toString(), {
    headers: { Authorization: `Bearer ${userAccessToken}` },
  });

  return res.data ?? [];
}

export async function subscribePageToWebhooks(
  pageId: string,
  pageAccessToken: string,
  graphVersion: string
): Promise<boolean> {
  const base = getGraphBaseUrl(graphVersion);
  const url = new URL(`${base}/${encodeURIComponent(pageId)}/subscribed_apps`);
  url.searchParams.set('subscribed_fields', 'messages,messaging_postbacks,feed');

  try {
    const res = await fetchGraphJson<{ success?: boolean }>(url.toString(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${pageAccessToken}` },
    });
    return Boolean(res.success);
  } catch {
    return false;
  }
}

export interface VerifiedWhatsAppAsset {
  phoneNumberId: string;
  wabaId: string;
  displayPhoneNumber: string;
  verifiedName: string;
  qualityRating?: string;
  wabaName?: string;
}

export async function verifyWhatsAppBusinessAsset(params: {
  phoneNumberId: string;
  wabaId: string;
  accessToken: string;
  graphVersion: string;
}): Promise<VerifiedWhatsAppAsset> {
  const base = getGraphBaseUrl(params.graphVersion);
  const phoneUrl = new URL(`${base}/${encodeURIComponent(params.phoneNumberId)}`);
  phoneUrl.searchParams.set('fields', 'id,display_phone_number,verified_name,quality_rating');

  const phoneInfo = await fetchGraphJson<{
    id: string;
    display_phone_number?: string;
    verified_name?: string;
    quality_rating?: string;
  }>(phoneUrl.toString(), {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });

  let wabaName: string | undefined;
  if (params.wabaId) {
    const wabaUrl = new URL(`${base}/${encodeURIComponent(params.wabaId)}`);
    wabaUrl.searchParams.set('fields', 'id,name');
    const wabaInfo = await fetchGraphJson<{ id: string; name?: string }>(wabaUrl.toString(), {
      headers: { Authorization: `Bearer ${params.accessToken}` },
    });
    wabaName = wabaInfo.name;
  }

  return {
    phoneNumberId: phoneInfo.id,
    wabaId: params.wabaId,
    displayPhoneNumber: phoneInfo.display_phone_number || params.phoneNumberId,
    verifiedName: phoneInfo.verified_name || wabaName || 'WhatsApp Business Number',
    qualityRating: phoneInfo.quality_rating,
    wabaName,
  };
}

export interface SyncedChannelMessage {
  platform: Platform;
  channelType: ChannelType;
  externalThreadId: string;
  customerExternalId: string;
  customerName: string;
  customerHandle: string | null;
  subject: string | null;
  externalMessageId: string;
  direction: 'inbound' | 'outbound';
  senderExternalId: string;
  senderName: string;
  body: string;
  sentAt: string;
  rawMetadata: Record<string, unknown>;
}

export async function syncFacebookPageMessages(
  pageId: string,
  pageAccessToken: string,
  graphVersion: string
): Promise<SyncedChannelMessage[]> {
  const base = getGraphBaseUrl(graphVersion);
  const items: SyncedChannelMessage[] = [];

  // 1. Page post comments
  try {
    const postsUrl = new URL(`${base}/${encodeURIComponent(pageId)}/posts`);
    postsUrl.searchParams.set(
      'fields',
      'id,message,created_time,comments.limit(15){id,message,created_time,from{id,name}}'
    );
    postsUrl.searchParams.set('limit', '10');
    const postsRes = await fetchGraphJson<{
      data?: Array<{
        id: string;
        message?: string;
        comments?: {
          data?: Array<{
            id: string;
            message?: string;
            created_time?: string;
            from?: { id: string; name?: string };
          }>;
        };
      }>;
    }>(postsUrl.toString(), {
      headers: { Authorization: `Bearer ${pageAccessToken}` },
    });

    for (const post of postsRes.data ?? []) {
      for (const comment of post.comments?.data ?? []) {
        const senderId = comment.from?.id || comment.id;
        const senderName = comment.from?.name || 'Facebook User';
        const isEcho = senderId === pageId;
        items.push({
          platform: 'facebook',
          channelType: 'page_comment',
          externalThreadId: `fb_comment:${post.id}:${comment.id}`,
          customerExternalId: senderId,
          customerName: senderName,
          customerHandle: null,
          subject: post.message ? `Post: ${post.message.slice(0, 60)}` : `Post ${post.id}`,
          externalMessageId: comment.id,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName,
          body: comment.message || '',
          sentAt: comment.created_time || new Date().toISOString(),
          rawMetadata: { post_id: post.id, comment_id: comment.id },
        });
      }
    }
  } catch {
    // Continue to Messenger sync even if feed scopes are partially granted in Dev Mode
  }

  // 2. Messenger conversations
  try {
    const convUrl = new URL(`${base}/${encodeURIComponent(pageId)}/conversations`);
    convUrl.searchParams.set('platform', 'messenger');
    convUrl.searchParams.set(
      'fields',
      'id,participants,messages.limit(15){id,message,created_time,from}'
    );
    convUrl.searchParams.set('limit', '10');
    const convRes = await fetchGraphJson<{
      data?: Array<{
        id: string;
        participants?: { data?: Array<{ id: string; name?: string }> };
        messages?: {
          data?: Array<{
            id: string;
            message?: string;
            created_time?: string;
            from?: { id: string; name?: string };
          }>;
        };
      }>;
    }>(convUrl.toString(), {
      headers: { Authorization: `Bearer ${pageAccessToken}` },
    });

    for (const conv of convRes.data ?? []) {
      const customer = (conv.participants?.data ?? []).find((p) => p.id !== pageId);
      const customerId = customer?.id || conv.id;
      const customerName = customer?.name || `Messenger User ${customerId.slice(-6)}`;

      for (const msg of conv.messages?.data ?? []) {
        const senderId = msg.from?.id || customerId;
        const isEcho = senderId === pageId;
        items.push({
          platform: 'facebook',
          channelType: 'messenger_dm',
          externalThreadId: `fb_dm:${pageId}:${customerId}`,
          customerExternalId: customerId,
          customerName,
          customerHandle: null,
          subject: 'Facebook Messenger',
          externalMessageId: msg.id,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName: msg.from?.name || customerName,
          body: msg.message || '',
          sentAt: msg.created_time || new Date().toISOString(),
          rawMetadata: { conversation_id: conv.id },
        });
      }
    }
  } catch {
    // Messenger conversations require pages_manage_messages
  }

  return items;
}

export async function syncInstagramMessages(
  igAccountId: string,
  pageId: string | null,
  accessToken: string,
  graphVersion: string
): Promise<SyncedChannelMessage[]> {
  const base = getGraphBaseUrl(graphVersion);
  const items: SyncedChannelMessage[] = [];

  // 1. IG Media comments
  try {
    const mediaUrl = new URL(`${base}/${encodeURIComponent(igAccountId)}/media`);
    mediaUrl.searchParams.set(
      'fields',
      'id,caption,timestamp,comments.limit(15){id,text,timestamp,username,from{id,username}}'
    );
    mediaUrl.searchParams.set('limit', '10');
    const mediaRes = await fetchGraphJson<{
      data?: Array<{
        id: string;
        caption?: string;
        comments?: {
          data?: Array<{
            id: string;
            text?: string;
            timestamp?: string;
            username?: string;
            from?: { id: string; username?: string };
          }>;
        };
      }>;
    }>(mediaUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    for (const media of mediaRes.data ?? []) {
      for (const comment of media.comments?.data ?? []) {
        const username = comment.from?.username || comment.username || 'instagram_user';
        const senderId = comment.from?.id || username;
        const isEcho = senderId === igAccountId;
        items.push({
          platform: 'instagram',
          channelType: 'instagram_comment',
          externalThreadId: `ig_comment:${media.id}:${comment.id}`,
          customerExternalId: senderId,
          customerName: `@${username}`,
          customerHandle: `@${username}`,
          subject: media.caption ? `IG Post: ${media.caption.slice(0, 50)}` : `IG Media ${media.id}`,
          externalMessageId: comment.id,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName: `@${username}`,
          body: comment.text || '',
          sentAt: comment.timestamp || new Date().toISOString(),
          rawMetadata: { media_id: media.id, comment_id: comment.id },
        });
      }
    }
  } catch {
    // Continue to IG Direct sync
  }

  // 2. IG Direct conversations (requires linked Page ID)
  if (pageId) {
    try {
      const convUrl = new URL(`${base}/${encodeURIComponent(pageId)}/conversations`);
      convUrl.searchParams.set('platform', 'instagram');
      convUrl.searchParams.set(
        'fields',
        'id,participants,messages.limit(15){id,message,created_time,from}'
      );
      convUrl.searchParams.set('limit', '10');

      const convRes = await fetchGraphJson<{
        data?: Array<{
          id: string;
          participants?: { data?: Array<{ id: string; username?: string; name?: string }> };
          messages?: {
            data?: Array<{
              id: string;
              message?: string;
              created_time?: string;
              from?: { id: string; username?: string; name?: string };
            }>;
          };
        }>;
      }>(convUrl.toString(), {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      for (const conv of convRes.data ?? []) {
        const customer = (conv.participants?.data ?? []).find(
          (p) => p.id !== igAccountId && p.id !== pageId
        );
        const customerId = customer?.id || conv.id;
        const handle = customer?.username ? `@${customer.username}` : null;
        const customerName = customer?.name || handle || `IG User ${customerId.slice(-6)}`;

        for (const msg of conv.messages?.data ?? []) {
          const senderId = msg.from?.id || customerId;
          const isEcho = senderId === igAccountId || senderId === pageId;
          items.push({
            platform: 'instagram',
            channelType: 'instagram_dm',
            externalThreadId: `ig_dm:${igAccountId}:${customerId}`,
            customerExternalId: customerId,
            customerName,
            customerHandle: handle,
            subject: 'Instagram Direct',
            externalMessageId: msg.id,
            direction: isEcho ? 'outbound' : 'inbound',
            senderExternalId: senderId,
            senderName: msg.from?.username ? `@${msg.from.username}` : customerName,
            body: msg.message || '',
            sentAt: msg.created_time || new Date().toISOString(),
            rawMetadata: { conversation_id: conv.id },
          });
        }
      }
    } catch {
      // Instagram DM sync requires instagram_manage_messages
    }
  }

  return items;
}

export async function dispatchMetaOutboundReply(params: {
  channelType: ChannelType;
  externalAccountId: string;
  pageId: string | null;
  customerExternalId: string;
  targetCommentId?: string | null;
  body: string;
  accessToken: string;
  graphVersion: string;
}): Promise<{ externalMessageId: string }> {
  const base = getGraphBaseUrl(params.graphVersion);

  if (params.channelType === 'whatsapp_dm') {
    const url = `${base}/${encodeURIComponent(params.externalAccountId)}/messages`;
    const res = await fetchGraphJson<{ messages?: Array<{ id: string }> }>(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: params.customerExternalId,
        type: 'text',
        text: { preview_url: false, body: params.body },
      }),
    });
    const externalMessageId = res.messages?.[0]?.id;
    if (!externalMessageId) {
      throw new MetaApiError('WhatsApp Cloud API did not return a message ID', 502);
    }
    return { externalMessageId };
  }

  if (params.channelType === 'messenger_dm') {
    const url = `${base}/${encodeURIComponent(params.externalAccountId)}/messages`;
    const res = await fetchGraphJson<{ message_id?: string }>(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_type: 'RESPONSE',
        recipient: { id: params.customerExternalId },
        message: { text: params.body },
      }),
    });
    return { externalMessageId: res.message_id || `fb_out_${crypto.randomUUID()}` };
  }

  if (params.channelType === 'instagram_dm') {
    const targetAccount = params.pageId || params.externalAccountId;
    const url = `${base}/${encodeURIComponent(targetAccount)}/messages`;
    const res = await fetchGraphJson<{ message_id?: string }>(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        recipient: { id: params.customerExternalId },
        message: { text: params.body },
      }),
    });
    return { externalMessageId: res.message_id || `ig_out_${crypto.randomUUID()}` };
  }

  if (params.channelType === 'page_comment') {
    if (!params.targetCommentId) {
      throw new MetaApiError('Missing target comment ID for Facebook comment reply', 400);
    }
    const url = `${base}/${encodeURIComponent(params.targetCommentId)}/comments`;
    const res = await fetchGraphJson<{ id?: string }>(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: params.body }),
    });
    return { externalMessageId: res.id || `fbc_out_${crypto.randomUUID()}` };
  }

  if (params.channelType === 'instagram_comment') {
    if (!params.targetCommentId) {
      throw new MetaApiError('Missing target comment ID for Instagram comment reply', 400);
    }
    const url = `${base}/${encodeURIComponent(params.targetCommentId)}/replies`;
    const res = await fetchGraphJson<{ id?: string }>(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ message: params.body }),
    });
    return { externalMessageId: res.id || `igc_out_${crypto.randomUUID()}` };
  }

  throw new MetaApiError(`Unsupported channel type: ${params.channelType}`, 400);
}
