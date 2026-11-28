import { verifyMetaSignedRequest } from '../_shared/crypto.ts';
import { createServiceClient, getRequiredEnv } from '../_shared/supabase.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'GET') {
    const url = new URL(req.url);
    const code = url.searchParams.get('code') || 'unknown';
    return new Response(
      JSON.stringify({
        status: 'completed',
        confirmation_code: code,
        message: 'OmniConnect Meta data deletion request has been processed.',
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  }

  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 });
  }

  try {
    const appSecret = getRequiredEnv('META_APP_SECRET');
    const contentType = req.headers.get('content-type') || '';
    let signedRequest = '';

    if (contentType.includes('application/x-www-form-urlencoded') || contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      signedRequest = String(formData.get('signed_request') ?? '');
    } else {
      const body = (await req.json()) as Record<string, unknown>;
      signedRequest = String(body.signed_request ?? '');
    }

    const verified = await verifyMetaSignedRequest(signedRequest, appSecret);
    if (!verified || !verified.user_id) {
      return new Response(JSON.stringify({ error: 'Invalid signed_request' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    const confirmationCode = `del_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
    const appUrl = Deno.env.get('APP_URL')?.trim() || new URL(req.url).origin;
    const service = createServiceClient();

    // Mark matching external user records for deletion audit
    await service
      .from('conversations')
      .update({
        customer_name: 'Deleted User',
        customer_handle: null,
        metadata: { data_deletion_code: confirmationCode },
      })
      .eq('customer_external_id', String(verified.user_id));

    return new Response(
      JSON.stringify({
        url: `${appUrl}/data-deletion-status?code=${confirmationCode}`,
        confirmation_code: confirmationCode,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Data deletion failed' }),
      { status: 500, headers: { 'Content-Type': 'application/json' } }
    );
  }
});
