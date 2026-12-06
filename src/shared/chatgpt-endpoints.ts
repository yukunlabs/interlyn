/**
 * Sign in with ChatGPT endpoints. Shared by the background (OAuth, inference)
 * and the options page (it must request host permissions inside the click handler).
 */

export const REDIRECT_URI = 'http://127.0.0.1:1455/auth/callback';
export const API_RESOURCE = 'https://api.openai.com/v1';

export interface ChatGptEndpoints {
  issuer: string;
  authorize: string;
  token: string;
  discovery: string;
  revoke: string;
  api: string;
}

/** Production endpoints; `origin` replaces both hosts (unit tests only). */
export function chatGptEndpoints(origin?: string): ChatGptEndpoints {
  const auth = origin ?? 'https://auth.openai.com';
  return {
    issuer: auth,
    authorize: `${auth}/api/accounts/authorize`,
    token: `${auth}/api/accounts/oauth/token`,
    discovery: `${auth}/.well-known/openid-configuration`,
    revoke: `${auth}/api/accounts/oauth/revoke`,
    api: origin ? `${origin}/v1` : API_RESOURCE,
  };
}

/** Always the real OpenAI endpoints: no build or setting can point the sign-in elsewhere. */
export const CHATGPT_ENDPOINTS: ChatGptEndpoints = chatGptEndpoints();

/**
 * Host permissions the sign-in needs: the auth and API origins (no CORS from the service
 * worker) and the loopback host, so the background can see the callback URL in the tab.
 */
export function chatGptHostPermissions(endpoints: ChatGptEndpoints = CHATGPT_ENDPOINTS): string[] {
  const callback = new URL(REDIRECT_URI);
  return [
    ...new Set([
      `${new URL(endpoints.authorize).origin}/*`,
      `${new URL(endpoints.api).origin}/*`,
      `${callback.protocol}//${callback.hostname}/*`,
    ]),
  ];
}
