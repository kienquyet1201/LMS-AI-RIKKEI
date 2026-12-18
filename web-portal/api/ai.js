/**
 * Rikkei LMS AI (by 27NETTEAMxBI) — Centralized AI Proxy & Shared Answer Cache
 * - Xác thực phiên đăng nhập thành viên trước khi xử lý
 * - Bộ nhớ đệm kết quả dùng chung (tiết kiệm 70-90% token cho nhiều người học chung khóa)
 * - Xoay vòng tự động nhiều khóa AI (GEMINI_API_KEYS / GEMINI_API_KEY) + chống spam
 */

const SUPABASE_URL = (
  process.env.SUPABASE_URL || 'https://hslujemclbblxsxlyzyg.supabase.co'
).replace(/\/+$/, '');

const SUPABASE_PUBLISHABLE_KEY =
  process.env.SUPABASE_PUBLISHABLE_KEY ||
  'sb_publishable_Frn9zy3tIsuuUoFEhuNnQg_YsKRBh4U';

const SUPABASE_SERVICE_ROLE_KEY = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

const BURST_LIMIT_PER_MIN = Math.max(5, Number(process.env.AI_BURST_PER_MINUTE) || 25);

const FAST_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-2.5-flash-lite',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-2.0-flash'
];

const QUIZ_MODELS = [
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-flash-lite-latest',
  'gemini-2.0-flash'
];

const STRONG_RETRY_MODELS = [
  'gemini-2.5-pro',
  'gemini-flash-latest',
  'gemini-2.5-flash',
  'gemini-flash-lite-latest'
];

// Trạng thái trong tiến trình (warm instance) dùng cho xoay vòng khóa & chống spam tức thời
let rrCounter = Math.floor(Math.random() * 1000);
const keyCooldown = new Map(); // keyIndex -> untilMs
const userBurstWindow = new Map(); // userId -> number[] timestamps within 60s
let lastProbeResult = null;
let lastProbeAt = 0;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    }
  });
}

function getApiKeyPool() {
  const rawList = [
    process.env.GEMINI_API_KEYS || '',
    process.env.GEMINI_API_KEY || ''
  ].join('\n');

  const seen = new Set();
  const keys = [];
  for (const part of rawList.split(/[\r\n,;\s]+/)) {
    const k = part.trim();
    if (k && !seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  return keys;
}

function getAuthToken(request) {
  const h = request.headers.get('authorization') || request.headers.get('Authorization') || '';
  const m = h.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : '';
}

async function verifyMember(accessToken) {
  if (!accessToken) return null;
  try {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_PUBLISHABLE_KEY,
        Authorization: `Bearer ${accessToken}`
      }
    });
    if (!res.ok) return null;
    const user = await res.json().catch(() => null);
    if (!user?.id) return null;
    return { id: String(user.id), email: String(user.email || '') };
  } catch (err) {
    console.error('[ai-proxy] verifyMember error:', err?.message || err);
    return null;
  }
}

function buildRestHeaders(userToken) {
  if (SUPABASE_SERVICE_ROLE_KEY) {
    return {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
  }
  return {
    apikey: SUPABASE_PUBLISHABLE_KEY,
    Authorization: `Bearer ${userToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json'
  };
}

async function readSharedCache(cacheKey, userToken) {
  if (!cacheKey) return null;
  try {
    const url = `${SUPABASE_URL}/rest/v1/ai_answer_cache?cache_key=eq.${encodeURIComponent(
      cacheKey
    )}&verified=eq.true&select=cache_key,response_text,used_model,hit_count,verified&limit=1`;
    const res = await fetch(url, {
      method: 'GET',
      headers: buildRestHeaders(userToken)
    });
    if (!res.ok) return null;
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || !rows.length) return null;
    const row = rows[0];
    if (!row?.verified || !row?.response_text || !String(row.response_text).trim()) return null;
    return row;
  } catch (err) {
    console.error('[ai-proxy] readSharedCache error:', err?.message || err);
    return null;
  }
}

async function invalidateSharedCache(cacheKey, userToken) {
  if (!cacheKey) return false;
  try {
    const url = `${SUPABASE_URL}/rest/v1/ai_answer_cache?cache_key=eq.${encodeURIComponent(
      cacheKey
    )}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        ...buildRestHeaders(userToken),
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        verified: false,
        response_text: '',
        updated_at: new Date().toISOString()
      })
    });
    return res.ok;
  } catch (err) {
    console.error('[ai-proxy] invalidateSharedCache error:', err?.message || err);
    return false;
  }
}

