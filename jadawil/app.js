/* جداول — من صورة/PDF إلى جدول قابل للتعديل ثم ملف إكسل
   كل الحوسبة في المتصفح. لا سيرفر وسيط ولا تخزين للصور. */

import * as pdfjs from './vendor/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.min.mjs', import.meta.url).href;

import { makeWorkbook, detectRelations, describeRelations } from './export-xlsx.js';

/* ---------------- إعدادات ---------------- */
const LS = 'jadawil.settings.v1';
const PROXY_URL = 'https://jadawil-proxy.sharara-el-elm.workers.dev';
const DEFAULTS = {
  provider: 'gemini',
  apiKey: '',
  model: 'gemini-3.5-flash',
  quality: (localStorage.getItem('jadawil.quality.v1') || 'fast'),
  baseUrl: '',
  verify: false,
  absent: true,
  num: true,
  maxSide: 2000,
};
let S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS) || '{}') };

function saveSettings() { localStorage.setItem(LS, JSON.stringify(S)); }

/* ---------------- حالة ---------------- */
const state = {
  sheets: [],        // [{name, columns:[], rows:[[]], page:1}]
  active: 0,
  busy: false,
  lastFiles: null,
  flags: new Set(),  // "sheetIdx:r:c" خانات مشكوك فيها
  ctrl: null,        // AbortController للقراءة الحالية
};

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];

/* ---------------- أدوات نصية ---------------- */
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
function toLatinDigits(s) {
  return String(s).replace(/[٠-٩]/g, d => String(AR_DIGITS.indexOf(d)));
}
function isNumericish(v) {
  if (v == null) return false;
  const t = toLatinDigits(String(v)).trim().replace(/[٫,]/g, '.');
  return /^-?\d+(\.\d+)?$/.test(t);
}
function num(v) {
  return Number(toLatinDigits(String(v)).trim().replace(/[٫,]/g, '.'));
}
function normHeader(h) {
  return String(h || '')
    .replace(/[إأآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه')
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/\s+/g, ' ').trim().toLowerCase();
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function pad(n) { return String(n).padStart(2, '0'); }
function todayStamp() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/* ---------------- الإعدادات: الواجهة ---------------- */
const modal = $('#settingsModal');
function openSettings() {
  $('#inpKey').value = S.apiKey;
  $('#inpProvider').value = S.provider;
  $('#inpModel').value = S.model;
  if ($('#inpQuality')) $('#inpQuality').value = S.quality || 'fast';
  $('#inpBase').value = S.baseUrl;
  $('#inpVerify').checked = S.verify;
  $('#inpAbsent').checked = S.absent;
  $('#inpNum').checked = S.num;
  $('#inpSide').value = S.maxSide;
  $('#lblSide').textContent = S.maxSide;
  syncProviderUI();
  modal.hidden = false;
}
function closeSettings() { modal.hidden = true; }
function syncProviderUI() {
  const isGemini = $('#inpProvider').value === 'gemini';
  $('#fBase').hidden = isGemini;
  $('#inpModel').placeholder = isGemini ? 'gemini-3.5-flash' : 'qwen2.5-vl-72b-instruct:free';
  $('#btnClear').hidden = !S.apiKey;
}
$('#btnSettings').onclick = openSettings;
$('#btnCloseSettings').onclick = closeSettings;
$('#btnErrSettings').onclick = openSettings;
$('#btnErrSettings').addEventListener('click', () => { $('#errorBox').hidden = true; });
$('#inpProvider').onchange = syncProviderUI;
$('#inpSide').oninput = e => { $('#lblSide').textContent = e.target.value; };
$('#btnSaveSettings').onclick = () => {
  S.provider = $('#inpProvider').value;
  S.apiKey = $('#inpKey').value.trim();
  S.quality = $('#inpQuality').value === 'accurate' ? 'accurate' : 'fast';
  localStorage.setItem('jadawil.quality.v1', S.quality);
  S.model = $('#inpModel').value.trim() || (S.provider === 'gemini' ? (S.quality === 'accurate' ? 'gemini-3.8-flash' : 'gemini-3.5-flash') : '');
  S.baseUrl = $('#inpBase').value.trim();
  S.verify = $('#inpVerify').checked;
  S.absent = $('#inpAbsent').checked;
  S.num = $('#inpNum').checked;
  S.maxSide = Number($('#inpSide').value);
  saveSettings();
  closeSettings();
  refreshKeyHint();
};
$('#btnClear').onclick = () => {
  S.apiKey = '';
  saveSettings();
  $('#inpKey').value = '';
  refreshKeyHint();
};
function refreshKeyHint() {
  $('#keyHint').hidden = true;
}
modal.addEventListener('click', e => { if (e.target === modal) closeSettings(); });


/* ---------------- تنبيه انتهاء القراءة ---------------- */
const NOTIFY_KEY = 'jadawil.notify.v1';
let notifyMuted = localStorage.getItem(NOTIFY_KEY) === 'mute';

function syncMuteBtn() {
  const b = $('#btnMute');
  if (b) { b.textContent = notifyMuted ? '🔕' : '🔔'; b.title = notifyMuted ? 'الصوت مقفول' : 'الصوت مفتوح'; }
}
function beep() {
  if (notifyMuted) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ac = new Ctx();
    const o = ac.createOscillator(), g = ac.createGain();
    o.connect(g); g.connect(ac.destination);
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.22, ac.currentTime + 0.02);
    o.start(); o.stop(ac.currentTime + 0.32);
    setTimeout(() => { try { ac.close(); } catch (e) { } }, 700);
  } catch (e) { }
}
function vibrate() {
  if (notifyMuted) return;
  try { if (navigator.vibrate) navigator.vibrate([140, 90, 140]); } catch (e) { }
}
function askNotify() {
  try {
    if (!('Notification' in window)) return;
    if (Notification.permission === 'default') Notification.requestPermission().catch(() => { });
  } catch (e) { }
}
function notifyDone(ok, text) {
  beep(); vibrate();
  const banner = $('#doneBanner');
  if (banner) {
    banner.hidden = false;
    banner.className = 'done-banner ' + (ok ? 'ok' : 'bad');
    banner.textContent = text;
  }
  try {
    if (document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      new Notification('جداول', { body: text, tag: 'jadawil' });
    }
  } catch (e) { }
}
$('#btnMute').onclick = () => {
  notifyMuted = !notifyMuted;
  localStorage.setItem(NOTIFY_KEY, notifyMuted ? 'mute' : 'on');
  syncMuteBtn();
  if (!notifyMuted) { beep(); vibrate(); }
};
syncMuteBtn();

/* ---------------- قراءة الملفات ---------------- */
const fileInput = $('#fileInput');
const cameraInput = $('#cameraInput');

/* قايمة الصور المضافة: المستخدم يضيف كذا صورة، يشيل اللي مش عاجبه، وبعدين يبدأ القراءة */
const queue = [];
let queueSeq = 0;
const IMG_RE = /\.(jpe?g|png|webp|heic|heif|bmp|gif)$/i;
function isSupportedFile(f) {
  if (!f) return false;
  if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '')) return true;
  return (f.type && f.type.indexOf('image/') === 0) || IMG_RE.test(f.name || '');
}
function addToQueue(list) {
  const files = [...list].filter(isSupportedFile);
  for (const f of files) {
    queue.push({ id: ++queueSeq, file: f, url: (f.type && f.type.indexOf('image/') === 0) ? URL.createObjectURL(f) : '' });
  }
  renderQueue();
  // لو كان في جدول قديم معروض، نظهّر شاشة البداية عشان القايمة والزرار يبانوا
  if (files.length && $('#start') && $('#start').hidden) $('#start').hidden = false;
  return files.length;
}
function removeFromQueue(id) {
  const i = queue.findIndex(q => q.id === id);
  if (i < 0) return;
  if (queue[i].url) { try { URL.revokeObjectURL(queue[i].url); } catch (e) { } }
  queue.splice(i, 1);
  renderQueue();
}
function clearQueue() {
  queue.forEach(q => { if (q.url) { try { URL.revokeObjectURL(q.url); } catch (e) { } } });
  queue.length = 0;
  renderQueue();
}
function renderQueue() {
  const wrap = $('#queueWrap'), list = $('#queueList'), count = $('#queueCount');
  if (!wrap || !list) return;
  const n = queue.length;
  wrap.hidden = n === 0;
  if (count) count.textContent = n === 0 ? 'مفيش صور مضافة' : n === 1 ? 'صورة واحدة مضافة' : `${n} صور مضافة`;
  list.innerHTML = queue.map((q, i) => {
    const isPdf = q.file.type === 'application/pdf' || /\.pdf$/i.test(q.file.name || '');
    const name = esc(q.file.name || `صورة ${i + 1}`);
    const size = q.file.size ? `${Math.max(1, Math.round(q.file.size / 1024))} ك.ب` : '';
    const thumb = q.url ? `<img src="${q.url}" alt="">` : `<span class="q-pdf">PDF</span>`;
    return `<li class="q-item" data-id="${q.id}">
      <span class="q-num">${i + 1}</span>
      <span class="q-thumb">${thumb}</span>
      <span class="q-meta"><b>${name}</b><small>${isPdf ? 'PDF — كل الصفحات' : size}</small></span>
      <button class="q-del" type="button" data-del="${q.id}" title="شيل الملف ده" aria-label="شيل">✕</button>
    </li>`;
  }).join('');
  list.querySelectorAll('[data-del]').forEach(b => { b.onclick = () => removeFromQueue(Number(b.dataset.del)); });
}
$('#btnPick').onclick = e => { e.stopPropagation(); fileInput.click(); };
$('#btnPickMore').onclick = e => { e.stopPropagation(); fileInput.click(); };
$('#btnCamera').onclick = e => { e.stopPropagation(); cameraInput.click(); };
$('#drop').onclick = () => fileInput.click();
$('#drop').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } };
fileInput.onchange = () => { if (fileInput.files.length) { addToQueue(fileInput.files); fileInput.value = ''; } };
cameraInput.onchange = () => { if (cameraInput.files.length) { addToQueue(cameraInput.files); cameraInput.value = ''; } };
$('#btnClearQueue').onclick = () => { if (queue.length && confirm('تشيل كل الملفات المضافة؟')) clearQueue(); };
$('#btnStartRead').onclick = () => { if (!queue.length || state.busy) return; start(queue.map(q => q.file)); };

['dragenter', 'dragover'].forEach(ev => $('#drop').addEventListener(ev, e => {
  e.preventDefault(); $('#drop').classList.add('over');
}));
['dragleave', 'drop'].forEach(ev => $('#drop').addEventListener(ev, e => {
  e.preventDefault(); $('#drop').classList.remove('over');
}));
$('#drop').addEventListener('drop', e => {
  const f = e.dataTransfer?.files;
  if (f && f.length) addToQueue(f);
});

async function fileToImagePage(file) {
  // صورة عادية → dataURL مضغوطة
  const bmp = await createImageBitmap(file);
  return { dataUrl: bitmapToJpeg(bmp, S.maxSide), label: file.name };
}

function bitmapToJpeg(bmp, maxSide) {
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.92);
}

async function pdfToPages(file) {
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const out = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const base = page.getViewport({ scale: 1 });
    // نضبط العرض المستهدف على maxSide مع الحفاظ على أقصى دقة معقولة
    const scale = Math.min(4, S.maxSide / base.width);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    out.push({ dataUrl: c.toDataURL('image/jpeg', 0.92), label: `صفحة ${p}` });
  }
  return out;
}

