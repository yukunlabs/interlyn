/**
 * Sign in with ChatGPT to translate using an eligible ChatGPT subscription.
 *
 * Flow (OAuth 2.0 authorization code + PKCE, OpenID Connect):
 *   options page click ─► beginSignIn: fresh state / nonce / PKCE, persisted in storage.session
 *                     ─► a tab opens auth.openai.com/api/accounts/authorize
 *   user signs in     ─► OpenAI redirects the tab to http://127.0.0.1:1455/auth/callback?code=…
 *                        Nothing listens there (an extension cannot open a port): the background
 *                        sees the navigation (tabs.onUpdated + host permission for 127.0.0.1),
 *                        closes the tab and reads the authorization code from the URL.
 *                     ─► code + verifier exchanged at /oauth/token (form-encoded)
 *   every request     ─► accessToken(): refreshed 5 min before expiry, one refresh at a time
 *                        (refresh tokens rotate: a second concurrent refresh would be "reused")
 *
 * Registration is dynamic: the first sign-in sends client_id=dynamic_agent_client and OpenAI
 * returns the issued `oaiapp_…` id in the callback query; it is kept (also across sign-out) so
 * the app stays one entry in the user's ChatGPT settings, with its weekly cap.
 *
 * State survives service-worker restarts: pending sign-in in storage.session, tokens in
 * storage.local. Tokens stay out of sync, exports and logs.
 */

import { z } from 'zod';

import type { Logger } from '../../shared/log';
import {
  API_RESOURCE,
  CHATGPT_ENDPOINTS,
  REDIRECT_URI,
  type ChatGptEndpoints,
} from '../../shared/chatgpt-endpoints';
import type { ChatGptStatus } from '../../shared/messages';
import { EngineError } from '../engines/errors';
import { createProviderFetch } from '../engines/provider-fetch';

const AGENT_NAME = 'Interlyn';
export const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
export const SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'resource.invoke',
  PLAN_SCOPE,
] as const;
const FIRST_RUN_CLIENT_ID = 'dynamic_agent_client';

const SIGN_IN_TTL_MS = 10 * 60_000;
const REFRESH_MARGIN_MS = 5 * 60_000;
/** Refreshes are shared by every request, so one that never answers would block them all. */
const REQUEST_TIMEOUT_MS = 30_000;
const AUTH_KEY = 'chatgpt-auth';
const PENDING_KEY = 'chatgpt-signin';

export interface KeyValue {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
}

const sessionSchema = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().optional(),
  expiresAt: z.number(),
  earliestRefreshAt: z.number().optional(),
  scopes: z.array(z.string()),
  email: z.string().optional(),
  idToken: z.string().optional(),
});
type Session = z.infer<typeof sessionSchema>;

const storedSchema = z.object({
  /** Opaque per-install host id (`urn:uuid:…`), sent as ext_agent_host_id. */
  hostId: z.string(),
  /** Issued `oaiapp_…` client id, reused for later sign-ins. */
  clientId: z.string().optional(),
  session: sessionSchema.optional(),
  /** Why the user has to sign in again (shown in the options page). */
  problem: z.string().optional(),
});
type Stored = z.infer<typeof storedSchema>;

const pendingSchema = z.object({
  state: z.string(),
  nonce: z.string(),
  verifier: z.string(),
  clientId: z.string(),
  createdAt: z.number(),
  tabId: z.number().optional(),
  returnTabId: z.number().optional(),
  /** Set when the attempt ended without signing in. */
  error: z.string().optional(),
});
type Pending = z.infer<typeof pendingSchema>;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().optional(),
  id_token: z.string().optional(),
  expires_in: z.number().optional(),
  scope: z.string().optional(),
  earliest_refresh_at: z.union([z.number(), z.string()]).optional(),
});

export type { ChatGptStatus };

export interface ChatGptAuthDeps {
  local: KeyValue;
  session: KeyValue;
  endpoints?: ChatGptEndpoints;
  fetch?: typeof fetch;
  now?: () => number;
  requestTimeoutMs?: number;
  /** Opens the authorization page; returns the tab id. */
  openTab(url: string): Promise<number>;
  closeTab(tabId: number): Promise<void>;
  focusTab?(tabId: number): Promise<void>;
  log: Logger;
}

