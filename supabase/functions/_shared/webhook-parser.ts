import type { ChannelType, Platform } from './policy.ts';

export interface NormalizedWebhookMessage {
  platform: Platform;
  channelType: ChannelType;
  accountExternalId: string;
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
  mediaUrl: string | null;
  mediaType: string | null;
  sentAt: string;
  rawMetadata: Record<string, unknown>;
}

export interface NormalizedStatusUpdate {
  platform: Platform;
  accountExternalId: string;
  externalMessageId: string;
  deliveryStatus: 'sent' | 'delivered' | 'read' | 'failed';
  timestamp: string;
}

export interface ParsedWebhookBatch {
  platform: Platform | 'unknown';
  objectType: string;
  messages: NormalizedWebhookMessage[];
  statusUpdates: NormalizedStatusUpdate[];
  summary: string;
}

function toIsoTimestamp(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    return new Date(ms).toISOString();
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) {
      const ms = numeric < 1e12 ? numeric * 1000 : numeric;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value !== undefined && value !== null ? String(value) : '';
}

export function parseMetaWebhookPayload(payload: unknown): ParsedWebhookBatch {
  const root = asRecord(payload);
  if (!root) {
    return {
      platform: 'unknown',
      objectType: '',
      messages: [],
      statusUpdates: [],
      summary: 'Empty or invalid payload',
    };
  }

  const objectType = asString(root.object);
  const entries = asArray(root.entry);
  const messages: NormalizedWebhookMessage[] = [];
  const statusUpdates: NormalizedStatusUpdate[] = [];

  if (objectType === 'page') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      if (!entry) continue;
      const pageId = asString(entry.id);

      // Facebook Messenger direct messages
      for (const rawEvent of asArray(entry.messaging)) {
        const event = asRecord(rawEvent);
        if (!event) continue;
        const msg = asRecord(event.message);
        if (!msg) continue;

        const sender = asRecord(event.sender);
        const recipient = asRecord(event.recipient);
        const senderId = asString(sender?.id);
        const recipientId = asString(recipient?.id);
        const isEcho = Boolean(msg.is_echo) || senderId === pageId;
        const customerId = isEcho ? recipientId : senderId;
        const externalMessageId = asString(msg.mid);

        if (!pageId || !customerId || !externalMessageId) continue;

        const attachments = asArray(msg.attachments);
        const firstAttachment = asRecord(attachments[0]);
        const attachmentPayload = asRecord(firstAttachment?.payload);
        const mediaUrl = asString(attachmentPayload?.url) || null;
        const mediaType = asString(firstAttachment?.type) || null;
        const body = asString(msg.text) || (mediaType ? `[${mediaType} attachment]` : '');

        messages.push({
          platform: 'facebook',
          channelType: 'messenger_dm',
          accountExternalId: pageId,
          externalThreadId: `fb_dm:${pageId}:${customerId}`,
          customerExternalId: customerId,
          customerName: `Messenger User ${customerId.slice(-6)}`,
          customerHandle: null,
          subject: 'Facebook Messenger',
          externalMessageId,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName: isEcho ? 'Page Admin' : `Messenger User ${customerId.slice(-6)}`,
          body,
          mediaUrl,
          mediaType,
          sentAt: toIsoTimestamp(event.timestamp),
          rawMetadata: { is_echo: isEcho },
        });
      }

      // Facebook Page feed comments
      for (const rawChange of asArray(entry.changes)) {
        const change = asRecord(rawChange);
        if (!change || asString(change.field) !== 'feed') continue;
        const value = asRecord(change.value);
        if (!value || asString(value.item) !== 'comment') continue;
        const verb = asString(value.verb);
        if (verb === 'remove') continue;

        const commentId = asString(value.comment_id);
        const postId = asString(value.post_id || value.parent_id);
        const from = asRecord(value.from);
        const senderId = asString(from?.id);
        const senderName = asString(from?.name) || 'Facebook User';
        const isEcho = senderId === pageId;

        if (!pageId || !commentId || !postId) continue;

        messages.push({
          platform: 'facebook',
          channelType: 'page_comment',
          accountExternalId: pageId,
          externalThreadId: `fb_comment:${postId}:${commentId}`,
          customerExternalId: senderId || commentId,
          customerName: senderName,
          customerHandle: null,
          subject: `Post Comment (${postId})`,
          externalMessageId: commentId,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName,
          body: asString(value.message),
          mediaUrl: asString(value.photo) || null,
          mediaType: value.photo ? 'image' : null,
          sentAt: toIsoTimestamp(value.created_time),
          rawMetadata: { post_id: postId, parent_id: asString(value.parent_id), verb },
        });
      }
    }

    return {
      platform: 'facebook',
      objectType,
      messages,
      statusUpdates,
      summary: `Facebook webhook: ${messages.length} message(s)`,
    };
  }

  if (objectType === 'instagram') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      if (!entry) continue;
      const igAccountId = asString(entry.id);

      // Instagram Direct messages
      for (const rawEvent of asArray(entry.messaging)) {
        const event = asRecord(rawEvent);
        if (!event) continue;
        const msg = asRecord(event.message);
        if (!msg) continue;

        const sender = asRecord(event.sender);
        const recipient = asRecord(event.recipient);
        const senderId = asString(sender?.id);
        const recipientId = asString(recipient?.id);
        const isEcho = Boolean(msg.is_echo) || senderId === igAccountId;
        const customerId = isEcho ? recipientId : senderId;
        const externalMessageId = asString(msg.mid);

        if (!igAccountId || !customerId || !externalMessageId) continue;

        const attachments = asArray(msg.attachments);
        const firstAttachment = asRecord(attachments[0]);
        const attachmentPayload = asRecord(firstAttachment?.payload);
        const mediaUrl = asString(attachmentPayload?.url) || null;
        const mediaType = asString(firstAttachment?.type) || null;
        const body = asString(msg.text) || (mediaType ? `[${mediaType} attachment]` : '');

        messages.push({
          platform: 'instagram',
          channelType: 'instagram_dm',
          accountExternalId: igAccountId,
          externalThreadId: `ig_dm:${igAccountId}:${customerId}`,
          customerExternalId: customerId,
          customerName: `Instagram User ${customerId.slice(-6)}`,
          customerHandle: null,
          subject: 'Instagram Direct',
          externalMessageId,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName: isEcho ? 'Instagram Account' : `Instagram User ${customerId.slice(-6)}`,
          body,
          mediaUrl,
          mediaType,
          sentAt: toIsoTimestamp(event.timestamp),
          rawMetadata: { is_echo: isEcho },
        });
      }

      // Instagram media comments
      for (const rawChange of asArray(entry.changes)) {
        const change = asRecord(rawChange);
        if (!change || asString(change.field) !== 'comments') continue;
        const value = asRecord(change.value);
        if (!value) continue;

        const commentId = asString(value.id);
        const media = asRecord(value.media);
        const mediaId = asString(media?.id || value.media_id);
        const from = asRecord(value.from);
        const senderId = asString(from?.id);
        const username = asString(from?.username) || 'instagram_user';
        const isEcho = senderId === igAccountId;

        if (!igAccountId || !commentId) continue;

        messages.push({
          platform: 'instagram',
          channelType: 'instagram_comment',
          accountExternalId: igAccountId,
          externalThreadId: `ig_comment:${mediaId || commentId}:${commentId}`,
          customerExternalId: senderId || username,
          customerName: `@${username}`,
          customerHandle: `@${username}`,
          subject: mediaId ? `IG Media Comment (${mediaId})` : 'IG Media Comment',
          externalMessageId: commentId,
          direction: isEcho ? 'outbound' : 'inbound',
          senderExternalId: senderId,
          senderName: `@${username}`,
          body: asString(value.text),
          mediaUrl: null,
          mediaType: null,
          sentAt: toIsoTimestamp(entry.time),
          rawMetadata: { media_id: mediaId, parent_id: asString(value.parent_id) },
        });
      }
    }

    return {
      platform: 'instagram',
      objectType,
      messages,
      statusUpdates,
      summary: `Instagram webhook: ${messages.length} message(s)`,
    };
  }

  if (objectType === 'whatsapp_business_account') {
    for (const rawEntry of entries) {
      const entry = asRecord(rawEntry);
      if (!entry) continue;

      for (const rawChange of asArray(entry.changes)) {
        const change = asRecord(rawChange);
        if (!change || asString(change.field) !== 'messages') continue;
        const value = asRecord(change.value);
        if (!value) continue;

        const metadata = asRecord(value.metadata);
        const phoneNumberId = asString(metadata?.phone_number_id);
        if (!phoneNumberId) continue;

        const contactsByWaId = new Map<string, string>();
        for (const rawContact of asArray(value.contacts)) {
          const contact = asRecord(rawContact);
          if (!contact) continue;
          const waId = asString(contact.wa_id);
          const profile = asRecord(contact.profile);
          const name = asString(profile?.name);
          if (waId && name) {
            contactsByWaId.set(waId, name);
          }
        }

        for (const rawMsg of asArray(value.messages)) {
          const msg = asRecord(rawMsg);
          if (!msg) continue;

          const externalMessageId = asString(msg.id);
          const fromWaId = asString(msg.from);
          const msgType = asString(msg.type) || 'text';
          if (!externalMessageId || !fromWaId) continue;

          const textObj = asRecord(msg.text);
          const imageObj = asRecord(msg.image);
          const docObj = asRecord(msg.document);
          const videoObj = asRecord(msg.video);
          const audioObj = asRecord(msg.audio);

          const body =
            asString(textObj?.body) ||
            asString(imageObj?.caption) ||
            asString(videoObj?.caption) ||
            asString(docObj?.caption) ||
            `[${msgType} message]`;

          const mediaType = msgType !== 'text' ? msgType : null;
          const mediaId =
            asString(imageObj?.id) ||
            asString(videoObj?.id) ||
            asString(audioObj?.id) ||
            asString(docObj?.id) ||
            null;

          const customerName = contactsByWaId.get(fromWaId) || `+${fromWaId}`;

          messages.push({
            platform: 'whatsapp',
            channelType: 'whatsapp_dm',
            accountExternalId: phoneNumberId,
            externalThreadId: `wa_dm:${phoneNumberId}:${fromWaId}`,
            customerExternalId: fromWaId,
            customerName,
            customerHandle: `+${fromWaId}`,
            subject: 'WhatsApp Business',
            externalMessageId,
            direction: 'inbound',
            senderExternalId: fromWaId,
            senderName: customerName,
            body,
            mediaUrl: null,
            mediaType,
            sentAt: toIsoTimestamp(msg.timestamp),
            rawMetadata: {
              waba_id: asString(entry.id),
              display_phone_number: asString(metadata?.display_phone_number),
              message_type: msgType,
              media_id: mediaId,
            },
          });
        }

        for (const rawStatus of asArray(value.statuses)) {
          const status = asRecord(rawStatus);
          if (!status) continue;
          const statusId = asString(status.id);
          const state = asString(status.status);
          if (!statusId) continue;
          if (state === 'sent' || state === 'delivered' || state === 'read' || state === 'failed') {
            statusUpdates.push({
              platform: 'whatsapp',
              accountExternalId: phoneNumberId,
              externalMessageId: statusId,
              deliveryStatus: state,
              timestamp: toIsoTimestamp(status.timestamp),
            });
          }
        }
      }
    }

    return {
      platform: 'whatsapp',
      objectType,
      messages,
      statusUpdates,
      summary: `WhatsApp webhook: ${messages.length} message(s), ${statusUpdates.length} status update(s)`,
    };
  }

  return {
    platform: 'unknown',
    objectType,
    messages: [],
    statusUpdates: [],
    summary: `Unhandled Meta webhook object: ${objectType || 'unknown'}`,
  };
}
