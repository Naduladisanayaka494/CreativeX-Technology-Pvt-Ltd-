import { decryptSecret } from '../_shared/crypto.ts';
import {
  dispatchMetaOutboundReply,
  MetaApiError,
  syncFacebookPageMessages,
  syncInstagramMessages,
  verifyWhatsAppBusinessAsset,
} from '../_shared/meta.ts';
import {
  type ChannelType,
  classifyProviderSendFailure,
  evaluateReplyWindow,
  isValidOperationId,
} from '../_shared/policy.ts';
import {
  corsHeaders,
  createServiceClient,
  getRequiredEnv,
  jsonResponse,
  requireAuthenticatedUser,
  requireWorkspaceRole,
} from '../_shared/supabase.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const user = await requireAuthenticatedUser(req);
    const service = createServiceClient();
    const payload = (await req.json()) as Record<string, unknown>;
    const action = String(payload.action ?? '');
    const workspaceId = String(payload.workspaceId ?? '');

    if (!workspaceId) {
      return jsonResponse({ error: 'workspaceId is required' }, 400);
    }

    const role = await requireWorkspaceRole(service, workspaceId, user.userId, [
      'admin',
      'marketing',
      'support_agent',
    ]);

    const graphVersion = Deno.env.get('META_GRAPH_VERSION')?.trim() || 'v21.0';
    const encryptionKey = getRequiredEnv('TOKEN_ENCRYPTION_KEY');

    // 1. Sync connected channel content from Meta Graph API
    if (action === 'sync_account') {
      const accountId = String(payload.accountId ?? '');
      if (!accountId) {
        return jsonResponse({ error: 'accountId is required' }, 400);
      }

      const { data: account, error: accErr } = await service
        .from('connected_accounts')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('id', accountId)
        .eq('status', 'active')
        .maybeSingle();

      if (accErr || !account) {
        return jsonResponse({ error: 'Active connected account not found' }, 404);
      }

      const { data: cred, error: credErr } = await service
        .from('channel_credentials')
        .select('encrypted_access_token, encryption_iv')
        .eq('workspace_id', workspaceId)
        .eq('account_id', accountId)
        .maybeSingle();

      if (credErr || !cred) {
        return jsonResponse({ error: 'Channel credentials missing; reconnect this channel.' }, 400);
      }

      const accessToken = await decryptSecret(
        cred.encrypted_access_token,
        cred.encryption_iv,
        encryptionKey
      );

      let syncedCount = 0;
      let dedupedCount = 0;

      if (account.platform === 'facebook') {
        const items = await syncFacebookPageMessages(
          account.external_account_id,
          accessToken,
          graphVersion
        );

        for (const item of items) {
          const { data: rows } = await service.rpc('ingest_channel_message', {
            p_workspace_id: workspaceId,
            p_account_id: account.id,
            p_platform: item.platform,
            p_channel_type: item.channelType,
            p_external_thread_id: item.externalThreadId,
            p_customer_external_id: item.customerExternalId,
            p_customer_name: item.customerName,
            p_customer_handle: item.customerHandle,
            p_subject: item.subject,
            p_external_message_id: item.externalMessageId,
            p_direction: item.direction,
            p_sender_external_id: item.senderExternalId,
            p_sender_name: item.senderName,
            p_body: item.body,
            p_media_url: null,
            p_media_type: null,
            p_sent_at: item.sentAt,
            p_raw_metadata: item.rawMetadata,
          });
          if (Array.isArray(rows) && rows[0]?.inserted) syncedCount += 1;
          else dedupedCount += 1;
        }
      } else if (account.platform === 'instagram') {
        const items = await syncInstagramMessages(
          account.external_account_id,
          account.page_id,
          accessToken,
          graphVersion
        );

        for (const item of items) {
          const { data: rows } = await service.rpc('ingest_channel_message', {
            p_workspace_id: workspaceId,
            p_account_id: account.id,
            p_platform: item.platform,
            p_channel_type: item.channelType,
            p_external_thread_id: item.externalThreadId,
            p_customer_external_id: item.customerExternalId,
            p_customer_name: item.customerName,
            p_customer_handle: item.customerHandle,
            p_subject: item.subject,
            p_external_message_id: item.externalMessageId,
            p_direction: item.direction,
            p_sender_external_id: item.senderExternalId,
            p_sender_name: item.senderName,
            p_body: item.body,
            p_media_url: null,
            p_media_type: null,
            p_sent_at: item.sentAt,
            p_raw_metadata: item.rawMetadata,
          });
          if (Array.isArray(rows) && rows[0]?.inserted) syncedCount += 1;
          else dedupedCount += 1;
        }
      } else if (account.platform === 'whatsapp') {
        // WhatsApp Cloud API delivers inbound messages exclusively via webhooks; verify token health
        await verifyWhatsAppBusinessAsset({
          phoneNumberId: account.external_account_id,
          wabaId: account.waba_id || '',
          accessToken,
          graphVersion,
        });
      }

      await service
        .from('connected_accounts')
        .update({ last_synced_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('id', account.id);

      await service.from('audit_logs').insert({
        workspace_id: workspaceId,
        actor_id: user.userId,
        action: 'sync_account',
        target_type: 'connected_account',
        target_id: account.id,
        metadata: { syncedCount, dedupedCount },
      });

      return jsonResponse({ ok: true, syncedCount, dedupedCount });
    }

    // 2. Idempotent Outbound Reply with 24-Hour Window & Server-Side Lock
    if (action === 'send_reply') {
      const conversationId = String(payload.conversationId ?? '');
      const operationId = payload.operationId;
      const body = String(payload.body ?? '').trim();
      const confirmed = payload.confirmed === true;

      if (!confirmed) {
        return jsonResponse({ error: 'Explicit user confirmation is required before sending.' }, 400);
      }

      if (!conversationId || !isValidOperationId(operationId)) {
        return jsonResponse({ error: 'Valid conversationId and UUID operationId are required.' }, 400);
      }

      if (body.length < 1 || body.length > 4000) {
        return jsonResponse({ error: 'Message body must be between 1 and 4000 characters.' }, 400);
      }

      // Check idempotent replay first
      const { data: existingOp } = await service
        .from('send_operations')
        .select('*')
        .eq('operation_id', operationId)
        .eq('workspace_id', workspaceId)
        .maybeSingle();

      if (existingOp) {
        return jsonResponse(
          {
            replayed: true,
            operationId: existingOp.operation_id,
            status: existingOp.status,
            externalMessageId: existingOp.external_message_id,
            error: existingOp.error_message,
          },
          existingOp.status === 'sent' ? 200 : existingOp.status === 'uncertain' ? 202 : 409
        );
      }

      const { data: conversation, error: convErr } = await service
        .from('conversations')
        .select('*')
        .eq('workspace_id', workspaceId)
        .eq('id', conversationId)
        .maybeSingle();

      if (convErr || !conversation) {
        return jsonResponse({ error: 'Conversation not found' }, 404);
      }

      if (role === 'support_agent' && conversation.assigned_to !== user.userId) {
        return jsonResponse({ error: 'Support agents can only reply to assigned conversations' }, 403);
      }

      // Enforce Meta 24-hour customer service reply window before calling Graph API
      const windowCheck = evaluateReplyWindow(
        conversation.channel_type as ChannelType,
        conversation.last_inbound_at
      );

      if (!windowCheck.allowed) {
        return jsonResponse(
          {
            error: windowCheck.reason,
            code: 'REPLY_WINDOW_EXPIRED',
            window: windowCheck,
          },
          422
        );
      }

      const { data: account } = await service
        .from('connected_accounts')
        .select('*')
        .eq('id', conversation.account_id)
        .eq('status', 'active')
        .maybeSingle();

      if (!account) {
        return jsonResponse({ error: 'Connected channel is inactive or disconnected' }, 400);
      }

      const { data: cred } = await service
        .from('channel_credentials')
        .select('encrypted_access_token, encryption_iv')
        .eq('account_id', account.id)
        .maybeSingle();

      if (!cred) {
        return jsonResponse({ error: 'Channel credentials unavailable; reconnect channel.' }, 400);
      }

      // Acquire server-side lock (enforced by partial unique index on sending/uncertain per conversation)
      const { error: lockError } = await service.from('send_operations').insert({
        operation_id: operationId,
        workspace_id: workspaceId,
        conversation_id: conversationId,
        account_id: account.id,
        initiated_by: user.userId,
        status: 'sending',
      });

      if (lockError) {
        return jsonResponse(
          {
            error:
              'Another send is currently in progress or an uncertain delivery requires manual verification before sending again.',
            code: 'SEND_LOCKED',
          },
          409
        );
      }

      const accessToken = await decryptSecret(
        cred.encrypted_access_token,
        cred.encryption_iv,
        encryptionKey
      );

      // Determine target comment ID when replying to public FB/IG comments
      let targetCommentId: string | null = null;
      if (conversation.channel_type === 'page_comment' || conversation.channel_type === 'instagram_comment') {
        const { data: lastInbound } = await service
          .from('messages')
          .select('external_message_id')
          .eq('conversation_id', conversationId)
          .eq('direction', 'inbound')
          .order('sent_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        targetCommentId = lastInbound?.external_message_id ?? null;
      }

      const { data: member } = await service
        .from('workspace_members')
        .select('display_name')
        .eq('workspace_id', workspaceId)
        .eq('user_id', user.userId)
        .maybeSingle();

      const senderLabel = member?.display_name || user.email || 'Agent';

      try {
        const result = await dispatchMetaOutboundReply({
          channelType: conversation.channel_type as ChannelType,
          externalAccountId: account.external_account_id,
          pageId: account.page_id,
          customerExternalId: conversation.customer_external_id,
          targetCommentId,
          body,
          accessToken,
          graphVersion,
        });

        const nowIso = new Date().toISOString();

        await service
          .from('send_operations')
          .update({
            status: 'sent',
            http_status: 200,
            external_message_id: result.externalMessageId,
            updated_at: nowIso,
          })
          .eq('operation_id', operationId);

        await service.from('messages').insert({
          workspace_id: workspaceId,
          account_id: account.id,
          conversation_id: conversationId,
          external_message_id: result.externalMessageId,
          direction: 'outbound',
          sender_external_id: account.external_account_id,
          sender_name: senderLabel,
          body,
          delivery_status: 'sent',
          operation_id: operationId,
          sent_at: nowIso,
        });

        await service
          .from('conversations')
          .update({
            preview: body.slice(0, 240),
            answered: true,
            last_activity_at: nowIso,
            uncertain_send: false,
            uncertain_operation_id: null,
            updated_at: nowIso,
          })
          .eq('id', conversationId);

        await service.from('audit_logs').insert({
          workspace_id: workspaceId,
          actor_id: user.userId,
          action: 'send_reply',
          target_type: 'conversation',
          target_id: conversationId,
          metadata: {
            operationId,
            externalMessageId: result.externalMessageId,
            platform: account.platform,
          },
        });

        return jsonResponse({
          status: 'sent',
          operationId,
          externalMessageId: result.externalMessageId,
        });
      } catch (sendErr) {
        const isAbort = sendErr instanceof DOMException && sendErr.name === 'AbortError';
        const isMeta = sendErr instanceof MetaApiError;
        const disposition = classifyProviderSendFailure({
          httpStatus: isMeta ? sendErr.status : undefined,
          isTimeout: isAbort,
          isNetworkError: !isMeta && !isAbort,
        });

        const errMsg = sendErr instanceof Error ? sendErr.message : 'Outbound provider error';
        const nowIso = new Date().toISOString();

        await service
          .from('send_operations')
          .update({
            status: disposition,
            http_status: isMeta ? sendErr.status : null,
            error_message: errMsg,
            updated_at: nowIso,
          })
          .eq('operation_id', operationId);

        if (disposition === 'uncertain') {
          await service.from('messages').insert({
            workspace_id: workspaceId,
            account_id: account.id,
            conversation_id: conversationId,
            external_message_id: `uncertain:${operationId}`,
            direction: 'outbound',
            sender_external_id: account.external_account_id,
            sender_name: senderLabel,
            body,
            delivery_status: 'uncertain',
            operation_id: operationId,
            sent_at: nowIso,
            raw_metadata: { error: errMsg },
          });

          await service
            .from('conversations')
            .update({
              uncertain_send: true,
              uncertain_operation_id: operationId,
              updated_at: nowIso,
            })
            .eq('id', conversationId);

          return jsonResponse(
            {
              status: 'uncertain',
              operationId,
              error:
                'Provider timed out or returned a 5xx response. Send marked as uncertain and locked to prevent duplicate delivery. Verify on the channel before retrying.',
              details: errMsg,
            },
            202
          );
        }

        return jsonResponse(
          {
            status: 'failed',
            operationId,
            error: errMsg,
          },
          isMeta && sendErr.status >= 400 && sendErr.status < 500 ? sendErr.status : 502
        );
      }
    }

    // 3. Resolve uncertain delivery lock after human verification
    if (action === 'resolve_uncertain') {
      const conversationId = String(payload.conversationId ?? '');
      const resolution = payload.resolution === 'delivered' ? 'sent' : 'failed';

      if (!conversationId) {
        return jsonResponse({ error: 'conversationId is required' }, 400);
      }

      const { data: conv } = await service
        .from('conversations')
        .select('id, uncertain_operation_id, assigned_to')
        .eq('workspace_id', workspaceId)
        .eq('id', conversationId)
        .maybeSingle();

      if (!conv || !conv.uncertain_operation_id) {
        return jsonResponse({ error: 'No uncertain operation found on this conversation' }, 404);
      }

      if (role === 'support_agent' && conv.assigned_to !== user.userId) {
        return jsonResponse({ error: 'Access denied' }, 403);
      }

      const opId = conv.uncertain_operation_id;

      await service
        .from('send_operations')
        .update({ status: resolution, updated_at: new Date().toISOString() })
        .eq('operation_id', opId);

      await service
        .from('messages')
        .update({ delivery_status: resolution })
        .eq('operation_id', opId)
        .eq('delivery_status', 'uncertain');

      await service
        .from('conversations')
        .update({
          uncertain_send: false,
          uncertain_operation_id: null,
          updated_at: new Date().toISOString(),
        })
        .eq('id', conversationId);

      await service.from('audit_logs').insert({
        workspace_id: workspaceId,
        actor_id: user.userId,
        action: 'resolve_uncertain_send',
        target_type: 'conversation',
        target_id: conversationId,
        metadata: { operationId: opId, resolution },
      });

      return jsonResponse({ ok: true, operationId: opId, resolution });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (message === 'UNAUTHORIZED') {
      return jsonResponse({ error: 'Valid Supabase session required' }, 401);
    }
    if (message === 'FORBIDDEN_WORKSPACE' || message === 'FORBIDDEN_ROLE') {
      return jsonResponse({ error: 'Insufficient workspace permissions' }, 403);
    }
    return jsonResponse({ error: message }, 500);
  }
});