// ─── Small helpers ─────────────────────────────────────────────────────────

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomToken(bytes = 32): string {
  return base64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Payload of a JWT, without signature verification (see validateIdToken). */
function jwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    const padded = part.replace(/-/g, '+').replace(/_/g, '/');
    const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * OpenID Connect Core, section 3.1.3.7: an ID token received directly from the token endpoint over TLS may be
 * trusted without checking its signature; issuer, audience, expiry and nonce are still checked.
 */
function validateIdToken(
  idToken: string,
  expected: { issuer: string; clientId: string; nonce: string; now: number },
): { ok: true; email?: string } | { ok: false; reason: string } {
  const claims = jwtPayload(idToken);
  if (!claims) return { ok: false, reason: 'unreadable id_token' };
  if (claims.iss !== expected.issuer && claims.iss !== `${expected.issuer}/`)
    return { ok: false, reason: 'issuer mismatch' };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(expected.clientId)) return { ok: false, reason: 'audience mismatch' };
  if (claims.nonce !== expected.nonce) return { ok: false, reason: 'nonce mismatch' };
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < expected.now - 60_000)
    return { ok: false, reason: 'id_token expired' };
  return { ok: true, ...(typeof claims.email === 'string' ? { email: claims.email } : {}) };
}

function toEpochMs(value: number | string | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'number') return value < 1e12 ? value * 1000 : value;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Terminal refresh errors (the grant is gone: sign in again). */
const TERMINAL_REFRESH_ERRORS = new Set([
  'invalid_grant',
  'invalid_refresh_token',
  'token_expired',
  'refresh_token_expired',
  'refresh_token_invalidated',
  'refresh_token_reused',
]);
/** The issued client id no longer works: the next sign-in has to register again. */
const REGISTRATION_ERRORS = new Set(['invalid_client', 'unauthorized_client']);

export const RELOGIN_TEXT = 'Your ChatGPT sign-in has expired. Sign in again in Settings.';
const NOT_SIGNED_IN_TEXT = 'Open Settings and select "Continue with ChatGPT".';
const NO_PLAN_SCOPE_TEXT =
  'Sign out in Settings, then sign in again and allow subscription usage on the ChatGPT authorization page.';

// ─── The auth service ──────────────────────────────────────────────────────

export interface ChatGptAuth {
  readonly endpoints: ChatGptEndpoints;
  /** Starts a sign-in: opens the authorization tab. */
  beginSignIn(options?: { consent?: boolean; returnTabId?: number }): Promise<void>;
  /** Feed every tab URL change here; returns true if it was our callback. */
  handleNavigation(tabId: number, url: string): Promise<boolean>;
  /** The authorization tab was closed by the user. */
  handleTabRemoved(tabId: number): Promise<void>;
  status(): Promise<ChatGptStatus>;
  /** An explanation if subscription translation is unavailable, or null. */
  problem(): Promise<string | null>;
  /**
   * A valid access token with the plan scope; throws EngineError('auth') otherwise. `rejected` is
   * the token the API just refused: it is refreshed unless that already happened.
   */
  accessToken(options?: { rejected?: string }): Promise<string>;
  signOut(): Promise<void>;
}