/* ---------------- نداء الموديل ---------------- */
const SYSTEM_PROMPT = `أنت محرّك دقيق لتحويل صور الجداول (جداول درجات مدرسية عربية) إلى بيانات منظمة.
اقرأ الجدول المرسوم في الصورة واستخرجه بالكامل.

قواعد صارمة:
1) انسخ محتوى كل خلية كما هو تمامًا: لا تترجم، لا تصحّح الإملاء، لا تعيد صياغة الأسماء، لا تغيّر ترتيب الأعمدة.
2) اكتب كل الأرقام بأرقام لاتينية 0-9 (حوّل ٠١٢٣٤٥٦٧٨٩ إلى 0123456789).
   خد بالك من الخط اليدوي: الرمز اللي شكله V أو ٧ هو 7، واللي شكله Λ أو ٨ هو 8، واللي شكله ٦ هو 6، و٥ هو 5، و٤ هو 4.
   متكتبش أي حرف لاتيني (زي v) مكان رقم أبدًا.
3) كل صف يجب أن يحتوي نفس عدد الأعمدة بالضبط. الخانة الفارغة تُكتب "" وليست null.
4) لا تحذف صفًا، ولا تدمج صفين، ولا تخترع اسمًا أو رقمًا غير موجود. عدد الصفوف في الناتج لازم يساوي عدد صفوف البيانات المرئية.
5) إذا كانت خانة غير مقروءة بشكل قاطع اكتب فيها "؟" بدل التخمين.
6) الأعمدة: استخدم عناوين الأعمدة كما هي مكتوبة في رأس الجدول. لو مفيش رأس واضح، سمّها "عمود 1"، "عمود 2"…
11) الأرقام العربية بخط اليد — راجع الشكل ده قبل ما تكتب أي رقم:
   ٠ = نقطة أو دايرة صغيرة فاضية → صفر.
   ٥ = دايرة أو شكل قلب صغير → خمسة، ومش صفر أبدًا.
   ١٥ = خمسة عشر (مش عشرة). ١٦ = ستة عشر (مش ثلاثة عشر). ١٣ = ثلاثة عشر. ١٤ = أربعة عشر.
   ٦ = زي ٧، ٧ = زي V، ٨ = زي ^، ٩ = زي 9، ٤ = زي ٣ مقلوبة، ٣ = زي ٣، ٢ = زي ٢.
12) اقرأ كل خانة رقمية رقم رقم واكتب كل الأرقام اللي شايفها فيها. الخانة اللي فيها رقمين لازم يطلع منها رقمين، وممنوع تسيب رقم منهم أو تحوّل ٥ لـ٠.
13) قبل ما ترجّع الإجابة راجع كل خانة رقمية تاني: هل الرقم اللي كتبته شكله زي اللي في الصورة بالظبط؟`;
const ABSENT_RULE = `
7) الغياب: الطالب الغائب تُكتب درجاته بحرف أو شخبطة (غالبًا "س") بدل الأرقام، أو يُظلَّل صفه بقلم تحديد، أو تُخطَّ خاناته الخمس بخط أحمر.
   في هذه الحالة اكتب "غ" في خانات الدرجات الخمس (الاختبارات الشهرية، المواظبة، الواجبات، التقييم الأسبوعي، الدرجة النهائية) واكتب "غياب" في عمود الملاحظات. لا تترك خانات صف الغياب فارغة.
8) التصحيح بالقلم الأحمر: لو رقم مكتوب بالقلم الأحمر فوق رقم آخر في نفس الخانة، فاكتب الرقم الأحمر (الأحدث) هو القيمة.
9) لو خانة واحدة بس عليها علامة X أو خط أحمر فوق رقم مقروء، اقرأ الرقم واكتبه ولا تعتبرها غيابًا.
10) أضف عمودًا أخيرًا باسم "ملاحظات" إذا وُجدت أي علامات أو كتابات هامشية في الصفحة، وإلا فلا تضفه.`;

const SCHEMA = {
  type: 'OBJECT',
  properties: {
    columns: { type: 'ARRAY', items: { type: 'STRING' } },
    rows: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'STRING' } } },
    page_note: { type: 'STRING' },
  },
  required: ['columns', 'rows'],
};

function userPrompt(pageIdx, total) {
  return `هذه صفحة ${pageIdx} من ${total} من كشف درجات.
استخرج جدول البيانات كاملًا وأعِد JSON بالمخطط: columns (عناوين الأعمدة بالترتيب من اليمين إلى اليسار) و rows (كل صف مصفوفة نصوص بنفس طول columns) و page_note (أي عنوان أو ملاحظة مكتوبة أعلى/أسفل الجدول مثل الفصل أو رقم الكشف، وإلا فسلسلة فارغة).
لا تُرجع أي شيء خارج JSON.
مهم: صف عناوين الأعمدة مش صف بيانات. الأرقام اللي تحت العناوين (أوزان الدرجات زي ٥ أو ١٠ أو ٢٥) مش درجات طالب — متحطهاش في صف. أول صف في rows لازم يكون أول طالب، وأول خانة فيه (بعد م/رقم الجلوس) اسم، مش رقم.`;
}

async function callGemini(imgDataUrl, prompt, modelOverride) {
  const model = modelOverride || activeModel || S.model;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const b64 = imgDataUrl.split(',')[1];
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT + (S.absent ? ABSENT_RULE : '') }] },
    contents: [{ role: 'user', parts: [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: b64 } }] }],
    generationConfig: {
      temperature: 0,
      responseMimeType: 'application/json',
      responseSchema: SCHEMA,
      maxOutputTokens: 32768,
    },
  };
  // المفتاح على السيرفر (بروكسي) — لو المستخدم حط مفتاحه الشخصي بنبعت لجوجل مباشرة
  const useOwnKey = !!S.apiKey;
  const target = useOwnKey ? url : PROXY_URL;
  const reqBody = useOwnKey ? JSON.stringify(body) : JSON.stringify({ model, payload: body });
  const reqHeaders = useOwnKey
    ? { 'Content-Type': 'application/json', 'x-goog-api-key': S.apiKey }
    : { 'Content-Type': 'application/json' };
  const res = await fetch(target, { method: 'POST', headers: reqHeaders, body: reqBody, signal: S.__signal || undefined });
  if (!res.ok) throw new ApiError(await readApiError(res), res.status);
  const data = await res.json();
  const cand = data.candidates?.[0];
  const txt = (cand?.content?.parts || []).map(p => p.text || '').join('');
  if (!txt) throw new ApiError('الموديل رجّع رد فاضي. جرّب تاني أو غيّر الموديل.', 0);
  if (cand?.finishReason === 'MAX_TOKENS') throw new ApiError('الرد اتقطع (جدول كبير جدًا لصفحة واحدة). قلّل حجم الصورة أو جرّب موديل تاني.', 0);
  return parseJsonLoose(txt);
}

async function callOpenAICompat(imgDataUrl, prompt) {
  const base = (S.baseUrl || '').replace(/\/+$/, '');
  const url = `${base}/chat/completions`;
  const body = {
    model: S.model,
    temperature: 0,
    max_tokens: 8192,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT + (S.absent ? ABSENT_RULE : '') + '\nأرجع JSON فقط بالمفاتيح columns و rows و page_note.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: imgDataUrl } },
        ],
      },
    ],
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${S.apiKey}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new ApiError(await readApiError(res), res.status);
  const data = await res.json();
  const txt = data.choices?.[0]?.message?.content || '';
  if (!txt) throw new ApiError('الموديل رجّع رد فاضي.', 0);
  return parseJsonLoose(txt);
}

class ApiError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function readApiError(res) {
  let detail = '';
  try {
    const j = await res.json();
    detail = j?.message || j?.error?.message || JSON.stringify(j).slice(0, 300);
  } catch { try { detail = (await res.text()).slice(0, 300); } catch { } }
  if (res.status === 400 && /API key not valid/i.test(detail)) return 'المفتاح غلط أو مش مفعّل. راجع المفتاح في الإعدادات.';
  if (res.status === 401 || res.status === 403) return `المفتاح مرفوض (${res.status}). راجع المفتاح والصلاحيات.\n${detail}`;
  if (res.status === 429) return detail && /[\u0600-\u06FF]/.test(detail)
    ? detail
    : 'الخدمة مشغولة أو وصلنا لحد الاستخدام دلوقتي. استنى شوية وجرّب تاني.';
  if (res.status >= 500) return 'خدمة الموديل مش متاحة دلوقتي. حاول تاني بعد شوية.';
  return `خطأ من الـAPI (${res.status}): ${detail}`;
}

function parseJsonLoose(txt) {
  let t = String(txt).trim();
  t = t.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try { return JSON.parse(t); } catch { }
  const i = t.indexOf('{'), j = t.lastIndexOf('}');
  if (i >= 0 && j > i) {
    try { return JSON.parse(t.slice(i, j + 1)); } catch { }
  }
  throw new ApiError('رد الموديل مش JSON صالح. حاول تاني.', 0);
}

async function withRetry(fn, tries = 3) {
  let wait = 2500;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      const retriable = e instanceof ApiError && (e.status === 429 || e.status === 503 || e.status === 500 || e.status === 0);
      if (!retriable || i === tries - 1) throw e;
      await sleep(wait); wait *= 2.2;
    }
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

const FAST_MODEL = 'gemini-3.5-flash';        // الافتراضي: دقيق في الأرقام المكتوبة بخط اليد
const ACCURATE_MODEL = 'gemini-3.8-flash';    // الأدق (أبطأ)
const LITE_MODEL = 'gemini-3.5-flash-lite';   // احتياطي سريع لما التانيين يكونوا مشغولين
let activeModel = null;
let usedModel = '';
let degradedFrom = '';

async function callModel(img, prompt) {
  if (S.provider !== 'gemini') return withRetry(() => callOpenAICompat(img, prompt));
  const preferred = S.quality === 'accurate' ? ACCURATE_MODEL : FAST_MODEL;
  const first = activeModel || preferred;
  // الافتراضي (3.5-flash) بيقرأ الأرقام بدقة، والأدق (3.8) لو المستخدم اختاره،
  // والاحتياطي السريع (flash-lite) بس لما الموديلات الأحسن تكون مشغولة.
  const chain = S.quality === 'accurate'
    ? [first, ACCURATE_MODEL, FAST_MODEL, LITE_MODEL]
    : [first, FAST_MODEL, LITE_MODEL];
  const uniq = [];
  for (const m of chain) if (!uniq.includes(m)) uniq.push(m);
  let lastErr = null;
  for (const m of uniq) {
    try {
      const out = await withRetry(() => callGemini(img, prompt, m));
      if (m !== preferred) { degradedFrom = preferred; setProgress($('#progTitle').textContent, `الموديل ${preferred} مشغول — شغّال على ${m}`); }
      activeModel = m;
      usedModel = m;
      return out;
    } catch (e) {
      lastErr = e;
      const busy = e instanceof ApiError && (e.status === 503 || e.status === 500);
      if (!busy) throw e;
    }
  }
  throw lastErr || new ApiError('كل الموديلات مشغولة دلوقتي. حاول بعد دقيقة.', 503);
}


/* ---------------- قالب الأعمدة: نمنع الموديل من تقطيع الخانات ---------------- */
const ID_KEYS = new Set(['idx', 'name', 'class']);