async function bumpCacheHit(row, userToken) {
  try {
    const url = `${SUPABASE_URL}/rest/v1/ai_answer_cache?cache_key=eq.${encodeURIComponent(
      row.cache_key
    )}`;
    await fetch(url, {
      method: 'PATCH',
      headers: {
        ...buildRestHeaders(userToken),
        Prefer: 'return=minimal'
      },
      body: JSON.stringify({
        hit_count: (Number(row.hit_count) || 1) + 1,
        updated_at: new Date().toISOString()
      })
    });
  } catch (_) {}
}

async function writeSharedCache({ cacheKey, kind, responseText, usedModel, verified, userId, userToken }) {
  if (!cacheKey || !responseText) return false;
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/ai_answer_cache`, {
      method: 'POST',
      headers: {
        ...buildRestHeaders(userToken),
        Prefer: 'resolution=merge-duplicates,return=minimal'
      },
      body: JSON.stringify({
        cache_key: String(cacheKey).slice(0, 128),
        kind: String(kind || 'quiz').slice(0, 32),
        response_text: String(responseText),
        used_model: String(usedModel || '').slice(0, 64),
        verified: Boolean(verified),
        created_by: userId || null,
        updated_at: new Date().toISOString()
      })
    });
    return res.ok;
  } catch (err) {
    console.error('[ai-proxy] writeSharedCache error:', err?.message || err);
    return false;
  }
}

function checkBurstLimit(userId) {
  const now = Date.now();
  const windowMs = 60000;
  const list = (userBurstWindow.get(userId) || []).filter((ts) => now - ts < windowMs);
  if (list.length >= BURST_LIMIT_PER_MIN) {
    userBurstWindow.set(userId, list);
    const waitSec = Math.max(5, Math.ceil((windowMs - (now - list[0])) / 1000));
    return { allowed: false, waitSec };
  }
  list.push(now);
  userBurstWindow.set(userId, list);
  return { allowed: true, waitSec: 0 };
}

function isKeyCoolingDown(idx) {
  const until = keyCooldown.get(idx);
  if (!until) return false;
  if (Date.now() >= until) {
    keyCooldown.delete(idx);
    return false;
  }
  return true;
}

function coolDownKey(idx, ms) {
  keyCooldown.set(idx, Date.now() + ms);
}

function buildModelOrder(requested, kind = 'general', strongModel = false) {
  const clean = String(requested || 'auto').replace(/^models\//, '').trim();
  const envDefault = String(process.env.GEMINI_DEFAULT_MODEL || '').trim();
  const needsAccuracy = kind === 'quiz' || kind === 'class-quiz' || kind === 'reading';
  const baseList = strongModel ? STRONG_RETRY_MODELS : needsAccuracy ? QUIZ_MODELS : FAST_MODELS;
  const ordered = [];
  const add = (m) => {
    if (m && m !== 'auto' && !ordered.includes(m)) ordered.push(m);
  };
  add(clean);
  if (!needsAccuracy && !strongModel) add(envDefault);
  for (const m of baseList) add(m);
  return ordered.slice(0, 5);
}

function normalizePartsForEndpoint(parts, prompt, isVertex) {
  const raw = Array.isArray(parts) && parts.length > 0 ? parts : [{ text: String(prompt || '') }];
  if (!isVertex) return raw;
  return raw.map((p) => {
    if (p && p.inline_data && !p.inlineData) {
      return {
        inlineData: {
          mimeType: p.inline_data.mime_type || p.inline_data.mimeType || 'image/jpeg',
          data: p.inline_data.data || ''
        }
      };
    }
    return p;
  });
}

function buildEndpointsForKey(apiKey, modelId) {
  const m = encodeURIComponent(modelId);
  const k = encodeURIComponent(apiKey);
  return [
    {
      name: 'aistudio-v1beta',
      isVertex: false,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`
    }
  ];
}

async function callSingleEndpoint({ endpointObj, apiKey, modelId, prompt, parts, temperature, useJsonMime = true }) {
  const requestParts = normalizePartsForEndpoint(parts, prompt, endpointObj.isVertex);
  const genCfg = {
    temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.2,
    maxOutputTokens: 8192
  };
  if (useJsonMime) genCfg.responseMimeType = 'application/json';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45000);
  try {
    const res = await fetch(endpointObj.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: requestParts }],
        generationConfig: genCfg
      })
    });

    const rawText = await res.text();
    let json = null;
    try {
      json = JSON.parse(rawText);
    } catch (_) {}

    if (res.ok) {
      const text =
        json?.candidates?.[0]?.content?.parts
          ?.map((p) => p.text || '')
          .join('')
          .trim() || '';
      if (text) return { ok: true, status: res.status, text, usedModel: modelId, endpoint: endpointObj.name };
      return { ok: false, status: res.status, kind: 'empty', endpoint: endpointObj.name, error: 'Empty response' };
    }

    const msg = String(json?.error?.message || rawText.slice(0, 220) || `HTTP ${res.status}`);
    if (res.status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
      return { ok: false, status: 429, kind: 'quota', endpoint: endpointObj.name, error: msg };
    }
    if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(msg)) {
      return { ok: false, status: res.status, kind: 'auth', endpoint: endpointObj.name, error: msg };
    }
    if (res.status === 404) {
      return { ok: false, status: 404, kind: 'not_found', endpoint: endpointObj.name, error: msg };
    }
    return { ok: false, status: res.status, kind: 'other', endpoint: endpointObj.name, error: msg };
  } catch (err) {
    return { ok: false, status: 0, kind: 'network', endpoint: endpointObj.name, error: err?.message || 'Timeout' };
  } finally {
    clearTimeout(timer);
  }
}

