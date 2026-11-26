// Sign in with ChatGPT for local open-source clients. No CLI or copied API key.
// https://developers.openai.com/siwc/token-sharing-open-source/sign-in
import { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const ISSUER = 'https://auth.openai.com';
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const RESOURCE = 'https://api.openai.com/v1';
const PLAN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPES = `openid profile email offline_access resource.invoke ${PLAN_SCOPE}`;
const PRIVATE = { mode: 0o600 };
const message = (code) => Object.assign(new Error(`ChatGPT authentication: ${code}`), { code });
export const authHome = (env = process.env) => env.CY_AGENT_HOME || join(env === process.env ? homedir() : env.HOME || env.USERPROFILE || join(tmpdir(), 'shisa-no-account'), '.cy-agent');
const folder = (home) => join(home, 'oauth');
const filename = (home) => join(folder(home), 'chatgpt.json');
const registrationFile = (home) => join(folder(home), 'chatgpt-registration.json');
const registration = (home) => {
  const r = parse(registrationFile(home));
  return r?.version === 1 && typeof r.clientId === 'string' && /^oaiapp_[A-Za-z0-9_-]{1,150}$/.test(r.clientId) ? r : null;
};
const OAUTH_ERRORS = new Set(['invalid_grant', 'invalid_client', 'invalid_scope', 'invalid_request', 'access_denied', 'server_error', 'temporarily_unavailable',
  'subscription_sharing_user_not_eligible', 'subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable',
  'subscription_sharing_unsupported_capability', 'subscription_sharing_route_not_supported', 'subscription_sharing_invalid_user',
  'subscription_sharing_user_unavailable', 'chatpass_v2_scope_not_authorized', 'chatpass_v2_invalid_authorization_context']);
const safeRequestId = (value) => typeof value === 'string' && /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|req_[A-Za-z0-9]{8,64})$/i.test(value) ? value : undefined;
const parse = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };
const record = (home) => {
  const r = parse(filename(home));
  return r?.version === 1 && typeof r.sessionId === 'string' && typeof r.clientId === 'string' ? r : null;
};
const privateDir = (home) => { mkdirSync(folder(home), { recursive: true, mode: 0o700 }); chmodSync(folder(home), 0o700); };
function atomic(file, value) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try { writeFileSync(temp, JSON.stringify(value), { ...PRIVATE, flag: 'wx' }); renameSync(temp, file); }
  finally { rmSync(temp, { force: true }); }
}

async function locked(home, fn, signal) {
  privateDir(home);
  const lock = join(folder(home), 'chatgpt.lock');
  const until = Date.now() + 40_000;
  for (;;) {
    signal?.throwIfAborted();
    try { mkdirSync(lock, { mode: 0o700 }); break; }
    catch (e) {
      if (e.code !== 'EEXIST') throw e;
      // Network operations have a 30s deadline. Recover a lock left by a crashed process.
      try { if (Date.now() - statSync(lock).mtimeMs > 120_000) { rmSync(lock, { recursive: true, force: true }); continue; } } catch { continue; }
      if (Date.now() >= until) throw message('busy');
      await delay(100, undefined, { signal });
    }
  }
  try { return await fn(); } finally { rmSync(lock, { recursive: true, force: true }); }
}

export function chatGptAccount(home = authHome()) {
  const r = record(home);
  return {
    connected: !!r && !r.revoked && r.scopes?.includes(PLAN_SCOPE) === true &&
      (typeof r.refreshToken === 'string' && !!r.refreshToken || typeof r.accessToken === 'string' && r.expiresAt > Date.now()),
    ...(typeof r?.email === 'string' ? { email: r.email } : {}),
  };
}

function hostId(home) {
  privateDir(home);
  const file = join(folder(home), 'host.json');
  const existing = parse(file)?.id;
  if (typeof existing === 'string' && /^urn:uuid:[\da-f-]{36}$/.test(existing)) return existing;
  const id = `urn:uuid:${randomUUID()}`;
  try { writeFileSync(file, JSON.stringify({ id }), { ...PRIVATE, flag: 'wx' }); return id; }
  catch (e) { if (e.code === 'EEXIST' && typeof parse(file)?.id === 'string') return parse(file).id; throw message('host configuration'); }
}

