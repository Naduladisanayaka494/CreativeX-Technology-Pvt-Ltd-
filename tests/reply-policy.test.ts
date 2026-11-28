import { describe, expect, it } from 'vitest';
import {
  classifyProviderSendFailure,
  evaluateReplyWindow,
  isValidOperationId,
  TWENTY_FOUR_HOURS_MS,
} from '../supabase/functions/_shared/policy';

describe('Meta 24-Hour Customer Service Reply Window & Send Safety', () => {
  const now = Date.parse('2026-11-28T12:00:00.000Z');

  it('allows direct message replies within 24 hours of last inbound customer message', () => {
    const inbound = new Date(now - 2 * 60 * 60 * 1000).toISOString();
    for (const channel of ['messenger_dm', 'instagram_dm', 'whatsapp_dm'] as const) {
      const result = evaluateReplyWindow(channel, inbound, now);
      expect(result.allowed).toBe(true);
      expect(result.requiresWindow).toBe(true);
      expect(result.remainingMs).toBe(22 * 60 * 60 * 1000);
    }
  });

  it('blocks direct message replies at or past the 24-hour boundary', () => {
    const exactBoundary = new Date(now - TWENTY_FOUR_HOURS_MS).toISOString();
    const expired = new Date(now - TWENTY_FOUR_HOURS_MS - 60_000).toISOString();

    expect(evaluateReplyWindow('whatsapp_dm', exactBoundary, now).allowed).toBe(false);
    expect(evaluateReplyWindow('instagram_dm', expired, now).allowed).toBe(false);
    expect(evaluateReplyWindow('messenger_dm', null, now).allowed).toBe(false);
  });

  it('exempts public Page and Instagram comments from the 24-hour DM window', () => {
    const oldComment = new Date(now - 7 * TWENTY_FOUR_HOURS_MS).toISOString();
    expect(evaluateReplyWindow('page_comment', oldComment, now).allowed).toBe(true);
    expect(evaluateReplyWindow('instagram_comment', null, now).allowed).toBe(true);
  });

  it('marks timeouts, network errors, and 5xx responses as uncertain rather than safe-to-retry failed', () => {
    expect(classifyProviderSendFailure({ isTimeout: true })).toBe('uncertain');
    expect(classifyProviderSendFailure({ isNetworkError: true })).toBe('uncertain');
    expect(classifyProviderSendFailure({ httpStatus: 500 })).toBe('uncertain');
    expect(classifyProviderSendFailure({ httpStatus: 502 })).toBe('uncertain');
    expect(classifyProviderSendFailure({ httpStatus: 504 })).toBe('uncertain');
    expect(classifyProviderSendFailure({ httpStatus: 408 })).toBe('uncertain');

    expect(classifyProviderSendFailure({ httpStatus: 400 })).toBe('failed');
    expect(classifyProviderSendFailure({ httpStatus: 401 })).toBe('failed');
    expect(classifyProviderSendFailure({ httpStatus: 403 })).toBe('failed');
    expect(classifyProviderSendFailure({ httpStatus: 404 })).toBe('failed');
  });

  it('validates UUID format for client-generated operation_id idempotency keys', () => {
    expect(isValidOperationId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    expect(isValidOperationId('not-a-uuid')).toBe(false);
    expect(isValidOperationId('')).toBe(false);
    expect(isValidOperationId(null)).toBe(false);
  });
});
