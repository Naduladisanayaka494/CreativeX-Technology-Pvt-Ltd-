declare global {
  interface Window {
    FB?: {
      init: (params: {
        appId: string;
        autoLogAppEvents: boolean;
        xfbml: boolean;
        version: string;
      }) => void;
      login: (
        callback: (response: {
          authResponse?: { code?: string };
          status?: string;
        }) => void,
        options: Record<string, unknown>
      ) => void;
    };
    fbAsyncInit?: () => void;
  }
}

export interface WhatsAppEmbeddedSignupResult {
  code: string;
  phoneNumberId: string;
  wabaId: string;
}

let sdkLoadPromise: Promise<NonNullable<Window['FB']>> | null = null;

export function loadFacebookSdk(appId: string, version: string): Promise<NonNullable<Window['FB']>> {
  if (!appId) {
    return Promise.reject(new Error('META_APP_ID is not configured for Facebook JS SDK.'));
  }

  if (window.FB) {
    window.FB.init({
      appId,
      autoLogAppEvents: true,
      xfbml: false,
      version,
    });
    return Promise.resolve(window.FB);
  }

  if (sdkLoadPromise) {
    return sdkLoadPromise;
  }

  sdkLoadPromise = new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      if (!window.FB) {
        reject(new Error('Facebook JS SDK failed to initialize.'));
        return;
      }
      window.FB.init({
        appId,
        autoLogAppEvents: true,
        xfbml: false,
        version,
      });
      resolve(window.FB);
    };

    const script = document.createElement('script');
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.onerror = () => {
      sdkLoadPromise = null;
      reject(new Error('Could not load https://connect.facebook.net/en_US/sdk.js'));
    };
    document.body.appendChild(script);
  });

  return sdkLoadPromise;
}

export async function launchWhatsAppEmbeddedSignup(params: {
  appId: string;
  graphVersion: string;
  configId: string;
}): Promise<WhatsAppEmbeddedSignupResult> {
  if (!params.configId) {
    throw new Error(
      'META_WA_EMBEDDED_CONFIG_ID is not configured. Add your Meta Embedded Signup Configuration ID or use the Sandbox Test Number verification fallback below.'
    );
  }

  const fb = await loadFacebookSdk(params.appId, params.graphVersion);

  return new Promise<WhatsAppEmbeddedSignupResult>((resolve, reject) => {
    let capturedPhoneNumberId = '';
    let capturedWabaId = '';
    let capturedCode = '';
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', handleSessionMessage);
    };

    const tryFinish = () => {
      if (settled) return;
      if (capturedCode && capturedPhoneNumberId && capturedWabaId) {
        settled = true;
        cleanup();
        resolve({
          code: capturedCode,
          phoneNumberId: capturedPhoneNumberId,
          wabaId: capturedWabaId,
        });
      }
    };

    const handleSessionMessage = (event: MessageEvent) => {
      if (
        event.origin !== 'https://www.facebook.com' &&
        event.origin !== 'https://web.facebook.com'
      ) {
        return;
      }
      try {
        const parsed =
          typeof event.data === 'string'
            ? (JSON.parse(event.data) as Record<string, unknown>)
            : (event.data as Record<string, unknown>);
        if (parsed?.type !== 'WA_EMBEDDED_SIGNUP') return;

        if (parsed.event === 'FINISH' || parsed.event === 'FINISH_ONLY_WABA') {
          const data = parsed.data as Record<string, string> | undefined;
          capturedPhoneNumberId = data?.phone_number_id || capturedPhoneNumberId;
          capturedWabaId = data?.waba_id || capturedWabaId;
          tryFinish();
        } else if (parsed.event === 'CANCEL') {
          settled = true;
          cleanup();
          reject(new Error('WhatsApp Embedded Signup was cancelled before completion.'));
        }
      } catch {
        // Ignore non-JSON postMessages from other origins/extensions
      }
    };

    window.addEventListener('message', handleSessionMessage);

    fb.login(
      (response) => {
        if (response.authResponse?.code) {
          capturedCode = response.authResponse.code;
          if (capturedPhoneNumberId && capturedWabaId) {
            tryFinish();
          } else {
            // Give WA_EMBEDDED_SIGNUP message event a brief window to arrive
            setTimeout(() => {
              if (!settled) {
                settled = true;
                cleanup();
                resolve({
                  code: capturedCode,
                  phoneNumberId: capturedPhoneNumberId,
                  wabaId: capturedWabaId,
                });
              }
            }, 1500);
          }
        } else if (!settled) {
          settled = true;
          cleanup();
          reject(
            new Error(
              'Meta login did not return an authorization code. Ensure popups are allowed and your Meta App is configured for Embedded Signup.'
            )
          );
        }
      },
      {
        config_id: params.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: {
          setup: {},
          featureType: '',
          sessionInfoVersion: '3',
        },
      }
    );
  });
}
