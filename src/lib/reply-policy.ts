import type { ChannelType } from '../types/domain';

export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

const DIRECT_CHANNELS: ReadonlySet<ChannelType> = new Set([
  'messenger_dm',
  'instagram_dm',
  'whatsapp_dm',
]);

export interface ClientReplyWindowStatus {
  allowed: boolean;
  requiresWindow: boolean;
  remainingMs: number | null;
  label: string;
  tone: 'ok' | 'warn' | 'expired' | 'neutral';
  reason: string;
}

export function getReplyWindowStatus(
  channelType: ChannelType,
  lastInboundAt: string | null,
  nowMs: number = Date.now()
): ClientReplyWindowStatus {
  if (!DIRECT_CHANNELS.has(channelType)) {
    return {
      allowed: true,
      requiresWindow: false,
      remainingMs: null,
      label: 'Public Comment',
      tone: 'neutral',
      reason: 'Public comments are not limited by the 24-hour DM window.',
    };
  }

  if (!lastInboundAt) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      label: 'No Inbound Window',
      tone: 'expired',
      reason: 'Awaiting an inbound customer message to open the 24-hour Meta reply window.',
    };
  }

  const inboundMs = Date.parse(lastInboundAt);
  if (Number.isNaN(inboundMs)) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      label: 'Window Unknown',
      tone: 'expired',
      reason: 'Unable to verify inbound message timestamp.',
    };
  }

  const remainingMs = inboundMs + TWENTY_FOUR_HOURS_MS - nowMs;
  if (remainingMs <= 0) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      label: '24h Window Expired',
      tone: 'expired',
      reason:
        'Meta 24-hour customer service window has closed. Standard direct replies are blocked.',
    };
  }

  const hours = Math.floor(remainingMs / (60 * 60 * 1000));
  const minutes = Math.floor((remainingMs % (60 * 60 * 1000)) / (60 * 1000));
  const tone = remainingMs < 4 * 60 * 60 * 1000 ? 'warn' : 'ok';

  return {
    allowed: true,
    requiresWindow: true,
    remainingMs,
    label: `${hours}h ${minutes}m left`,
    tone,
    reason: 'Inside Meta 24-hour customer service reply window.',
  };
}

export function formatChannelLabel(channelType: ChannelType): string {
  switch (channelType) {
    case 'messenger_dm':
      return 'Messenger DM';
    case 'page_comment':
      return 'Page Comment';
    case 'instagram_dm':
      return 'Instagram Direct';
    case 'instagram_comment':
      return 'IG Comment';
    case 'whatsapp_dm':
      return 'WhatsApp Cloud';
  }
}

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - Date.parse(iso);
  if (Number.isNaN(diffMs)) return 'Unknown';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
