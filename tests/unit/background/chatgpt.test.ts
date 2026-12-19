// @vitest-environment node
/**
 * Sign in with ChatGPT (src/background/auth/chatgpt-auth.ts) and the plan-usage Responses
 * transport (src/background/engines/chatgpt-subscription.ts), against in-memory fakes.
 */
import { describe, expect, it, vi } from 'vitest';

import {
  createChatGptAuth,
  pkceChallenge,
  PLAN_SCOPE,
  RELOGIN_TEXT,
  SCOPES,
  type ChatGptAuth,
  type KeyValue,
} from '../../../src/background/auth/chatgpt-auth';
import {
  createChatGptTransport,
  modelIds,
} from '../../../src/background/engines/chatgpt-subscription';
import { EngineError } from '../../../src/background/engines/errors';
import type { ChatEvent, ChatRequest } from '../../../src/background/engines/types';
import { chatGptEndpoints, REDIRECT_URI } from '../../../src/shared/chatgpt-endpoints';
import type { Logger } from '../../../src/shared/log';

const silent: Logger = { info: () => {}, warn: () => {} };
const endpoints = chatGptEndpoints('https://auth.test');
const NOW = 1_800_000_000_000;

function memory(): KeyValue & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: (key) => Promise.resolve(structuredClone(data.get(key))),
    set: (key, value) => Promise.resolve(void data.set(key, structuredClone(value))),
    remove: (key) => Promise.resolve(void data.delete(key)),
  };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const b64url = (text: string) =>
  Buffer.from(text).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const jwt = (claims: object) =>
  `${b64url('{"alg":"RS256"}')}.${b64url(JSON.stringify(claims))}.sig`;

interface Call {
  url: string;
  form: URLSearchParams;
  redirect: RequestRedirect;
}

function setup(
  tokenResponse: (
    form: URLSearchParams,
    authorize: URL | undefined,
    signal: AbortSignal | null | undefined,
  ) => Response | Promise<Response>,
  discovery: Record<string, string> = {},
) {
  const local = memory();
  const session = memory();
  const calls: Call[] = [];
  let authorize: URL | undefined;
  const openTab = vi.fn((url: string) => {
    authorize = new URL(url);
    return Promise.resolve(7);
  });
  // Like Chrome: closing a tab fires tabs.onRemoved, which the background forwards unawaited.
  const closeTab = vi.fn((tabId: number): Promise<void> => {
    void auth.handleTabRemoved(tabId);
    return Promise.resolve();
  });
  const focusTab = vi.fn(() => Promise.resolve());
  const auth: ChatGptAuth = createChatGptAuth({
    local,
    session,
    endpoints,
    now: () => NOW,
    log: silent,
    requestTimeoutMs: 20,
    openTab,
    closeTab,
    focusTab,
    fetch: (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const form = new URLSearchParams(typeof init?.body === 'string' ? init.body : '');
      calls.push({ url, form, redirect: new Request(input, init).redirect });
      if (url === endpoints.discovery) return Promise.resolve(json(discovery));
      return Promise.resolve(tokenResponse(form, authorize, init?.signal));
    },
  });
  return { auth, local, session, calls, openTab, closeTab, focusTab, authorize: () => authorize! };
}

const signedInTokens = (authorize: URL | undefined, scope = SCOPES.join(' ')) =>
  json({
    access_token: 'at-1',
    refresh_token: 'rt-1',
    expires_in: 3600,
    scope,
    id_token: jwt({
      iss: endpoints.issuer,
      aud: 'oaiapp_1',
      nonce: authorize?.searchParams.get('nonce'),
      email: 'me@example.dev',
      exp: NOW / 1000 + 3600,
    }),
  });

const callback = (params: Record<string, string>) =>
  `${REDIRECT_URI}?${new URLSearchParams(params).toString()}`;

