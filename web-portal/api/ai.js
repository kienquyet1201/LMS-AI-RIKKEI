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

const DEFAULT_MODELS = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite'
];

// Trạng thái trong tiến trình (warm instance) dùng cho xoay vòng khóa & chống spam tức thời
let rrCounter = Math.floor(Math.random() * 1000);
const keyCooldown = new Map(); // keyIndex -> untilMs
const userBurstWindow = new Map(); // userId -> number[] timestamps within 60s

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
  for (const part of rawList.split(/[\r\n,;]+/)) {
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
    )}&select=cache_key,response_text,used_model,hit_count,verified&limit=1`;
    const res = await fetch(url, {
      method: 'GET',
      headers: buildRestHeaders(userToken)
    });
    if (!res.ok) return null;
    const rows = await res.json().catch(() => []);
    if (!Array.isArray(rows) || !rows.length) return null;
    const row = rows[0];
    if (!row?.response_text) return null;
    return row;
  } catch (err) {
    console.error('[ai-proxy] readSharedCache error:', err?.message || err);
    return null;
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

function buildModelOrder(requested) {
  const clean = String(requested || 'auto').replace(/^models\//, '').trim();
  const envDefault = String(process.env.GEMINI_DEFAULT_MODEL || '').trim();
  const ordered = [];
  const add = (m) => {
    if (m && m !== 'auto' && !ordered.includes(m)) ordered.push(m);
  };
  add(clean);
  add(envDefault);
  for (const m of DEFAULT_MODELS) add(m);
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

async function callGeminiOnce({ apiKey, modelId, prompt, parts, temperature }) {
  const isVertexKey = /^AQ\./.test(String(apiKey || '').trim());
  const endpoint = isVertexKey
    ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(
        modelId
      )}:generateContent?key=${encodeURIComponent(apiKey)}`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
        modelId
      )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const requestParts = normalizePartsForEndpoint(parts, prompt, isVertexKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 50000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: requestParts }],
        generationConfig: {
          temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.2,
          maxOutputTokens: 8192,
          responseMimeType: 'application/json'
        }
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
      if (text) return { ok: true, status: res.status, text, usedModel: modelId };
      return { ok: false, status: res.status, kind: 'empty', error: 'Trợ lý AI trả về nội dung rỗng.' };
    }

    const msg = String(json?.error?.message || `HTTP ${res.status}`);
    if (res.status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(msg)) {
      return { ok: false, status: 429, kind: 'quota', error: msg };
    }
    if (res.status === 401 || res.status === 403 || /API_KEY_INVALID|API key not valid/i.test(msg)) {
      return { ok: false, status: res.status, kind: 'auth', error: msg };
    }
    if (res.status === 404) {
      return { ok: false, status: 404, kind: 'not_found', error: msg };
    }
    return { ok: false, status: res.status, kind: 'other', error: msg };
  } catch (err) {
    return { ok: false, status: 0, kind: 'network', error: err?.message || 'Timeout' };
  } finally {
    clearTimeout(timer);
  }
}

async function generateWithKeyPool({ apiKeys, prompt, parts, temperature, model }) {
  const models = buildModelOrder(model);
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

  let lastErr = 'Hệ thống AI hiện đang bận, vui lòng thử lại sau ít giây.';
  let allQuota = true;

  for (const keyIdx of keyOrder) {
    const apiKey = apiKeys[keyIdx];
    for (const modelId of models) {
      const res = await callGeminiOnce({ apiKey, modelId, prompt, parts, temperature });
      if (res.ok) {
        keyCooldown.delete(keyIdx);
        return { ok: true, text: res.text, usedModel: res.usedModel };
      }

      lastErr = res.error || lastErr;
      if (res.kind === 'auth') {
        allQuota = false;
        coolDownKey(keyIdx, 10 * 60 * 1000);
        break; // Khóa hỏng -> chuyển ngay sang khóa tiếp theo
      }
      if (res.kind === 'quota') {
        coolDownKey(keyIdx, 60 * 1000);
        // Nếu còn khóa khác thì xoay ngay sang khóa khác thay vì thử hết model trên khóa đang hết quota
        if (count > 1) break;
        continue;
      }
      allQuota = false;
      if (res.kind === 'not_found' || res.kind === 'empty') {
        continue; // Thử model kế tiếp trên cùng khóa
      }
      if (res.status >= 500 || res.kind === 'network') {
        continue;
      }
      break;
    }
  }

  return {
    ok: false,
    status: allQuota ? 429 : 502,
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

export async function GET() {
  const apiKeys = getApiKeyPool();
  return jsonResponse({
    ok: true,
    service: 'rikkei-lms-ai-central',
    ready: apiKeys.length > 0,
    poolSize: apiKeys.length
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

    // Nhánh 1: Lưu kết quả đã xác nhận đạt chuẩn (>= 90% / đã qua bài) vào bộ nhớ đệm dùng chung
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
      model: body.model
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
