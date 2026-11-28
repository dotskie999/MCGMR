import { createHmac, timingSafeEqual } from 'node:crypto';

const SESSION_SECONDS = 4 * 60 * 60;
const LIMIT = 2_200_000;
const CONTENT = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' };
export const BACKEND_STATUS = { forbidden: 502, backend: 502, invalid: 400, missing: 404, conflict: 409,
  busy: 503, credentials: 401, throttled: 429 };

export function isAppsScriptUrl(url) {
  return /^https:\/\/script\.google\.com\/(?:a\/macros\/[^/]+\/|macros\/)s\/[\w-]+\/exec$/.test(url || '');
}

export function config() {
  const { APP_ORIGIN: origin, SESSION_SECRET: sessionSecret,
    APPS_SCRIPT_URL: scriptUrl, APPS_SCRIPT_SECRET: scriptSecret } = process.env;
  if (!origin || !/^https:\/\/[^/\s]+$/.test(origin) || new URL(origin).origin !== origin ||
      !sessionSecret || sessionSecret.length < 43 || !scriptSecret || scriptSecret.length < 43 ||
      sessionSecret === scriptSecret || !isAppsScriptUrl(scriptUrl)) {
    throw new Error('Configure the Vercel environment before signing in.');
  }
  return { origin, sessionSecret, scriptUrl, scriptSecret, cookie: '__Host-mcgmr_hr_pin', secure: true };
}

function sign(value, secret) {
  return createHmac('sha256', secret).update(value).digest('hex');
}

function session(request, settings) {
  const cookie = (request.headers.get('cookie') || '').split(';').map(part => part.trim())
    .find(part => part.startsWith(`${settings.cookie}=`));
  const [body, signature] = cookie?.slice(settings.cookie.length + 1).split('.') || [];
  if (!body || body.length > 2048 || !/^[a-f0-9]{64}$/.test(signature || '')) return false;
  if (!timingSafeEqual(Buffer.from(signature), Buffer.from(sign(body, settings.sessionSecret)))) return false;
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    return data.role === 'HR' && data.exp > Date.now();
  } catch { return false; }
}

function cookieHeader(settings, value, age) {
  return `${settings.cookie}=${value}; Path=/; HttpOnly; ${settings.secure ? 'Secure; ' : ''}SameSite=Strict; Max-Age=${age}`;
}

export function success(data, headers = {}) {
  return Response.json({ ok: true, data }, { headers: { ...CONTENT, ...headers } });
}

export function failure(message, status) {
  return Response.json({ ok: false, message }, { status, headers: CONTENT });
}

function startSession(settings) {
  const body = Buffer.from(JSON.stringify({ role: 'HR', exp: Date.now() + SESSION_SECONDS * 1000 })).toString('base64url');
  return success({ authenticated: true }, {
    'Set-Cookie': cookieHeader(settings, `${body}.${sign(body, settings.sessionSecret)}`, SESSION_SECONDS)
  });
}

export async function appsScript(action, data, settings, actor = 'HR') {
  const payload = JSON.stringify({ action, data, actor, time: Date.now() });
  const signal = AbortSignal.timeout(35000);
  let response = await fetch(settings.scriptUrl, {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ payload, signature: sign(payload, settings.scriptSecret) }), redirect: 'manual', signal
  });
  if ([302, 303].includes(response.status)) {
    const output = new URL(response.headers.get('location') || '', settings.scriptUrl);
    if (output.origin !== 'https://script.googleusercontent.com') throw new Error('Unexpected Apps Script redirect');
    response = await fetch(output, { redirect: 'error', signal });
  }
  if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
    throw new Error('Apps Script did not return JSON');
  }
  return response.json();
}

export function createHrHandler({ script = appsScript, local } = {}) {
  async function handle(request) {
    let settings;
    try {
      settings = local
        ? { cookie: 'mcgmr_hr_local_pin', ...local, secure: false }
        : config();
    } catch { return failure('Configure the Vercel environment before signing in.', 503); }

    if (request.method === 'GET') return success({ authenticated: session(request, settings) });
    if (request.method !== 'POST') return failure('Method unavailable.', 405);
    if (request.headers.get('origin') !== settings.origin ||
        !/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) {
      return failure('Request origin or content type was rejected.', 403);
    }
    if (Number(request.headers.get('content-length')) > LIMIT) return failure('The upload is too large.', 413);
    let input;
    try {
      const raw = await request.text();
      if (raw.length > LIMIT) return failure('The upload is too large.', 413);
      input = JSON.parse(raw);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid request');
    } catch { return failure('Invalid request.', 400); }

    if (input.action === 'logout') return success(null, { 'Set-Cookie': cookieHeader(settings, '', 0) });
    if (input.action === 'login') {
      if (typeof input.pin !== 'string' || !/^\d{6,12}$/.test(input.pin)) return failure('Enter the HR PIN.', 401);
    } else {
      if (!session(request, settings)) return failure('Sign in with the HR PIN.', 401);
      if (!['list', 'get', 'photo', 'save', 'scheduleList', 'scheduleSave', 'scheduleCancel', 'scheduleHours', 'payrollSummary'].includes(input.action)) return failure('Unknown request.', 400);
    }
    try {
      const data = input.action === 'login' ? { pin: input.pin } : (input.data || {});
      const result = await script(input.action, data, settings);
      if (input.action === 'payrollSummary' && result.message === 'Unknown request.') {
        return failure('Deploy the updated Code.gs to activate payroll.', 503);
      }
      if (input.action.startsWith('schedule') && result.message === 'Unknown request.') {
        return failure('Update the Apps Script web app to the scheduling version.', 503);
      }
      if (result.ok !== true) return failure(
        result.code === 'forbidden' ? 'The employee database rejected the server connection.' : result.message,
        BACKEND_STATUS[result.code] || 502
      );
      if (input.action === 'login') return startSession(settings);
      if (input.action === 'photo') {
        return new Response(Buffer.from(result.data.base64, 'base64'), {
          headers: { ...CONTENT, 'Content-Type': result.data.type }
        });
      }
      return success(result.data);
    } catch { return failure('The employee database is unavailable. Try again shortly.', 502); }
  }
  return { fetch: handle };
}

export default createHrHandler();