async function deadline(fn, signal, ms = 30_000) {
  signal?.throwIfAborted();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(message('timeout')), ms);
  const stop = () => ctl.abort(message('cancelled'));
  signal?.addEventListener('abort', stop, { once: true });
  const cut = new Promise((_, reject) => ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true }));
  try { return await Promise.race([fn(ctl.signal), cut]); }
  finally { clearTimeout(timer); signal?.removeEventListener('abort', stop); }
}

async function responseError(r) {
  // OAuth/API responses may echo credentials. Expose only known error codes.
  let code;
  try { const body = await r.json(); code = typeof body?.error === 'string' ? body.error : body?.error?.code; } catch { /* status only */ }
  const reason = OAUTH_ERRORS.has(code) ? code : `HTTP ${r.status}`;
  return Object.assign(message(reason), { status: r.status, requestId: safeRequestId(r.headers.get('x-request-id')) });
}

async function json(fetchImpl, url, init, signal) {
  return deadline(async (s) => {
    const r = await fetchImpl(url, { ...init, signal: s, redirect: 'error', credentials: 'omit' });
    if (!r.ok) throw await responseError(r);
    return r.json();
  }, signal);
}

async function verifiedIdentity(idToken, clientId, nonce, fetchImpl, signal) {
  const parts = typeof idToken === 'string' ? idToken.split('.') : [];
  if (parts.length !== 3) throw message('missing identity token');
  let header, claims;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url')); claims = JSON.parse(Buffer.from(parts[1], 'base64url')); }
  catch { throw message('invalid identity token'); }
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') throw message('identity algorithm');
  const metadata = await json(fetchImpl, `${ISSUER}/.well-known/openid-configuration`, {}, signal);
  let keysUrl;
  try { keysUrl = new URL(metadata.jwks_uri); } catch { throw message('identity configuration'); }
  if (metadata.issuer !== ISSUER || keysUrl.origin !== ISSUER) throw message('identity issuer');
  const jwks = await json(fetchImpl, keysUrl.href, {}, signal);
  const jwk = jwks.keys?.find((k) => k.kid === header.kid && k.kty === 'RSA' && (!k.alg || k.alg === 'RS256') && (!k.use || k.use === 'sig'));
  if (!jwk || !verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(parts[2], 'base64url'))) throw message('identity signature');
  const now = Date.now() / 1000;
  const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== ISSUER || !audience.includes(clientId) || (audience.length > 1 && claims.azp !== clientId) || (nonce !== undefined && claims.nonce !== nonce) ||
      typeof claims.exp !== 'number' || claims.exp <= now || typeof claims.sub !== 'string' || !claims.sub ||
      (typeof claims.nbf === 'number' && claims.nbf > now + 60) || (typeof claims.iat === 'number' && claims.iat > now + 60)) throw message('identity claims');
  return { subject: claims.sub, ...(typeof claims.email === 'string' ? { email: claims.email } : {}) };
}

function tokenFields(tokens, previous) {
  const scopes = typeof tokens.scope === 'string' ? tokens.scope.split(/\s+/).filter(Boolean) : previous?.scopes;
  if (typeof tokens.access_token !== 'string' || !tokens.access_token || !Number.isFinite(Number(tokens.expires_in)) || Number(tokens.expires_in) <= 0 ||
      !scopes?.includes(PLAN_SCOPE) || String(tokens.token_type).toLowerCase() !== 'bearer') throw message('ChatGPT plan permission required');
  return {
    accessToken: tokens.access_token,
    refreshToken: typeof tokens.refresh_token === 'string' ? tokens.refresh_token : previous?.refreshToken,
    expiresAt: Date.now() + Number(tokens.expires_in) * 1000,
    idToken: typeof tokens.id_token === 'string' ? tokens.id_token : previous?.idToken,
    scopes,
  };
}

const postToken = (fetchImpl, params, signal) => json(fetchImpl, TOKEN_URL, {
  method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(params).toString(),
}, signal);