function templateFrom(t) {
  const ids = [];
  const rest = [];
  t.columns.forEach((h, i) => {
    const k = headerKey(h);
    if (ID_KEYS.has(k) && ids.length < 3) ids.push({ h, i });
    else rest.push({ h, i });
  });
  if (rest.length < 4) return { ok: true, ids, period: [], reps: 0 };
  const keys = rest.map(r => headerKey(r.h));
  let period = 0;
  for (let p = 2; p <= Math.floor(keys.length / 2); p++) {
    let good = true;
    for (let i = p; i < keys.length; i++) if (keys[i] !== keys[i % p]) { good = false; break; }
    if (good) { period = p; break; }
  }
  if (!period || keys.length % period !== 0) {
    // كشف بفترة واحدة: مفيش تكرار، وده طبيعي — نعتبره قالب سليم لو الأعمدة قليلة
    if (keys.length <= 14) return { ok: true, ids, period: rest.map(r => r.h), reps: 1, single: true };
    return { ok: false, ids, period: [], reps: 0, reason: 'no-cycle' };
  }
  const names = rest.slice(0, period).map(r => r.h);
  const numericOnly = names.some(n => /^[0-9٠-٩]+$/.test(String(n).trim()));
  const dupWithin = new Set(names.map(n => headerKey(n))).size !== names.length;
  return {
    ok: !numericOnly && !dupWithin && period >= 3,
    ids, period: names, reps: keys.length / period,
    reason: numericOnly ? 'weight-columns' : dupWithin ? 'duplicate-names' : ''
  };
}

function constrainedPrompt(base, tpl) {
  const idNames = tpl.ids.map(x => x.h).join('، ');
  const per = tpl.period.join('، ');
  return base + `\n\nمهم جدًا: الأعمدة لازم تكون بالضبط كالتالي: ${idNames}، ثم ${tpl.reps} فترة مكرّرة، كل فترة ${tpl.period.length} أعمدة بنفس الترتيب: ${per}.` +
    `\nممنوع تقطيع الخانة: الرقم ١٠ أو ٢٥ يُكتب في خانة واحدة كما هو، وممنوع إضافة عمود للدرجة العظمى أو للأوزان.` +
    `\nكل صف لازم يكون بنفس عدد الأعمدة بالظبط.`;
}

/* ---------------- تنقية الناتج ---------------- */

/* ---------------- صف العناوين والأوزان: مايتحولش لصف طالب ---------------- */
function isNumericCell(v) {
  const t = String(v ?? '').trim();
  return t !== '' && /^[0-9]+([.,][0-9]+)?$/.test(t);
}

/* وزن العمود: رقم في عنوان العمود، زي «درجة الحصة ٥» أو «٢٥» */
function headerWeight(h) {
  const t = String(h ?? '');
  const m = t.match(/([0-9]{1,3})\s*$/);
  if (m) return Number(m[1]);
  if (/^[0-9]{1,3}$/.test(t.trim())) return Number(t.trim());
  return null;
}

/* هل الصف ده صف أوزان (أرقام تحت العناوين) مش صف طالب؟ */
function looksLikeWeightRow(table, row) {
  const nameCol = table.columns.findIndex(h => headerKey(h) === 'name');
  if (nameCol >= 0) {
    const nameCell = String(row[nameCol] ?? '').trim();
    if (nameCell && !isNumericCell(nameCell)) return false; // فيه اسم → صف طالب
  }
  let weightsMatched = 0, numericCells = 0, filled = 0;
  table.columns.forEach((h, i) => {
    const v = String(row[i] ?? '').trim();
    if (!v) return;
    filled++;
    if (!isNumericCell(v)) return;
    numericCells++;
    const w = headerWeight(h);
    if (w !== null && Number(v) === w) weightsMatched++;
  });
  if (!filled) return false;
  if (weightsMatched >= Math.max(2, Math.ceil(filled * 0.5))) return true;   // أرقام = أوزان العناوين
  if (numericCells === filled && nameCol >= 0 && !String(row[nameCol] ?? '').trim()) return true; // صف أرقام بدون اسم
  return false;
}

/* هل الجدول مزحوم؟ لازم كل صف بيانات يبدأ باسم */
function shiftedRows(table) {
  const nameCol = table.columns.findIndex(h => headerKey(h) === 'name');
  if (nameCol < 0) return [];
  const bad = [];
  table.rows.forEach((r, i) => {
    const v = String(r[nameCol] ?? '').trim();
    if (!v || isNumericCell(v)) bad.push(i);
  });
  return bad;
}

function normalizeTable(raw) {
  let cols = Array.isArray(raw.columns) ? raw.columns.map(c => String(c ?? '').trim()) : [];
  let rows = Array.isArray(raw.rows) ? raw.rows.map(r => (Array.isArray(r) ? r.map(c => (c == null ? '' : String(c))) : [])) : [];

  // لو أول صف هو نفسه رأس الجدول، احذفه
  if (rows.length && cols.length && rows[0].length === cols.length) {
    const same = rows[0].filter((c, i) => normHeader(c) === normHeader(cols[i])).length;
    if (same >= Math.max(2, Math.ceil(cols.length * 0.7))) rows.shift();
  }
  // توحيد الطول
  const width = Math.max(cols.length, ...rows.map(r => r.length), 1);
  while (cols.length < width) cols.push(`عمود ${cols.length + 1}`);
  rows = rows.map(r => { const x = r.slice(0, width); while (x.length < width) x.push(''); return x; });
  // حذف صفوف فارغة تمامًا
  rows = rows.filter(r => r.some(c => String(c).trim() !== ''));
  // شيل أي صف عناوين/أوزان من أول الجدول قبل ما يتحسب صف طالب
  const probe = { columns: cols, rows };
  let guard = 0;
  while (rows.length && guard++ < 4) {
    const first = rows[0];
    const sameAsHeader = first.filter((c, i) => normHeader(c) === normHeader(cols[i])).length >= Math.max(2, Math.ceil(cols.length * 0.6));
    if (sameAsHeader || looksLikeWeightRow(probe, first)) rows.shift();
    else break;
  }
  // دمج أعمدة الهوية المكرّرة (م / # / الاسم / رقم الجلوس / الفصل) — نخلي عمود واحد لكل نوع
  {
    const byKey = new Map();
    cols.forEach((h, i) => {
      const k = headerKey(h);
      if (!['idx', 'name', 'seat', 'class'].includes(k)) return;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(i);
    });
    const drop = new Set();
    byKey.forEach(idxs => {
      if (idxs.length < 2) return;
      const filled = i => rows.reduce((n, r) => n + (String(r[i] ?? '').trim() !== '' ? 1 : 0), 0);
      const keep = idxs.slice().sort((a, b) => filled(b) - filled(a) || a - b)[0];
      idxs.forEach(i => { if (i !== keep) drop.add(i); });
    });
    if (drop.size) {
      const keepIdx = cols.map((_, i) => i).filter(i => !drop.has(i));
      cols = keepIdx.map(i => cols[i]);
      rows = rows.map(r => keepIdx.map(i => r[i]));
    }
  }
  // ترتيب أعمدة الهوية: م قبل الاسم (زي الورقة)
  {
    const iIdx = cols.findIndex(h => headerKey(h) === 'idx');
    const iName = cols.findIndex(h => headerKey(h) === 'name');
    if (iIdx > -1 && iName > -1 && iIdx > iName) {
      const swap = (arr, a, b) => { const t = arr[a]; arr[a] = arr[b]; arr[b] = t; };
      swap(cols, iIdx, iName);
      rows.forEach(r => swap(r, iIdx, iName));
    }
  }
  // أرقام لاتينية
  rows = rows.map(r => r.map(c => toLatinDigits(c)));
  // تصحيح اتجاه الرقم: قيمة أكبر من سقف عمودها = غالبًا مقروءة بالعكس (53 ← 35)
  const digitFixes = [];
  rows = rows.map((r, ri) => r.map((v, ci) => {
    const w = columnWeight(cols[ci]);
    if (w === null) return v;
    const t = String(v ?? '').trim();
    if (!t || !/^[0-9]+$/.test(t)) return v;
    const n = Number(t);
    if (n <= w) return v;
    const rev = Number(t.split('').reverse().join(''));
    if (rev <= w && rev >= 0) { digitFixes.push({ i: ri, c: ci, from: n, to: rev }); return String(rev); }
    return v;
  }));
  return { columns: cols, rows, digitFixes };
}

/* ---------------- التدفّق الرئيسي ---------------- */
async function start(fileList) {
  if (state.busy) return;
  if (navigator.onLine === false) {
    showError('مفيش اتصال بالنت. قراءة صورة جديدة محتاجة نت لأن الموديل على سيرفرات جوجل.\nتقدر تفتح الجداول المحفوظة على جهازك، تعدّلها، وتحمّلها إكسل من غير نت.');
    $('#start').hidden = false;
    return;
  }
  const files = [...fileList];
  state.lastFiles = files;
  askNotify();
  state.ctrl = new AbortController();
  S.__signal = state.ctrl.signal;
  setBusy(true);
  $('#errorBox').hidden = true;
  $('#result').hidden = true;
  $('#start').hidden = true;
  showProgress(true);
  setSteps([{ t: 'تجهيز الصفحات', s: 'now' }]);

  try {
    const pages = [];
    for (const f of files) {
      if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) pages.push(...await pdfToPages(f));
      else pages.push(await fileToImagePage(f));
    }
    if (!pages.length) throw new Error('مفيش صفحات مقروءة في الملف.');

    state.sheets = [];
    state.flags.clear();

    for (let i = 0; i < pages.length; i++) {
      setProgress(`قراءة الصفحة ${i + 1} من ${pages.length}`, `دقة ${S.maxSide}px · ${S.model}`);
      setSteps(buildSteps(i, pages.length, 'read'));
      const basePrompt = userPrompt(i + 1, pages.length);
      let raw = await callModel(pages[i].dataUrl, basePrompt);
      let table = normalizeTable(raw);
      // لو تقسيم الأعمدة مش مطابق للقالب، نعيد القراءة بتعليمات صريحة (مرتين كحد أقصى)
      let tpl = templateFrom(table);
      let shifted = shiftedRows(table);
      for (let t = 0; t < 2 && (!tpl.ok || shifted.length); t++) {
        setProgress(`إعادة قراءة الصفحة ${i + 1} من ${pages.length}`, 'تثبيت عدد الأعمدة');
        const extra = shifted.length
          ? `\nلاحظ: في القراءة السابقة أول صف كان أرقام مش أسماء (زحزحة). صف الأوزان اللي تحت العناوين مايتحسبش صف بيانات، وأول صف لازم يكون اسم طالب.`
          : '';
        raw = await callModel(pages[i].dataUrl, constrainedPrompt(basePrompt, tpl) + extra);
        table = normalizeTable(raw);
        tpl = templateFrom(table);
        shifted = shiftedRows(table);
      }
      table = enforceRows(table);
      table.computedList = applyComputedTotals(table);
      table.computedCells = new Set((table.computedList || []).map(x => `${x.i}:${x.col}`));
      table.templateOk = tpl.ok;
      table.shifted = shifted.length;
      table.templateNote = tpl.ok ? '' : (tpl.reason === 'weight-columns'
        ? 'الموديل قسّم الخانات وزاد أعمدة أوزان — الأرقام محتاجة مراجعة'
        : 'عدد الأعمدة مش مطابق لقالب الكشف — الأرقام محتاجة مراجعة');
      let note = raw.page_note || '';

      if (S.verify && table.rows.length > 3) {
        setProgress(`مراجعة الصفحة ${i + 1} من ${pages.length}`, 'مراجعة خلية بخلية');
        setSteps(buildSteps(i, pages.length, 'verify'));
        const fixed = await verifyPage(pages[i].dataUrl, table);
        if (fixed && fixed.rows.length) table = fixed;
      }
      mergePage(table, note, pages.length, i);
    }

    if (!state.sheets.length || !state.sheets[0].rows.length) throw new Error('الموديل مرجّعش أي صفوف. جرّب صورة أوضح أو دقة أعلى من الإعدادات.');

    // ترتيب الأعمدة بشكل ثابت (الموديل بيرجّعها معكوسة أحيانًا)
    for (const sh of state.sheets) reorderCanonical(sh);
    // صفحات الـPDF ممكن تكون مش بالترتيب → نرتّب حسب رقم الجلوس لو موجود
    state.autoSorted = false;
    for (const sh of state.sheets) {
      const seat = findSeatCol(sh);
      if (seat >= 0 && sh.rows.length > 1) { sortSheet(sh, seat); state.autoSorted = true; }
    }
    if (state.sheets.length === 1) state.sheets[0].name = 'الجدول';
    state.active = 0;
    renderAll();
    $('#result').hidden = false;
    showProgress(false);
    runQuality(true);
    saveLast();
    const total = state.sheets.reduce((n, sh) => n + sh.rows.length, 0);
    notifyDone(true, `تمت القراءة — ${total} صف جاهز للمراجعة.`);
    if (usedModel) {
      const nm = usedModel === 'gemini-3.8-flash' ? 'الأدق (3.8-flash)'
        : usedModel === 'gemini-3.5-flash' ? 'العادي (3.5-flash)'
        : usedModel === 'gemini-3.5-flash-lite' ? 'السريع (3.5-flash-lite) — راجع الأرقام كويس' : usedModel;
      const msg = degradedFrom
        ? `الموديل المستخدم: ${nm} — لأن ${degradedFrom === 'gemini-3.8-flash' ? 'الأدق' : degradedFrom} كان مشغول. لو النتيجة مش دقيقة جرّب تاني بعد شوية.`
        : `الموديل المستخدم: ${nm}.`;
      const bar = $('#doneNote') || (() => { const d = document.createElement('div'); d.id = 'doneNote'; d.className = 'done-note'; $('#result').prepend(d); return d; })();
      bar.textContent = msg;
    }
  } catch (e) {
    if (e && (e.name === 'AbortError' || /abort/i.test(String(e.message || '')))) {
      S.__signal = null; state.ctrl = null; state.busy = false;
      return;
    }
    showProgress(false);
    const info = explainError(e);
    if (info) {
      showError(info);
      $('#start').hidden = false;
      notifyDone(false, 'القراءة وقفت: ' + info.title);
    }
  } finally {
    S.__signal = null; state.ctrl = null;
    setBusy(false);
  }
}