async function callGeminiOnce({ apiKey, modelId, prompt, parts, temperature }) {
  const endpoints = buildEndpointsForKey(apiKey, modelId);
  let last = { ok: false, status: 0, kind: 'other', error: 'No endpoint' };
  for (const ep of endpoints) {
    let res = await callSingleEndpoint({ endpointObj: ep, apiKey, modelId, prompt, parts, temperature, useJsonMime: true });
    if (!res.ok && res.status === 400 && /responseMimeType|mime/i.test(res.error || '')) {
      res = await callSingleEndpoint({ endpointObj: ep, apiKey, modelId, prompt, parts, temperature, useJsonMime: false });
    }
    if (res.ok) return res;
    last = res;
    if (res.kind === 'quota') return res;
  }
  return last;
}

async function generateWithKeyPool({ apiKeys, prompt, parts, temperature, model, kind = 'general', strongModel = false }) {
  const models = buildModelOrder(model, kind, strongModel);
  const count = apiKeys.length;
  const start = rrCounter++ % count;

  const keyOrder = [];
  for (let offset = 0; offset < count; offset++) {
    const idx = (start + offset) % count;
    if (!isKeyCoolingDown(idx)) keyOrder.push(idx);
  }
  for (let offset = 0; offset < count; offset++) {
    const idx = (start + offset) % count;
    if (!keyOrder.includes(idx)) keyOrder.push(idx);
  }

  let lastErr = '';
  let lastStatus = 0;
  let lastEndpoint = '';
  let allQuota = true;

  const badAuthKeys = new Set();

  for (const modelId of models) {
    let modelNotFound = false;
    for (const keyIdx of keyOrder) {
      if (badAuthKeys.has(keyIdx)) continue;
      const apiKey = apiKeys[keyIdx];
      const res = await callGeminiOnce({ apiKey, modelId, prompt, parts, temperature });
      if (res.ok) {
        keyCooldown.delete(keyIdx);
        return { ok: true, text: res.text, usedModel: res.usedModel, endpoint: res.endpoint };
      }

      lastErr = res.error || lastErr;
      lastStatus = res.status || 0;
      lastEndpoint = res.endpoint || '';
      console.error(
        `[ai-proxy] fail key#${keyIdx} ep=${lastEndpoint} model=${modelId} status=${lastStatus} kind=${res.kind} err=${String(lastErr).slice(0, 200)}`
      );

      if (res.kind === 'auth') {
        allQuota = false;
        badAuthKeys.add(keyIdx);
        coolDownKey(keyIdx, 5 * 60 * 1000);
        continue;
      }
      if (res.kind === 'quota') {
        coolDownKey(keyIdx, 25 * 1000);
        // Thử key tiếp theo trên cùng model; nếu hết 4 key đều quota model này -> tự động chuyển model kế tiếp
        continue;
      }
      allQuota = false;
      if (res.kind === 'not_found') {
        modelNotFound = true;
        break;
      }
      if (res.kind === 'empty' || res.status >= 500 || res.kind === 'network') {
        continue;
      }
      break;
    }
    if (modelNotFound) continue;
  }

  return {
    ok: false,
    status: allQuota ? 429 : 502,
    diagnostic: { status: lastStatus, endpoint: lastEndpoint, detail: String(lastErr).slice(0, 220) },
    error: allQuota
      ? 'Hệ thống AI đang có nhiều lượt truy cập cùng lúc. Vui lòng thử lại sau khoảng 15–30 giây.'
      : 'Trợ lý AI tạm thời chưa phản hồi. Vui lòng thử lại sau ít giây.'
  };
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
    }
  });
}