// Only the desktop main process calls this; URLs/codes/tokens never reach a renderer.
export async function loginChatGpt({ home = authHome(), openExternal, fetch: fetchImpl = fetch, signal, timeoutMs = 300_000, callbackMessage = '로그인을 처리하고 있습니다. 앱에서 결과를 확인해 주세요.', callbackError = '로그인을 완료하지 못했습니다. 앱에서 다시 시도해 주세요.' } = {}) {
  if (typeof openExternal !== 'function') throw message('browser unavailable');
  const existing = record(home);
  // Registration succeeds before the one-time code exchange. Keep its public
  // client ID even if that exchange fails, so a retry reauthorizes the same app.
  const selectedClientId = existing?.clientId || registration(home)?.clientId;
  let stage = 'callback_listener';
  const state = randomBytes(32).toString('base64url');
  const nonce = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const ctl = new AbortController();
  const stop = () => ctl.abort(message('cancelled'));
  signal?.throwIfAborted();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => ctl.abort(message('timeout')), timeoutMs);
  let rejectCode, acceptCode, consumed = false;
  const codePromise = new Promise((resolve, reject) => { acceptCode = resolve; rejectCode = reject; });
  // A browser launch can fail before the callback is awaited.
  codePromise.catch(() => {});
  ctl.signal.addEventListener('abort', () => rejectCode(ctl.signal.reason), { once: true });
  const server = createServer((req, res) => {
    const reply = (status, text) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'none'", 'Referrer-Policy': 'no-referrer' }); res.end(text); };
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return reply(400, 'Invalid request'); }
    if (req.method !== 'GET' || url.pathname !== '/auth/callback') return reply(404, 'Not found');
    const got = url.searchParams.get('state') || '';
    if (ctl.signal.aborted || consumed || url.searchParams.getAll('state').length !== 1 || Buffer.byteLength(got) !== Buffer.byteLength(state) || !timingSafeEqual(Buffer.from(got), Buffer.from(state))) return reply(400, 'Invalid sign-in attempt.');
    consumed = true;
    if (url.searchParams.has('error')) { reply(400, callbackError); rejectCode(message('access_denied')); return; }
    const code = url.searchParams.get('code');
    const clientId = url.searchParams.get('client_id') || selectedClientId;
    if (!code || url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('client_id').length > 1 ||
        !clientId || clientId === 'dynamic_agent_client' || (selectedClientId && clientId !== selectedClientId) ||
        (url.searchParams.has('iss') && url.searchParams.get('iss') !== ISSUER)) { reply(400, callbackError); rejectCode(message('invalid registration')); return; }
    reply(200, callbackMessage);
    acceptCode({ code, clientId });
  });
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const redirect = `http://127.0.0.1:${server.address().port}/auth/callback`;
    const url = new URL(`${ISSUER}/api/accounts/authorize`);
    const params = { client_id: selectedClientId || 'dynamic_agent_client', ext_agent_host_id: hostId(home), response_type: 'code', redirect_uri: redirect,
      scope: SCOPES, resource: RESOURCE, state, nonce, code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url') };
    if (existing?.idToken) params.id_token_hint = existing.idToken;
    if (!selectedClientId) params.agent_name_hint = 'Shisa Agent';
    url.search = new URLSearchParams(params).toString();
    ctl.signal.throwIfAborted();
    stage = 'browser';
    await openExternal(url.href);
    stage = 'callback';
    const callback = await codePromise;
    stage = 'registration';
    await locked(home, () => atomic(registrationFile(home), { version: 1, clientId: callback.clientId }), ctl.signal);
    stage = 'token_exchange';
    const tokens = await postToken(fetchImpl, { grant_type: 'authorization_code', client_id: callback.clientId, code: callback.code, code_verifier: verifier, redirect_uri: redirect, resource: RESOURCE }, ctl.signal);
    stage = 'identity';
    const identity = await verifiedIdentity(tokens.id_token, callback.clientId, nonce, fetchImpl, ctl.signal);
    if (existing && identity.subject !== existing.subject) throw message('account changed; disconnect before adding another account');
    const next = { version: 1, sessionId: randomUUID(), clientId: callback.clientId, ...identity, ...tokenFields(tokens), savedAt: new Date().toISOString() };
    stage = 'credentials';
    await locked(home, () => atomic(filename(home), next), ctl.signal);
    return chatGptAccount(home);
  } catch (error) {
    if (error && typeof error === 'object') error.stage = stage;
    throw error;
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', stop); server.close(); server.closeAllConnections();
  }
}

export async function logoutChatGpt(home = authHome()) {
  await locked(home, () => {
    rmSync(filename(home), { force: true });
    rmSync(registrationFile(home), { force: true });
  });
}

