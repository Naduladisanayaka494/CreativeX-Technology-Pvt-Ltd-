import {
  sha256Hex,
  timingSafeStringEqual,
  verifyMetaWebhookSignature,
} from '../_shared/crypto.ts';
import { createServiceClient, getRequiredEnv } from '../_shared/supabase.ts';
import { parseMetaWebhookPayload } from '../_shared/webhook-parser.ts';

Deno.serve(async (req: Request) => {
  // 1. Meta Webhook Challenge Verification (GET)
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const mode = url.searchParams.get('hub.mode');
    const verifyToken = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');

    const expectedVerifyToken = Deno.env.get('META_VERIFY_TOKEN')?.trim() || '';

    if (
      mode === 'subscribe' &&
      verifyToken &&
      challenge &&
      expectedVerifyToken &&
      timingSafeStringEqual(verifyToken, expectedVerifyToken)
    ) {
      return new Response(challenge, {
        status: 200,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      });
    }

    return new Response('Forbidden: invalid webhook verify token', { status: 403 });
  }

  // 2. Meta Webhook Event Ingestion (POST)
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  // Read unparsed raw bytes BEFORE any JSON parsing for HMAC-SHA256 verification
  const rawBuffer = await req.arrayBuffer();
  const rawBody = new Uint8Array(rawBuffer);
  const signatureHeader = req.headers.get('x-hub-signature-256');
  const deliveryHash = await sha256Hex(rawBody);

  const service = createServiceClient();
  const appSecret = getRequiredEnv('META_APP_SECRET');

  const isValidSignature = await verifyMetaWebhookSignature(rawBody, signatureHeader, appSecret);

  if (!isValidSignature) {
    await service.from('webhook_events').insert({
      platform: 'unknown',
      delivery_hash: deliveryHash,
      signature_valid: false,
      object_type: 'rejected',
      event_summary: 'Rejected webhook delivery: invalid x-hub-signature-256 HMAC',
      payload: {},
      processed: false,
      processing_error: 'Invalid HMAC signature',
    });

    return new Response(JSON.stringify({ error: 'Invalid x-hub-signature-256 signature' }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  let parsedPayload: unknown;
  try {
    const rawText = new TextDecoder().decode(rawBody);
    parsedPayload = JSON.parse(rawText);
  } catch {
    return new Response(JSON.stringify({ error: 'Malformed JSON body' }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  const batch = parseMetaWebhookPayload(parsedPayload);
  let resolvedWorkspaceId: string | null = null;
  let resolvedAccountId: string | null = null;
  let insertedCount = 0;
  let duplicateCount = 0;
  let statusUpdatedCount = 0;
  let processingError: string | null = null;

  try {
    // Process normalized messages using atomic idempotent RPC
    for (const msg of batch.messages) {
      const { data: accounts } = await service
        .from('connected_accounts')
        .select('id, workspace_id, status')
        .eq('platform', msg.platform)
        .eq('external_account_id', msg.accountExternalId)
        .eq('status', 'active');

      for (const account of accounts ?? []) {
        resolvedWorkspaceId = account.workspace_id;
        resolvedAccountId = account.id;

        const { data: ingestRows, error: ingestErr } = await service.rpc('ingest_channel_message', {
          p_workspace_id: account.workspace_id,
          p_account_id: account.id,
          p_platform: msg.platform,
          p_channel_type: msg.channelType,
          p_external_thread_id: msg.externalThreadId,
          p_customer_external_id: msg.customerExternalId,
          p_customer_name: msg.customerName,
          p_customer_handle: msg.customerHandle,
          p_subject: msg.subject,
          p_external_message_id: msg.externalMessageId,
          p_direction: msg.direction,
          p_sender_external_id: msg.senderExternalId,
          p_sender_name: msg.senderName,
          p_body: msg.body,
          p_media_url: msg.mediaUrl,
          p_media_type: msg.mediaType,
          p_sent_at: msg.sentAt,
          p_raw_metadata: msg.rawMetadata,
        });

        if (ingestErr) {
          throw new Error(ingestErr.message);
        }

        const result = Array.isArray(ingestRows) ? ingestRows[0] : null;
        if (result?.inserted) {
          insertedCount += 1;
        } else {
          duplicateCount += 1;
        }
      }
    }

    // Process WhatsApp delivery status updates (sent / delivered / read / failed)
    for (const statusUpdate of batch.statusUpdates) {
      const { data: accounts } = await service
        .from('connected_accounts')
        .select('id, workspace_id')
        .eq('platform', statusUpdate.platform)
        .eq('external_account_id', statusUpdate.accountExternalId)
        .eq('status', 'active');

      for (const account of accounts ?? []) {
        resolvedWorkspaceId = resolvedWorkspaceId ?? account.workspace_id;
        resolvedAccountId = resolvedAccountId ?? account.id;

        const { error: statusErr } = await service
          .from('messages')
          .update({ delivery_status: statusUpdate.deliveryStatus })
          .eq('account_id', account.id)
          .eq('external_message_id', statusUpdate.externalMessageId);

        if (!statusErr) {
          statusUpdatedCount += 1;
        }
      }
    }
  } catch (err) {
    processingError = err instanceof Error ? err.message : 'Webhook processing failed';
  }

  await service.from('webhook_events').insert({
    workspace_id: resolvedWorkspaceId,
    account_id: resolvedAccountId,
    platform: batch.platform,
    delivery_hash: deliveryHash,
    signature_valid: true,
    object_type: batch.objectType,
    event_summary: `${batch.summary} (inserted: ${insertedCount}, deduped: ${duplicateCount}, status: ${statusUpdatedCount})`,
    payload: {
      object: batch.objectType,
      messageCount: batch.messages.length,
      statusCount: batch.statusUpdates.length,
    },
    processed: processingError === null,
    processing_error: processingError,
  });

  // Always return 200 to Meta after verified receipt unless internal storage failed catastrophically
  return new Response(
    JSON.stringify({
      ok: processingError === null,
      inserted: insertedCount,
      deduplicated: duplicateCount,
      statusUpdates: statusUpdatedCount,
    }),
    {
      status: processingError ? 500 : 200,
      headers: { 'Content-Type': 'application/json' },
    }
  );
});