async function verifyPage(img, table) {
  const payload = JSON.stringify({ columns: table.columns, rows: table.rows });
  const p = `دي نتيجة استخراج أولية لصفحة من كشف درجات:
${payload}

راجعها مقابل الصورة خلية بخلية. صحّح أي رقم أو اسم أو خانة ناقصة أو صف ناقص أو صف زائد.
راعِ خصوصًا: الأرقام المكتوبة بخط اليد، الأصفار والأرقام المتشابهة (2/3، 6/7، 4/5)، وترتيب الأعمدة من اليمين لليسار.
أعِد JSON كامل بنفس المخطط (columns و rows) بعد التصحيح، بدون أي شرح.`;
  try {
    const out = await callModel(img, p);
    return normalizeTable(out);
  } catch {
    return null; // المراجعة اختيارية: لو فشلت نكمل بالنتيجة الأولى
  }
}

function classFromNote(note) {
  const m = String(note || '').match(/الفصل[^0-9\u0660-\u0669]{0,8}([0-9\u0660-\u0669]+\s*[\/\\-]\s*[0-9\u0660-\u0669]+)/);
  return m ? toLatinDigits(m[1].replace(/\s+/g, '')) : '';
}

function addClassColumn(table, cls) {
  if (!cls) return;
  if (table.columns.some(c => /الفصل/.test(String(c)))) return;
  const nameIdx = table.columns.findIndex(c => /الاسم|اسم الطالب/.test(String(c)));
  const at = nameIdx >= 0 ? nameIdx + 1 : table.columns.length;
  table.columns.splice(at, 0, 'الفصل');
  table.rows.forEach(r => r.splice(at, 0, cls));
}


const CANON = ['م', 'رقم الجلوس', 'الاسم', 'الفصل', 'الاختبارات الشهرية', 'المواظبة', 'الواجبات', 'التقييم الأسبوعي', 'الدرجة النهائية', 'ملاحظات'];
function canonRank(h) {
  const n = normHeader(h);
  if (/^م$/.test(n)) return 0;
  if (/جلوس/.test(n)) return 1;
  if (/الاسم|اسم الطالب/.test(n)) return 2;
  if (/الفصل/.test(n)) return 3;
  if (/اختبار/.test(n)) return 4;
  if (/مواظب/.test(n)) return 5;
  if (/واجب/.test(n)) return 6;
  if (/اسبوع/.test(n)) return 7;
  if (/نهائي|المجموع/.test(n)) return 8;
  if (/ملاحظ/.test(n)) return 9;
  return 99;
}
function reorderCanonical(sh) {
  const order = sh.columns.map((h, i) => ({ h, i, r: canonRank(h) }));
  if (order.some(o => o.r === 99)) return; // أعمدة مش معروفة → منسيبها زي ما هي
  // لو فيه أكتر من عمود بنفس النوع (زي 4 فترات لكل نوع) الترتيب بيلخبط الأعمدة → منلمسهاش
  const ranks = order.map(o => o.r);
  if (new Set(ranks).size !== ranks.length) return;
  const sorted = [...order].sort((a, b) => a.r - b.r);
  if (sorted.every((o, k) => o.i === k)) return;
  sh.columns = sorted.map(o => o.h);
  sh.rows = sh.rows.map(r => sorted.map(o => r[o.i] ?? ''));
}

function mergePage(table, note, totalPages, pageIdx) {
  addClassColumn(table, classFromNote(note));
  if (!table.dir) table.dir = detectDir(table);
  const label = note && note.trim() ? note.trim().slice(0, 28) : `صفحة ${pageIdx + 1}`;
  const last = state.sheets[state.sheets.length - 1];
  if (last && sameShape(last.columns, table.columns)) {
    if (last.columns.length !== table.columns.length ||
        last.columns.some((h, i) => normHeader(h) !== normHeader(table.columns[i]))) {
      last.rows.push(...alignTo(last, table));
    } else {
      last.rows.push(...table.rows);
    }
    return;
  }
  state.sheets.push({ name: label, columns: table.columns, rows: table.rows, page: pageIdx + 1 });
}

function sameShape(a, b) {
  if (!a || !b || !a.length || !b.length) return false;
  const setB = new Set(b.map(headerKey));
  const hits = a.filter(h => setB.has(headerKey(h))).length;
  return hits >= Math.max(2, Math.ceil(Math.min(a.length, b.length) * 0.6));
}

// إعادة ترتيب جدول جديد على أعمدة الجدول الموجود بالاسم (الموديل بيرجّع ترتيب مختلف أحيانًا)
/* مفتاح موحّد لعناوين الأعمدة — عشان «الاسم» و«اسم الطالب» و«اسم» يتحسبوا نفس العمود */
function headerKey(h) {
  const n = normHeader(h);
  if (!n) return '';
  if (/^م$/.test(n) || /^#$/.test(n) || /^م\.$/.test(n)) return 'idx';
  if (/جلوس/.test(n)) return 'seat';
  if (/اسم|طالب/.test(n) && !/رقم/.test(n)) return 'name';
  if (/فصل/.test(n)) return 'class';
  if (/اختبار|شهر/.test(n)) return 'monthly';
  if (/مواظب|حضور/.test(n)) return 'attend';
  if (/واجب/.test(n)) return 'homework';
  if (/اسبوع/.test(n)) return 'weekly';
  if (/نهائي|مجموع/.test(n)) return 'final';
  if (/ملاحظ/.test(n)) return 'notes';
  return n;
}

function alignTo(target, table) {
  const map = new Map(table.columns.map((h, i) => [headerKey(h), i]));
  const rows = table.rows.map(r => target.columns.map((h) => {
    const i = map.get(headerKey(h));
    return i === undefined ? '' : (r[i] ?? '');
  }));
  // أي عمود جديد مش موجود نضيفه في الآخر
  const extra = table.columns
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => !target.columns.some(t => headerKey(t) === headerKey(h)));
  for (const { h, i } of extra) {
    target.columns.push(h);
    target.rows.forEach(r => r.push(''));
    rows.forEach(r => r.push(table.rows[rows.indexOf(r)] ? table.rows[rows.indexOf(r)][i] ?? '' : ''));
  }
  return rows;
}

/* ---------------- تقدّم ---------------- */
function buildSteps(pageIdx, total, phase) {
  const out = [];
  for (let i = 0; i < total; i++) {
    if (i < pageIdx || (i === pageIdx && phase === 'verify')) out.push({ t: `صفحة ${i + 1}: تم`, s: 'done' });
    else if (i === pageIdx) out.push({ t: `صفحة ${i + 1}: قراءة`, s: 'now' });
    else out.push({ t: `صفحة ${i + 1}`, s: '' });
  }
  return out;
}
function showProgress(on) { $('#progress').hidden = !on; if (on) $('#spinner').classList.remove('done'); }
function setProgress(title, sub) {
  $('#progTitle').textContent = title;
  $('#progSub').textContent = sub || '';
}
function setSteps(steps) {
  $('#progSteps').innerHTML = steps.map(s => `<li class="${s.s}">${esc(s.t)}</li>`).join('');
}
/* رسالة الخطأ: عنوان + شرح + اقتراح + تفاصيل تقنية للمساعدة */
function showError(msg, opts) {
  const o = (msg && typeof msg === 'object') ? msg : Object.assign({ title: 'حصلت مشكلة', body: String(msg || '') }, opts || {});
  const title = $('#errorTitle'), body = $('#errorText'), hint = $('#errorHint');
  const dwrap = $('#errorDetailWrap'), detail = $('#errorDetail');
  if (title) title.textContent = o.title || 'حصلت مشكلة';
  if (body) body.textContent = o.body || '';
  if (hint) { hint.textContent = o.hint || ''; hint.hidden = !o.hint; }
  if (dwrap && detail) {
    const d = o.detail || '';
    detail.textContent = d;
    dwrap.hidden = !d;
  }
  const box = $('#errorBox');
  if (box) box.hidden = false;
  lastErrorText = [o.title, o.body, o.hint, o.detail].filter(Boolean).join('\n');
}

let lastErrorText = '';

