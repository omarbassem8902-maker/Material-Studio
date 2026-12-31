const { app, BrowserWindow, ipcMain, shell, dialog, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const APP_DIR = () => app.getPath('userData');
const DATA_FILE = () => path.join(APP_DIR(), 'Projects', 'material-studio-storage.json');
const BACKUP_DIR = () => path.join(APP_DIR(), 'Backups');
const PROJECT_EXT = '.mstudio';
const CLOUD_FILE = () => path.join(APP_DIR(), 'cloud-review-settings.json');
const AI_KEY_FILE = () => path.join(APP_DIR(), 'ai-key.enc');
function readCloudData() { try { return JSON.parse(fs.readFileSync(CLOUD_FILE(), 'utf8')); } catch { return {}; } }
function writeCloudData(value) { ensureDirs(); const clean = value && typeof value === 'object' && !Array.isArray(value) ? value : {}; const tmp = CLOUD_FILE() + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(clean), 'utf8'); fs.renameSync(tmp, CLOUD_FILE()); }
let win;
let saveTimer;
let latestStorage = {};
let pendingProjectPath = null;
let currentProjectPath = null;

function ensureDirs() {
  fs.mkdirSync(path.dirname(DATA_FILE()), { recursive: true });
  fs.mkdirSync(BACKUP_DIR(), { recursive: true });
}
function readSavedStorage() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE(), 'utf8')); }
  catch { return {}; }
}
function writeStorage(storage) {
  ensureDirs();
  const clean = storage && typeof storage === 'object' && !Array.isArray(storage) ? storage : {};
  const tmp = DATA_FILE() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(clean), 'utf8');
  fs.renameSync(tmp, DATA_FILE());
  latestStorage = clean;
}
function makeBackup(reason = 'autosave') {
  try {
    ensureDirs();
    const source = DATA_FILE();
    if (!fs.existsSync(source)) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.copyFileSync(source, path.join(BACKUP_DIR(), `material-studio-${reason}-${stamp}.json`));
    const files = fs.readdirSync(BACKUP_DIR()).filter(x => x.endsWith('.json')).sort();
    while (files.length > 40) fs.rmSync(path.join(BACKUP_DIR(), files.shift()), { force: true });
  } catch (e) { console.error('Backup failed:', e); }
}
function normalizeProjectData(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('The selected file is not a valid Material Studio project or backup.');
  if (parsed.format === 'material-studio-project' && parsed.storage && typeof parsed.storage === 'object') return parsed.storage;
  // Backups created by earlier versions are a direct localStorage snapshot.
  if (parsed.format === 'material-studio-backup' && parsed.storage && typeof parsed.storage === 'object') return parsed.storage;
  return parsed;
}
function writeProjectFile(filePath, storage) {
  const clean = storage && typeof storage === 'object' && !Array.isArray(storage) ? storage : {};
  const payload = { format: 'material-studio-project', version: 1, savedAt: new Date().toISOString(), storage: clean };
  const temp = filePath + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(payload), 'utf8');
  fs.renameSync(temp, filePath);
  latestStorage = clean;
  writeStorage(clean);
  currentProjectPath = filePath;
  return { ok: true, file: filePath };
}
function applyProjectFile(filePath) {
  const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const storage = normalizeProjectData(parsed);
  writeStorage(storage);
  currentProjectPath = filePath;
  if (win && !win.isDestroyed()) win.loadFile(path.join(__dirname, 'app', 'board.html'));
  return { ok: true, file: filePath };
}
function findProjectArg(argv) {
  return argv.find(arg => typeof arg === 'string' && arg.toLowerCase().endsWith(PROJECT_EXT) && fs.existsSync(arg));
}
function openProjectFromArgv(argv) {
  const filePath = findProjectArg(argv);
  if (!filePath) return false;
  try { applyProjectFile(filePath); return true; }
  catch (e) { dialog.showErrorBox('Cannot open Material Studio project', e.message); return false; }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
    openProjectFromArgv(argv);
  });
  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (app.isReady()) {
      try { applyProjectFile(filePath); }
      catch (e) { dialog.showErrorBox('Cannot open Material Studio project', e.message); }
    } else pendingProjectPath = filePath;
  });
}