export function createChatGptAuth(deps: ChatGptAuthDeps): ChatGptAuth {
  const endpoints = deps.endpoints ?? CHATGPT_ENDPOINTS;
  const doFetch = createProviderFetch(endpoints.issuer, deps.fetch);
  const now = deps.now ?? (() => Date.now());
  const timeout = () => AbortSignal.timeout(deps.requestTimeoutMs ?? REQUEST_TIMEOUT_MS);
  const log = deps.log;

  const load = async (): Promise<Stored> => {
    const parsed = storedSchema.safeParse(await deps.local.get(AUTH_KEY));
    if (parsed.success) return parsed.data;
    const fresh: Stored = { hostId: `urn:uuid:${crypto.randomUUID()}` };
    await deps.local.set(AUTH_KEY, fresh);
    return fresh;
  };
  const save = (stored: Stored) => deps.local.set(AUTH_KEY, stored);

  const loadPending = async (): Promise<Pending | null> => {
    const parsed = pendingSchema.safeParse(await deps.session.get(PENDING_KEY));
    return parsed.success ? parsed.data : null;
  };
  const isLive = (pending: Pending): boolean =>
    !pending.error && now() - pending.createdAt < SIGN_IN_TTL_MS;
  const failPending = async (pending: Pending, error: string) => {
    await deps.session.set(PENDING_KEY, { ...pending, error });
  };
  const forgetRegistration = async () => {
    const { clientId: _dropped, ...rest } = await load();
    await save(rest);
  };

  const postForm = async (url: string, form: Record<string, string>): Promise<Response> => {
    try {
      return await doFetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: new URLSearchParams(form).toString(),
        signal: timeout(),
      });
    } catch (error) {
      throw new EngineError('network', error instanceof Error ? error.message : String(error), {
        userText: 'Could not reach ChatGPT sign-in at auth.openai.com. Check your connection.',
      });
    }
  };

  const oauthError = async (response: Response): Promise<{ code: string; description: string }> => {
    try {
      const body = (await response.json()) as Record<string, unknown>;
      const code = typeof body.error === 'string' ? body.error : `http_${response.status}`;
      const description =
        typeof body.error_description === 'string' ? body.error_description.slice(0, 200) : '';
      return { code, description };
    } catch {
      return { code: `http_${response.status}`, description: '' };
    }
  };

  const sessionFrom = (body: z.infer<typeof tokenResponseSchema>, previous?: Session): Session => ({
    accessToken: body.access_token,
    ...(body.refresh_token
      ? { refreshToken: body.refresh_token }
      : previous?.refreshToken
        ? { refreshToken: previous.refreshToken }
        : {}),
    expiresAt: now() + (body.expires_in ?? 3600) * 1000,
    ...(toEpochMs(body.earliest_refresh_at) !== undefined
      ? { earliestRefreshAt: toEpochMs(body.earliest_refresh_at)! }
      : {}),
    scopes: body.scope ? body.scope.split(/\s+/).filter(Boolean) : (previous?.scopes ?? []),
    ...(previous?.email ? { email: previous.email } : {}),
    ...(body.id_token
      ? { idToken: body.id_token }
      : previous?.idToken
        ? { idToken: previous.idToken }
        : {}),
  });

  // ── Sign-in ──

  const beginSignIn: ChatGptAuth['beginSignIn'] = async (options = {}) => {
    const stored = await load();
    const verifier = randomToken(48);
    const pending: Pending = {
      state: randomToken(),
      nonce: randomToken(),
      verifier,
      clientId: stored.clientId ?? FIRST_RUN_CLIENT_ID,
      createdAt: now(),
      ...(options.returnTabId !== undefined ? { returnTabId: options.returnTabId } : {}),
    };
    const url = new URL(endpoints.authorize);
    const params: Record<string, string> = {
      client_id: pending.clientId,
      redirect_uri: REDIRECT_URI,
      response_type: 'code',
      scope: SCOPES.join(' '),
      resource: API_RESOURCE,
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: await pkceChallenge(verifier),
      code_challenge_method: 'S256',
      ext_agent_host_id: stored.hostId,
    };
    if (!stored.clientId) params.agent_name_hint = AGENT_NAME; // initial registration only
    if (options.consent) params.prompt = 'consent';
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);

    await deps.session.set(PENDING_KEY, pending);
    const tabId = await deps.openTab(url.toString()).catch(async (error: unknown) => {
      await deps.session.remove(PENDING_KEY);
      throw error;
    });
    // The callback may already have been handled if the redirect was instant.
    const current = await loadPending();
    if (current?.state === pending.state && current.tabId === undefined && !current.error)
      await deps.session.set(PENDING_KEY, { ...current, tabId });
    log.info('chatgpt sign-in started', { registered: Boolean(stored.clientId) });
  };

  const exchange = async (pending: Pending, code: string, clientId: string) => {
    const response = await postForm(endpoints.token, {
      grant_type: 'authorization_code',
      client_id: clientId,
      code,
      code_verifier: pending.verifier,
      redirect_uri: REDIRECT_URI,
      resource: API_RESOURCE,
    });
    if (!response.ok) {
      const { code: errorCode } = await oauthError(response);
      log.warn('chatgpt code exchange failed', { status: response.status, error: errorCode });
      if (REGISTRATION_ERRORS.has(errorCode)) await forgetRegistration();
      return { ok: false as const, reason: `Token exchange failed (${errorCode}).` };
    }
    const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      return { ok: false as const, reason: 'The sign-in service returned an invalid token.' };
    let session = sessionFrom(parsed.data);
    if (parsed.data.id_token) {
      const check = validateIdToken(parsed.data.id_token, {
        issuer: endpoints.issuer,
        clientId,
        nonce: pending.nonce,
        now: now(),
      });
      if (!check.ok) {
        log.warn('chatgpt id_token rejected', { reason: check.reason });
        return {
          ok: false as const,
          reason: 'The sign-in response could not be verified. Try again.',
        };
      }
      if (check.email) session = { ...session, email: check.email };
    }
    return { ok: true as const, session };
  };

  const handled = new Set<string>();
  const handleNavigation: ChatGptAuth['handleNavigation'] = async (tabId, rawUrl) => {
    if (!rawUrl.startsWith(REDIRECT_URI)) return false;
    const pending = await loadPending();
    if (!pending || !isLive(pending)) return false;
    if (pending.tabId !== undefined && pending.tabId !== tabId) return false;
    const url = new URL(rawUrl);
    if (url.searchParams.get('state') !== pending.state) return false; // not our attempt
    // tabs.onUpdated can report the same URL more than once: handle each attempt once.
    if (handled.has(pending.state)) return true;
    handled.add(pending.state);

    // From here on the attempt is consumed, whatever the outcome.
    await deps.closeTab(tabId).catch(() => {});
    if (pending.returnTabId !== undefined)
      await deps.focusTab?.(pending.returnTabId).catch(() => {});

    const error = url.searchParams.get('error');
    if (error) {
      log.warn('chatgpt authorization denied', { error });
      const text =
        error === 'access_denied'
          ? 'You canceled sign-in on the authorization page.'
          : REGISTRATION_ERRORS.has(error)
            ? 'The app registration has expired. Select Sign in again.'
            : `Authorization failed (${error}).`;
      if (REGISTRATION_ERRORS.has(error)) await forgetRegistration();
      await failPending(pending, text);
      return true;
    }
    const code = url.searchParams.get('code');
    if (!code) {
      await failPending(pending, 'The authorization callback is missing its code.');
      return true;
    }
    const clientId = url.searchParams.get('client_id') ?? pending.clientId;
    if (clientId === FIRST_RUN_CLIENT_ID) {
      await failPending(pending, 'The authorization callback is missing the client ID.');
      return true;
    }
    const result = await exchange(pending, code, clientId).catch((e: unknown) => ({
      ok: false as const,
      reason: e instanceof EngineError && e.userText ? e.userText : String(e),
    }));
    if (!result.ok) {
      await failPending(pending, result.reason);
      return true;
    }
    const stored = await load();
    const { problem: _cleared, ...rest } = stored;
    await save({ ...rest, clientId, session: result.session });
    await deps.session.remove(PENDING_KEY);
    log.info('chatgpt signed in', { planUsage: result.session.scopes.includes(PLAN_SCOPE) });
    return true;
  };

  const handleTabRemoved: ChatGptAuth['handleTabRemoved'] = async (tabId) => {
    const pending = await loadPending();
    // Once the callback arrived we close the tab ourselves; the code exchange is still running.
    if (!pending || handled.has(pending.state)) return;
    if (isLive(pending) && pending.tabId === tabId)
      await failPending(pending, 'The sign-in tab was closed before sign-in finished.');
  };

  // ── Status ──

  const status: ChatGptAuth['status'] = async () => {
    const [stored, pending] = [await load(), await loadPending()];
    // Also while signed in: authorizing again for plan usage.
    if (pending && isLive(pending)) return { state: 'pending' };
    if (stored.session) {
      return {
        state: 'signed-in',
        ...(stored.session.email ? { email: stored.session.email } : {}),
        planUsage: stored.session.scopes.includes(PLAN_SCOPE),
      };
    }
    const problem = pending?.error ?? stored.problem;
    return { state: 'signed-out', ...(problem ? { problem } : {}) };
  };

  const problem: ChatGptAuth['problem'] = async () => {
    const stored = await load();
    if (!stored.session) return stored.problem ?? NOT_SIGNED_IN_TEXT;
    if (!stored.session.scopes.includes(PLAN_SCOPE)) return NO_PLAN_SCOPE_TEXT;
    return null;
  };

  // ── Tokens ──

  let refreshing: Promise<Session> | null = null;

  /** Best effort: the grant also ends on its own, and in ChatGPT's settings. */
  const revoke = async (refreshToken: string, clientId: string) => {
    let revokeUrl = endpoints.revoke;
    try {
      const response = await doFetch(endpoints.discovery, { signal: timeout() });
      const discovery = (await response.json()) as { revocation_endpoint?: unknown };
      if (typeof discovery.revocation_endpoint === 'string') {
        const endpoint = new URL(discovery.revocation_endpoint);
        if (endpoint.origin === new URL(endpoints.issuer).origin) revokeUrl = endpoint.href;
      }
    } catch {
      // fall back to the documented path
    }
    const response = await postForm(revokeUrl, {
      token: refreshToken,
      token_type_hint: 'refresh_token',
      client_id: clientId,
    }).catch(() => null);
    log.info('chatgpt grant revoked', { revoked: response?.ok ?? false });
  };

  const isCurrent = (stored: Stored, session: Session) =>
    stored.session?.accessToken === session.accessToken;

  /** Ends `session` unless the reader already signed out or in again meanwhile. */
  const signOutLocally = async (session: Session, reason: string) => {
    const stored = await load();
    if (!isCurrent(stored, session)) return;
    const { session: _dropped, ...rest } = stored;
    await save({ ...rest, problem: reason });
  };

  const refresh = async (session: Session, clientId: string): Promise<Session> => {
    if (!session.refreshToken) {
      await signOutLocally(session, RELOGIN_TEXT);
      throw new EngineError('auth', 'no refresh token', { userText: RELOGIN_TEXT });
    }
    const response = await postForm(endpoints.token, {
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: session.refreshToken,
      resource: API_RESOURCE,
    });
    if (!response.ok) {
      const { code } = await oauthError(response);
      log.warn('chatgpt token refresh failed', { status: response.status, error: code });
      const unregistered = REGISTRATION_ERRORS.has(code);
      if (unregistered || TERMINAL_REFRESH_ERRORS.has(code) || response.status === 401) {
        await signOutLocally(session, RELOGIN_TEXT);
        if (unregistered) await forgetRegistration();
        throw new EngineError('auth', `refresh failed: ${code}`, { userText: RELOGIN_TEXT });
      }
      throw new EngineError(response.status >= 500 ? 'server' : 'auth', `refresh failed: ${code}`, {
        status: response.status,
        userText: 'The ChatGPT sign-in service is temporarily unavailable. Try again later.',
      });
    }
    const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success)
      throw new EngineError('server', 'bad refresh response', {
        userText: 'The ChatGPT sign-in service returned an invalid token.',
      });
    const next = sessionFrom(parsed.data, session);
    const stored = await load();
    if (!isCurrent(stored, session)) {
      // Signed out while this was in flight: the tokens it just got must not outlive that.
      if (next.refreshToken) void revoke(next.refreshToken, clientId);
      if (stored.session) return stored.session;
      throw new EngineError('auth', 'signed out', { userText: NOT_SIGNED_IN_TEXT });
    }
    await save({ ...stored, session: next }); // replace everything together (rotation)
    log.info('chatgpt token refreshed');
    return next;
  };

  const accessToken: ChatGptAuth['accessToken'] = async (options = {}) => {
    const stored = await load();
    const session = stored.session;
    if (!session || !stored.clientId)
      throw new EngineError('auth', 'not signed in', {
        userText: stored.problem ?? NOT_SIGNED_IN_TEXT,
      });
    if (!session.scopes.includes(PLAN_SCOPE))
      throw new EngineError('auth', 'plan scope not granted', { userText: NO_PLAN_SCOPE_TEXT });
    const t = now();
    const due =
      options.rejected === session.accessToken ||
      (t >= session.expiresAt - REFRESH_MARGIN_MS &&
        (session.earliestRefreshAt === undefined || t >= session.earliestRefreshAt)) ||
      t >= session.expiresAt;
    if (!due) return session.accessToken;
    refreshing ??= refresh(session, stored.clientId).finally(() => {
      refreshing = null;
    });
    return (await refreshing).accessToken;
  };

  // ── Sign-out ──

  const signOut: ChatGptAuth['signOut'] = async () => {
    const stored = await load();
    const session = stored.session;
    const { session: _dropped, problem: _p, ...rest } = stored;
    await save(rest); // local sign-out first: never leave tokens behind because revoke failed
    await deps.session.remove(PENDING_KEY);
    if (!session?.refreshToken || !stored.clientId) return;
    await revoke(session.refreshToken, stored.clientId);
  };

  return {
    endpoints,
    beginSignIn,
    handleNavigation,
    handleTabRemoved,
    status,
    problem,
    accessToken,
    signOut,
  };
}