/* ترجمة أي خطأ لرسالة تقول السبب واللي يتعمل */
function explainError(e) {
  const raw = String((e && e.message) || e || '');
  const status = (e && typeof e.status === 'number') ? e.status : 0;
  const code = (e && e.code) || '';
  const detail = [status ? 'HTTP ' + status : '', code, raw].filter(Boolean).join(' · ').slice(0, 300);

  if (e && e.name === 'AbortError') return null; // المستخدم وقف بنفسه
  if (/Failed to fetch|Load failed|NetworkError|network connection was lost|The Internet connection appears to be offline|fetch failed|net::ERR/i.test(raw)) {
    return { title: 'القراءة اتقطعت قبل ما تخلص', body: 'الطلب قطع قبل ما الموديل يرجّع النتيجة — غالبًا النت فصل، أو الشاشة اتقفلت / التطبيق راح للخلفية في نص القراءة.',
      hint: 'سيّب الشاشة مفتوحة والنت شغال وجرّب تاني. لو الورقة كبيرة، اقراها على جزئين.', detail: detail };
  }
  if (/could not be decoded|InvalidStateError|unsupported image|The source image/i.test(raw)) {
    return { title: 'الملف مش مقروء', body: 'الملف ده مش صورة مدعومة أو تالف.',
      hint: 'جرّب صورة JPG أو PNG من الجاليري، أو صوّر الورقة تاني بالكاميرا.', detail: detail };
  }
  if (status === 429) {
    const daily = /يومي|daily/i.test(raw);
    return { title: daily ? 'خلص حد الاستخدام النهاردة' : 'طلبات كتير في وقت قصير',
      body: raw || (daily ? 'التطبيق وصل لحد الاستخدام اليومي.' : 'بعتنالك طلبات كتير ورا بعض.'),
      hint: daily ? 'جرّب تاني بكرة إن شاء الله، أو حط مفتاحك الخاص من الإعدادات واقرا على طول.' : 'استنى دقيقة وجرّب تاني.', detail: detail };
  }
  if (status >= 500) {
    return { title: 'الموديل مشغول دلوقتي', body: 'خدمة القراءة (جوجل) مش متاحة للحظة أو بترجّع خطأ.',
      hint: 'استنى دقيقة وجرّب تاني. لو تكرر، جرّب تقرأ الورقة على جزئين أو استخدم «الأدق» من الإعدادات.', detail: detail };
  }
  if (status === 400 && /API key/i.test(raw)) {
    return { title: 'المفتاح مش شغال', body: 'المفتاح اللي في الإعدادات مرفوض.',
      hint: 'امسح المفتاح من الإعدادات (التطبيق شغال من غيره)، أو حط مفتاح صحيح من Google AI Studio.', detail: detail };
  }
  if (status === 404 || /not found|is not found|no longer available/i.test(raw)) {
    return { title: 'الموديل غير متاح', body: 'اسم الموديل اللي في الإعدادات مش موجود عند جوجل (اتغير أو اتوقف).',
      hint: 'افتح الإعدادات، امسح خانة «الموديل» (سيبه فاضي) واحفظ — التطبيق هيرجع للموديل الافتراضي.', detail: detail };
  }
  if (status === 400 && /bad_model|bad_payload|bad_json/i.test(raw)) {
    return { title: 'طلب غير صالح', body: 'التطبيق بعت طلب مش مفهوم للسيرفر.',
      hint: 'اقفل التطبيق وافتحه تاني وجرّب. لو تكرر، ابعت التفاصيل دي للمساعدة.', detail: detail };
  }
  if (/MAX_TOKENS|الرد اتقطع/i.test(raw)) {
    return { title: 'الورقة كبيرة على قراءة واحدة', body: 'رد الموديل اتقطع لأن الجدول فيه صفوف/أعمدة كتير في صفحة واحدة.',
      hint: 'صوّر الورقة على جزئين (النص الأول والنص التاني) وضيفهم في القايمة مع بعض.', detail: detail };
  }
  if (/JSON|رد فاضي|empty/i.test(raw)) {
    return { title: 'رد الموديل مش مفهوم', body: 'الموديل رجّع رد مش صالح (مش JSON أو فاضي).',
      hint: 'جرّب تاني. لو تكرر، غيّر جودة القراءة من الإعدادات أو جرّب صورة أوضح.', detail: detail };
  }
  if (/مفيش صفحات|مرجّعش أي صفوف/.test(raw)) {
    return { title: 'مفيش جدول اتقرأ', body: raw, hint: 'اتأكد إن الصورة فيها جدول واضح، وصوّرها أقرب وبإضاءة أحسن.', detail: detail };
  }
  return { title: 'حصلت مشكلة والقراءة وقفت', body: raw || 'خطأ غير معروف.', hint: 'جرّب تاني. ولو المشكلة فضلت، ابعت تفاصيل الخطأ دي للمساعدة.', detail: detail };
}
function setBusy(b) {
  state.busy = b;
  $$('.btn').forEach(x => {
    if (x.id === 'btnErrSettings' || x.id === 'btnStop') return;
    x.disabled = b && !x.classList.contains('ghost');
  });
  const stop = $('#btnStop');
  if (stop) stop.hidden = !b;
  const prog = $('#progress');
  if (prog) prog.hidden = !b && prog.dataset.keep !== '1';
}

/* إلغاء القراءة الجارية والرجوع لحالة الرفع بدون رسالة خطأ */
function cancelRead() {
  if (state.ctrl) { try { state.ctrl.abort(); } catch (e) { } }
  state.ctrl = null;
  state.busy = false;
  state.sheets = [];
  state.flags.clear();
  showProgress(false);
  $('#result').hidden = true;
  $('#start').hidden = false;
  $('#quality').hidden = true;
  $('#errorBox').hidden = true;
  $('#tabs').innerHTML = '';
  $('#grid').innerHTML = '';
  const fi = $('#fileInput'); if (fi) fi.value = '';
  setBusy(false);
}
$('#btnStop').onclick = cancelRead;

$('#btnRetryRead').onclick = () => {
  if (state.busy) return;
  if (state.lastFiles && state.lastFiles.length) start(state.lastFiles);
  else alert('مفيش ملف محفوظ. اختار ملف الأول.');
};

/* ---------------- العرض ---------------- */
function currentSheet() { return state.sheets[state.active]; }

function renderAll() {
  renderTabs();
  renderGrid();
}

function renderTabs() {
  const tabs = $('#tabs');
  tabs.innerHTML = '';
  if (state.sheets.length < 2) { tabs.hidden = true; return; }
  tabs.hidden = false;
  state.sheets.forEach((sh, i) => {
    const b = document.createElement('button');
    b.className = 'tab' + (i === state.active ? ' on' : '');
    b.textContent = `${sh.name} · ${sh.rows.length}`;
    b.onclick = () => { state.active = i; renderAll(); $('#quality').hidden = true; };
    tabs.appendChild(b);
  });
}

/* اتجاه الجدول من لغة المحتوى نفسه */
function detectDir(sh) {
  let ar = 0, la = 0;
  const cells = [...(sh.columns || [])];
  (sh.rows || []).slice(0, 80).forEach(r => (r || []).forEach(c => cells.push(c)));
  for (const v of cells) {
    const t = String(v ?? '');
    for (const ch of t) {
      if (/[\u0600-\u06FF]/.test(ch)) ar++;
      else if (/[A-Za-z]/.test(ch)) la++;
    }
  }
  if (!ar && !la) return 'rtl';
  return ar >= la ? 'rtl' : 'ltr';
}
function sheetDir(sh) {
  if (!sh.dir) sh.dir = detectDir(sh);
  return sh.dir;
}

window.__dbg = (colsJson) => { let sh = currentSheet(); if (colsJson) sh = { columns: JSON.parse(colsJson), rows: [] }; if(!sh) return 'none'; const tpl=templateFrom(sh); return JSON.stringify({cols: sh.columns, ids: tpl.ids.map(x=>x.i), period: tpl.period, reps: tpl.reps, ok: tpl.ok, reason: tpl.reason||'', groups: headerGroups(sh)}); };

function renderGrid() {
  const sh = currentSheet();
  const t = $('#grid');
  if (!sh) { t.innerHTML = ''; return; }
  t.dir = sheetDir(sh);
  t.classList.toggle('dir-ltr', sheetDir(sh) === 'ltr');
  const dirBtn = $('#btnDir');
  if (dirBtn) dirBtn.textContent = sheetDir(sh) === 'rtl' ? 'الاتجاه: عربي ←' : 'الاتجاه: English →';
  const head = sh.columns.map((c, i) =>
    `<th class="col-head" contenteditable="true" data-h="${i}" dir="auto">${esc(c)}</th>`).join('');
  const groups = headerGroups(sh);
  let groupRow = '';
  let head2 = head;
  if (groups.length) {
    // الصف العلوي: # + أعمدة الهوية (rowspan) + اسم كل فترة فوق أعمدتها + خانة الحذف
    const inG = new Set();
    groups.forEach(g => { for (let i = g.from; i <= g.to; i++) inG.add(i); });
    const top = [`<th rowspan="2">#</th>`];
    sh.columns.forEach((h, i) => {
      if (!inG.has(i)) { top.push(`<th class="grp-id" rowspan="2" contenteditable="true" data-h="${i}" dir="auto">${esc(h)}</th>`); return; }
      const g = groups.find(x => i >= x.from && i <= x.to);
      if (g && g.from === i) top.push(`<th class="grp" colspan="${g.to - g.from + 1}">${esc(g.name)}</th>`);
    });
    top.push(`<th rowspan="2"></th>`);
    groupRow = `<tr class="grp-row">${top.join('')}</tr>`;
    // الصف التاني: عناوين الأعمدة اللي جوه الفترات بس
    head2 = sh.columns.map((c, i) => inG.has(i)
      ? `<th class="col-head" contenteditable="true" data-h="${i}" dir="auto">${esc(c)}</th>` : '').join('');
  }
  const body = sh.rows.map((r, ri) => {
    const cells = r.map((c, ci) => {
      const cls = cellClass(sh, ri, ci, c);
      let tip = '';
      if (sh.computedList) {
        const hit = sh.computedList.find(x => x.i === ri && x.col === ci);
        if (hit) tip = ` title="المكتوب في الورقة: ${hit.written} — والمحسوب: ${hit.computed}"`;
      }
      return `<td contenteditable="true" data-r="${ri}" data-c="${ci}" dir="auto" class="${cls}"${tip}>${esc(c)}</td>`;
    }).join('');
    return `<tr><th>${ri + 1}</th>${cells}<td class="delcell" contenteditable="false"><button class="rowdel" data-del="${ri}" title="حذف الصف">✕</button></td></tr>`;
  }).join('');
  if (groups.length) {
    t.innerHTML = `<thead>${groupRow}<tr>${head2}</tr></thead><tbody>${body}</tbody>`;
  } else {
    t.innerHTML = `<thead><tr><th>#</th>${head}<th></th></tr></thead><tbody>${body}</tbody>`;
  }
  // تحقق: عرض العناوين لازم يساوي عرض كل صف — وإلا مانعرضش جدول مزحوم
  const spanOf = tr => [...tr.children].reduce((n, c) => n + (c.colSpan || 1), 0);
  const headRows = [...t.querySelectorAll('thead tr')];
  const expected = sh.columns.length + 2;
  // الصف الأول من العناوين لازم يغطي كل الأعمدة (بما فيها rowspan/colspan)
  const widths = new Set([spanOf(headRows[0])]);
  const bad = [...widths].filter(w => w !== expected);
  const bodyBad = [...t.querySelectorAll('tbody tr')].find(tr => spanOf(tr) !== expected);
  if (bad.length || bodyBad) {
    t.innerHTML = `<thead><tr><th>#</th>${head}<th></th></tr></thead><tbody><tr><td colspan="${expected}" class="align-warn">تعذّر عرض الجدول: عدد خلايا العناوين (${[...widths].join('/')}) لا يساوي عدد خلايا الصفوف (${expected}). لم نعرض جدولًا مُزاحًا.</td></tr></tbody>`;
    return;
  }

  // تعديل الخانات
  t.querySelectorAll('td[contenteditable]').forEach(td => {
    td.addEventListener('input', () => {
      const r = +td.dataset.r, c = +td.dataset.c;
      sh.rows[r][c] = td.textContent;
      if (state.flags.has(`${state.active}:${r}:${c}`) && String(td.textContent).trim() !== '') {
        state.flags.delete(`${state.active}:${r}:${c}`);
        td.classList.remove('flag', 'flag-unk');
        updateReviewBar();
      }
      saveLast();
    });
    td.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); moveFocus(td, 1, 0); }
      else if (e.key === 'Tab') { e.preventDefault(); moveFocus(td, 0, e.shiftKey ? -1 : 1); }
    });
    td.addEventListener('blur', () => {
      const r = +td.dataset.r, c = +td.dataset.c;
      td.textContent = sh.rows[r][c];
      td.className = cellClass(sh, r, c, sh.rows[r][c]);
    });
  });
  t.querySelectorAll('th[contenteditable]').forEach(th => {
    th.addEventListener('input', () => { sh.columns[+th.dataset.h] = th.textContent; saveLast(); });
    th.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); th.blur(); } });
  });
  updateReviewBar();

  t.querySelectorAll('.rowdel').forEach(b => {
    b.onclick = () => {
      const i = +b.dataset.del;
      sh.rows.splice(i, 1);
      renderGrid(); saveLast();
    };
  });
}