ipcMain.on('material-studio:load', e => { e.returnValue = readSavedStorage(); });
// Retry transient Gemini overload/network responses without restarting the user's task.
// Uses exponential backoff, honors Retry-After, and caps retries to avoid an endless loop.
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
async function fetchGeminiWithRetry(url, options, onRetry) {
  const retryable = new Set([408, 429, 500, 502, 503, 504]);
  const maxAttempts = 7; // initial request + up to 6 retries
  let lastError;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url, options);
      if (!retryable.has(response.status) || attempt === maxAttempts) return response;
      const retryAfter = Number(response.headers?.get?.('retry-after'));
      const base = Math.min(60000, 1500 * (2 ** (attempt - 1)));
      const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
        ? Math.min(120000, retryAfter * 1000)
        : Math.round(base * (0.8 + Math.random() * 0.4));
      try { await response.body?.cancel(); } catch {}
      if (typeof onRetry === 'function') onRetry({ attempt, maxAttempts, waitMs, status: response.status });
      await sleep(waitMs);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) throw error;
      const base = Math.min(60000, 1500 * (2 ** (attempt - 1)));
      const waitMs = Math.round(base * (0.8 + Math.random() * 0.4));
      if (typeof onRetry === 'function') onRetry({ attempt, maxAttempts, waitMs, status: 'NETWORK' });
      await sleep(waitMs);
    }
  }
  if (lastError) throw lastError;
  throw new Error('تعذر الاتصال بخدمة Gemini بعد عدة محاولات.');
}

