/**
 * Rikkei LMS AI Desktop Companion (by 27NETTEAMxBI) — Electron Main Process
 * - App desktop gọn nhẹ (không nhúng trình duyệt), kết nối trực tiếp Google Chrome qua CDP (port 9222)
 * - Tự động tìm & mở Chrome với profile riêng lưu phiên đăng nhập LMS
 * - Proxy Google Gemini API (auto-model, fallback, hỗ trợ Vision đọc ảnh)
 */
'use strict';

const { app, BrowserWindow, ipcMain, shell, clipboard } = require('electron');
const { spawn, execFile } = require('child_process');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const os = require('os');
const { WebSocket, WebSocketServer } = require('ws');
const { SupabaseAuthClient } = require('./supabase-auth');

let supabaseAuth = null;
function getSupabaseAuth() {
  if (!supabaseAuth) {
    supabaseAuth = new SupabaseAuthClient(app.getPath('userData'));
  }
  return supabaseAuth;
}

const BRIDGE_PORT = 19827;
let bridgeWss = null;
let bridgeClient = null;
let bridgeReqSeq = 1;
const bridgePending = new Map();

function stopExtensionBridgeServer() {
  try {
    if (bridgeClient) bridgeClient.terminate();
  } catch (_) {}
  bridgeClient = null;
  for (const [id, entry] of bridgePending.entries()) {
    clearTimeout(entry.timer);
    entry.resolve({ ok: false, error: 'Ứng dụng đang đóng.' });
    bridgePending.delete(id);
  }
  try {
    if (bridgeWss) bridgeWss.close();
  } catch (_) {}
  bridgeWss = null;
}

let bridgeRetryTimer = null;

function startExtensionBridgeServer() {
  if (bridgeWss) return;
  try {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: BRIDGE_PORT });
    bridgeWss = wss;
    wss.on('connection', (ws) => {
      if (bridgeClient && bridgeClient !== ws) {
        try { bridgeClient.close(); } catch (_) {}
      }
      bridgeClient = ws;

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg.type === 'RESPONSE' && msg.id && bridgePending.has(msg.id)) {
            const { resolve, timer } = bridgePending.get(msg.id);
            clearTimeout(timer);
            bridgePending.delete(msg.id);
            resolve(msg.payload);
          }
        } catch (_) {}
      });

      ws.on('close', () => {
        if (bridgeClient === ws) bridgeClient = null;
        for (const [id, entry] of bridgePending.entries()) {
          clearTimeout(entry.timer);
          entry.resolve({ ok: false, error: 'Kết nối cầu nối Chrome Extension đã đóng.' });
          bridgePending.delete(id);
        }
      });

      ws.on('error', () => {});
    });
    wss.on('error', (err) => {
      if (bridgeWss === wss) bridgeWss = null;
      if (err?.code === 'EADDRINUSE' && !bridgeRetryTimer) {
        bridgeRetryTimer = setTimeout(() => {
          bridgeRetryTimer = null;
          startExtensionBridgeServer();
        }, 2000);
      }
    });
  } catch (_) {}
}

function sendBridgeRequest(action, payload = {}, timeoutMs = 15000) {
  return new Promise((resolve) => {
    if (!bridgeClient || bridgeClient.readyState !== WebSocket.OPEN) {
      resolve({ ok: false, notConnected: true, error: 'Cầu nối Chrome Extension chưa kết nối.' });
      return;
    }
    const id = `br-${bridgeReqSeq++}`;
    const timer = setTimeout(() => {
      if (bridgePending.has(id)) {
        bridgePending.delete(id);
        resolve({ ok: false, error: 'Quá thời gian chờ phản hồi từ Chrome Extension.' });
      }
    }, timeoutMs);
    bridgePending.set(id, { resolve, timer });
    try {
      bridgeClient.send(JSON.stringify({ type: 'REQUEST', id, action, payload }));
    } catch (err) {
      clearTimeout(timer);
      bridgePending.delete(id);
      resolve({ ok: false, error: err.message });
    }
  });
}

const DEFAULT_CDP_PORT = 9333;
let activeCdpPort = DEFAULT_CDP_PORT;
const LMS_HOME_URL = 'https://lms-student.rikkei.edu.vn';

function getChromeProfileDir() {
  const base = process.env.LOCALAPPDATA || app.getPath('userData');
  return path.join(base, 'RikkeiLmsAiChrome');
}

const MODEL_CACHE_TTL_MS = 30 * 60 * 1000;
const COOLDOWN_NOT_FOUND_MS = 5 * 60 * 1000;
const COOLDOWN_TRANSIENT_MS = 2 * 60 * 1000;

const modelCache = new Map();
const modelCooldown = new Map();

const EXCLUDED_MODEL_RE =
  /embedding|aqa|imagen|veo|lyria|tts|transcribe|audio|robotics|computer-use|live|dialog|bisociate|native-audio/i;

const DEFAULT_FALLBACK_MODELS = [
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-pro-latest',
  'gemini-2.0-flash',
  'gemini-2.0-flash-lite'
];

let mainWindow = null;

// =========================================================================
// LOCAL SETTINGS STORE
// =========================================================================
function getSettingsPath() {
  return path.join(app.getPath('userData'), 'rikkei-ai-settings.json');
}

function readSettings() {
  try {
    const file = getSettingsPath();
    if (!fs.existsSync(file)) return {};
    return JSON.parse(fs.readFileSync(file, 'utf8')) || {};
  } catch (_) {
    return {};
  }
}

function writeSettings(patch) {
  const current = readSettings();
  const next = { ...current, ...(patch || {}) };
  try {
    const file = getSettingsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  } catch (_) {}
  return next;
}