function cellClass(sh, r, c, v) {
  const cls = [];
  if (isNumericish(v) && String(v).trim() !== '') cls.push('num');
  if (state.flags.has(`${state.active}:${r}:${c}`)) cls.push(String(v).trim() === '؟' ? 'flag-unk' : 'flag');
  if (sh.computedCells && sh.computedCells.has(`${r}:${c}`)) cls.push('computed-cell');
  return cls.join(' ');
}

/* ---------------- شريط مراجعة الخانات المشكوك فيها ---------------- */
let reviewPos = 0;
function flaggedCells() {
  const pre = `${state.active}:`;
  return [...state.flags]
    .filter(k => k.startsWith(pre) && !k.endsWith(':*'))
    .map(k => { const [, r, c] = k.split(':'); return { r: +r, c: +c }; })
    .filter(x => Number.isInteger(x.r) && Number.isInteger(x.c))
    .sort((a, b) => a.r - b.r || a.c - b.c);
}
function updateReviewBar() {
  const host = $('#reviewBar');
  if (!host) return;
  const list = flaggedCells();
  const sh = currentSheet();
  if (!sh || !list.length) { host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  reviewPos = Math.min(reviewPos, list.length - 1);
  const cur = list[reviewPos] || list[0];
  host.innerHTML = `<span class="rb-text">${list.length} خانة محتاجة مراجعة — عندك الآن صف ${cur.r + 1}، عمود «${esc(sh.columns[cur.c] || '')}»</span>
    <button class="btn ghost" id="rbPrev" type="button">السابق</button>
    <button class="btn" id="rbNext" type="button">التالي</button>`;
  $('#rbNext').onclick = () => { reviewPos = (reviewPos + 1) % list.length; updateReviewBar(); jumpToFlag(list[reviewPos]); };
  $('#rbPrev').onclick = () => { reviewPos = (reviewPos - 1 + list.length) % list.length; updateReviewBar(); jumpToFlag(list[reviewPos]); };
  jumpToFlag(cur, true);
}
function jumpToFlag(cell, scrollOnly) {
  if (!cell) return;
  const td = $(`td[data-r="${cell.r}"][data-c="${cell.c}"]`, $('#grid'));
  if (!td) return;
  td.scrollIntoView({ block: 'center', inline: 'center' });
  if (!scrollOnly) { td.focus(); placeCaretEnd(td); }
}

function moveFocus(td, dr, dc) {
  const r = +td.dataset.r + dr, c = +td.dataset.c + dc;
  const next = $(`td[data-r="${r}"][data-c="${c}"]`, $('#grid'));
  if (next) { next.focus(); placeCaretEnd(next); }
}

function placeCaretEnd(el) {
  const sel = window.getSelection();
  const r = document.createRange();
  r.selectNodeContents(el); r.collapse(false);
  sel.removeAllRanges(); sel.addRange(r);
}

/* ---------------- أدوات الجدول ---------------- */
$('#btnAddRow').onclick = () => {
  const sh = currentSheet(); if (!sh) return;
  sh.rows.push(new Array(sh.columns.length).fill(''));
  renderGrid();
  const wrap = $('.grid-wrap'); wrap.scrollTop = wrap.scrollHeight;
};
$('#btnAddCol').onclick = () => {
  const sh = currentSheet(); if (!sh) return;
  sh.columns.push(`عمود ${sh.columns.length + 1}`);
  sh.rows.forEach(r => r.push(''));
  renderGrid();
};
$('#btnNew').onclick = () => {
  if (state.busy) return;
  if (state.sheets.length && !confirm('هيتم مسح الجدول الحالي والبدء من جديد. متأكد؟')) return;
  state.sheets = []; state.flags.clear(); state.lastFiles = null; state.active = 0;
  clearQueue();
  $('#result').hidden = true;
  $('#start').hidden = false;
  $('#quality').hidden = true;
  $('#errorBox').hidden = true;
  $('#tabs').innerHTML = '';
  $('#grid').innerHTML = '';
  const fi = $('#fileInput'); if (fi) fi.value = '';
  showProgress(false);
  refreshKeyHint();
  window.scrollTo({ top: 0, behavior: 'smooth' });
};
$('#btnDir').onclick = () => {
  const sh = currentSheet(); if (!sh) return;
  sh.dir = sheetDir(sh) === 'rtl' ? 'ltr' : 'rtl';
  renderGrid();
  saveLast();
};
$('#btnCopyErr').onclick = () => copyText(lastErrorText || '', $('#btnCopyErr'));
$('#btnRetry').onclick = () => {
  $('#errorBox').hidden = true;
  if (state.lastFiles) start(state.lastFiles);
};



/* قصّ الصفوف على آخر صف فيه اسم — ممنوع نضيف صفوف فاضية */
function enforceRows(table) {
  const nameCol = table.columns.findIndex(h => headerKey(h) === 'name');
  if (nameCol < 0) return table;
  let last = -1;
  table.rows.forEach((r, i) => { if (String(r[nameCol] ?? '').trim() !== '') last = i; });
  if (last >= 0 && last < table.rows.length - 1) table.rows = table.rows.slice(0, last + 1);
  return table;
}
function shapeLine(table) {
  const tpl = templateFrom(table);
  const nameCol = table.columns.findIndex(h => headerKey(h) === 'name');
  const students = nameCol < 0 ? table.rows.length : table.rows.filter(r => String(r[nameCol] ?? '').trim() !== '').length;
  const periods = tpl.reps || 0;
  const per = tpl.period.length || 0;
  return `قرأنا ${students} طالب و${periods} فترة${per ? ' × ' + per + ' عمود' : ''}.`;
}




/* ---------------- رأس الجدول على مستويين: اسم الفترة فوق أعمدتها ---------------- */
function headerGroups(t) {
  const tpl = templateFrom(t);
  if (!tpl.reps || tpl.reps < 2) return [];
  const idSet = new Set(tpl.ids.map(x => x.i));
  const rest = [];
  t.columns.forEach((h, i) => { if (!idSet.has(i)) rest.push(i); });
  const per = tpl.period.length;
  const out = [];
  for (let g = 0; g < tpl.reps; g++) {
    const idx = rest.slice(g * per, (g + 1) * per);
    if (idx.length < per) break;
    out.push({ name: `الفترة ${g + 1}`, from: idx[0], to: idx[idx.length - 1] });
  }
  return out;
}

/* ---------------- سقف العمود: قيمة أكبر من وزن العمود = مستحيلة ---------------- */
function columnWeight(h) {
  const t = String(h ?? '');
  const w = headerWeight(t);
  if (w !== null) return w;
  if (/اختبار/.test(t)) return 30;
  if (/مواظب/.test(t)) return 10;
  if (/واجب/.test(t)) return 10;
  if (/كراسة|نشاط/.test(t)) return 10;
  if (/اسبوع/.test(t)) return 20;
  if (/نهائي|مجموع/.test(t)) return 70;
  return null;
}
function impossibleCells(table) {
  const out = [];
  table.columns.forEach((h, c) => {
    const w = columnWeight(h);
    if (w === null) return;
    table.rows.forEach((r, i) => {
      const v = String(r[c] ?? '').trim();
      if (!v || v === 'غ' || !isNumericish(v)) return;
      const n = num(v);
      if (n < 0 || n > w || Math.round(n) !== n) out.push({ i, c, v: n, w });
    });
  });
  return out;
}

/* ---------------- المجموع المحسوب: نحسبه بنفسنا ونحطّه، ونحتفظ بالمكتوب ---------------- */
function applyComputedTotals(table) {
  const groups = periodGroups(table);
  const changed = [];
  if (!groups.length) return changed;
  table.rows.forEach((row, i) => {
    groups.forEach(g => {
      const parts = g.comps.map(c => row[c]);
      const allNumeric = parts.every(v => isNumericish(v));
      if (!allNumeric) return;                 // خانة غير مقروءة/غياب → منلمسش المجموع
      const sum = parts.reduce((a, v) => a + num(v), 0);
      const writtenRaw = String(row[g.total] ?? '').trim();
      if (!isNumericish(writtenRaw)) {
        if (writtenRaw === '') { row[g.total] = String(sum); changed.push({ i, col: g.total, g: g.n, written: '(فاضي)', computed: sum, filled: true }); }
        return;
      }
      const written = num(writtenRaw);
      if (Math.abs(sum - written) <= 0.51) return;
      row[g.total] = String(sum);
      changed.push({ i, col: g.total, g: g.n, written, computed: sum });
    });
  });
  return changed;
}

/* ---------------- فحص حسابي مستقل عن الموديل: مجموع كل فترة = خاناتها ---------------- */
function periodGroups(t) {
  const tpl = templateFrom(t);
  if (!tpl.reps || !tpl.period.length) return [];
  const idSet = new Set(tpl.ids.map(x => x.i));
  const restIdx = [];
  t.columns.forEach((h, i) => { if (!idSet.has(i)) restIdx.push(i); });
  const p = tpl.period.length;
  const NON_VALUE = new Set(['notes', 'class', 'name', 'idx', 'seat']);
  const groups = [];
  for (let g = 0; g < tpl.reps; g++) {
    const idx = restIdx.slice(g * p, (g + 1) * p);
    if (idx.length < p) break;
    const totalPos = idx.findIndex(i => headerKey(t.columns[i]) === 'final');
    const tIdx = totalPos >= 0 ? idx[totalPos] : idx[p - 1];
    // المكوّنات: كل الأعمدة الرقمية في الفترة ما عدا المجموع، وبلا أعمدة نصية زي الملاحظات
    const comps = idx.filter(i => i !== tIdx && !NON_VALUE.has(headerKey(t.columns[i])));
    if (comps.length) groups.push({ n: g + 1, comps, total: tIdx });
  }
  return groups;
}

function checkRow(t, row) {
  const groups = periodGroups(t);
  const notes = [];
  let checked = 0, bad = 0;
  for (const g of groups) {
    const vals = g.comps.map(i => (isNumericish(row[i]) ? num(row[i]) : null));
    const tot = isNumericish(row[g.total]) ? num(row[g.total]) : null;
    if (tot === null || vals.some(v => v === null)) continue;
    checked++;
    const sum = vals.reduce((a, b) => a + b, 0);
    if (Math.abs(sum - tot) > 0.51) {
      bad++;
      notes.push(`الفترة ${g.n}: مجموع الخانات ${sum} والمكتوب ${tot}`);
    }
  }
  return { checked, bad, notes };
}

function reviewTable(t) {
  const rows = [];
  let checkedCells = 0, flaggedRows = 0;
  (t.rows || []).forEach((r, i) => {
    const res = checkRow(t, r);
    checkedCells += res.checked;
    if (res.bad) flaggedRows++;
    rows.push(res);
  });
  return { rows, checkedCells, flaggedRows };
}

/* ---------------- فحص الجودة ---------------- */
function findSeatCol(sh) {
  let i = sh.columns.findIndex(h => /جلوس|رقم\s*الطالب|كود/.test(String(h)));
  if (i >= 0) return i;
  // احتياطي: عمود كله أرقام صحيحة متزايدة
  for (let c = 0; c < sh.columns.length; c++) {
    const vals = sh.rows.map(r => r[c]).filter(v => String(v).trim() !== '');
    if (vals.length < Math.max(4, sh.rows.length * 0.7)) continue;
    if (!vals.every(isNumericish)) continue;
    const nums = vals.map(num);
    const uniq = new Set(nums).size;
    if (uniq >= nums.length * 0.9 && nums.every(n => n >= 0 && n < 100000)) return c;
  }
  return -1;
}

function serialCols(sh) {
  const out = new Set();
  sh.columns.forEach((h, c) => {
    const head = String(h || '').trim();
    if (/^(م|#|ت|مسلسل|م\.)$/.test(head) || /مسلسل/.test(head)) { out.add(c); return; }
    const vals = sh.rows.map(r => String(r[c] ?? '').trim()).filter(Boolean);
    if (vals.length < Math.max(3, sh.rows.length * 0.8)) return;
    if (!vals.every(isNumericish)) return;
    const eq = sh.rows.filter((r, i) => String(r[c] ?? '').trim() !== '' && num(r[c]) === i + 1).length;
    if (eq >= vals.length * 0.9) out.add(c);
  });
  return out;
}

function findTotalCol(sh) {
  return sh.columns.findIndex(h => /نهائي|المجموع|الدرجة\s*النهائية|الإجمالي|الاجمالي/.test(String(h)));
}

const ABSENT_TOKENS = new Set(['غ', 'غائب', 'غياب', 'غ ', '-', '—']);

function analyze(sh) {
  const out = { rows: sh.rows.length, seatCol: findSeatCol(sh), missing: [], dup: [], badSeat: [], sumBad: [], empty: 0, unknown: 0, absent: 0 };
  const seat = out.seatCol;
  if (seat >= 0) {
    const seen = new Map();
    sh.rows.forEach((r, i) => {
      const v = String(r[seat] ?? '').trim();
      if (!v) { out.badSeat.push(i); return; }
      if (!isNumericish(v)) { out.badSeat.push(i); return; }
      const n = num(v);
      if (seen.has(n)) out.dup.push({ n, rows: [seen.get(n) + 1, i + 1] });
      else seen.set(n, i);
    });
    const nums = [...seen.keys()].sort((a, b) => a - b);
    if (nums.length) {
      const min = nums[0], max = nums[nums.length - 1];
      if (max - min + 1 <= 400) {
        for (let n = min; n <= max; n++) if (!seen.has(n)) out.missing.push(n);
      }
    }
  }
  const total = findTotalCol(sh);
  const skip = serialCols(sh);
  if (seat >= 0) skip.add(seat);
  // أعمدة الهوية والحقول المضافة (م، الاسم، رقم الجلوس، الفصل، ملاحظات) مش درجات: مايتحسبوش فاضي
  const idCols = new Set();
  sh.columns.forEach((h, i) => {
    const k = headerKey(h);
    if (['idx', 'name', 'seat', 'class'].includes(k) || /ملاحظ/.test(String(h))) idCols.add(i);
  });
  sh.rows.forEach((r, i) => {
    r.forEach((c, ci) => {
      const v = String(c ?? '').trim();
      if (v === '') { if (!idCols.has(ci)) out.empty++; }
      else if (v === '؟') out.unknown++;
      else if (ABSENT_TOKENS.has(v)) out.absent++;
    });
    if (total >= 0 && isNumericish(r[total])) {
      const comps = [];
      for (let c = 0; c < total; c++) {
        if (skip.has(c)) continue;
        if (isNumericish(r[c]) && String(r[c]).trim() !== '') comps.push(num(r[c]));
      }
      if (comps.length >= 2) {
        const sum = comps.reduce((a, b) => a + b, 0);
        if (Math.abs(sum - num(r[total])) > 0.001) out.sumBad.push({ row: i + 1, sum, got: num(r[total]) });
      }
    }
  });
  return out;
}

function runQuality(silentIfClean) {
  const sh = currentSheet();
  if (!sh) return;
  const a = analyze(sh);
  state.flags.clear();
  const box = $('#quality');
  const lines = [];
  let problems = 0;

  if (a.seatCol >= 0) {
    if (a.missing.length) {
      problems++;
      lines.push(`<li><span class="bad">أرقام جلوس ناقصة (${a.missing.length}):</span> ${a.missing.slice(0, 30).join('، ')}${a.missing.length > 30 ? '…' : ''} — يعني صف كامل ناقص أو رقم اتقرأ غلط.</li>`);
    }
    if (a.dup.length) {
      problems++;
      lines.push(`<li><span class="bad">أرقام جلوس مكرّرة:</span> ${a.dup.slice(0, 10).map(d => `${d.n} (صفوف ${d.rows.join(' و')})`).join('، ')}</li>`);
    }
    if (a.badSeat.length) {
      problems++;
      lines.push(`<li><span class="warn">خانات رقم جلوس فاضية أو غير رقمية:</span> صفوف ${a.badSeat.slice(0, 20).map(i => i + 1).join('، ')}</li>`);
      a.badSeat.forEach(i => state.flags.add(`${state.active}:${i}:${a.seatCol}`));
    }
  }
  if (a.sumBad.length) {
    problems++;
    a.sumBad.slice(0, 40).forEach(x => state.flags.add(`${state.active}:${x.row - 1}:${findTotalCol(sh)}`));
    lines.push(`<li><span class="warn">مجموع الدرجات مش مطابق للدرجة النهائية في ${a.sumBad.length} صف:</span>
      ${a.sumBad.slice(0, 12).map(x => `صف ${x.row}: المجموع ${x.sum} ≠ ${x.got}`).join('، ')}${a.sumBad.length > 12 ? '…' : ''}
      <button class="btn ghost fixbtn" id="btnFixSum">صحّح النهائي من المجموع</button></li>`);
  }
  if (a.unknown) {
    problems++;
    lines.push(`<li><span class="bad">${a.unknown} خانة غير مقروءة (؟)</span> — محتاجة مراجعة يدوية.</li>`);
  }
  if (a.empty) {
    problems++;
    lines.push(`<li><span class="warn">${a.empty} خانة فاضية</span> — لو المفروض كل الخانات مليانة، راجعها.</li>`);
  }
  if (a.absent) lines.push(`<li><span class="ok">${a.absent} خانة غياب (غ)</span> — متسجّلة.</li>`);

  lines.push(`<li><span class="ok">${shapeLine(sh)}</span></li>`);

  try {
    const imp = impossibleCells(sh);
    if (imp.length) {
      problems++;
      imp.forEach(x => state.flags.add(`${state.active}:${x.i}:${x.c}`));
      lines.push(`<li><span class="bad">${imp.length} خانة فيها رقم أكبر من درجة العمود نفسه:</span> ` +
        imp.slice(0, 6).map(x => `صف ${x.i + 1}: ${x.v} والحد ${x.w}`).join('، ') + ` — دي قراءة غلط بالتأكيد.</li>`);
    }
  } catch (e) { }

  if (sh.computedList && sh.computedList.length) {
    lines.push(`<li><span class="warn">${sh.computedList.length} خانة مجموع اتحسبت من خانات الفترة — متعلّمة بالأحمر.</span></li>`);
  }

  try {
    const rev = reviewTable(sh);
    if (rev.flaggedRows) {
      problems++;
      const first = rev.rows.map((r, i) => ({ r, i })).filter(x => x.r.bad).slice(0, 8);
      lines.push(`<li><span class="warn">${rev.flaggedRows} صف مجموعهم مش مطابق لمجموع خاناتهم:</span> ` +
        first.map(x => `صف ${x.i + 1}: ${x.r.notes.join('، ')}`).join(' | ') +
        `${rev.flaggedRows > 8 ? '…' : ''}</li>`);
      rev.rows.forEach((r, i) => { if (r.bad) state.flags.add(`${state.active}:${i}:*`); });
    } else if (rev.checkedCells) {
      lines.push(`<li><span class="ok">فحص حسابي: ${rev.checkedCells} فترة اتأكد مجموعها من خاناتها.</span></li>`);
    }
  } catch (e) { /* تجاهل */ }

  if (sh.shifted) {
    problems++;
    lines.push(`<li><span class="bad">${sh.shifted} صف مش بيبدأ باسم طالب</span> — الأغلب إن صف عناوين/أوزان اتحسب صف بيانات، والجدول مزحوم. راجع الأسماء قبل التحميل.</li>`);
  }
  if (sh.templateOk === false) {
    problems++;
    lines.push(`<li><span class="bad">${sh.templateNote || 'عدد الأعمدة مش مطابق للقالب'}.</span> راجع الأرقام قبل التحميل.</li>`);
  }

  // كشف أعمدة المعادلات من البيانات نفسها
  try {
    const rels = detectRelations(sh.columns, sh.rows);
    sh.relations = rels;
    describeRelations(sh.columns, rels).forEach(d => {
      lines.push(`<li><span class="ok">معادلة: ${d.text}</span> — الخلية دي هتتكتب معادلة في الإكسل، وأي تعديل في الأعمدة بتاعتها هيحدّثها.</li>`);
    });
  } catch (e) { /* لو حصل خطأ منكملش عادي */ }

  const counts = [];
  if (a.missing.length) counts.push(`ناقصة ${a.missing.length}`);
  if (a.dup.length) counts.push(`مكرّرة ${a.dup.length}`);
  if (a.sumBad.length) counts.push(`مجموع غير مطابق ${a.sumBad.length}`);
  if (a.unknown) counts.push(`غير مقروء ${a.unknown}`);
  if (sh.digitFixes && sh.digitFixes.length) counts.push(`مصحّح ${sh.digitFixes.length}`);
  if (a.empty) counts.push(`فاضي ${a.empty}`);

  const head = problems
    ? `<h3>فحص الجودة · ${a.rows} صف · <span class="bad">${problems} مشكلة</span></h3>
       <p class="muted">${counts.join(' · ')}</p>`
    : `<h3>فحص الجودة · ${a.rows} صف · <span class="ok">تمام</span></h3>
       <p class="muted">${a.seatCol >= 0 ? 'أرقام الجلوس متسلسلة بدون فراغات. ' : ''}${state.autoSorted ? 'تم الترتيب حسب رقم الجلوس تلقائيًا.' : ''}</p>`;

  box.innerHTML = head + (lines.length
    ? `<details ${problems ? '' : 'open'}><summary>${problems ? 'التفاصيل' : 'ملاحظات'}</summary><ul>${lines.join('')}</ul></details>`
    : '<p class="muted">مفيش حاجة مقلقة في الفحص الآلي. الفحص مش بديل عن مراجعة العين، خصوصًا في الأرقام المكتوبة بخط اليد.</p>');
  box.hidden = false;
  const fix = $('#btnFixSum');
  if (fix) fix.onclick = () => {
    const sh2 = currentSheet(), total = findTotalCol(sh2), seat = findSeatCol(sh2);
    const skip = serialCols(sh2);
    if (seat >= 0) skip.add(seat);
    sh2.rows.forEach(r => {
      if (!isNumericish(r[total])) return;
      const comps = [];
      for (let c = 0; c < total; c++) {
        if (skip.has(c)) continue;
        if (isNumericish(r[c]) && String(r[c]).trim() !== '') comps.push(num(r[c]));
      }
      if (comps.length >= 2) r[total] = String(comps.reduce((a, b) => a + b, 0));
    });
    renderGrid(); runQuality(true);
  };
  renderGrid();
  if (!silentIfClean) box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

$('#btnCheck').onclick = () => runQuality(false);

/* ---------------- ترتيب ---------------- */
function sortSheet(sh, seat) {
  sh.rows = sh.rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const av = isNumericish(a.r[seat]) ? num(a.r[seat]) : Infinity;
      const bv = isNumericish(b.r[seat]) ? num(b.r[seat]) : Infinity;
      return av - bv || a.i - b.i;
    })
    .map(x => x.r);
}

$('#btnSort').onclick = () => {
  const sh = currentSheet(); if (!sh) return;
  const seat = findSeatCol(sh);
  if (seat < 0) { alert('مش لاقي عمود أرقام الجلوس.'); return; }
  sortSheet(sh, seat);
  renderGrid(); runQuality(true);
};

/* ---------------- إكسل ---------------- */
/* ---------------- فحص عمود الأسماء قبل التحميل ---------------- */
function nameColumnIndex(sh) {
  return sh.columns.findIndex(h => headerKey(h) === 'name');
}
function emptyNamesSheets() {
  const bad = [];
  state.sheets.forEach((sh, i) => {
    if (!sh.rows.length) return;
    const c = nameColumnIndex(sh);
    if (c < 0) { bad.push({ i, name: sh.name || `ورقة ${i + 1}`, missing: true }); return; }
    const filled = sh.rows.filter(r => String(r[c] ?? '').trim() !== '').length;
    if (filled === 0) bad.push({ i, name: sh.name || `ورقة ${i + 1}`, missing: false });
  });
  return bad;
}

$('#btnXlsx').onclick = () => exportNow(false);

/* عمود الأسماء فاضي؟ بنقول للمستخدم ونسیبه ینزّل برضه لو عايز */
function warnEmptyNames(bad) {
  const box = $('#dlPanel');
  const list = bad.map(b => `«${b.name}»`).join('، ');
  if (!box) return;
  box.hidden = false;
  box.className = 'dl-panel warn';
  box.innerHTML = `<strong>عمود الأسماء فاضي في ${esc(list)}</strong>
    <p>يعني القراءة ما قرأتش الأسماء من الصورة (الصفوف موجودة لكن الأسماء مش مقروءة). الأفضل تصوّر الورقة أوضح وتقراها تاني، أو تكتب الأسماء في الجدول.</p>
    <div class="row">
      <button class="btn" type="button" id="dlForce">نزّل الملف على أي حال</button>
    </div>`;
  const b = $('#dlForce');
  if (b) b.onclick = () => exportNow(true);
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function exportNow(force) {
  const bad = emptyNamesSheets();
  if (bad.length && !force) { warnEmptyNames(bad); return; }
  state.sheets.forEach(sh => {
    delete sh.relations;
    sh.headerGroups = headerGroups(sh);
    try {
      const rev = reviewTable(sh);
      sh.reviewNotes = rev.rows.map((r, i) => {
        const parts = [];
        if (r.bad) parts.push('راجع: ' + r.notes.join('؛ '));
        (sh.computedList || []).filter(x => x.i === i).forEach(x => parts.push(`فترة ${x.g}: المكتوب ${x.written} والمحسوب ${x.computed}`));
        return parts.join(' | ');
      });
    } catch (e) { sh.reviewNotes = null; }
  });
  const totalRows = state.sheets.reduce((n, s) => n + s.rows.length, 0);
  const filename = `جدول-${todayStamp()}-${totalRows}صف.xlsx`;
  let buf;
  try {
    const wb = makeWorkbook(XLSX, state.sheets);
    buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
  } catch (e) {
    showError('مقدرناش نجهّز ملف الإكسل: ' + (e?.message || e) + '\nجرّب تدوس تاني، ولو المشكلة فضلت ابعتلنا الصورة اللي بتعملها.');
    return;
  }
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  // بنرفع الملف على السيرفر وناخد لينك مباشر — لأن تليجرام بيمنع تنزيل الملفات من blob.
  const serverUrl = await uploadForLink(blob, filename);
  try { downloadBlob(blob, filename, serverUrl); } catch (e) { /* لو التحميل اتخنق، اللوحة اللي تحت بتدي طريق تاني */ }
  showDownloadPanel(blob, filename, serverUrl);
}

/* رفع الملف للبروكسي وأخد لينك تحميل مباشر. لو فشل، بنرجع '' ونكمل بالـblob. */
async function uploadForLink(blob, filename) {
  try {
    const res = await fetch(PROXY_URL + '/api/file?name=' + encodeURIComponent(filename), {
      method: 'POST',
      headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      body: blob,
    });
    if (!res.ok) return '';
    const j = await res.json();
    if (j && j.path) return PROXY_URL + j.path;
  } catch (e) { }
  return '';
}

/* تنزيل ملف: بنعمل لينك مؤقت ونضغطه. مش بنلغي اللينك فورًا عشان بعض المتصفحات بتلغي التحميل لو اللينك اتشال بسرعة. */
function downloadBlob(blob, filename, serverUrl) {
  const url = serverUrl || URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  if (serverUrl) a.target = '_blank';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { try { document.body.removeChild(a); } catch (e) { } }, 1500);
  if (!serverUrl) setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { } }, 180000);
  return url;
}