describe('Sign in with ChatGPT', () => {
  it('registers on first sign-in, exchanges the code with PKCE, then reuses the issued client', async () => {
    const t = setup((_form, authorize) => signedInTokens(authorize));
    await t.auth.beginSignIn({ returnTabId: 3 });

    const url = t.authorize();
    expect(`${url.origin}${url.pathname}`).toBe(endpoints.authorize);
    expect(url.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(url.searchParams.get('agent_name_hint')).toBe('Interlyn');
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT_URI);
    expect(url.searchParams.get('scope')?.split(' ')).toEqual([...SCOPES]);
    expect(url.searchParams.get('resource')).toBe('https://api.openai.com/v1');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const hostId = url.searchParams.get('ext_agent_host_id');
    expect(hostId).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    const pending = t.session.data.get('chatgpt-signin') as { verifier: string; state: string };
    expect(url.searchParams.get('code_challenge')).toBe(await pkceChallenge(pending.verifier));
    expect(await t.auth.status()).toEqual({ state: 'pending' });

    // Other tabs, other URLs and forged states are not ours.
    expect(await t.auth.handleNavigation(7, 'https://example.com/')).toBe(false);
    expect(await t.auth.handleNavigation(9, callback({ code: 'c', state: pending.state }))).toBe(
      false,
    );
    expect(await t.auth.handleNavigation(7, callback({ code: 'c', state: 'forged' }))).toBe(false);

    const done = callback({ code: 'code-1', state: pending.state, client_id: 'oaiapp_1' });
    expect(await t.auth.handleNavigation(7, done)).toBe(true);
    expect(await t.auth.handleNavigation(7, done)).toBe(false); // reported twice: handled once
    expect(t.closeTab).toHaveBeenCalledWith(7);
    expect(t.focusTab).toHaveBeenCalledWith(3);

    const exchange = t.calls.find((c) => c.url === endpoints.token)!;
    expect(exchange.redirect).toBe('error');
    expect(Object.fromEntries(exchange.form)).toEqual({
      grant_type: 'authorization_code',
      client_id: 'oaiapp_1',
      code: 'code-1',
      code_verifier: pending.verifier,
      redirect_uri: REDIRECT_URI,
      resource: 'https://api.openai.com/v1',
    });
    expect(await t.auth.status()).toEqual({
      state: 'signed-in',
      email: 'me@example.dev',
      planUsage: true,
    });
    expect(await t.auth.problem()).toBeNull();
    expect(await t.auth.accessToken()).toBe('at-1');

    // Later sign-ins reuse the issued client and the same host id; no registration hint.
    await t.auth.beginSignIn();
    expect(t.authorize().searchParams.get('client_id')).toBe('oaiapp_1');
    expect(t.authorize().searchParams.get('agent_name_hint')).toBeNull();
    expect(t.authorize().searchParams.get('ext_agent_host_id')).toBe(hostId);
  });

  const pendingState = (t: ReturnType<typeof setup>) =>
    (t.session.data.get('chatgpt-signin') as { state: string }).state;

  it('stays pending while the code is exchanged, though its own tab just closed', async () => {
    const seen: unknown[] = [];
    const t = setup(async (_form, authorize) => {
      await Promise.resolve();
      seen.push(await t.auth.status());
      return signedInTokens(authorize);
    });
    await t.auth.beginSignIn();
    const state = pendingState(t);
    await t.auth.handleNavigation(7, callback({ code: 'c', state, client_id: 'oaiapp_1' }));
    expect(seen).toEqual([{ state: 'pending' }]);
    expect(await t.auth.status()).toMatchObject({ state: 'signed-in' });
  });

  it('reports a tab the reader closed', async () => {
    const t = setup(() => json({}));
    await t.auth.beginSignIn();
    await t.auth.handleTabRemoved(7);
    expect(await t.auth.status()).toMatchObject({
      state: 'signed-out',
      problem: expect.stringContaining('closed') as string,
    });
  });

  it('shows a new authorization as pending while signed in without plan usage', async () => {
    const t = setup((_f, authorize) => signedInTokens(authorize, 'openid profile email'));
    await t.auth.beginSignIn();
    const state = pendingState(t);
    await t.auth.handleNavigation(7, callback({ code: 'c', state, client_id: 'oaiapp_1' }));
    await t.auth.beginSignIn({ consent: true });
    expect(await t.auth.status()).toEqual({ state: 'pending' });
    await t.auth.handleTabRemoved(7);
    expect(await t.auth.status()).toMatchObject({ state: 'signed-in', planUsage: false });
  });

  it('is not left pending when the authorization tab cannot open', async () => {
    const t = setup(() => json({}));
    t.openTab.mockRejectedValueOnce(new Error('no window'));
    await expect(t.auth.beginSignIn()).rejects.toThrow('no window');
    expect(await t.auth.status()).toEqual({ state: 'signed-out' });
  });

  it('rejects an ID token issued for another sign-in, and reports a cancelled consent', async () => {
    const t = setup(() =>
      json({
        access_token: 'at',
        id_token: jwt({ iss: endpoints.issuer, aud: 'oaiapp_1', nonce: 'someone-else' }),
      }),
    );
    await t.auth.beginSignIn();
    let { state } = t.session.data.get('chatgpt-signin') as { state: string };
    await t.auth.handleNavigation(7, callback({ code: 'c', state, client_id: 'oaiapp_1' }));
    const status = await t.auth.status();
    expect(status.state === 'signed-out' && status.problem).toBeTruthy();
    expect(await t.auth.accessToken().catch((e: unknown) => e)).toBeInstanceOf(EngineError);

    await t.auth.beginSignIn();
    ({ state } = t.session.data.get('chatgpt-signin') as { state: string });
    await t.auth.handleNavigation(7, callback({ error: 'access_denied', state }));
    expect(await t.auth.status()).toEqual({
      state: 'signed-out',
      problem: 'You canceled sign-in on the authorization page.',
    });
  });

  it('rejects an ID token without an expiry', async () => {
    const t = setup((_form, authorize) =>
      json({
        access_token: 'at',
        id_token: jwt({
          iss: endpoints.issuer,
          aud: 'oaiapp_1',
          nonce: authorize?.searchParams.get('nonce'),
        }),
      }),
    );
    await t.auth.beginSignIn();
    const state = pendingState(t);
    await t.auth.handleNavigation(7, callback({ code: 'c', state, client_id: 'oaiapp_1' }));
    expect(await t.auth.status()).toMatchObject({ state: 'signed-out' });
  });

  it('flags a sign-in without the plan-usage scope', async () => {
    const t = setup((_f, authorize) => signedInTokens(authorize, 'openid profile email'));
    await t.auth.beginSignIn();
    const { state } = t.session.data.get('chatgpt-signin') as { state: string };
    await t.auth.handleNavigation(7, callback({ code: 'c', state, client_id: 'oaiapp_1' }));
    expect(await t.auth.status()).toMatchObject({ state: 'signed-in', planUsage: false });
    expect(await t.auth.problem()).toContain('subscription usage');
    await expect(t.auth.accessToken()).rejects.toMatchObject({ kind: 'auth' });
  });

  function signedIn(
    refresh: Parameters<typeof setup>[0],
    expiresInMs: number,
    discovery?: Record<string, string>,
  ) {
    const t = setup(refresh, discovery);
    t.local.data.set('chatgpt-auth', {
      hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000',
      clientId: 'oaiapp_1',
      session: {
        accessToken: 'at-old',
        refreshToken: 'rt-old',
        expiresAt: NOW + expiresInMs,
        scopes: [...SCOPES],
      },
    });
    return t;
  }

  it('refreshes near expiry once for concurrent callers and stores the rotated token', async () => {
    const t = signedIn(
      () => json({ access_token: 'at-new', refresh_token: 'rt-new', expires_in: 3600 }),
      60_000, // inside the 5 min margin
    );
    const tokens = await Promise.all([t.auth.accessToken(), t.auth.accessToken()]);
    expect(tokens).toEqual(['at-new', 'at-new']);
    const refreshes = t.calls.filter((c) => c.form.get('grant_type') === 'refresh_token');
    expect(refreshes).toHaveLength(1);
    expect(refreshes[0]!.redirect).toBe('error');
    expect(refreshes[0]!.form.get('refresh_token')).toBe('rt-old');
    const stored = t.local.data.get('chatgpt-auth') as {
      session: { refreshToken: string; scopes: string[] };
    };
    expect(stored.session.refreshToken).toBe('rt-new');
    expect(stored.session.scopes).toContain(PLAN_SCOPE); // kept when the refresh omits scope
  });

  it('refreshes once for requests that were all refused with the same token', async () => {
    const t = signedIn(() => json({ access_token: 'at-new', refresh_token: 'rt-new' }), 3_600_000);
    expect(await t.auth.accessToken({ rejected: 'at-old' })).toBe('at-new');
    // A slower request of the same batch reports its 401 after the refresh finished.
    expect(await t.auth.accessToken({ rejected: 'at-old' })).toBe('at-new');
    expect(t.calls.filter((c) => c.form.get('grant_type') === 'refresh_token')).toHaveLength(1);
  });

  it('stays signed out when a refresh finishes after signing out', async () => {
    let answer!: (response: Response) => void;
    const t = signedIn(
      (form) =>
        form.get('grant_type') === 'refresh_token'
          ? new Promise<Response>((resolve) => (answer = resolve))
          : json({}),
      60_000,
    );
    const token = t.auth.accessToken().catch((e: unknown) => e);
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    await t.auth.signOut();
    answer(json({ access_token: 'at-new', refresh_token: 'rt-new' }));
    expect(await token).toMatchObject({ kind: 'auth' });
    expect(await t.auth.status()).toEqual({ state: 'signed-out' });
    // The token rotated after sign-out is not left usable at the provider.
    await vi.waitFor(() =>
      expect(t.calls.filter((c) => c.form.has('token')).map((c) => c.form.get('token'))).toEqual([
        'rt-old',
        'rt-new',
      ]),
    );
  });

  it('gives up on a sign-in service that never answers, then tries again', async () => {
    let hang = true;
    const t = signedIn(
      (_form, _authorize, signal) =>
        hang
          ? new Promise<Response>((_, reject) =>
              signal?.addEventListener('abort', () => reject(signal.reason as Error)),
            )
          : json({ access_token: 'at-new', refresh_token: 'rt-new' }),
      60_000,
    );
    await expect(t.auth.accessToken()).rejects.toMatchObject({ kind: 'network' });
    hang = false;
    expect(await t.auth.accessToken()).toBe('at-new');
  });

  it('registers again after the app registration expired', async () => {
    const t = signedIn(() => json({ error: 'invalid_client' }, 401), 60_000);
    await expect(t.auth.accessToken()).rejects.toMatchObject({ kind: 'auth' });
    await t.auth.beginSignIn();
    expect(t.authorize().searchParams.get('client_id')).toBe('dynamic_agent_client');
  });

  it('signs out locally when the refresh token is no longer valid', async () => {
    const t = signedIn(() => json({ error: 'refresh_token_reused' }, 400), 3_600_000);
    expect(await t.auth.accessToken()).toBe('at-old'); // not due yet: no refresh
    await expect(t.auth.accessToken({ rejected: 'at-old' })).rejects.toMatchObject({
      kind: 'auth',
      userText: RELOGIN_TEXT,
    });
    expect(await t.auth.status()).toEqual({ state: 'signed-out', problem: RELOGIN_TEXT });
  });

  it.each([
    [endpoints.issuer + '/revoke-session', endpoints.issuer + '/revoke-session'],
    ['https://other.example/revoke-session', endpoints.revoke],
  ])('revokes at the issuer when discovery returns %s', async (address, expected) => {
    const t = signedIn(() => json({}), 3_600_000, { revocation_endpoint: address });
    await t.auth.signOut();
    expect(t.calls.filter((c) => c.form.has('token')).map((c) => [c.url, c.redirect])).toEqual([
      [expected, 'error'],
    ]);
    expect(await t.auth.status()).toEqual({ state: 'signed-out' });
  });

  it('sign-out forgets the tokens, revokes the refresh token, keeps the app registration', async () => {
    const t = signedIn(() => new Response('', { status: 200 }), 3_600_000);
    await t.auth.signOut();
    const revoke = t.calls.find((c) => c.url === endpoints.revoke)!;
    expect(Object.fromEntries(revoke.form)).toEqual({
      token: 'rt-old',
      token_type_hint: 'refresh_token',
      client_id: 'oaiapp_1',
    });
    expect(t.local.data.get('chatgpt-auth')).toEqual({
      hostId: 'urn:uuid:00000000-0000-4000-8000-000000000000',
      clientId: 'oaiapp_1',
    });
    expect(await t.auth.status()).toEqual({ state: 'signed-out' });
  });
});