// =========================================================================
// WINDOWS TASK MANAGER SCANNER & GOOGLE CHROME CDP BRIDGE
// =========================================================================
function scanRunningBrowsersWin() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ ok: false, processes: [], windows: [], ports: [DEFAULT_CDP_PORT], hasLmsWindow: false });
      return;
    }

    const psScript = `
      $procs = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe' OR Name='browser.exe'" -ErrorAction SilentlyContinue | Select-Object ProcessId, Name, CommandLine)
      $wins = @(Get-Process chrome, msedge, brave, browser -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object Id, ProcessName, MainWindowTitle)
      [PSCustomObject]@{ processes = $procs; windows = $wins } | ConvertTo-Json -Depth 4 -Compress
    `;

    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
      { timeout: 6000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve({ ok: false, processes: [], windows: [], ports: [DEFAULT_CDP_PORT], hasLmsWindow: false });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout).trim());
          const procs = Array.isArray(parsed?.processes)
            ? parsed.processes
            : parsed?.processes
              ? [parsed.processes]
              : [];
          const wins = Array.isArray(parsed?.windows)
            ? parsed.windows
            : parsed?.windows
              ? [parsed.windows]
              : [];

          const portSet = new Set();
          const browserCounts = {};
          const profileDirLower = getChromeProfileDir().toLowerCase();
          const staleProfilePids = [];

          for (const p of procs) {
            const name = String(p?.Name || '').toLowerCase();
            if (name) browserCounts[name] = (browserCounts[name] || 0) + 1;
            const cmd = String(p?.CommandLine || '');
            const pm = cmd.match(/--remote-debugging-port=(\d{2,5})/i);
            if (pm) {
              const portNum = Number(pm[1]);
              if (portNum > 0 && portNum <= 65535) portSet.add(portNum);
            } else if (cmd.toLowerCase().includes(profileDirLower) && p?.ProcessId) {
              staleProfilePids.push(Number(p.ProcessId));
            }
          }

          portSet.add(activeCdpPort || DEFAULT_CDP_PORT);
          portSet.add(DEFAULT_CDP_PORT);
          portSet.add(9222);

          const lmsWindows = wins.filter((w) =>
            /rikkei|lms|học tập|khóa học|quiz/i.test(String(w?.MainWindowTitle || ''))
          );

          resolve({
            ok: true,
            totalProcesses: procs.length,
            browserCounts,
            windows: wins.map((w) => ({
              id: w.Id,
              name: w.ProcessName,
              title: w.MainWindowTitle
            })),
            lmsWindows: lmsWindows.map((w) => ({
              id: w.Id,
              name: w.ProcessName,
              title: w.MainWindowTitle
            })),
            hasLmsWindow: lmsWindows.length > 0,
            ports: Array.from(portSet),
            staleProfilePids
          });
        } catch (_) {
          resolve({ ok: false, processes: [], windows: [], ports: [DEFAULT_CDP_PORT], hasLmsWindow: false });
        }
      }
    );
  });
}

function findChromeExecutable() {
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.PROGRAMFILES || 'C:\\Program Files';
  const programFilesX86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    path.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe')
  ];

  for (const exe of candidates) {
    if (exe && fs.existsSync(exe)) return exe;
  }
  return '';
}

async function fetchCdpTabsOnPort(port) {
  for (const host of ['127.0.0.1', 'localhost']) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1600);
    try {
      const res = await fetch(`http://${host}:${port}/json/list`, {
        signal: controller.signal
      });
      if (!res.ok) continue;
      const list = await res.json();
      const pages = (Array.isArray(list) ? list : [])
        .filter(
          (t) =>
            t.type === 'page' &&
            t.webSocketDebuggerUrl &&
            !String(t.url || '').startsWith('devtools://')
        )
        .map((t) => ({
          id: t.id,
          title: t.title || t.url || 'Tab Chrome',
          url: t.url || '',
          wsUrl: t.webSocketDebuggerUrl,
          port,
          isLms: /rikkei\.edu\.vn/i.test(t.url || '')
        }))
        .sort((a, b) => Number(b.isLms) - Number(a.isLms));
      if (pages.length > 0) return pages;
    } catch (_) {
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function listChromeTabs(includeProcessScan = true) {
  // ƯU TIÊN 1: Quét trực tiếp các tab đang mở sẵn trên Chrome chính qua Extension Bridge (127.0.0.1:19827)
  const bridgeRes = await sendBridgeRequest('LIST_TABS', {}, 4000);
  if (bridgeRes?.ok && Array.isArray(bridgeRes.tabs) && bridgeRes.tabs.length > 0) {
    const mapped = bridgeRes.tabs
      .map((t) => ({
        id: String(t.id),
        tabId: Number(t.id),
        title: t.title || t.url || 'Rikkei LMS',
        url: t.url || '',
        wsUrl: `bridge://tab/${t.id}`,
        via: 'bridge',
        isLms: /rikkei\.edu\.vn/i.test(t.url || '')
      }))
      .sort((a, b) => Number(b.isLms) - Number(a.isLms));
    return { ok: true, via: 'bridge', port: BRIDGE_PORT, tabs: mapped };
  }

  let browserScan = null;
  let portsToCheck = [activeCdpPort || DEFAULT_CDP_PORT, DEFAULT_CDP_PORT, 9222];

  if (includeProcessScan) {
    browserScan = await scanRunningBrowsersWin();
    if (browserScan?.ports?.length) {
      portsToCheck = [...browserScan.ports, DEFAULT_CDP_PORT, 9222];
    }
  }

  const uniquePorts = Array.from(new Set(portsToCheck));
  for (const port of uniquePorts) {
    const pages = await fetchCdpTabsOnPort(port);
    if (Array.isArray(pages) && pages.length > 0) {
      activeCdpPort = port;
      return { ok: true, port, tabs: pages, browserScan };
    }
  }

  // Không có cổng CDP nào mở — báo rõ tình trạng quét Task Manager
  if (browserScan?.totalProcesses > 0) {
    const names = Object.entries(browserScan.browserCounts || {})
      .map(([k, v]) => `${k.replace(/\.exe$/i, '')} (${v})`)
      .join(', ');
    const lmsHint = browserScan.hasLmsWindow
      ? ` — Đã thấy cửa sổ "${browserScan.lmsWindows[0].title}" nhưng trình duyệt này chưa bật cổng kết nối (--remote-debugging-port).`
      : ' nhưng chưa bật cổng kết nối (--remote-debugging-port).';
    return {
      ok: false,
      tabs: [],
      browserScan,
      error: `Task Manager phát hiện trình duyệt đang chạy: ${names}${lmsHint} Hãy bấm "Mở Chrome LMS" để mở cửa sổ Chrome có kết nối.`
    };
  }

  return {
    ok: false,
    tabs: [],
    browserScan,
    error: 'Task Manager chưa thấy Chrome/Edge chạy. Hãy bấm "Mở Chrome LMS".'
  };
}

async function launchChromeForLms(targetUrl = LMS_HOME_URL) {
  const existing = await listChromeTabs(true);
  if (existing.ok && existing.tabs.length > 0) {
    return { ok: true, alreadyRunning: true, port: existing.port, tabs: existing.tabs, browserScan: existing.browserScan };
  }

  // Nếu có tiến trình chrome-lms-profile cũ chạy ngầm mà không có cổng CDP -> dọn sạch trước để Chrome chịu mở cổng 9222
  const stalePids = existing.browserScan?.staleProfilePids || [];
  if (stalePids.length > 0) {
    for (const pid of stalePids) {
      try {
        process.kill(pid);
      } catch (_) {}
    }
    await new Promise((r) => setTimeout(r, 600));
  }

  const exe = findChromeExecutable();
  if (!exe) {
    return { ok: false, error: 'Không tìm thấy Google Chrome hoặc Edge trên máy Windows này.' };
  }

  const profileDir = getChromeProfileDir();
  fs.mkdirSync(profileDir, { recursive: true });

  const child = spawn(
    exe,
    [
      `--remote-debugging-port=${DEFAULT_CDP_PORT}`,
      '--remote-debugging-address=127.0.0.1',
      '--remote-allow-origins=*',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--new-window',
      targetUrl || LMS_HOME_URL
    ],
    {
      detached: true,
      stdio: 'ignore'
    }
  );
  child.unref();

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const check = await listChromeTabs(false);
    if (check.ok && check.tabs.length > 0) {
      return { ok: true, alreadyRunning: false, executable: exe, port: check.port, tabs: check.tabs };
    }
  }
  return {
    ok: false,
    error: 'Đã mở Chrome riêng nhưng chưa kết nối được sau 10 giây. Hãy đợi Chrome tải xong rồi bấm "↻ Đồng bộ".'
  };
}

