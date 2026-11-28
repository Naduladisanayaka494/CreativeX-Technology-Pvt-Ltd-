import { describe, expect, it } from 'vitest';
import {
  bytesToBase64Url,
  computeHmacSha256Bytes,
  computeHmacSha256Hex,
  decryptSecret,
  encryptSecret,
  generateSecureStateToken,
  timingSafeStringEqual,
  verifyMetaSignedRequest,
  verifyMetaWebhookSignature,
} from '../supabase/functions/_shared/crypto';
import { parseMetaWebhookPayload } from '../supabase/functions/_shared/webhook-parser';

const encoder = new TextEncoder();

describe('Meta Webhook Raw-Body HMAC-SHA256 & Token Crypto', () => {
  it('verifies valid raw-body x-hub-signature-256 and rejects tampered bytes', async () => {
    const appSecret = 'meta_test_app_secret_987654';
    const rawText = '{"object":"whatsapp_business_account","entry":[]}';
    const rawBytes = encoder.encode(rawText);
    const hex = await computeHmacSha256Hex(rawBytes, appSecret);
    const header = `sha256=${hex}`;

    expect(await verifyMetaWebhookSignature(rawBytes, header, appSecret)).toBe(true);

    // Whitespace mutation invalidates raw-body HMAC even though JSON is semantically identical
    const mutatedBytes = encoder.encode('{"object": "whatsapp_business_account", "entry": []}');
    expect(await verifyMetaWebhookSignature(mutatedBytes, header, appSecret)).toBe(false);

    // Wrong secret or missing header rejected
    expect(await verifyMetaWebhookSignature(rawBytes, header, 'wrong_secret')).toBe(false);
    expect(await verifyMetaWebhookSignature(rawBytes, null, appSecret)).toBe(false);
    expect(await verifyMetaWebhookSignature(rawBytes, 'sha1=deadbeef', appSecret)).toBe(false);
  });

  it('encrypts and decrypts channel tokens using AES-256-GCM with unique IVs', async () => {
    const key = 'test-encryption-key-at-least-32-chars!!';
    const token = 'EAAGm0PX4ZCpsBA-example-page-access-token';

    const enc1 = await encryptSecret(token, key);
    const enc2 = await encryptSecret(token, key);

    expect(enc1.iv).not.toBe(enc2.iv);
    expect(enc1.ciphertext).not.toBe(enc2.ciphertext);
    expect(await decryptSecret(enc1.ciphertext, enc1.iv, key)).toBe(token);
    expect(await decryptSecret(enc2.ciphertext, enc2.iv, key)).toBe(token);

    await expect(decryptSecret(enc1.ciphertext, enc1.iv, 'wrong-master-key-12345')).rejects.toThrow();
  });

  it('verifies Meta Data Deletion signed_request payloads', async () => {
    const appSecret = 'meta_deletion_secret_123';
    const payloadStr = bytesToBase64Url(
      encoder.encode(JSON.stringify({ user_id: '1234567890', algorithm: 'HMAC-SHA256' }))
    );
    const sigBytes = await computeHmacSha256Bytes(encoder.encode(payloadStr), appSecret);
    const signedRequest = `${bytesToBase64Url(sigBytes)}.${payloadStr}`;

    const verified = await verifyMetaSignedRequest(signedRequest, appSecret);
    expect(verified).toMatchObject({ user_id: '1234567890' });
    expect(await verifyMetaSignedRequest(signedRequest, 'wrong_secret')).toBeNull();
  });

  it('generates high-entropy URL-safe OAuth state tokens and compares verify tokens in constant time', () => {
    const state1 = generateSecureStateToken(32);
    const state2 = generateSecureStateToken(32);
    expect(state1).not.toBe(state2);
    expect(state1.length).toBeGreaterThanOrEqual(40);
    expect(/^[A-Za-z0-9_-]+$/.test(state1)).toBe(true);

    expect(timingSafeStringEqual('verify_token_abc', 'verify_token_abc')).toBe(true);
    expect(timingSafeStringEqual('verify_token_abc', 'verify_token_abd')).toBe(false);
    expect(timingSafeStringEqual('short', 'longer_token')).toBe(false);
  });
});