ipcMain.handle('material-studio:cloud-read', async () => readCloudData());
ipcMain.handle('material-studio:cloud-write', async (_event, value) => { try { writeCloudData(value); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });

// Gemini Free Tier credentials are encrypted by Electron safeStorage and never exposed to the renderer.
ipcMain.handle('material-studio:ai-key-status', async () => ({ configured: fs.existsSync(AI_KEY_FILE()), encryptionAvailable: safeStorage.isEncryptionAvailable() }));
ipcMain.handle('material-studio:ai-save-key', async (_event, key) => {
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن للمفتاح غير متاح على هذا الجهاز.');
    const clean = typeof key === 'string' ? key.trim().replace(/^Bearer\s+/i, '') : '';
    // Do not guess Google's key format: verify it against the Gemini Developer API.
    // Listing models validates authentication without consuming generation tokens.
    if (!clean || clean.length < 20 || /\s/.test(clean)) throw new Error('المفتاح فارغ أو غير مكتمل. انسخ المفتاح كاملًا من Google AI Studio.');
    const check = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', {
      method: 'GET', headers: { 'x-goog-api-key': clean }
    });
    let checkBody = {};
    try { checkBody = await check.json(); } catch {}
    if (!check.ok) {
      const apiMessage = checkBody?.error?.message || `HTTP ${check.status}`;
      if (check.status === 400 || check.status === 401) throw new Error('Google رفض المفتاح. تأكد أنه Gemini API Key من Google AI Studio وليس مفتاح خدمة أخرى. التفاصيل: ' + apiMessage);
      if (check.status === 403) throw new Error('المفتاح تم التعرف عليه لكن Google لا يسمح لهذا المشروع باستخدام Gemini API. راجع حالة المشروع وقيود المفتاح في Google AI Studio. التفاصيل: ' + apiMessage);
      if (check.status === 429) throw new Error('المفتاح معروف، لكن توجد قيود استخدام أو حصة طلبات. التفاصيل: ' + apiMessage);
      throw new Error('تعذر التحقق من مفتاح Gemini (HTTP ' + check.status + '): ' + apiMessage);
    }
    ensureDirs(); fs.writeFileSync(AI_KEY_FILE(), safeStorage.encryptString(clean));
    return { ok: true, verified: true, message: 'تم التحقق من مفتاح Gemini وحفظه بصورة مشفّرة.' };
  } catch (e) { return { ok: false, error: e.message || 'تعذر التحقق من المفتاح.' }; }
});
ipcMain.handle('material-studio:ai-clear-key', async () => { try { fs.rmSync(AI_KEY_FILE(), { force: true }); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('material-studio:ai-chat', async (event, payload) => {
  try {
    const quick = String(payload?.message || '').trim().toLowerCase().replace(/[!?؟.,،]+/g, '').trim();
    if (/^(ازيك|إزيك|عامل ايه|عامله ايه|اخبارك|أخبارك|hi|hello|hey|مرحبا|صباح الخير|مساء الخير|شكرا|شكرًا)$/.test(quick)) {
      const replies = { 'ازيك':'أهلًا بيك! أنا جاهز أساعدك في Material Studio. تحب نشتغل على إيه؟', 'إزيك':'أهلًا بيك! أنا جاهز أساعدك في Material Studio. تحب نشتغل على إيه؟', 'عامل ايه':'تمام، جاهز نشتغل مع بعض. تحب نعدّل إيه في المشروع؟', 'عامله ايه':'تمام، جاهز نشتغل مع بعض. تحب نعدّل إيه في المشروع؟', 'اخبارك':'أهلًا بيك! جاهز أساعدك.', 'أخبارك':'أهلًا بيك! جاهز أساعدك.', 'hi':'Hello! I’m ready to help with your Material Studio project.', 'hello':'Hello! I’m ready to help with your Material Studio project.', 'hey':'Hello! I’m ready to help with your Material Studio project.', 'مرحبا':'أهلًا بيك! أنا جاهز أساعدك.', 'صباح الخير':'صباح النور! جاهز نشتغل على المشروع.', 'مساء الخير':'مساء النور! جاهز نشتغل على المشروع.', 'شكرا':'العفو! أنا معاك.', 'شكرًا':'العفو! أنا معاك.' };
      return { ok: true, result: { reply: replies[quick] || 'أهلًا بيك! أنا جاهز أساعدك.', actions: [] }, instant: true };
    }
    if (!fs.existsSync(AI_KEY_FILE())) throw new Error('أضف مفتاح Gemini المجاني من إعدادات AI أولًا.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure credential storage is unavailable.');
    const key = safeStorage.decryptString(fs.readFileSync(AI_KEY_FILE()));
    const message = String(payload?.message || '').trim();
    if (!message) throw new Error('اكتب طلبك أولًا.');
    const project = payload?.project && typeof payload.project === 'object' ? payload.project : {};
    const history = Array.isArray(payload?.history) ? payload.history.slice(-10).map(x => ({ role: x.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(x.content || '').slice(0, 3000) }] })) : [];
    const responseSchema = {
      type: 'OBJECT', required: ['reply','actions'], properties: {
        reply: { type: 'STRING' }, actions: { type: 'ARRAY', items: { type: 'OBJECT', required: ['type','material_id','name','color','category','supplier','code','finish','notes'], properties: {
          type: { type: 'STRING', enum: ['none','select_material','update_material','add_material','export_pdf','export_html','save_project','edit_current_image'] },
          material_id: { type: 'INTEGER' }, name: { type: 'STRING' }, color: { type: 'STRING' }, category: { type: 'STRING' }, supplier: { type: 'STRING' }, code: { type: 'STRING' }, finish: { type: 'STRING' }, notes: { type: 'STRING' }
        } } }
      }
    };
    const instructions = `You are Material Studio's precise Arabic-speaking architectural materials assistant. Understand Egyptian Arabic and English. Control ONLY the existing app features listed in the action schema. If the user asks to visually change, recolor, replace, add, or remove something in the currently open render/image, return the edit_current_image action. This action edits the actual current view image, not just material metadata. If the target is unclear, ask ONE concise clarification and return no actions. Respond in concise professional Arabic. The current project snapshot is read-only context. Match materials by exact ID or unambiguous name; if ambiguous, ask ONE concise clarification and return no actions. Never invent a material ID. For color edits, set a valid 6-digit HEX color. For material edits, only set fields explicitly requested or safely implied. Use material_id 0 and empty strings for unused fields. For visual edits to the currently open render, use edit_current_image. For metadata-only edits to material records, use update_material. Never create/delete/overwrite content beyond supported actions. PDF, HTML export and save are explicit actions; execute only when requested. Advice-only requests return no actions. Return JSON matching the required schema.`;
    const userText = `PROJECT CONTEXT (only use when relevant): ${JSON.stringify({materials:(project.materials||[]).map(m=>({id:m.id,name:m.name,color:m.color,category:m.category,finish:m.finish})),views:project.views||[],currentView:project.currentView,selectedMaterialId:project.selectedMaterialId})}\nUSER REQUEST: ${message}`;
    const contents = [...history, { role: 'user', parts: [{ text: userText }] }];
    // Stream the response so the UI can show that Gemini has started responding.
    // No arbitrary timeout: the request remains active until completion or a real network failure.
    let response;
    let body = { candidates: [{ content: { parts: [] }, finishReason: 'STOP' }] };
    try {
      response = await fetchGeminiWithRetry('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse', {
        method: 'POST',
        headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', 'Accept': 'text/event-stream' },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: instructions }] }, contents,
          generationConfig: { temperature: 0.1, maxOutputTokens: 2048, responseMimeType: 'application/json', responseSchema,
            thinkingConfig: { thinkingLevel: 'LOW' } }
        })
      });
      if (response.ok && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '', streamedText = '', latestCandidate = null, gotChunk = false;
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/); buffer = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim(); if (!raw || raw === '[DONE]') continue;
            let chunk; try { chunk = JSON.parse(raw); } catch { continue; }
            const candidateChunk = chunk.candidates?.[0];
            if (candidateChunk) {
              latestCandidate = candidateChunk;
              const piece = (candidateChunk.content?.parts || []).map(x => x.text || '').join('');
              if (piece) { streamedText += piece; if (!gotChunk) { gotChunk = true; event.sender.send('material-studio:ai-progress', { state: 'receiving' }); } }
            }
          }
        }
        if (buffer.startsWith('data:')) { try { const last=JSON.parse(buffer.slice(5).trim()); const c=last.candidates?.[0]; if(c){latestCandidate=c;streamedText+=(c.content?.parts||[]).map(x=>x.text||'').join('');} } catch {} }
        body.candidates[0].content.parts = [{ text: streamedText }];
        if (latestCandidate?.finishReason) body.candidates[0].finishReason = latestCandidate.finishReason;
        if (latestCandidate?.finishReason === 'MAX_TOKENS') body.candidates[0].finishReason = 'MAX_TOKENS';
      } else {
        body = await response.json();
      }
    } catch (networkError) {
      throw new Error('انقطع الاتصال بخدمة Gemini قبل اكتمال الرد: ' + (networkError?.message || 'تحقق من الإنترنت. لم يتم تنفيذ أي تعديل.'));
    }
    if (!response.ok) {
      const apiMessage = body?.error?.message || `HTTP ${response.status}`;
      if (response.status === 429) throw new Error('Google أوقف الطلب مؤقتًا بسبب حد الاستخدام المجاني أو ضغط الخدمة (429). انتظر قليلًا ثم أعد المحاولة. التفاصيل: ' + apiMessage);
      if (response.status === 403) throw new Error('Google رفض الطلب بسبب صلاحيات المفتاح أو إعدادات المشروع (403). التفاصيل: ' + apiMessage);
      if (response.status === 404) throw new Error('موديل Gemini المطلوب غير متاح لهذا المفتاح أو المشروع (404). التفاصيل: ' + apiMessage);
      throw new Error('Gemini API (' + response.status + '): ' + apiMessage);
    }
    const candidate = body.candidates?.[0];
    const outputText = (candidate?.content?.parts || []).map(x => x.text || '').join('').trim();
    if (!outputText) {
      const reason = candidate?.finishReason || 'UNKNOWN';
      if (reason === 'MAX_TOKENS') throw new Error('Gemini أنهى الرد قبل اكتمال البيانات (MAX_TOKENS). قلّل تفاصيل الطلب أو أعد المحاولة.');
      if (reason === 'SAFETY') throw new Error('Gemini لم يُرجع ردًا بسبب مرشحات الأمان. أعد صياغة الطلب.');
      throw new Error('لم يرجع Gemini ردًا قابلًا للاستخدام. سبب الإنهاء: ' + reason);
    }
    let parsed;
    try { parsed = JSON.parse(outputText); }
    catch (parseError) {
      // Some model/API responses may be truncated or wrapped despite JSON mode.
      // Never execute partial actions; report the actual finish reason and preserve project data.
      const reason = candidate?.finishReason || 'UNKNOWN';
      if (reason === 'MAX_TOKENS' || outputText.length > 0) {
        throw new Error('وصل رد Gemini لكنه لم يكن JSON مكتملًا؛ لم يتم تنفيذ أي تعديل لحماية المشروع. سبب الإنهاء: ' + reason + '. أعد إرسال الأمر بصياغة أقصر.');
      }
      throw new Error('تعذر تحليل رد Gemini: ' + parseError.message);
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.actions) || typeof parsed.reply !== 'string') {
      throw new Error('رد Gemini لا يطابق تنسيق أوامر Material Studio؛ لم يتم تنفيذ أي تعديل. أعد المحاولة.');
    }
    for (const action of (parsed.actions || [])) {
      if (action.material_id === 0) action.material_id = null;
      for (const field of ['name','color','category','supplier','code','finish','notes']) if (action[field] === '') action[field] = null;
    }
    return { ok: true, result: parsed };
  } catch (e) { console.error('Material Studio Gemini AI error:', e); return { ok: false, error: e.message || 'AI request failed.' }; }
});
// Edit the currently open render with Gemini image editing. The renderer sends only the
// current view image (not the entire desktop); the original is preserved by the app's undo history.
ipcMain.handle('material-studio:ai-edit-image', async (_event, payload) => {
  try {
    if (!fs.existsSync(AI_KEY_FILE())) throw new Error('أضف مفتاح Gemini API من إعدادات المساعد أولًا.');
    if (!safeStorage.isEncryptionAvailable()) throw new Error('التخزين الآمن للمفتاح غير متاح.');
    const key = safeStorage.decryptString(fs.readFileSync(AI_KEY_FILE()));
    const imageData = String(payload?.imageData || '');
    const prompt = String(payload?.prompt || '').trim();
    const match = imageData.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/i);
    if (!match) throw new Error('الصورة المفتوحة ليست صورة ثابتة مدعومة. اختر View تحتوي على صورة PNG أو JPG أو WebP.');
    if (!prompt) throw new Error('اكتب التعديل المطلوب على الصورة.');
    const mimeType = match[1].toLowerCase();
    const base64 = match[2];
    if (base64.length > 18_000_000) throw new Error('حجم الصورة كبير جدًا للإرسال. قلّل دقتها أو استخدم صورة أصغر.');
    // Use the Gemini Developer API's documented generateContent image-editing path.
    // The Interactions API endpoint used by the previous build was not compatible
    // with an AI Studio API key and its response shape did not match this client.
    const response = await fetchGeminiWithRetry('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent', {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { text: `Edit the supplied architectural/interior render according to this request: ${prompt}

Preserve the original camera angle, composition, perspective, room geometry, architectural dimensions, openings, furniture positions, lighting direction and all unrelated details. Apply only the requested visual changes. Return an edited image, not instructions. Include both text and image output.` },
            { inlineData: { mimeType, data: base64 } }
          ]
        }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
          imageConfig: { imageSize: '1K' }
        }
      })
    });
    let body = {};
    try { body = await response.json(); } catch {}
    if (!response.ok) {
      const msg = body?.error?.message || `HTTP ${response.status}`;
      if (response.status === 429) throw new Error('وصلنا لحد الاستخدام أو الحصة المتاحة لتعديل الصور لدى Google (429). لم تتغير الصورة. التفاصيل: ' + msg);
      if (response.status === 403) throw new Error('Google لا يسمح لهذا المفتاح باستخدام نموذج تعديل الصور أو توجد مشكلة صلاحيات. التفاصيل: ' + msg);
      if (response.status === 404) throw new Error('نموذج تعديل الصور غير متاح لهذا المفتاح أو المشروع (404). التفاصيل: ' + msg);
      throw new Error(`Gemini Image API (${response.status}): ${msg}`);
    }
    const parts = body?.candidates?.[0]?.content?.parts || [];
    const imagePart = parts.find(part => part?.inlineData?.data || part?.inline_data?.data);
    const imageBase64 = imagePart?.inlineData?.data || imagePart?.inline_data?.data;
    const outputText = parts.filter(part => part?.text).map(part => part.text).join(' ');
    if (!imageBase64) {
      const reason = body?.candidates?.[0]?.finishReason || 'unknown';
      throw new Error('Gemini لم يرجع صورة معدّلة. سبب الإنهاء: ' + reason + (outputText ? ' — ' + outputText : '') + '. لم يتم تغيير الصورة الأصلية.');
    }
    const outMime = imagePart?.inlineData?.mimeType || imagePart?.inline_data?.mime_type || 'image/png';
    return { ok: true, imageData: `data:${outMime};base64,${imageBase64}`, text: body?.output_text || '' };
  } catch (e) {
    console.error('Material Studio Gemini image edit error:', e);
    return { ok: false, error: e.message || 'Image edit failed.' };
  }
});

