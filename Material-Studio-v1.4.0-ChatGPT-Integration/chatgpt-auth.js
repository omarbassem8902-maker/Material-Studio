'use strict';
// Sign in with ChatGPT for open-source, locally-run apps.
// OAuth credentials are encrypted by Electron safeStorage in the main process only.
const http = require('http');
const crypto = require('crypto');
const { shell, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');

const ISSUER = 'https://auth.openai.com';
const AUTH_URL = `${ISSUER}/api/accounts/authorize`;
const TOKEN_URL = `${ISSUER}/api/accounts/oauth/token`;
const JWKS_URL = `${ISSUER}/.well-known/jwks.json`;
const RESOURCE = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const CALLBACK_PATH = '/auth/callback';
const b64url = (value) => Buffer.from(value).toString('base64url');
const random = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
const readJson = (file, fallback = {}) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
async function fetchWithRetry(url, options, maxAttempts = 4) {
  const retryable = new Set([408, 429, 500, 502, 503, 504]);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const response = await fetch(url, options);
    if (!retryable.has(response.status) || attempt === maxAttempts) return response;
    const retryAfter = Number(response.headers.get('retry-after'));
    const wait = retryAfter > 0 ? Math.min(60000, retryAfter * 1000) : Math.min(20000, 1000 * (2 ** (attempt - 1))) * (0.8 + Math.random() * 0.4);
    try { await response.body?.cancel(); } catch {}
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

class ChatGPTAuth {
  constructor(userDataPath) {
    this.dir = path.join(userDataPath, 'ChatGPT');
    this.hostFile = path.join(this.dir, 'host.json');
    this.tokenFile = path.join(this.dir, 'credentials.enc');
    fs.mkdirSync(this.dir, { recursive: true });
    this.host = readJson(this.hostFile);
    if (!this.host.ext_agent_host_id) {
      this.host.ext_agent_host_id = `urn:uuid:${crypto.randomUUID()}`;
      this.writeAtomic(this.hostFile, JSON.stringify(this.host), false);
    }
  }
  writeAtomic(file, data, encrypt = false) {
    if (encrypt) {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن غير متاح على هذا الجهاز.');
      data = safeStorage.encryptString(data);
    }
    const temp = `${file}.tmp`;
    fs.writeFileSync(temp, data, { mode: 0o600 });
    fs.renameSync(temp, file);
  }
  load() {
    if (!fs.existsSync(this.tokenFile)) return null;
    if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن غير متاح لقراءة جلسة ChatGPT.');
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(this.tokenFile)));
  }
  save(profile) { this.writeAtomic(this.tokenFile, JSON.stringify(profile), true); }
  status() {
    try {
      const p = this.load();
      if (!p) return { connected: false, sharing: false };
      return { connected: true, sharing: (p.scopes || []).includes('chatgpt.tokens.use.direct'), email: p.email || '', expiresAt: p.expires_at || 0 };
    } catch (e) { return { connected: false, sharing: false, error: e.message }; }
  }
  async signIn() {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن غير متاح على هذا الجهاز.');
    const old = this.load();
    const state = random();
    const nonce = random();
    const verifier = random(48);
    const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
    const server = http.createServer();
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    const port = server.address().port;
    const redirectUri = `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    let timer;
    const callbackPromise = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('انتهت مهلة تسجيل الدخول. افتح تسجيل الدخول وحاول مرة أخرى.')), 5 * 60 * 1000);
      server.on('request', (req, res) => {
        const url = new URL(req.url, redirectUri);
        if (url.pathname !== CALLBACK_PATH) { res.writeHead(404); res.end('Not found'); return; }
        if (url.searchParams.get('state') !== state) { res.writeHead(400); res.end('Invalid state. You can close this tab.'); return; }
        const error = url.searchParams.get('error');
        if (error) {
          const desc = url.searchParams.get('error_description') || error;
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<!doctype html><title>Material Studio</title><p>ChatGPT sign-in was not completed. You can return to Material Studio.</p>');
          reject(new Error(`لم يكتمل تسجيل الدخول إلى ChatGPT: ${desc}`)); return;
        }
        const code = url.searchParams.get('code');
        const returnedClient = url.searchParams.get('client_id');
        if (!code) { res.writeHead(400); res.end('Missing authorization code.'); reject(new Error('لم يرجع ChatGPT رمز التفويض.')); return; }
        if (old && returnedClient && returnedClient !== old.client_id) { res.writeHead(400); res.end('Unexpected client registration.'); reject(new Error('معرّف تسجيل ChatGPT لا يطابق الحساب المحفوظ.')); return; }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><meta charset="utf-8"><title>Material Studio</title><body style="font:16px Arial;padding:40px"><h2>تم تسجيل الدخول</h2><p>ارجع إلى Material Studio. يمكنك إغلاق هذه الصفحة.</p></body></html>');
        resolve({ code, clientId: returnedClient || old?.client_id || '', scope: url.searchParams.get('scope') || '' });
      });
    });
    const params = new URLSearchParams({
      client_id: old?.client_id || 'dynamic_agent_client',
      response_type: 'code', redirect_uri: redirectUri, scope: SCOPES, resource: RESOURCE,
      state, nonce, code_challenge_method: 'S256', code_challenge: challenge,
      ext_agent_host_id: this.host.ext_agent_host_id,
      ...(old ? { login_hint: old.email || '', id_token_hint: old.id_token || '' } : { agent_name_hint: 'Material Studio' })
    });
    try {
      await shell.openExternal(`${AUTH_URL}?${params.toString()}`);
      const callback = await callbackPromise;
      const clientId = callback.clientId;
      if (!clientId || clientId === 'dynamic_agent_client') throw new Error('لم يرجع التسجيل الجديد معرّف التطبيق الصادر من OpenAI.');
      const form = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, code: callback.code, code_verifier: verifier, redirect_uri: redirectUri, resource: RESOURCE });
      const tokenResponse = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
      const token = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok) throw new Error(`فشل تبادل رمز ChatGPT (${token.error || tokenResponse.status}): ${token.error_description || token.message || 'تعذر إكمال التفويض.'}`);
      const scopes = String(token.scope || callback.scope || '').split(/\s+/).filter(Boolean);
      if (!scopes.includes('chatgpt.tokens.use.direct')) throw new Error('تم تسجيل الهوية، لكن لم تتم الموافقة على صلاحية استخدام خطة ChatGPT. أعد تسجيل الدخول وفعّل Use your ChatGPT plan.');
      if (!token.access_token || !token.refresh_token || !token.id_token) throw new Error('استجابة تسجيل ChatGPT لا تحتوي على جميع بيانات الجلسة المطلوبة.');
      const identity = await this.verifyIdToken(token.id_token, clientId, nonce);
      if (old && old.subject !== identity.sub) throw new Error('حساب ChatGPT الذي تم تسجيله لا يطابق الحساب المحفوظ.');
      const profile = { client_id: clientId, subject: identity.sub, email: identity.email || '', name: identity.name || '', id_token: token.id_token, access_token: token.access_token, refresh_token: token.refresh_token, token_type: token.token_type || 'Bearer', scopes, expires_at: Date.now() + Number(token.expires_in || 3600) * 1000, earliest_refresh_at: token.earliest_refresh_at || null };
      this.save(profile);
      return this.status();
    } finally { clearTimeout(timer); server.close(); }
  }
  async verifyIdToken(idToken, clientId, nonce) {
    const parts = String(idToken).split('.');
    if (parts.length !== 3) throw new Error('رمز هوية ChatGPT غير صالح.');
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (header.alg !== 'RS256' || !header.kid) throw new Error('خوارزمية توقيع هوية ChatGPT غير مدعومة.');
    const jwksResponse = await fetch(JWKS_URL);
    if (!jwksResponse.ok) throw new Error('تعذر تحميل مفاتيح التحقق من هوية OpenAI.');
    const jwks = await jwksResponse.json();
    const jwk = (jwks.keys || []).find(k => k.kid === header.kid && k.kty === 'RSA');
    if (!jwk) throw new Error('مفتاح توقيع هوية ChatGPT غير موجود.');
    const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
    const valid = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
    if (!valid || claims.iss !== ISSUER || !(Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId) || Number(claims.exp) <= Math.floor(Date.now() / 1000) || claims.nonce !== nonce || !claims.sub) throw new Error('تعذر التحقق من هوية ChatGPT أو انتهاء صلاحية رمزها.');
    return claims;
  }
  async accessToken() {
    let p = this.load();
    if (!p) throw new Error('سجّل الدخول إلى ChatGPT من إعدادات المساعد أولًا.');
    if (!p.scopes?.includes('chatgpt.tokens.use.direct')) throw new Error('حساب ChatGPT متصل لكن صلاحية استخدام الخطة غير مفعّلة.');
    const earliest = p.earliest_refresh_at ? (typeof p.earliest_refresh_at === 'number' ? (p.earliest_refresh_at < 1e12 ? p.earliest_refresh_at * 1000 : p.earliest_refresh_at) : Date.parse(p.earliest_refresh_at)) : 0;
    if (p.expires_at > Date.now() + 60_000 || (earliest && Date.now() < earliest)) return p.access_token;
    const form = new URLSearchParams({ grant_type: 'refresh_token', client_id: p.client_id, refresh_token: p.refresh_token, resource: RESOURCE });
    const response = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form });
    const next = await response.json().catch(() => ({}));
    if (!response.ok || !next.access_token || !next.refresh_token) throw new Error(`انتهت جلسة ChatGPT ويجب تسجيل الدخول مجددًا (${next.error || response.status}).`);
    // Persist rotating credentials immediately so a consumed refresh token is never reused.
    p = { ...p, access_token: next.access_token, refresh_token: next.refresh_token, token_type: next.token_type || p.token_type, scopes: String(next.scope || p.scopes.join(' ')).split(/\s+/).filter(Boolean), expires_at: Date.now() + Number(next.expires_in || 3600) * 1000, earliest_refresh_at: next.earliest_refresh_at || null };
    this.save(p);
    if (!p.scopes.includes('chatgpt.tokens.use.direct')) throw new Error('صلاحية استخدام خطة ChatGPT لم تعد متاحة لهذا الاتصال.');
    return p.access_token;
  }
  async signOut() { try { fs.rmSync(this.tokenFile, { force: true }); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } }
  async chat(payload, schema, instructions, onProgress) {
    const accessToken = await this.accessToken();
    const modelsResponse = await fetchWithRetry(`${RESOURCE}/models`, { headers: { Authorization: `Bearer ${accessToken}` } });
    const modelsBody = await modelsResponse.json().catch(() => ({}));
    if (!modelsResponse.ok) throw new Error(`تعذر تحميل نماذج ChatGPT (${modelsResponse.status}): ${modelsBody.error?.message || 'تحقق من اتصال الحساب.'}`);
    const available = (modelsBody.models || []).filter(m => m.visibility === 'list' && m.supported_in_api !== false);
    if (!available.length) throw new Error('لم يعرض حساب ChatGPT أي نموذج متاح لهذا التطبيق.');
    const model = available[0].slug;
    const project = payload?.project && typeof payload.project === 'object' ? payload.project : {};
    const history = Array.isArray(payload?.history) ? payload.history.slice(-10).map(x => ({ role: x.role === 'assistant' ? 'assistant' : 'user', content: String(x.content || '').slice(0, 3000) })) : [];
    const userText = `PROJECT CONTEXT (use only when relevant): ${JSON.stringify({ materials: (project.materials || []).map(m => ({ id:m.id,name:m.name,color:m.color,category:m.category,finish:m.finish })), views:project.views || [], currentView:project.currentView, selectedMaterialId:project.selectedMaterialId })}\nUSER REQUEST: ${String(payload?.message || '').trim()}`;
    const response = await fetchWithRetry(`${RESOURCE}/responses`, { method: 'POST', headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify({ model, instructions, input: [...history, { role: 'user', content: userText }], text: { format: { type: 'json_schema', name: 'material_studio_actions', strict: true, schema } }, store: false, stream: true }) });
    if (!response.ok) { const err = await response.json().catch(() => ({})); throw new Error(`ChatGPT Responses API (${response.status}): ${err.error?.message || 'تعذر تنفيذ الطلب.'}`); }
    if (!response.body) throw new Error('لم يبدأ بث استجابة ChatGPT.');
    const reader = response.body.getReader(); const decoder = new TextDecoder(); let buffer = '', completed = null, received = false;
    while (true) {
      const { value, done } = await reader.read(); if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.startsWith('data:')) continue;
        const raw = line.slice(5).trim(); if (!raw || raw === '[DONE]') continue;
        let event; try { event = JSON.parse(raw); } catch { continue; }
        if (event.type === 'response.output_text.delta' && !received) { received = true; onProgress?.(); }
        if (event.type === 'response.completed') completed = event.response;
        if (event.type === 'response.failed' || event.type === 'error') throw new Error(event.response?.error?.message || event.error?.message || 'فشل رد ChatGPT.');
      }
    }
    if (!completed) throw new Error('انتهى بث ChatGPT دون حدث response.completed؛ لم يتم تنفيذ أي تعديل.');
    const output = (completed.output || []).flatMap(item => item.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('').trim();
    if (!output) throw new Error('أكمل ChatGPT الطلب دون إرجاع بيانات قابلة للتنفيذ.');
    let parsed; try { parsed = JSON.parse(output); } catch { throw new Error('رد ChatGPT لم يكن JSON صالحًا؛ لم يتم تنفيذ أي تعديل.'); }
    if (!parsed || typeof parsed.reply !== 'string' || !Array.isArray(parsed.actions)) throw new Error('رد ChatGPT لا يطابق أوامر Material Studio.');
    return { reply: parsed.reply, actions: parsed.actions, model };
  }
}
module.exports = { ChatGPTAuth };