export async function chatGptToken({ home = authHome(), fetch: fetchImpl = fetch, signal } = {}) {
  return locked(home, async () => {
    const r = record(home);
    if (!r || r.revoked || !r.scopes?.includes(PLAN_SCOPE)) throw message('sign in required');
    if (typeof r.accessToken === 'string' && r.expiresAt > Date.now() + 60_000) return r.accessToken;
    if (!r.refreshToken) throw message('sign in required');
    let tokens;
    try { tokens = await postToken(fetchImpl, { grant_type: 'refresh_token', client_id: r.clientId, refresh_token: r.refreshToken, resource: RESOURCE }, signal); }
    catch (e) {
      if (e.message === 'ChatGPT authentication: invalid_grant') atomic(filename(home), { ...r, accessToken: '', refreshToken: '', revoked: true });
      throw e;
    }
    if (tokens.id_token) {
      const identity = await verifiedIdentity(tokens.id_token, r.clientId, undefined, fetchImpl, signal);
      if (identity.subject !== r.subject) throw message('identity changed');
    }
    const next = { ...r, ...tokenFields(tokens, r) };
    atomic(filename(home), next);
    return next.accessToken;
  }, signal);
}

async function rejectToken(home, token) {
  await locked(home, () => {
    const r = record(home);
    if (r?.accessToken === token) atomic(filename(home), { ...r, revoked: true, accessToken: '', refreshToken: '' });
  });
}

export async function chatGptModels({ home = authHome(), fetch: fetchImpl = fetch, signal } = {}) {
  const token = await chatGptToken({ home, fetch: fetchImpl, signal });
  let data;
  try { data = await json(fetchImpl, `${RESOURCE}/models`, { headers: { Authorization: `Bearer ${token}` } }, signal); }
  catch (e) { if (e.status === 401) await rejectToken(home, token); throw e; }
  const rows = Array.isArray(data?.models) ? data.models : [];
  return rows.filter((m) => m?.visibility === 'list' && typeof m.slug === 'string' && /^[A-Za-z0-9._:/-]{1,100}$/.test(m.slug))
    .map((m) => ({ id: m.slug, label: typeof m.display_name === 'string' ? m.display_name : m.slug }));
}

// ChatGPT plan usage uses Responses + SSE, not API-key Chat Completions.
export async function chatGptResponse({ home = authHome(), fetch: fetchImpl = fetch, signal, timeoutMs = 60_000, model, input, instructions, format } = {}) {
  const token = await chatGptToken({ home, fetch: fetchImpl, signal });
  if (!model) model = (await chatGptModels({ home, fetch: fetchImpl, signal }))[0]?.id;
  if (!model) throw message('no models available');
  return deadline(async (s) => {
    const res = await fetchImpl(`${RESOURCE}/responses`, {
      method: 'POST', redirect: 'error', credentials: 'omit', signal: s,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ model, input, ...(instructions ? { instructions } : {}), ...(format ? { text: { format } } : {}), store: false, stream: true }),
    });
    if (res.status === 401) await rejectToken(home, token);
    if (!res.ok) throw await responseError(res);
    if (!res.body) throw message('response interrupted');
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let pending = '', text = '', completed = false, bytes = 0;
    const event = (raw) => {
      const value = raw.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
      if (!value || value === '[DONE]') return;
      let item;
      try { item = JSON.parse(value); } catch { throw message('invalid response event'); }
      if (item.type === 'response.output_text.delta') text += typeof item.delta === 'string' ? item.delta : '';
      if (item.type === 'response.failed' || item.type === 'error' || item.type === 'response.incomplete') {
        const code = item.response?.error?.code || item.error?.code || item.code;
        throw message(OAUTH_ERRORS.has(code) ? code : 'inference failed; check account access and usage limits');
      }
      if (item.type === 'response.completed') {
        if (item.response?.status && item.response.status !== 'completed') throw message('inference incomplete');
        completed = true;
        const final = item.response?.output?.flatMap((o) => o.content || []).filter((c) => c.type === 'output_text').map((c) => c.text || '').join('');
        if (final) text = final;
      }
    };
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        if (bytes > 8 * 1024 * 1024) throw message('response too large');
        pending = (pending + decoder.decode(chunk.value, { stream: true })).replace(/\r\n/g, '\n');
        let at;
        while ((at = pending.indexOf('\n\n')) >= 0) { event(pending.slice(0, at)); pending = pending.slice(at + 2); }
      }
      pending += decoder.decode();
      if (pending.trim()) event(pending);
      if (!completed || !text) throw message('response interrupted');
      return text;
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  }, signal, timeoutMs);
}