ipcMain.on('material-studio:save', (_e, storage) => {
  latestStorage = storage || {};
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { writeStorage(latestStorage); } catch (e) { console.error(e); } }, 350);
});
ipcMain.handle('material-studio:backup-now', async (_event, storage) => {
  try {
    if (storage && typeof storage === 'object') latestStorage = storage;
    writeStorage(latestStorage);
    makeBackup('manual');
    const newest = fs.readdirSync(BACKUP_DIR()).filter(x => x.endsWith('.json') && x.includes('manual-')).sort().pop();
    if (!newest) throw new Error('The backup file was not created.');
    return { ok: true, folder: BACKUP_DIR(), file: path.join(BACKUP_DIR(), newest) };
  } catch (e) { console.error('Manual backup failed:', e); return { ok: false, error: e.message }; }
});
ipcMain.handle('material-studio:open-backups', async () => {
  try { ensureDirs(); const error = await shell.openPath(BACKUP_DIR()); return { ok: !error, error: error || '', folder: BACKUP_DIR() }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('material-studio:open-data', async () => {
  try { ensureDirs(); const error = await shell.openPath(path.dirname(DATA_FILE())); return { ok: !error, error: error || '' }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('material-studio:restore-backup', async () => {
  try {
    ensureDirs();
    const picked = await dialog.showOpenDialog(win, {
      title: 'Restore Material Studio Backup',
      defaultPath: BACKUP_DIR(),
      properties: ['openFile'],
      filters: [{ name: 'Material Studio backup or project', extensions: ['json', 'mstudio'] }]
    });
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true };
    const parsed = JSON.parse(fs.readFileSync(picked.filePaths[0], 'utf8'));
    const storage = normalizeProjectData(parsed);
    if (fs.existsSync(DATA_FILE())) makeBackup('before-restore');
    writeStorage(storage);
    if (win && !win.isDestroyed()) win.loadFile(path.join(__dirname, 'app', 'board.html'));
    return { ok: true, file: picked.filePaths[0] };
  } catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('material-studio:save-project', async (_event, storage) => {
  try {
    const clean = storage && typeof storage === 'object' && !Array.isArray(storage) ? storage : {};
    if (!currentProjectPath) {
      const picked = await dialog.showSaveDialog(win, {
        title: 'Save Material Studio Project',
        defaultPath: path.join(app.getPath('documents'), 'Material Studio Project' + PROJECT_EXT),
        buttonLabel: 'Save Project',
        filters: [{ name: 'Material Studio Project', extensions: ['mstudio'] }]
      });
      if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
      const target = picked.filePath.toLowerCase().endsWith(PROJECT_EXT) ? picked.filePath : picked.filePath + PROJECT_EXT;
      return writeProjectFile(target, clean);
    }
    return writeProjectFile(currentProjectPath, clean);
  } catch (e) {
    console.error('Project save failed:', e);
    return { ok: false, error: e.message || 'Project save failed.' };
  }
});

ipcMain.handle('material-studio:export-pdf', async (_event, html) => {
  let pdfWindow = null;
  let tempFile = null;
  try {
    if (typeof html !== 'string' || !html.trim()) throw new Error('The Material Board PDF content is empty.');
    if (html.length > 80 * 1024 * 1024) throw new Error('The Material Board is too large to export as PDF.');
    const picked = await dialog.showSaveDialog(win, {
      title: 'Export Material Board PDF',
      defaultPath: path.join(app.getPath('documents'), 'Material Board.pdf'),
      buttonLabel: 'Export PDF',
      filters: [{ name: 'PDF Document', extensions: ['pdf'] }]
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    const target = picked.filePath.toLowerCase().endsWith('.pdf') ? picked.filePath : picked.filePath + '.pdf';
    tempFile = path.join(app.getPath('temp'), `material-studio-pdf-${process.pid}-${Date.now()}.html`);
    fs.writeFileSync(tempFile, html, 'utf8');
    pdfWindow = new BrowserWindow({
      show: false, width: 1200, height: 900,
      backgroundColor: '#ffffff',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false
      }
    });
    await pdfWindow.loadURL(pathToFileURL(tempFile).href);
    if (pdfWindow.webContents.isLoading()) {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('The PDF preview page did not finish loading.')), 30000);
        pdfWindow.webContents.once('did-finish-load', () => { clearTimeout(timer); resolve(); });
        pdfWindow.webContents.once('did-fail-load', (_event, code, description) => { clearTimeout(timer); reject(new Error(`Could not load the PDF preview (${code}): ${description}`)); });
      });
    }

    // Hidden BrowserWindows may pause requestAnimationFrame. Never wait for RAF here:
    // wait for fonts/images with bounded timeouts, then allow Chromium to finish layout.
    await pdfWindow.webContents.executeJavaScript(`(async()=>{
      if (document.fonts && document.fonts.ready) {
        await Promise.race([document.fonts.ready, new Promise(resolve=>setTimeout(resolve, 8000))]);
      }
      const images = Array.from(document.images || []);
      await Promise.all(images.map(img => {
        if (img.complete) return Promise.resolve();
        return new Promise(resolve => {
          let done = false;
          const finish = () => { if (!done) { done = true; resolve(); } };
          img.addEventListener('load', finish, { once: true });
          img.addEventListener('error', finish, { once: true });
          setTimeout(finish, 10000);
        });
      }));
      await new Promise(resolve => setTimeout(resolve, 350));
      if (!document.body || !document.body.children.length) throw new Error('The PDF preview is blank.');
      return { imageCount: images.length, failedImages: images.filter(img => !img.naturalWidth).length };
    })()`);

    const pdf = await Promise.race([
      pdfWindow.webContents.printToPDF({
        pageSize: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        displayHeaderFooter: false,
        margins: { top: 0, right: 0, bottom: 0, left: 0 }
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('PDF rendering timed out. Please try again with fewer or smaller images.')), 90000))
    ]);
    const pdfBuffer = Buffer.isBuffer(pdf) ? pdf : Buffer.from(pdf || []);
    if (pdfBuffer.length < 1000 || pdfBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new Error('PDF generation returned an invalid or empty document.');
    }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const partialTarget = target + '.partial-' + process.pid + '-' + Date.now();
    try {
      fs.writeFileSync(partialTarget, pdfBuffer, { flag: 'wx' });
      const written = fs.statSync(partialTarget);
      if (written.size !== pdfBuffer.length || written.size < 1000) throw new Error('The PDF file could not be written completely.');
      // Windows rename does not replace an existing destination; remove it only after
      // the new PDF has been fully rendered and verified.
      try { fs.rmSync(target, { force: true }); } catch (_) {}
      fs.renameSync(partialTarget, target);
      const finalStat = fs.statSync(target);
      if (finalStat.size !== pdfBuffer.length) throw new Error('The saved PDF size does not match the generated document.');
    } finally {
      try { fs.rmSync(partialTarget, { force: true }); } catch (_) {}
    }
    return { ok: true, file: target, bytes: pdfBuffer.length };
  } catch (e) {
    console.error('Material Board PDF export failed:', e);
    return { ok: false, error: e.message || 'PDF export failed.' };
  } finally {
    if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.close();
    if (tempFile) { try { fs.rmSync(tempFile, { force: true }); } catch (_) {} }
  }
});

ipcMain.handle('material-studio:save-as', async (_event, storage) => {
  try {
    const picked = await dialog.showSaveDialog(win, {
      title: 'Save Material Studio Project As',
      defaultPath: path.join(app.getPath('documents'), 'Material Studio Project' + PROJECT_EXT),
      buttonLabel: 'Save Project',
      filters: [{ name: 'Material Studio Project', extensions: ['mstudio'] }]
    });
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true };
    const target = picked.filePath.toLowerCase().endsWith(PROJECT_EXT) ? picked.filePath : picked.filePath + PROJECT_EXT;
    return writeProjectFile(target, storage);
  } catch (e) { return { ok: false, error: e.message }; }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 960, minWidth: 980, minHeight: 680,
    title: 'Material Studio', backgroundColor: '#f3f1ed',
    autoHideMenuBar: true,
    webPreferences: { preload: path.resolve(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  const preloadPath = path.resolve(__dirname, 'preload.js');
  if (!fs.existsSync(preloadPath)) throw new Error(`Material Studio preload file not found: ${preloadPath}`);
  win.webContents.on('preload-error', (_event, preload, error) => {
    console.error('Material Studio preload failed:', preload, error);
    dialog.showErrorBox('Material Studio startup error', `The desktop backup service could not start.\n\n${error.message}`);
  });
  win.webContents.on('did-fail-load', (_event, code, description) => console.error('Material Studio page failed to load:', code, description));
  win.loadFile(path.join(__dirname, 'app', 'board.html'));
  win.on('closed', () => { win = null; });
}
app.whenReady().then(() => {
  ensureDirs();
  latestStorage = readSavedStorage();
  if (pendingProjectPath) {
    try { const parsed = JSON.parse(fs.readFileSync(pendingProjectPath, 'utf8')); latestStorage = normalizeProjectData(parsed); writeStorage(latestStorage); }
    catch (e) { dialog.showErrorBox('Cannot open Material Studio project', e.message); }
  } else {
    openProjectFromArgv(process.argv);
  }
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => {
  clearTimeout(saveTimer);
  try { if (Object.keys(latestStorage).length) writeStorage(latestStorage); makeBackup('exit'); } catch (e) { console.error(e); }
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