// ─── Transport ──────────────────────────────────────────────────────────────

const sse = (events: object[]) =>
  events.map((e) => `event: x\ndata: ${JSON.stringify(e)}\n\n`).join('');

const completed = (text: string) =>
  sse([
    { type: 'response.created' },
    ...[...text].map((delta) => ({ type: 'response.output_text.delta', delta })),
    {
      type: 'response.completed',
      response: {
        usage: {
          input_tokens: 900,
          output_tokens: 12,
          input_tokens_details: { cached_tokens: 800 },
        },
      },
    },
  ]);

const request = (model: string): ChatRequest => ({
  model,
  system: 'RULES',
  context: 'DOCUMENT',
  user: 'TASK',
  maxOutputTokens: 1000,
  purpose: 'translate',
});

function transport(responses: Array<() => Response>) {
  const bodies: Array<Record<string, unknown>> = [];
  const auths: string[] = [];
  const accessToken = vi.fn((options?: { rejected?: string }) =>
    Promise.resolve(options?.rejected === 'stale' ? 'fresh' : 'stale'),
  );
  const t = createChatGptTransport({
    apiBase: 'https://api.test/v1',
    accessToken,
    fetch: (_input, init) => {
      const body = typeof init?.body === 'string' ? init.body : '{}';
      bodies.push(JSON.parse(body) as Record<string, unknown>);
      auths.push(new Headers(init?.headers).get('authorization') ?? '');
      return Promise.resolve(responses.shift()!());
    },
  });
  return { t, bodies, auths, accessToken };
}