export async function GET(request) {
  const apiKeys = getApiKeyPool();
  const url = new URL(request.url);
  let probe = null;
  if (url.searchParams.get('probe') === '1' && apiKeys.length > 0) {
    if (lastProbeResult && Date.now() - lastProbeAt < 5 * 60 * 1000) {
      probe = lastProbeResult;
    } else {
      const testRes = await generateWithKeyPool({
        apiKeys,
        prompt: 'Return JSON: {"pong":true}',
        temperature: 0,
        model: 'auto'
      });
      probe = testRes.ok
        ? { ok: true, model: testRes.usedModel, endpoint: testRes.endpoint }
        : { ok: false, diagnostic: testRes.diagnostic };
      lastProbeResult = probe;
      lastProbeAt = Date.now();
    }
  }
  return jsonResponse({
    ok: true,
    service: 'rikkei-lms-ai-central',
    ready: apiKeys.length > 0,
    poolSize: apiKeys.length,
    ...(probe ? { probe } : {})
  });
}

export async function POST(request) {
  try {
    const userToken = getAuthToken(request);
    const member = await verifyMember(userToken);
    if (!member) {
      return jsonResponse(
        { ok: false, error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại trên ứng dụng.' },
        401
      );
    }

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return jsonResponse({ ok: false, error: 'Dữ liệu yêu cầu không hợp lệ.' }, 400);
    }

    // Nhánh 1: Lưu kết quả đã xác nhận đạt chuẩn 100% vào bộ nhớ đệm dùng chung
    if (body.action === 'save-cache') {
      const saved = await writeSharedCache({
        cacheKey: body.cacheKey,
        kind: body.kind || 'quiz',
        responseText: body.responseText,
        usedModel: body.usedModel || '',
        verified: true,
        userId: member.id,
        userToken
      });
      return jsonResponse({ ok: true, saved });
    }

    // Nhánh 1b: Hủy dữ liệu đệm nếu kết quả không đạt yêu cầu
    if (body.action === 'invalidate-cache') {
      const invalidated = await invalidateSharedCache(String(body.cacheKey || '').trim(), userToken);
      return jsonResponse({ ok: true, invalidated });
    }

    const cacheKey = String(body.cacheKey || '').trim();
    const kind = String(body.kind || 'general').trim();
    const skipCache = Boolean(body.skipCache);

    // Nhánh 2: Kiểm tra bộ nhớ đệm dùng chung trước (tốn 0 token, không tính chống spam)
    if (cacheKey && !skipCache) {
      const hit = await readSharedCache(cacheKey, userToken);
      if (hit?.response_text) {
        bumpCacheHit(hit, userToken).catch(() => {});
        return jsonResponse({
          ok: true,
          text: hit.response_text,
          usedModel: hit.used_model || 'shared-cache',
          cached: true
        });
      }
    }

    // Nhánh 3: Chống spam gọi liên tục quá nhanh theo từng tài khoản
    const burst = checkBurstLimit(member.id);
    if (!burst.allowed) {
      return jsonResponse(
        {
          ok: false,
          error: `Bạn đang gửi yêu cầu quá nhanh. Vui lòng chờ khoảng ${burst.waitSec} giây rồi thử lại.`
        },
        429
      );
    }

    const apiKeys = getApiKeyPool();
    if (!apiKeys.length) {
      return jsonResponse(
        {
          ok: false,
          error: 'Hệ thống AI chung chưa được kích hoạt khóa xử lý. Vui lòng liên hệ quản trị viên.'
        },
        503
      );
    }

    const prompt = String(body.prompt || '');
    const parts = Array.isArray(body.parts) ? body.parts : undefined;
    if (!prompt && (!parts || !parts.length)) {
      return jsonResponse({ ok: false, error: 'Thiếu nội dung cần xử lý.' }, 400);
    }

    const aiRes = await generateWithKeyPool({
      apiKeys,
      prompt,
      parts,
      temperature: body.temperature,
      model: body.model,
      kind,
      strongModel: Boolean(body.strongModel || skipCache)
    });

    if (!aiRes.ok) {
      return jsonResponse({ ok: false, error: aiRes.error }, aiRes.status || 502);
    }

    // Với tóm tắt bài học -> lưu bộ nhớ đệm ngay; còn Quiz/Bài đọc sẽ chờ app xác nhận đạt chuẩn (>= 90%) mới lưu
    if (cacheKey && kind === 'summary') {
      writeSharedCache({
        cacheKey,
        kind,
        responseText: aiRes.text,
        usedModel: aiRes.usedModel,
        verified: true,
        userId: member.id,
        userToken
      }).catch(() => {});
    }

    return jsonResponse({
      ok: true,
      text: aiRes.text,
      usedModel: aiRes.usedModel,
      cached: false
    });
  } catch (err) {
    console.error('[ai-proxy] POST unhandled error:', err);
    return jsonResponse(
      { ok: false, error: 'Hệ thống AI gặp sự cố tạm thời. Vui lòng thử lại sau.' },
      500
    );
  }
}
