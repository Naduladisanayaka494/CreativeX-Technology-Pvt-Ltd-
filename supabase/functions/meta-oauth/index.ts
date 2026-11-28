import {
  decryptSecret,
  encryptSecret,
  generateSecureStateToken,
} from '../_shared/crypto.ts';
import {
  exchangeCodeForLongLivedToken,
  FACEBOOK_PAGE_SCOPES,
  fetchManagedPages,
  INSTAGRAM_PROFESSIONAL_SCOPES,
  MetaApiError,
  subscribePageToWebhooks,
  verifyWhatsAppBusinessAsset,
  WHATSAPP_SCOPES,
} from '../_shared/meta.ts';
import {
  corsHeaders,
  createServiceClient,
  getRequiredEnv,
  jsonResponse,
  requireAuthenticatedUser,
  requireWorkspaceRole,
} from '../_shared/supabase.ts';

type ChannelPlatform = 'facebook' | 'instagram' | 'whatsapp';

interface DiscoverySecretEntry {
  externalAccountId: string;
  displayName: string;
  username?: string | null;
  phoneNumber?: string | null;
  wabaId?: string | null;
  pageId?: string | null;
  accessToken: string;
  connectionMode: 'oauth' | 'embedded_signup';
  grantedScopes: string[];
  tokenExpiresAt: string | null;
  metadata: Record<string, unknown>;
}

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

    await requireWorkspaceRole(service, workspaceId, user.userId, ['admin', 'marketing']);

    const graphVersion = Deno.env.get('META_GRAPH_VERSION')?.trim() || 'v21.0';
    const appId = getRequiredEnv('META_APP_ID');
    const appSecret = getRequiredEnv('META_APP_SECRET');
    const encryptionKey = getRequiredEnv('TOKEN_ENCRYPTION_KEY');

    // 1. Start OAuth / Embedded Signup flow with cryptographic single-use server state
    if (action === 'start') {
      const platform = String(payload.platform ?? '') as ChannelPlatform;
      const redirectUri = String(payload.redirectUri ?? '');
      const flowType =
        platform === 'whatsapp' && payload.flowType === 'embedded_signup'
          ? 'embedded_signup'
          : 'oauth_redirect';

      if (!['facebook', 'instagram', 'whatsapp'].includes(platform)) {
        return jsonResponse({ error: 'Invalid channel platform' }, 400);
      }

      if (!redirectUri) {
        return jsonResponse({ error: 'redirectUri is required' }, 400);
      }

      const stateToken = generateSecureStateToken(32);
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();

      const { error: insertError } = await service.from('oauth_states').insert({
        state_token: stateToken,
        workspace_id: workspaceId,
        user_id: user.userId,
        platform,
        flow_type: flowType,
        redirect_uri: redirectUri,
        expires_at: expiresAt,
      });

      if (insertError) {
        return jsonResponse({ error: `Failed to initialize OAuth state: ${insertError.message}` }, 500);
      }

      if (platform === 'whatsapp' && flowType === 'embedded_signup') {
        const configId = Deno.env.get('META_WA_EMBEDDED_CONFIG_ID')?.trim() || '';
        return jsonResponse({
          platform,
          flowType,
          state: stateToken,
          expiresAt,
          appId,
          graphVersion,
          configId,
          scopes: [...WHATSAPP_SCOPES],
        });
      }

      const scopes =
        platform === 'facebook'
          ? [...FACEBOOK_PAGE_SCOPES]
          : platform === 'instagram'
          ? [...INSTAGRAM_PROFESSIONAL_SCOPES]
          : [...WHATSAPP_SCOPES];

      const authUrl = new URL(`https://www.facebook.com/${graphVersion}/dialog/oauth`);
      authUrl.searchParams.set('client_id', appId);
      authUrl.searchParams.set('redirect_uri', redirectUri);
      authUrl.searchParams.set('state', stateToken);
      authUrl.searchParams.set('response_type', 'code');
      authUrl.searchParams.set('scope', scopes.join(','));
      authUrl.searchParams.set('auth_type', 'rerequest');

      return jsonResponse({
        platform,
        flowType,
        state: stateToken,
        expiresAt,
        authorizationUrl: authUrl.toString(),
        scopes,
      });
    }

    // 2. Exchange authorization code & discover candidate assets (zero tokens sent to client)
    if (action === 'exchange') {
      const stateToken = String(payload.state ?? '');
      const code = String(payload.code ?? '');

      if (!stateToken || !code) {
        return jsonResponse({ error: 'state and code are required' }, 400);
      }

      const { data: stateRows, error: stateError } = await service.rpc('consume_oauth_state', {
        p_state_token: stateToken,
      });

      const consumed = Array.isArray(stateRows) ? stateRows[0] : null;
      if (stateError || !consumed) {
        return jsonResponse(
          { error: 'OAuth state is invalid, expired, or has already been consumed.' },
          400
        );
      }

      if (consumed.workspace_id !== workspaceId || consumed.user_id !== user.userId) {
        return jsonResponse(
          { error: 'OAuth state does not match the active user or workspace.' },
          403
        );
      }

      const platform = consumed.platform as ChannelPlatform;
      const isEmbedded = consumed.flow_type === 'embedded_signup';

      const tokenResult = await exchangeCodeForLongLivedToken({
        code,
        redirectUri: isEmbedded ? undefined : consumed.redirect_uri,
        appId,
        appSecret,
        graphVersion,
      });

      const tokenExpiresAt = tokenResult.expiresIn
        ? new Date(Date.now() + tokenResult.expiresIn * 1000).toISOString()
        : null;

      const secretEntries: DiscoverySecretEntry[] = [];
      const publicCandidates: Array<Record<string, unknown>> = [];

      if (platform === 'facebook') {
        const pages = await fetchManagedPages(tokenResult.accessToken, graphVersion);
        for (const page of pages) {
          secretEntries.push({
            externalAccountId: page.id,
            displayName: page.name,
            pageId: page.id,
            accessToken: page.access_token,
            connectionMode: 'oauth',
            grantedScopes: [...FACEBOOK_PAGE_SCOPES],
            tokenExpiresAt: null, // Long-lived user-derived Page tokens do not expire on standard schedule
            metadata: {
              category: page.category ?? null,
              tasks: page.tasks ?? [],
              linkedInstagramId: page.instagram_business_account?.id ?? null,
            },
          });

          publicCandidates.push({
            externalAccountId: page.id,
            displayName: page.name,
            subtitle: page.category || 'Facebook Page',
            hasLinkedInstagram: Boolean(page.instagram_business_account?.id),
            tasks: page.tasks ?? [],
          });
        }
      } else if (platform === 'instagram') {
        const pages = await fetchManagedPages(tokenResult.accessToken, graphVersion);
        for (const page of pages) {
          const ig = page.instagram_business_account;
          if (!ig?.id) continue;

          secretEntries.push({
            externalAccountId: ig.id,
            displayName: ig.name || (ig.username ? `@${ig.username}` : `Instagram ${ig.id}`),
            username: ig.username ? `@${ig.username}` : null,
            pageId: page.id,
            accessToken: page.access_token,
            connectionMode: 'oauth',
            grantedScopes: [...INSTAGRAM_PROFESSIONAL_SCOPES],
            tokenExpiresAt: null,
            metadata: {
              linkedPageId: page.id,
              linkedPageName: page.name,
              profilePictureUrl: ig.profile_picture_url ?? null,
            },
          });

          publicCandidates.push({
            externalAccountId: ig.id,
            displayName: ig.name || `@${ig.username || ig.id}`,
            subtitle: ig.username ? `@${ig.username} · Linked via ${page.name}` : `Linked via ${page.name}`,
            linkedPageId: page.id,
            linkedPageName: page.name,
          });
        }
      } else if (platform === 'whatsapp') {
        const phoneNumberId = String(payload.phoneNumberId ?? '').trim();
        const wabaId = String(payload.wabaId ?? '').trim();

        if (!phoneNumberId || !wabaId) {
          return jsonResponse(
            {
              error:
                'WhatsApp Embedded Signup did not return phone_number_id and waba_id. Complete the Meta signup flow or use the Sandbox Test Number verification fallback.',
            },
            400
          );
        }

        const verified = await verifyWhatsAppBusinessAsset({
          phoneNumberId,
          wabaId,
          accessToken: tokenResult.accessToken,
          graphVersion,
        });

        secretEntries.push({
          externalAccountId: verified.phoneNumberId,
          displayName: verified.verifiedName,
          phoneNumber: verified.displayPhoneNumber,
          wabaId: verified.wabaId,
          accessToken: tokenResult.accessToken,
          connectionMode: 'embedded_signup',
          grantedScopes: [...WHATSAPP_SCOPES],
          tokenExpiresAt,
          metadata: {
            wabaName: verified.wabaName ?? null,
            qualityRating: verified.qualityRating ?? null,
          },
        });

        publicCandidates.push({
          externalAccountId: verified.phoneNumberId,
          displayName: verified.verifiedName,
          subtitle: `${verified.displayPhoneNumber} · WABA ${verified.wabaId}`,
          phoneNumber: verified.displayPhoneNumber,
          wabaId: verified.wabaId,
        });
      }

      const encrypted = await encryptSecret(JSON.stringify(secretEntries), encryptionKey);
      const discoveryExpiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

      const { data: discoveryRow, error: discoveryError } = await service
        .from('oauth_pending_discoveries')
        .insert({
          workspace_id: workspaceId,
          user_id: user.userId,
          platform,
          encrypted_payload: encrypted.ciphertext,
          encryption_iv: encrypted.iv,
          candidates: publicCandidates,
          expires_at: discoveryExpiresAt,
        })
        .select('id')
        .single();

      if (discoveryError || !discoveryRow) {
        return jsonResponse({ error: 'Failed to store pending channel discovery' }, 500);
      }

      return jsonResponse({
        discoveryId: discoveryRow.id,
        platform,
        candidates: publicCandidates,
        expiresAt: discoveryExpiresAt,
      });
    }

    // 3. Confirm selected discovered assets and persist tokens server-side only
    if (action === 'confirm') {
      const discoveryId = String(payload.discoveryId ?? '');
      const selectedIds = Array.isArray(payload.selectedExternalIds)
        ? payload.selectedExternalIds.map((id) => String(id))
        : [];

      if (!discoveryId || selectedIds.length === 0) {
        return jsonResponse({ error: 'Select at least one asset to connect' }, 400);
      }

      const { data: discovery, error: fetchError } = await service
        .from('oauth_pending_discoveries')
        .select('*')
        .eq('id', discoveryId)
        .eq('workspace_id', workspaceId)
        .eq('user_id', user.userId)
        .is('consumed_at', null)
        .gt('expires_at', new Date().toISOString())
        .maybeSingle();

      if (fetchError || !discovery) {
        return jsonResponse({ error: 'Discovery session expired or already confirmed' }, 400);
      }

      await service
        .from('oauth_pending_discoveries')
        .update({ consumed_at: new Date().toISOString() })
        .eq('id', discoveryId);

      const decryptedJson = await decryptSecret(
        discovery.encrypted_payload,
        discovery.encryption_iv,
        encryptionKey
      );
      const allEntries = JSON.parse(decryptedJson) as DiscoverySecretEntry[];
      const chosen = allEntries.filter((entry) => selectedIds.includes(entry.externalAccountId));

      if (chosen.length === 0) {
        return jsonResponse({ error: 'None of the selected assets matched the discovery session' }, 400);
      }

      const savedAccounts: Array<Record<string, unknown>> = [];

      for (const entry of chosen) {
        const { data: account, error: upsertAccError } = await service
          .from('connected_accounts')
          .upsert(
            {
              workspace_id: workspaceId,
              platform: discovery.platform,
              external_account_id: entry.externalAccountId,
              display_name: entry.displayName,
              username: entry.username ?? null,
              phone_number: entry.phoneNumber ?? null,
              waba_id: entry.wabaId ?? null,
              page_id: entry.pageId ?? null,
              connection_mode: entry.connectionMode,
              status: 'active',
              granted_scopes: entry.grantedScopes,
              token_expires_at: entry.tokenExpiresAt,
              connected_by: user.userId,
              metadata: entry.metadata,
              updated_at: new Date().toISOString(),
            },
            { onConflict: 'workspace_id,platform,external_account_id' }
          )
          .select('*')
          .single();

        if (upsertAccError || !account) {
          throw new Error(`Failed to save connected account: ${upsertAccError?.message}`);
        }

        const encryptedToken = await encryptSecret(entry.accessToken, encryptionKey);

        const { error: credError } = await service.from('channel_credentials').upsert(
          {
            workspace_id: workspaceId,
            account_id: account.id,
            platform: discovery.platform,
            external_account_id: entry.externalAccountId,
            encrypted_access_token: encryptedToken.ciphertext,
            encryption_iv: encryptedToken.iv,
            encryption_version: 1,
            token_type: entry.connectionMode === 'embedded_signup' ? 'system_user' : 'page_long_lived',
            token_expires_at: entry.tokenExpiresAt,
            rotated_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'account_id' }
        );

        if (credError) {
          throw new Error(`Failed to store encrypted channel credentials: ${credError.message}`);
        }

        if (discovery.platform === 'facebook' && entry.pageId) {
          await subscribePageToWebhooks(entry.pageId, entry.accessToken, graphVersion);
        }

        await service.from('audit_logs').insert({
          workspace_id: workspaceId,
          actor_id: user.userId,
          action: 'connect_channel',
          target_type: 'connected_account',
          target_id: account.id,
          metadata: {
            platform: discovery.platform,
            externalAccountId: entry.externalAccountId,
            connectionMode: entry.connectionMode,
          },
        });

        savedAccounts.push(account);
      }

      return jsonResponse({ connected: savedAccounts });
    }

    // 4. Meta Sandbox Test Number Verification Fallback (WhatsApp Cloud API)
    if (action === 'verify_whatsapp_sandbox') {
      const phoneNumberId = String(payload.phoneNumberId ?? '').trim();
      const wabaId = String(payload.wabaId ?? '').trim();
      const accessToken = String(payload.accessToken ?? '').trim();

      if (!phoneNumberId || !wabaId || !accessToken) {
        return jsonResponse(
          { error: 'phoneNumberId, wabaId, and temporary Meta Sandbox access token are required.' },
          400
        );
      }

      const verified = await verifyWhatsAppBusinessAsset({
        phoneNumberId,
        wabaId,
        accessToken,
        graphVersion,
      });

      const { data: account, error: accError } = await service
        .from('connected_accounts')
        .upsert(
          {
            workspace_id: workspaceId,
            platform: 'whatsapp',
            external_account_id: verified.phoneNumberId,
            display_name: `${verified.verifiedName} (Sandbox)`,
            phone_number: verified.displayPhoneNumber,
            waba_id: verified.wabaId,
            connection_mode: 'sandbox_fallback',
            status: 'active',
            granted_scopes: [...WHATSAPP_SCOPES],
            connected_by: user.userId,
            metadata: {
              sandbox: true,
              wabaName: verified.wabaName ?? null,
              qualityRating: verified.qualityRating ?? null,
            },
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'workspace_id,platform,external_account_id' }
        )
        .select('*')
        .single();

      if (accError || !account) {
        return jsonResponse({ error: `Failed to persist sandbox account: ${accError?.message}` }, 500);
      }

      const encryptedToken = await encryptSecret(accessToken, encryptionKey);

      const { error: credError } = await service.from('channel_credentials').upsert(
        {
          workspace_id: workspaceId,
          account_id: account.id,
          platform: 'whatsapp',
          external_account_id: verified.phoneNumberId,
          encrypted_access_token: encryptedToken.ciphertext,
          encryption_iv: encryptedToken.iv,
          encryption_version: 1,
          token_type: 'sandbox_test_token',
          rotated_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'account_id' }
      );

      if (credError) {
        return jsonResponse({ error: `Failed to store credentials: ${credError.message}` }, 500);
      }

      await service.from('audit_logs').insert({
        workspace_id: workspaceId,
        actor_id: user.userId,
        action: 'verify_whatsapp_sandbox',
        target_type: 'connected_account',
        target_id: account.id,
        metadata: { phoneNumberId: verified.phoneNumberId, wabaId: verified.wabaId },
      });

      return jsonResponse({ account, verified });
    }

    // 5. Disconnect channel and purge server-side credential
    if (action === 'disconnect') {
      const accountId = String(payload.accountId ?? '');
      if (!accountId) {
        return jsonResponse({ error: 'accountId is required' }, 400);
      }

      await service
        .from('channel_credentials')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('account_id', accountId);

      const { error: updateError } = await service
        .from('connected_accounts')
        .update({ status: 'disconnected', updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId)
        .eq('id', accountId);

      if (updateError) {
        return jsonResponse({ error: updateError.message }, 500);
      }

      await service.from('audit_logs').insert({
        workspace_id: workspaceId,
        actor_id: user.userId,
        action: 'disconnect_channel',
        target_type: 'connected_account',
        target_id: accountId,
      });

      return jsonResponse({ ok: true });
    }

    return jsonResponse({ error: `Unsupported action: ${action}` }, 400);
  } catch (err) {
    if (err instanceof MetaApiError) {
      return jsonResponse(
        { error: err.message, metaCode: err.code, metaSubcode: err.subcode },
        err.status >= 400 && err.status < 500 ? err.status : 502
      );
    }
    const message = err instanceof Error ? err.message : 'Unexpected server error';
    if (message === 'UNAUTHORIZED') {
      return jsonResponse({ error: 'Valid Supabase session required' }, 401);
    }
    if (message === 'FORBIDDEN_WORKSPACE' || message === 'FORBIDDEN_ROLE') {
      return jsonResponse({ error: 'Admin or marketing role required for channel management' }, 403);
    }
    return jsonResponse({ error: message }, 500);
  }
});
