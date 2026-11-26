// Keep only known diagnostic codes. Never expose URLs, codes, tokens or raw
// provider messages: token endpoints can echo credentials in an error body.
import { t } from './i18n.js';

const CODES = new Set(['invalid_grant', 'invalid_client', 'invalid_scope', 'invalid_request', 'access_denied', 'server_error', 'temporarily_unavailable',
  'subscription_sharing_user_not_eligible', 'subscription_sharing_usage_limit_exceeded', 'subscription_sharing_usage_unavailable',
  'subscription_sharing_unsupported_capability', 'subscription_sharing_route_not_supported', 'subscription_sharing_invalid_user',
  'subscription_sharing_user_unavailable', 'chatpass_v2_scope_not_authorized', 'chatpass_v2_invalid_authorization_context',
  'timeout', 'cancelled', 'plan_permission_required']);
const STAGES = new Set(['callback_listener', 'browser', 'callback', 'registration', 'token_exchange', 'identity', 'credentials', 'permissions']);

export function browserAuthFailure(err, cancelled = false) {
  const raw = err?.code;
  const code = CODES.has(raw) ? raw : raw === 'ChatGPT plan permission required' ? 'plan_permission_required' : 'unknown';
  const stage = STAGES.has(err?.stage) ? err.stage : 'unknown';
  const status = Number.isInteger(err?.status) && err.status >= 100 && err.status <= 599 ? err.status : undefined;
  const requestId = typeof err?.requestId === 'string' && /^(?:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}|req_[A-Za-z0-9]{8,64})$/i.test(err.requestId) ? err.requestId : undefined;
  const key = cancelled || code === 'cancelled' ? 'browser_cancelled'
    : code === 'timeout' ? 'browser_timeout'
    : code === 'invalid_grant' ? 'browser_invalid_grant'
    : code === 'invalid_client' ? 'browser_invalid_client'
    : code === 'subscription_sharing_user_not_eligible' ? 'browser_ineligible'
    : code === 'plan_permission_required' || code === 'invalid_scope' ? 'browser_permission'
    : code === 'access_denied' ? 'browser_declined'
    : stage === 'identity' ? 'browser_identity_failed'
    : stage === 'registration' || stage === 'credentials' ? 'browser_storage_failed'
    : 'browser_failed';
  const detail = cancelled || code === 'cancelled' ? '' : code === 'unknown' ? (status ? ` (HTTP ${status})` : '') : ` (${code}${status ? `, HTTP ${status}` : ''})`;
  return { ok: false, error: `${t(`setup.${key}`)}${detail}`, diagnostic: { stage, code, ...(status ? { status } : {}), ...(requestId ? { requestId } : {}) } };
}