describe('Meta Webhook Payload Normalizer (FB, IG, WhatsApp)', () => {
  it('normalizes Facebook Messenger DMs and Page feed comments', () => {
    const batch = parseMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: 'PAGE_100',
          messaging: [
            {
              sender: { id: 'PSID_999' },
              recipient: { id: 'PAGE_100' },
              timestamp: 1732761600000,
              message: { mid: 'm_fb_1', text: 'Hi from Messenger' },
            },
          ],
          changes: [
            {
              field: 'feed',
              value: {
                item: 'comment',
                verb: 'add',
                comment_id: 'c_fb_2',
                post_id: 'PAGE_100_555',
                from: { id: 'USER_77', name: 'Dilani Fernando' },
                message: 'Is this in stock?',
                created_time: 1732761660,
              },
            },
          ],
        },
      ],
    });

    expect(batch.platform).toBe('facebook');
    expect(batch.messages).toHaveLength(2);
    expect(batch.messages[0]).toMatchObject({
      channelType: 'messenger_dm',
      externalMessageId: 'm_fb_1',
      direction: 'inbound',
      body: 'Hi from Messenger',
    });
    expect(batch.messages[1]).toMatchObject({
      channelType: 'page_comment',
      externalMessageId: 'c_fb_2',
      customerName: 'Dilani Fernando',
      body: 'Is this in stock?',
    });
  });

  it('normalizes Instagram Direct messages and media comments', () => {
    const batch = parseMetaWebhookPayload({
      object: 'instagram',
      entry: [
        {
          id: 'IG_200',
          time: 1732761700,
          messaging: [
            {
              sender: { id: 'IGSID_44' },
              recipient: { id: 'IG_200' },
              timestamp: 1732761700000,
              message: { mid: 'm_ig_1', text: 'DM on IG' },
            },
          ],
          changes: [
            {
              field: 'comments',
              value: {
                id: 'c_ig_2',
                text: 'Love this collection!',
                from: { id: 'IG_USER_8', username: 'kavindi_s' },
                media: { id: 'MEDIA_12' },
              },
            },
          ],
        },
      ],
    });

    expect(batch.platform).toBe('instagram');
    expect(batch.messages).toHaveLength(2);
    expect(batch.messages[0]).toMatchObject({
      channelType: 'instagram_dm',
      externalMessageId: 'm_ig_1',
    });
    expect(batch.messages[1]).toMatchObject({
      channelType: 'instagram_comment',
      externalMessageId: 'c_ig_2',
      customerHandle: '@kavindi_s',
    });
  });

  it('normalizes WhatsApp Business Cloud API messages and delivery statuses', () => {
    const batch = parseMetaWebhookPayload({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'WABA_500',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: {
                  display_phone_number: '+94 76 234 5336',
                  phone_number_id: 'PHONE_ID_900',
                },
                contacts: [{ wa_id: '94771234567', profile: { name: 'Ruwan Jayasinghe' } }],
                messages: [
                  {
                    id: 'wamid.HBgM123',
                    from: '94771234567',
                    timestamp: '1732761800',
                    type: 'text',
                    text: { body: 'Confirming delivery address' },
                  },
                ],
                statuses: [
                  {
                    id: 'wamid.OUT_456',
                    status: 'delivered',
                    timestamp: '1732761810',
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(batch.platform).toBe('whatsapp');
    expect(batch.messages).toHaveLength(1);
    expect(batch.messages[0]).toMatchObject({
      channelType: 'whatsapp_dm',
      accountExternalId: 'PHONE_ID_900',
      customerName: 'Ruwan Jayasinghe',
      externalMessageId: 'wamid.HBgM123',
      body: 'Confirming delivery address',
    });
    expect(batch.statusUpdates).toEqual([
      {
        platform: 'whatsapp',
        accountExternalId: 'PHONE_ID_900',
        externalMessageId: 'wamid.OUT_456',
        deliveryStatus: 'delivered',
        timestamp: new Date(1732761810 * 1000).toISOString(),
      },
    ]);
  });
});