async function collect(stream: AsyncIterable<ChatEvent>) {
  let text = '';
  let usage: unknown;
  for await (const event of stream) {
    if (event.type === 'text') text += event.text;
    else usage = event.usage;
  }
  return { text, usage };
}

const signal = new AbortController().signal;
const ok = (body: string) => () =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });

describe('ChatGPT subscription transport', () => {
  it('keeps model discovery and translation requests on the registered API origin', async () => {
    const redirects: RequestRedirect[] = [];
    const t = createChatGptTransport({
      apiBase: 'https://api.test/v1',
      accessToken: () => Promise.resolve('session'),
      fetch: (input, init) => {
        const req = new Request(input, init);
        redirects.push(req.redirect);
        return Promise.resolve(
          req.method === 'GET' ? json({ data: [] }) : ok(completed('Hello'))(),
        );
      },
    });
    await t.listModels(signal);
    await collect(t.stream(request('gpt-test'), signal));
    expect(redirects).toEqual(['error', 'error']);
  });

  it('sends a plan-usage Responses request and streams text + usage', async () => {
    const { t, bodies, auths } = transport([ok(completed('Hello'))]);
    expect(await collect(t.stream(request('gpt-a'), signal))).toEqual({
      text: 'Hello',
      usage: { input: 900, output: 12, cached: 800 },
    });
    expect(auths).toEqual(['Bearer stale']);
    expect(bodies[0]).toEqual({
      model: 'gpt-a',
      instructions: 'RULES\n\nDOCUMENT',
      input: [{ role: 'user', content: 'TASK' }],
      stream: true,
      store: false,
      reasoning: { effort: 'low' },
    });
  });

  it('refreshes the token once on 401', async () => {
    const { t, auths } = transport([() => json({ detail: 'expired' }, 401), ok(completed('x'))]);
    await collect(t.stream(request('gpt-b'), signal));
    expect(auths).toEqual(['Bearer stale', 'Bearer fresh']);
  });

  it.each([
    [429, 'subscription_sharing_usage_limit_exceeded', 'quota'],
    [403, 'subscription_sharing_user_not_eligible', 'auth'],
    [503, 'subscription_sharing_usage_unavailable', 'server'],
  ])('maps HTTP %i %s to %s', async (status, code, kind) => {
    const { t } = transport([() => json({ error: { code, message: 'm' } }, status)]);
    const error = await collect(t.stream(request('gpt-c'), signal)).catch((e: unknown) => e);
    expect(error).toMatchObject({ kind, status });
  });

  it('drops `reasoning` for a model that rejects it, and remembers', async () => {
    const { t, bodies } = transport([
      () => json({ error: { message: 'Unsupported parameter', param: 'reasoning.effort' } }, 400),
      ok(completed('a')),
      ok(completed('b')),
    ]);
    await collect(t.stream(request('gpt-no-reasoning'), signal));
    await collect(t.stream(request('gpt-no-reasoning'), signal));
    expect(bodies.map((b) => 'reasoning' in b)).toEqual([true, false, false]);
  });

  it('asks for the least reasoning a model accepts for dictionary lookups', async () => {
    const rejected = (effort: string) => () =>
      json({ error: { message: `'${effort}' is not supported`, param: 'reasoning.effort' } }, 400);
    const { t, bodies } = transport([
      rejected('none'),
      ok(completed('a')), // 'minimal' accepted
      ok(completed('b')),
    ]);
    const lookup = { ...request('gpt-lookup'), purpose: 'lookup' as const };
    await collect(t.stream(lookup, signal));
    await collect(t.stream(lookup, signal));
    expect(bodies.map((b) => (b.reasoning as { effort?: string } | undefined)?.effort)).toEqual([
      'none',
      'minimal',
      'minimal', // remembered
    ]);
  });

  it('treats a stream without response.completed, or a failed response, as an error', async () => {
    const cut = transport([ok(sse([{ type: 'response.output_text.delta', delta: 'x' }]))]);
    await expect(collect(cut.t.stream(request('gpt-d'), signal))).rejects.toMatchObject({
      kind: 'server',
    });
    const failed = transport([
      ok(
        sse([
          {
            type: 'response.failed',
            response: {
              error: { code: 'subscription_sharing_usage_limit_exceeded', message: 'm' },
            },
          },
        ]),
      ),
    ]);
    await expect(collect(failed.t.stream(request('gpt-d'), signal))).rejects.toMatchObject({
      kind: 'quota',
    });
  });

  it.each([
    ['rate_limit_exceeded', 'rate_limit'],
    ['context_length_exceeded', 'bad_request'],
    ['invalid_prompt', 'refusal'],
    ['server_error', 'server'],
  ])('classifies %s inside a stream as %s', async (code, kind) => {
    const error = { code, message: 'x' };
    for (const event of [
      { type: 'response.failed', response: { error } },
      { type: 'error', ...error },
    ]) {
      const { t } = transport([ok(sse([event]))]);
      await expect(collect(t.stream(request('gpt-d'), signal))).rejects.toMatchObject({ kind });
    }
  });

  it('lists the models marked for display', () => {
    expect(
      modelIds({
        models: [
          { slug: 'gpt-a', visibility: 'list' },
          { slug: 'gpt-hidden', visibility: 'hide' },
          { slug: 'gpt-b', visibility: 'list' },
        ],
      }),
    ).toEqual(['gpt-a', 'gpt-b']);
    expect(modelIds({ data: [{ id: 'x' }, { id: 'y' }] })).toEqual(['x', 'y']);
    expect(modelIds(null)).toEqual([]);
  });
});