function evalInChromeTab(wsUrl, expression, timeoutMs = 30000) {
  return new Promise((resolve) => {
    if (!wsUrl) {
      resolve({ ok: false, error: 'Chưa chọn tab Chrome để thao tác.' });
      return;
    }

    let settled = false;
    const done = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch (_) {}
      resolve(payload);
    };

    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      done({ ok: false, error: 'Quá thời gian chờ phản hồi từ tab Chrome.' });
    }, timeoutMs);

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true
          }
        })
      );
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.id !== 1) return;
        if (msg.error) {
          done({ ok: false, error: msg.error.message || 'CDP error' });
          return;
        }
        if (msg.result?.exceptionDetails) {
          const ex = msg.result.exceptionDetails;
          done({
            ok: false,
            error: ex.exception?.description || ex.text || 'Lỗi thực thi script trên trang Chrome.'
          });
          return;
        }
        done({ ok: true, value: msg.result?.result?.value });
      } catch (err) {
        done({ ok: false, error: err.message });
      }
    });

    ws.on('error', (err) => {
      done({ ok: false, error: `Không thể kết nối tab Chrome: ${err.message}` });
    });
  });
}

// =========================================================================
// GEMINI API ENGINE
// =========================================================================
async function fetchWithTimeout(url, options = {}, timeoutMs = 45000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function parseModelVersion(id) {
  const m = String(id || '').match(/gemini-(\d+)(?:\.(\d+))?/i);
  if (!m) return 0;
  return Number(m[1]) + (m[2] ? Number(m[2]) / 10 : 0);
}

function scoreModel(id) {
  const lower = String(id || '').toLowerCase();
  if (lower === 'gemini-flash-lite-latest') return 980;
  if (lower === 'gemini-flash-latest') return 960;
  if (lower === 'gemini-pro-latest') return 900;

  const ver = parseModelVersion(id);
  let score = ver * 100;
  if (ver >= 3.5) score += 200;
  else if (ver >= 2.5) score += 120;

  if (lower.includes('flash') && lower.includes('lite')) score += 75;
  else if (lower.includes('flash')) score += 65;
  else if (lower.includes('neon')) score += 50;
  else if (lower.includes('pro')) score += 40;
  else if (lower.includes('lite')) score += 20;

  if (lower.includes('latest')) score += 25;
  if (lower.includes('preview') || lower.includes('exp')) score -= 120;
  if (/-\d{3,4}$|-\d{2}-\d{2}$/.test(lower)) score -= 90;
  return score;
}

function isModelInCooldown(modelId) {
  const entry = modelCooldown.get(modelId);
  if (!entry) return false;
  if (Date.now() >= entry.until) {
    modelCooldown.delete(modelId);
    return false;
  }
  return true;
}

function markModelCooldown(modelId, status, reason) {
  const ttl =
    status === 404 || status === 403 || status === 400
      ? COOLDOWN_NOT_FOUND_MS
      : COOLDOWN_TRANSIENT_MS;
  modelCooldown.set(modelId, { until: Date.now() + ttl, reason: reason || `HTTP ${status}` });
}

async function fetchAndRankModels(apiKey, forceRefresh = false) {
  const cached = modelCache.get(apiKey);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < MODEL_CACHE_TTL_MS) {
    return cached.models;
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
    apiKey
  )}&pageSize=100`;
  const res = await fetchWithTimeout(url, { method: 'GET' }, 15000);
  const rawText = await res.text();
  let json = null;
  try {
    json = JSON.parse(rawText);
  } catch (_) {}

  if (!res.ok) {
    throw new Error(json?.error?.message || `HTTP ${res.status}`);
  }

  const ranked = (json?.models || [])
    .filter((m) => {
      const id = String(m.name || '').replace(/^models\//, '');
      return (
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes('generateContent') &&
        /gemini-/i.test(id) &&
        !EXCLUDED_MODEL_RE.test(id)
      );
    })
    .map((m) => {
      const id = String(m.name).replace(/^models\//, '');
      return {
        id,
        displayName: m.displayName || id,
        version: parseModelVersion(id),
        score: scoreModel(id)
      };
    })
    .sort((a, b) => b.score - a.score)
    .map(({ id, displayName, version }) => ({ id, displayName, version }));

  modelCache.set(apiKey, { fetchedAt: Date.now(), models: ranked });
  return ranked;
}

function buildModelQueue({ requested, fetchedIds, excludeModels }) {
  const excluded = new Set(
    (Array.isArray(excludeModels) ? excludeModels : [])
      .map((id) => String(id || '').replace(/^models\//, '').trim())
      .filter(Boolean)
  );
  const seen = new Set();
  const ordered = [];
  const addUnique = (id) => {
    const clean = String(id || '').replace(/^models\//, '').trim();
    if (!clean || excluded.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    ordered.push(clean);
  };

  for (const id of DEFAULT_FALLBACK_MODELS) addUnique(id);
  for (const id of fetchedIds || []) addUnique(id);
  ordered.sort((a, b) => scoreModel(b) - scoreModel(a));

  const healthy = ordered.filter((id) => !isModelInCooldown(id));
  const cooledDown = ordered.filter((id) => isModelInCooldown(id));
  const rankedPool = [...healthy, ...cooledDown];

  const reqClean = String(requested || 'auto').replace(/^models\//, '').trim();
  if (reqClean && reqClean !== 'auto' && !excluded.has(reqClean)) {
    const rest = rankedPool.filter((id) => id !== reqClean);
    if (!isModelInCooldown(reqClean)) return [reqClean, ...rest].slice(0, 10);
    return [...healthy, reqClean, ...cooledDown.filter((id) => id !== reqClean)].slice(0, 10);
  }
  return rankedPool.slice(0, 10);
}

async function callSingleGeminiModel({ apiKey, modelId, prompt, parts, temperature = 0.2 }) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelId
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const requestParts =
    Array.isArray(parts) && parts.length > 0 ? parts : [{ text: String(prompt || '') }];

  try {
    const res = await fetchWithTimeout(
      endpoint,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: requestParts }],
          generationConfig: {
            temperature,
            maxOutputTokens: 8192,
            responseMimeType: 'application/json'
          }
        })
      },
      60000
    );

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
      return { ok: false, status: res.status, error: 'Gemini trả về nội dung rỗng.', shouldFallback: true };
    }

    const errMsg = json?.error?.message || `Gemini HTTP ${res.status}: ${rawText.slice(0, 200)}`;
    const isAuthError = /API_KEY_INVALID|API key not valid|invalid api key/i.test(errMsg);
    return { ok: false, status: res.status, error: errMsg, shouldFallback: !isAuthError };
  } catch (err) {
    return { ok: false, status: 0, error: err.message || String(err), shouldFallback: true };
  }
}

const CENTRAL_AI_PROXY_URL = 'https://rikkei-lms-ai-portal.vercel.app/api/ai';

async function callCentralAiProxy(bodyPayload, timeoutMs = 65000) {
  let token = await getSupabaseAuth().getAccessToken(false);
  if (!token) {
    return { ok: false, error: 'Vui lòng đăng nhập tài khoản để sử dụng Trợ lý AI.' };
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchWithTimeout(
        CENTRAL_AI_PROXY_URL,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(bodyPayload || {})
        },
        timeoutMs
      );
      const rawText = await res.text();
      let json = null;
      try {
        json = rawText ? JSON.parse(rawText) : null;
      } catch (_) {}

      if (res.status === 401 && attempt === 0) {
        const refreshed = await getSupabaseAuth().getAccessToken(true);
        if (refreshed && refreshed !== token) {
          token = refreshed;
          continue;
        }
      }

      if (res.ok && json?.ok) {
        return json;
      }
      return {
        ok: false,
        status: res.status,
        error: json?.error || `Hệ thống AI tạm thời chưa phản hồi (mã ${res.status}).`
      };
    } catch (err) {
      return { ok: false, status: 0, error: 'Không kết nối được máy chủ AI. Kiểm tra mạng rồi thử lại.' };
    }
  }
  return { ok: false, error: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.' };
}

async function handleGeminiGenerate({ model, prompt, parts, temperature = 0.2, cacheKey = '', kind = 'general', skipCache = false, strongModel = false }) {
  return await callCentralAiProxy({
    model: model || 'auto',
    prompt,
    parts,
    temperature,
    cacheKey,
    kind,
    skipCache: Boolean(skipCache),
    strongModel: Boolean(strongModel)
  });
}

// =========================================================================
// COMPACT DESKTOP WINDOW (Không nhúng WebView)
// =========================================================================
// =========================================================================
// MANDATORY IN-APP AUTO-UPDATER (Kiểm tra, tải ngầm & tự cập nhật .exe)
// =========================================================================
let latestUpdateInfo = null;
let updateInProgress = false;
let mandatoryUpdateBlocking = false;
let lastUpdateCheckAt = 0;
let updateCheckInFlight = null;
let updateCheckTimer = null;
let updateRetryTimer = null;
const manifestEtagCache = new Map();

function readUpdateConfig() {
  try {
    const cfgPath = path.join(__dirname, 'update-config.json');
    if (!fs.existsSync(cfgPath)) return { manifestUrl: '', fallbackManifestUrl: '', mandatoryByDefault: true };
    return JSON.parse(fs.readFileSync(cfgPath, 'utf8')) || { manifestUrl: '', fallbackManifestUrl: '', mandatoryByDefault: true };
  } catch (_) {
    return { manifestUrl: '', fallbackManifestUrl: '', mandatoryByDefault: true };
  }
}

function enforceMandatoryUpdateWindow() {
  if (!mandatoryUpdateBlocking || !latestUpdateInfo) return;
  try {
    if (isMiniPinned) applyMiniPinMode(false);
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
    }
  } catch (_) {}
  sendToRenderer('update:available', latestUpdateInfo);
}

function guardMandatoryUpdate() {
  if (!mandatoryUpdateBlocking || !latestUpdateInfo) return null;
  enforceMandatoryUpdateWindow();
  return {
    ok: false,
    status: 426,
    updateRequired: true,
    error: `Có phiên bản mới bắt buộc (v${latestUpdateInfo.version}). Vui lòng cập nhật ứng dụng để tiếp tục sử dụng.`
  };
}

function stopAutomaticUpdateMonitor() {
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (updateRetryTimer) {
    clearTimeout(updateRetryTimer);
    updateRetryTimer = null;
  }
}

function scheduleStartupRetryIfNeeded(result) {
  if (result?.ok || mandatoryUpdateBlocking || updateRetryTimer) return;
  updateRetryTimer = setTimeout(() => {
    updateRetryTimer = null;
    if (!mainWindow || mainWindow.isDestroyed() || mandatoryUpdateBlocking) return;
    checkForAppUpdate().catch(() => {});
  }, 15000);
}

function startAutomaticUpdateMonitor() {
  stopAutomaticUpdateMonitor();
  updateCheckTimer = setInterval(() => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (updateInProgress) return;
    if (mandatoryUpdateBlocking && latestUpdateInfo) {
      enforceMandatoryUpdateWindow();
      return;
    }
    checkForAppUpdate().catch(() => {});
  }, 90000);
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

function sendToRenderer(channel, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(channel, payload);
    }
  } catch (_) {}
}

function getEffectiveVersion() {
  const baseVer = app.getVersion();
  const settings = readSettings();
  const patchedVer = String(settings.appliedPatchVersion || '').trim();
  if (patchedVer && compareSemver(patchedVer, baseVer) > 0) {
    return patchedVer;
  }
  return baseVer;
}

async function fetchManifestPayload(url, currentVersion) {
  if (/^https?:\/\//i.test(url)) {
    const cached = manifestEtagCache.get(url);
    const headers = {
      Accept: 'application/json',
      'User-Agent': `Rikkei-LMS-AI/${currentVersion}`
    };
    if (cached?.etag) {
      headers['If-None-Match'] = cached.etag;
    }
    const res = await fetchWithTimeout(
      url,
      { method: 'GET', headers },
      12000
    );
    if (res.status === 304 && cached?.raw) {
      return cached.raw;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const etag = res.headers?.get?.('etag') || '';
    if (etag) {
      manifestEtagCache.set(url, { etag, raw });
    }
    return raw;
  }
  if (fs.existsSync(url)) {
    return JSON.parse(fs.readFileSync(url, 'utf8'));
  }
  throw new Error('Địa chỉ kiểm tra cập nhật không hợp lệ.');
}

async function checkForAppUpdate(overrideUrl = '') {
  if (!overrideUrl && updateCheckInFlight) {
    return await updateCheckInFlight;
  }

  const runCheck = async () => {
    const settings = readSettings();
    const cfg = readUpdateConfig();
    const primaryUrl = String(overrideUrl || settings.updateManifestUrl || cfg.manifestUrl || '').trim();
    const fallbackUrl = String(!overrideUrl ? (cfg.fallbackManifestUrl || '') : '').trim();
    const candidateUrls = [primaryUrl, fallbackUrl].filter((u, idx, arr) => Boolean(u) && arr.indexOf(u) === idx);
    const currentVersion = getEffectiveVersion();

    if (!candidateUrls.length) {
      return {
        ok: true,
        configured: false,
        hasUpdate: false,
        currentVersion,
        message: 'Chưa cấu hình máy chủ cập nhật.'
      };
    }

    try {
      let raw = null;
      let lastErr = null;
      for (const candidate of candidateUrls) {
        try {
          raw = await fetchManifestPayload(candidate, currentVersion);
          if (raw) break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!raw) {
        throw lastErr || new Error('Không thể kết nối máy chủ cập nhật.');
      }

      let version = '';
      let downloadUrl = '';
      let patchUrl = '';
      let changelog = [];
      let mandatory = cfg.mandatoryByDefault !== false;
      let releaseDate = '';
      let sha256 = '';
      let forceFullExe = false;

      if (raw?.tag_name && Array.isArray(raw?.assets)) {
        version = String(raw.tag_name).replace(/^v/i, '').trim();
        const patchAsset = raw.assets.find((a) => /^app-patch\.json$/i.test(a.name || ''));
        const isPortableRuntime = Boolean(process.env.PORTABLE_EXECUTABLE_FILE);
        const msiAsset = raw.assets.find((a) => /\.msi$/i.test(a.name || ''));
        const exeAsset =
          raw.assets.find((a) => /portable.*\.exe$/i.test(a.name || '')) ||
          raw.assets.find((a) => /\.exe$/i.test(a.name || ''));
        const preferredFullAsset = isPortableRuntime ? (exeAsset || msiAsset) : (msiAsset || exeAsset);
        patchUrl = patchAsset?.browser_download_url || '';
        downloadUrl = preferredFullAsset?.browser_download_url || '';
        if (typeof raw?.mandatory === 'boolean') mandatory = raw.mandatory;
        const bodyStr = String(raw.body || '');
        forceFullExe = /\[FULL\]/i.test(bodyStr);
        changelog = bodyStr
          .split(/\r?\n/)
          .map((l) => l.replace(/\[FULL\]/gi, '').replace(/^[-*•]\s*/, '').trim())
          .filter(Boolean);
        releaseDate = String(raw.published_at || '').slice(0, 10);
      } else {
        version = String(raw?.version || '').replace(/^v/i, '').trim();
        patchUrl = String(raw?.patchUrl || '').trim();
        downloadUrl = String(raw?.downloadUrl || raw?.url || '').trim();
        forceFullExe = Boolean(raw?.fullUpdate);
        changelog = Array.isArray(raw?.changelog)
          ? raw.changelog.map(String).filter(Boolean)
          : raw?.changelog
            ? [String(raw.changelog)]
            : [];
        if (typeof raw?.mandatory === 'boolean') mandatory = raw.mandatory;
        releaseDate = String(raw?.releaseDate || '');
        sha256 = String(raw?.sha256 || '').trim().toLowerCase();
      }

      const useFastPatch = Boolean(patchUrl) && !forceFullExe;
      if (!version || (!useFastPatch && !downloadUrl)) {
        throw new Error('Dữ liệu phiên bản mới chưa đầy đủ.');
      }

      lastUpdateCheckAt = Date.now();
      const hasUpdate = compareSemver(version, currentVersion) > 0;
      latestUpdateInfo = hasUpdate
        ? {
            currentVersion,
            version,
            mandatory: Boolean(mandatory),
            releaseDate,
            changelog,
            downloadUrl,
            patchUrl,
            updateMode: useFastPatch ? 'FAST_PATCH' : 'FULL_EXE',
            sha256
          }
        : null;

      mandatoryUpdateBlocking = Boolean(hasUpdate && latestUpdateInfo?.mandatory);

      if (hasUpdate) {
        if (mandatoryUpdateBlocking) {
          enforceMandatoryUpdateWindow();
        } else {
          sendToRenderer('update:available', latestUpdateInfo);
        }
      }

      return {
        ok: true,
        configured: true,
        hasUpdate,
        currentVersion,
        update: latestUpdateInfo
      };
    } catch (err) {
      return {
        ok: false,
        configured: true,
        hasUpdate: Boolean(mandatoryUpdateBlocking && latestUpdateInfo),
        currentVersion,
        update: mandatoryUpdateBlocking ? latestUpdateInfo : null,
        error: `Không thể kiểm tra cập nhật: ${err.message}`
      };
    }
  };

  if (overrideUrl) {
    return await runCheck();
  }

  updateCheckInFlight = runCheck().finally(() => {
    updateCheckInFlight = null;
  });
  return await updateCheckInFlight;
}

async function applyFastPatchUpdate(info) {
  sendToRenderer('update:progress', {
    stage: 'downloading',
    pct: 20,
    text: `Đang tải bản cập nhật v${info.version}...`
  });

  const res = await fetchWithTimeout(
    info.patchUrl,
    {
      method: 'GET',
      headers: { 'User-Agent': `Rikkei-LMS-AI/${getEffectiveVersion()}` }
    },
    15000
  );
  if (!res.ok) throw new Error(`Tải bản cập nhật thất bại (mã ${res.status})`);
  const patch = await res.json();
  const files = patch?.files;
  if (!files || typeof files !== 'object' || !files['index.html']) {
    throw new Error('Gói cập nhật không hợp lệ.');
  }

  sendToRenderer('update:progress', {
    stage: 'installing',
    pct: 75,
    text: `Đang cài đặt bản cập nhật v${info.version}...`
  });

  const patchRoot = path.join(app.getPath('userData'), 'live-patch', `v${info.version}`);
  fs.mkdirSync(patchRoot, { recursive: true });

  for (const [relName, content] of Object.entries(files)) {
    // Chống path traversal
    const safeRel = path.normalize(String(relName)).replace(/^(\.\.(\/|\\|$))+/, '');
    if (!safeRel || path.isAbsolute(safeRel)) continue;
    const targetPath = path.join(patchRoot, safeRel);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, String(content), 'utf8');
  }

  writeSettings({
    appliedPatchVersion: info.version,
    appliedPatchDir: patchRoot
  });

  sendToRenderer('update:progress', {
    stage: 'installing',
    pct: 100,
    text: `Cập nhật xong v${info.version}! Đang nạp giao diện mới...`
  });

  latestUpdateInfo = null;
  mandatoryUpdateBlocking = false;
  updateInProgress = false;

  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.webContents.session.clearCache().catch(() => {});
    await mainWindow.loadFile(path.join(patchRoot, 'index.html'));
  }
  return { ok: true, fastPatched: true, version: info.version };
}

async function downloadAndInstallUpdate() {
  if (updateInProgress) return { ok: false, error: 'Đang tải bản cập nhật...' };
  if (!latestUpdateInfo) {
    return { ok: false, error: 'Không có thông tin bản cập nhật để tải.' };
  }

  updateInProgress = true;
  const info = latestUpdateInfo;

  // ƯU TIÊN CHẾ ĐỘ SIÊU TỐC (Fast Delta Patch ~50KB, xong trong < 1 giây!)
  if (info.updateMode === 'FAST_PATCH' && info.patchUrl) {
    try {
      return await applyFastPatchUpdate(info);
    } catch (err) {
      if (!info.downloadUrl) {
        updateInProgress = false;
        sendToRenderer('update:progress', { stage: 'error', pct: 0, text: `Lỗi bản vá: ${err.message}` });
        return { ok: false, error: err.message };
      }
      // Nếu patch lỗi và có link .exe dự phòng -> tự chuyển sang tải .exe
    }
  }

  if (!info.downloadUrl) {
    updateInProgress = false;
    return { ok: false, error: 'Không có đường dẫn tải bản cập nhật.' };
  }
  const tempDir = path.join(os.tmpdir(), `rikkei-ai-update-${Date.now()}`);
  fs.mkdirSync(tempDir, { recursive: true });
  const urlExt = /\.msi(?:$|\?)/i.test(info.downloadUrl) ? '.msi' : '.exe';
  const downloadedPath = path.join(tempDir, `Rikkei-LMS-AI-${info.version}${urlExt}`);

  try {
    sendToRenderer('update:progress', {
      stage: 'downloading',
      pct: 0,
      text: `Đang kết nối máy chủ tải v${info.version}...`
    });

    if (/^https?:\/\//i.test(info.downloadUrl)) {
      let lastDlErr = null;
      let downloadedOk = false;

      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          if (attempt > 1) {
            sendToRenderer('update:progress', {
              stage: 'downloading',
              pct: 0,
              text: `Mạng chập chờn — đang thử tải lại lần ${attempt}/3...`
            });
            await new Promise((r) => setTimeout(r, 1500));
          }

          const res = await fetch(info.downloadUrl, {
            headers: { 'User-Agent': `Rikkei-LMS-AI/${getEffectiveVersion()}` }
          });
          if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);

          const totalBytes = Number(res.headers.get('content-length') || 0);
          let receivedBytes = 0;
          const hash = crypto.createHash('sha256');
          const fileStream = fs.createWriteStream(downloadedPath);
          const reader = res.body.getReader();

          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const buf = Buffer.from(value);
            fileStream.write(buf);
            hash.update(buf);
            receivedBytes += buf.length;
            const pct = totalBytes > 0 ? Math.min(99, Math.round((receivedBytes / totalBytes) * 100)) : 50;
            const mbDone = (receivedBytes / (1024 * 1024)).toFixed(1);
            const mbTotal = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : ' MB';
            sendToRenderer('update:progress', {
              stage: 'downloading',
              pct,
              text: `Đang tải v${info.version}... ${pct}% (${mbDone}${mbTotal})`
            });
          }

          await new Promise((resolve, reject) => {
            fileStream.on('finish', resolve);
            fileStream.on('error', reject);
            fileStream.end();
          });

          if (totalBytes > 0 && receivedBytes < totalBytes) {
            throw new Error(`Tải chưa đủ dung lượng (${receivedBytes}/${totalBytes} bytes).`);
          }

          if (info.sha256) {
            const actualHash = hash.digest('hex').toLowerCase();
            if (actualHash !== info.sha256) {
              throw new Error('Mã kiểm tra SHA-256 không khớp.');
            }
          }

          downloadedOk = true;
          break;
        } catch (dlErr) {
          lastDlErr = dlErr;
        }
      }

      if (!downloadedOk) {
        throw lastDlErr || new Error('Tải bản cập nhật thất bại sau 3 lần thử.');
      }
    } else if (fs.existsSync(info.downloadUrl)) {
      fs.copyFileSync(info.downloadUrl, downloadedPath);
    } else {
      throw new Error('Đường dẫn tải bản cập nhật không tồn tại.');
    }

    sendToRenderer('update:progress', {
      stage: 'installing',
      pct: 100,
      text: `Tải xong v${info.version}! Đang tự động cập nhật & khởi động lại...`
    });

    // Tự động thay thế file .exe hiện tại (Portable) hoặc chạy bộ cài Setup
    const portableExe = process.env.PORTABLE_EXECUTABLE_FILE || '';
    const isSetupExe = /setup|installer/i.test(path.basename(info.downloadUrl));

    if (portableExe && fs.existsSync(portableExe) && !isSetupExe) {
      const batPath = path.join(tempDir, 'apply-update.bat');
      const batContent = [
        '@echo off',
        'timeout /t 2 /nobreak >nul',
        ':retry',
        `move /y "${downloadedPath}" "${portableExe}" >nul 2>nul`,
        'if errorlevel 1 (',
        '  timeout /t 1 /nobreak >nul',
        '  goto retry',
        ')',
        `start "" "${portableExe}"`,
        `rmdir /s /q "${tempDir}" >nul 2>nul`,
        'del "%~f0" >nul 2>nul'
      ].join('\r\n');
      fs.writeFileSync(batPath, batContent, 'utf8');
      const updater = spawn('cmd.exe', ['/c', batPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      });
      updater.unref();
      setTimeout(() => app.quit(), 400);
      return { ok: true, restarting: true };
    }

    // Nếu là bộ cài MSI -> chạy msiexec.exe; nếu Setup .exe -> chạy trực tiếp
    const isMsiInstaller = /\.msi$/i.test(downloadedPath);
    const installer = isMsiInstaller
      ? spawn('msiexec.exe', ['/i', downloadedPath], {
          detached: true,
          stdio: 'ignore'
        })
      : spawn(downloadedPath, isSetupExe ? ['/S'] : [], {
          detached: true,
          stdio: 'ignore'
        });
    installer.unref();
    setTimeout(() => app.quit(), 400);
    return { ok: true, restarting: true };
  } catch (err) {
    updateInProgress = false;
    sendToRenderer('update:progress', {
      stage: 'error',
      pct: 0,
      text: `Lỗi cập nhật: ${err.message}`
    });
    return { ok: false, error: err.message };
  }
}

// =========================================================================
// LIVE RENDERER RESOLVER (Hot-reload không cần build lại .exe)
// =========================================================================
function resolveRendererEntry() {
  const bundled = path.join(__dirname, 'renderer', 'index.html');
  const candidates = [];

  const settings = readSettings();
  // Ưu tiên bản vá siêu tốc OTA nếu phiên bản vá > phiên bản đóng gói
  if (
    settings.appliedPatchDir &&
    settings.appliedPatchVersion &&
    compareSemver(settings.appliedPatchVersion, app.getVersion()) > 0
  ) {
    candidates.push(path.join(settings.appliedPatchDir, 'index.html'));
  }
  if (settings.liveRendererDir) {
    candidates.push(path.join(settings.liveRendererDir, 'index.html'));
  }
  if (process.env.PORTABLE_EXECUTABLE_DIR) {
    candidates.push(path.resolve(process.env.PORTABLE_EXECUTABLE_DIR, '..', 'renderer', 'index.html'));
    candidates.push(path.resolve(process.env.PORTABLE_EXECUTABLE_DIR, 'renderer', 'index.html'));
  }
  if (process.execPath) {
    const exeDir = path.dirname(process.execPath);
    candidates.push(path.resolve(exeDir, '..', 'renderer', 'index.html'));
    candidates.push(path.resolve(exeDir, '..', '..', 'renderer', 'index.html'));
  }

  for (const file of candidates) {
    try {
      if (file && fs.existsSync(file)) {
        return { file, isLive: path.resolve(file) !== path.resolve(bundled) };
      }
    } catch (_) {}
  }
  return { file: bundled, isLive: false };
}

let savedNormalBounds = null;
let isMiniPinned = false;
const NORMAL_MIN_WIDTH = 380;
const NORMAL_MIN_HEIGHT = 540;
const MINI_BAR_CONTENT_HEIGHT = 44;

function applyMiniPinMode(flag) {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return { ok: false, alwaysOnTop: false, miniPinned: false };
  }
  const wantPin = Boolean(flag);
  if (wantPin && mandatoryUpdateBlocking) {
    return { ok: false, alwaysOnTop: false, miniPinned: false };
  }
  if (wantPin) {
    if (!isMiniPinned) {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      const b = mainWindow.getBounds();
      savedNormalBounds = { width: b.width, height: b.height };
    }
    const bounds = mainWindow.getBounds();
    const [, contentH] = mainWindow.getContentSize();
    const frameH = Math.max(0, bounds.height - contentH);
    mainWindow.setAlwaysOnTop(true, 'floating');
    mainWindow.setMinimumSize(NORMAL_MIN_WIDTH, MINI_BAR_CONTENT_HEIGHT);
    mainWindow.setBounds(
      {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: MINI_BAR_CONTENT_HEIGHT + frameH
      },
      true
    );
    mainWindow.setResizable(false);
    isMiniPinned = true;
    return { ok: true, alwaysOnTop: true, miniPinned: true };
  }

  mainWindow.setAlwaysOnTop(false);
  mainWindow.setResizable(true);
  mainWindow.setMinimumSize(NORMAL_MIN_WIDTH, NORMAL_MIN_HEIGHT);
  if (isMiniPinned) {
    const cur = mainWindow.getBounds();
    const targetW = Math.max(NORMAL_MIN_WIDTH, savedNormalBounds?.width || 450);
    const targetH = Math.max(NORMAL_MIN_HEIGHT, savedNormalBounds?.height || 700);
    mainWindow.setBounds({ x: cur.x, y: cur.y, width: targetW, height: targetH }, true);
  }
  isMiniPinned = false;
  return { ok: true, alwaysOnTop: false, miniPinned: false };
}

function createMainWindow() {
  savedNormalBounds = null;
  isMiniPinned = false;
  mainWindow = new BrowserWindow({
    width: 450,
    height: 700,
    minWidth: NORMAL_MIN_WIDTH,
    minHeight: NORMAL_MIN_HEIGHT,
    title: 'Rikkei LMS AI — by 27NETTEAMxBI',
    backgroundColor: '#0f1117',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const entry = resolveRendererEntry();
  mainWindow.loadFile(entry.file);

  // Tự động kiểm tra bản cập nhật bắt buộc khi mở app, khi quay lại cửa sổ và định kỳ chạy ngầm
  mainWindow.webContents.on('did-finish-load', () => {
    setTimeout(() => {
      if (mandatoryUpdateBlocking && latestUpdateInfo) {
        enforceMandatoryUpdateWindow();
        return;
      }
      checkForAppUpdate()
        .then((res) => scheduleStartupRetryIfNeeded(res))
        .catch(() => scheduleStartupRetryIfNeeded({ ok: false }));
    }, 300);
  });

  mainWindow.on('focus', () => {
    if (mandatoryUpdateBlocking && latestUpdateInfo) {
      enforceMandatoryUpdateWindow();
      return;
    }
    if (!updateInProgress && Date.now() - lastUpdateCheckAt >= 45000) {
      checkForAppUpdate().catch(() => {});
    }
  });

  mainWindow.on('closed', () => {
    stopAutomaticUpdateMonitor();
    mainWindow = null;
  });

  startAutomaticUpdateMonitor();
}

// IPC Handlers
ipcMain.handle('settings:get', () => readSettings());
ipcMain.handle('settings:set', (_event, patch) => writeSettings(patch));

ipcMain.handle('window:set-top', (_event, flag) => applyMiniPinMode(flag));

ipcMain.handle('system:refresh', async (_event, opts = {}) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  modelCache.clear();
  modelCooldown.clear();
  if (opts.hardReload && mainWindow && !mainWindow.isDestroyed()) {
    if (isMiniPinned) applyMiniPinMode(false);
    const entry = resolveRendererEntry();
    await mainWindow.webContents.session.clearCache().catch(() => {});
    await mainWindow.loadFile(entry.file);
    return { ok: true, reloaded: true, isLive: entry.isLive };
  }
  const settings = readSettings();
  const tabsRes = await listChromeTabs();
  let modelsRes = null;
  if (settings.geminiApiKey) {
    try {
      const models = await fetchAndRankModels(settings.geminiApiKey, true);
      modelsRes = { ok: true, models, recommended: models[0]?.id || DEFAULT_FALLBACK_MODELS[0] };
    } catch (err) {
      modelsRes = { ok: false, error: err.message };
    }
  }
  return {
    ok: true,
    version: app.getVersion(),
    settings,
    tabs: tabsRes.ok ? tabsRes.tabs : [],
    chromeConnected: Boolean(tabsRes.ok),
    modelsRes
  };
});

ipcMain.handle('chrome:launch', (_event, url) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  return launchChromeForLms(url);
});
ipcMain.handle('chrome:tabs', (_event, opts) => listChromeTabs(opts?.scanProcesses !== false));
ipcMain.handle('chrome:scan-processes', () => scanRunningBrowsersWin());
function exportBridgeExtensionToDisk(openFolder = true) {
  const candidates = [
    path.join(process.resourcesPath || '', 'bridge-extension'),
    path.join(__dirname, 'bridge-extension')
  ];
  const srcDir = candidates.find((d) => d && fs.existsSync(path.join(d, 'manifest.json')));
  if (!srcDir) {
    return { ok: false, error: 'Không tìm thấy gói bridge-extension trong ứng dụng.' };
  }

  const base = process.env.LOCALAPPDATA || app.getPath('userData');
  const targetDir = path.join(base, 'RikkeiLmsAiBridge');
  fs.mkdirSync(targetDir, { recursive: true });

  for (const name of fs.readdirSync(srcDir)) {
    const srcFile = path.join(srcDir, name);
    const dstFile = path.join(targetDir, name);
    if (fs.statSync(srcFile).isFile()) {
      fs.copyFileSync(srcFile, dstFile);
    }
  }

  try {
    clipboard.writeText(targetDir);
  } catch (_) {}

  if (openFolder) {
    shell.openPath(targetDir).catch(() => {});
  }

  return {
    ok: true,
    dir: targetDir,
    connected: Boolean(bridgeClient && bridgeClient.readyState === WebSocket.OPEN)
  };
}

ipcMain.handle('chrome:eval', (_event, { wsUrl, expression }) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  return evalInChromeTab(wsUrl, expression);
});
ipcMain.handle('chrome:bridge-cmd', (_event, { tabId, cmd, data }) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  return sendBridgeRequest('TAB_CMD', { tabId: Number(tabId), cmd, data }, 25000);
});
ipcMain.handle('bridge:setup', (_event, opts = {}) =>
  exportBridgeExtensionToDisk(opts.openFolder !== false)
);
ipcMain.handle('shell:open-external', async (_event, rawUrl) => {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return { ok: false, error: 'URL không hợp lệ.' };
    }
    await shell.openExternal(u.toString());
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || 'Không mở được liên kết.' };
  }
});

ipcMain.handle('update:check', (_event, overrideUrl) => checkForAppUpdate(overrideUrl));
ipcMain.handle('update:install', () => downloadAndInstallUpdate());
ipcMain.handle('app:version', () => getEffectiveVersion());

// Supabase Auth & Cloud Data IPC
ipcMain.handle('auth:get-config', () => getSupabaseAuth().getConfig());
ipcMain.handle('auth:save-config', (_event, cfg) => {
  try {
    const saved = getSupabaseAuth().saveConfig(cfg);
    return { ok: true, config: saved };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('auth:test-db', async (_event, cfg) => {
  try {
    return await getSupabaseAuth().testConnection(cfg);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('auth:session', () => getSupabaseAuth().restoreSession());
ipcMain.handle('auth:register', async (_event, payload) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  try {
    return await getSupabaseAuth().register(payload || {});
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('auth:login', async (_event, payload) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  try {
    return await getSupabaseAuth().login(payload || {});
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('auth:sync-notes', (_event, notesText) => getSupabaseAuth().syncNotes(notesText));
ipcMain.handle('auth:logout', () => getSupabaseAuth().logout());

ipcMain.handle('lms:fetch', async (_event, { method = 'GET', url, headers = {}, body = null, timeoutMs = 20000 }) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  try {
    if (!url || !/^https?:\/\//i.test(url)) {
      return { ok: false, status: 0, error: 'URL không hợp lệ.' };
    }
    const opts = {
      method: String(method || 'GET').toUpperCase(),
      headers: {
        Accept: 'application/json',
        ...(body !== null && body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(headers || {})
      }
    };
    if (opts.method !== 'GET' && body !== null && body !== undefined) {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
    }
    const res = await fetchWithTimeout(url, opts, timeoutMs);
    const rawText = await res.text();
    let data = null;
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch (_) {
      data = rawText;
    }
    return {
      ok: res.ok,
      status: res.status,
      data,
      rawText,
      retryAfter: res.headers?.get?.('retry-after') || ''
    };
  } catch (err) {
    return { ok: false, status: 0, error: err.message || String(err) };
  }
});

ipcMain.handle('gemini:list-models', async () => ({
  ok: true,
  centralMode: true,
  models: [],
  recommended: 'auto'
}));

ipcMain.handle('gemini:generate', async (_event, payload) => {
  const blocked = guardMandatoryUpdate();
  if (blocked) return blocked;
  return handleGeminiGenerate(payload || {});
});

ipcMain.handle('ai:save-cache', async (_event, payload) => {
  if (!payload?.cacheKey || !payload?.responseText) return { ok: false };
  return await callCentralAiProxy(
    {
      action: 'save-cache',
      cacheKey: String(payload.cacheKey),
      kind: String(payload.kind || 'quiz'),
      responseText: String(payload.responseText),
      usedModel: String(payload.usedModel || '')
    },
    15000
  );
});

ipcMain.handle('ai:invalidate-cache', async (_event, cacheKey) => {
  const key = String(cacheKey || '').trim();
  if (!key) return { ok: false };
  return await callCentralAiProxy(
    {
      action: 'invalidate-cache',
      cacheKey: key
    },
    15000
  );
});

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    startExtensionBridgeServer();
    createMainWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });
}

app.on('before-quit', () => {
  stopAutomaticUpdateMonitor();
  stopExtensionBridgeServer();
});

app.on('window-all-closed', () => {
  stopAutomaticUpdateMonitor();
  stopExtensionBridgeServer();
  if (process.platform !== 'darwin') {
    app.quit();
    setTimeout(() => app.exit(0), 300);
  }
});