/* لوحة «الملف جاهز»: لينك مباشر + مشاركة، لأن التحميل التلقائي بيتخنق جوه تليجرام/فيسبوك وعلى الآيفون */
let dlUrl = '';

/* نسخ اللينك: بنجرّب الحافظة الحديثة، ولو المتصفح رفضها (زي جوه تليجرام) بنستخدم الطريقة القديمة */
function copyText(text, btn) {
  const done = ok => {
    if (!btn) return;
    const old = btn.textContent;
    btn.textContent = ok ? 'اتنسخ ✔' : 'انسخه بنفسك من اللينك تحت';
    setTimeout(() => { btn.textContent = old; }, 2500);
  };
  const legacy = () => {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, ta.value.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      done(!!ok);
    } catch (e) { done(false); }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => done(true)).catch(legacy);
  } else legacy();
}

function showDownloadPanel(blob, filename, serverUrl) {
  const box = $('#dlPanel');
  if (!box) return;
  box.className = 'dl-panel';
  if (dlUrl) { try { URL.revokeObjectURL(dlUrl); } catch (e) { } }
  dlUrl = serverUrl || URL.createObjectURL(blob);
  const file = new File([blob], filename, { type: blob.type });
  const canShare = !!(navigator.canShare && navigator.canShare({ files: [file] }) && navigator.share);
  const note = serverUrl
    ? 'اضغط «تنزيل الملف» — لو انت جوه تليجرام هيظهرلك سؤال «تحميل الملف؟». اللينك شغال لمدة ٥ ساعات.'
    : 'لو التحميل مابدأش لوحده، اضغط «تنزيل الملف» تحت. ولو التطبيق مفتوح جوه تليجرام أو فيسبوك، افتحه في كروم أو سفاري الأول ونزّل من هناك.';
  const waHref = 'https://wa.me/?text=' + encodeURIComponent(serverUrl || '');
  box.innerHTML = `<strong>الملف جاهز — ${esc(filename)}</strong>
    <p>${esc(note)}</p>
    <div class="row">
      <a class="btn primary" id="dlOpen" href="${dlUrl}" ${serverUrl ? 'target="_blank" rel="noopener"' : 'download="' + esc(filename) + '"'}>تنزيل الملف</a>
      ${canShare ? '<button class="btn" type="button" id="dlShare">مشاركة الملف</button>' : ''}
      ${serverUrl ? `<a class="btn" id="dlWa" href="${waHref}" target="_blank" rel="noopener">ابعته على واتساب</a>` : ''}
      ${serverUrl ? '<button class="btn" type="button" id="dlCopy">انسخ اللينك</button>' : ''}
    </div>
    ${serverUrl ? `<p class="dl-url" id="dlUrlText" dir="ltr">${esc(serverUrl)}</p>` : ''}`;
  const copyBtn = $('#dlCopy');
  if (copyBtn) copyBtn.onclick = () => copyText(serverUrl, copyBtn);
  const shareBtn = $('#dlShare');
  if (shareBtn) {
    shareBtn.onclick = async () => {
      try { await navigator.share({ files: [file], title: filename }); }
      catch (e) { if (e && e.name !== 'AbortError') { const o = $('#dlOpen'); if (o) o.click(); } }
    };
  }
  box.hidden = false;
  box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/* ---------------- أوفلاين + PWA + حفظ آخر جدول ---------------- */
const STORE = 'jadawil.last.v1';

function saveLast() {
  try {
    if (!state.sheets.length) return;
    localStorage.setItem(STORE, JSON.stringify({ sheets: state.sheets, active: state.active, at: Date.now() }));
  } catch { }
}

function restoreLast() {
  try {
    const raw = localStorage.getItem(STORE);
    if (!raw) return false;
    const d = JSON.parse(raw);
    if (!d?.sheets?.length) return false;
    state.sheets = d.sheets;
    state.active = d.active || 0;
    renderAll();
    $('#result').hidden = false;
    $('#start').hidden = true;
    showProgress(false);
    runQuality(true);
    const when = new Date(d.at).toLocaleString('ar-EG', { dateStyle: 'short', timeStyle: 'short' });
    $('#quality').insertAdjacentHTML('afterbegin',
      `<p class="muted" style="margin-bottom:6px">دي آخر نتيجة محفوظة على جهازك (${esc(when)}). تقدر تراجعها وتحمّلها إكسل من غير نت.</p>`);
    return true;
  } catch { return false; }
}

function setNet(on) {
  let bar = document.getElementById('netbar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'netbar';
    bar.className = 'netbar';
    document.body.insertBefore(bar, document.body.firstChild);
  }
  bar.hidden = on;
  bar.textContent = 'مفيش اتصال بالنت — تقدر تراجع الجداول المحفوظة وتحمّل إكسل، لكن قراءة صورة جديدة محتاجة نت.';
}
window.addEventListener('online', () => { setNet(true); refreshKeyHint(); });
window.addEventListener('offline', () => setNet(false));

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { });
  });
}

/* ---------------- بدء ---------------- */
setNet(navigator.onLine !== false);
refreshKeyHint();
if (!restoreLast()) { /* الجدول الأخير بيتسترجع لو موجود */ }
