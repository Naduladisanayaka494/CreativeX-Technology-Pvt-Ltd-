export type Platform = 'facebook' | 'instagram' | 'whatsapp';

export type ChannelType =
  | 'messenger_dm'
  | 'page_comment'
  | 'instagram_dm'
  | 'instagram_comment'
  | 'whatsapp_dm';

export const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;

export const DIRECT_MESSAGE_CHANNELS: ReadonlySet<ChannelType> = new Set<ChannelType>([
  'messenger_dm',
  'instagram_dm',
  'whatsapp_dm',
]);

export interface ReplyWindowEvaluation {
  allowed: boolean;
  requiresWindow: boolean;
  remainingMs: number | null;
  expiresAt: string | null;
  reason: string;
}

export function evaluateReplyWindow(
  channelType: ChannelType,
  lastInboundAt: string | Date | null | undefined,
  nowMs: number = Date.now()
): ReplyWindowEvaluation {
  if (!DIRECT_MESSAGE_CHANNELS.has(channelType)) {
    return {
      allowed: true,
      requiresWindow: false,
      remainingMs: null,
      expiresAt: null,
      reason: 'Public comments are not subject to the 24-hour direct message window.',
    };
  }

  if (!lastInboundAt) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      expiresAt: null,
      reason:
        'No inbound customer message timestamp recorded. Standard Meta replies require an inbound customer message within the last 24 hours.',
    };
  }

  const inboundMs =
    lastInboundAt instanceof Date ? lastInboundAt.getTime() : Date.parse(lastInboundAt);

  if (Number.isNaN(inboundMs)) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      expiresAt: null,
      reason: 'Invalid inbound message timestamp; direct message send blocked for safety.',
    };
  }

  const expiresMs = inboundMs + TWENTY_FOUR_HOURS_MS;
  const remainingMs = expiresMs - nowMs;

  if (remainingMs <= 0) {
    return {
      allowed: false,
      requiresWindow: true,
      remainingMs: 0,
      expiresAt: new Date(expiresMs).toISOString(),
      reason:
        'Meta 24-hour customer service reply window has expired. Only approved message templates (WhatsApp) or a new customer message can reopen this thread.',
    };
  }

  return {
    allowed: true,
    requiresWindow: true,
    remainingMs,
    expiresAt: new Date(expiresMs).toISOString(),
    reason: 'Within Meta 24-hour customer service reply window.',
  };
}

export type SendFailureDisposition = 'failed' | 'uncertain';

export function classifyProviderSendFailure(input: {
  httpStatus?: number;
  isTimeout?: boolean;
  isNetworkError?: boolean;
}): SendFailureDisposition {
  if (input.isTimeout || input.isNetworkError) {
    return 'uncertain';
  }
  const status = input.httpStatus;
  if (status === undefined) {
    return 'uncertain';
  }
  if (status >= 500 || status === 408 || status === 429) {
    return 'uncertain';
  }
  return 'failed';
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidOperationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}
