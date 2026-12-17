/**
 * Rikkei LMS AI Bridge (by 27NETTEAMxBI) — Background Service Worker (No UI)
 * Duy trì kết nối WebSocket cục bộ tới Rikkei LMS AI Desktop (ws://127.0.0.1:19827).
 */
'use strict';

const BRIDGE_URL = 'ws://127.0.0.1:19827';
let ws = null;
let reconnectTimer = null;
let pingTimer = null;

function scheduleReconnect(delayMs = 3500) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delayMs);
}

async function handleRequest(msg) {
  const { id, action, payload = {} } = msg || {};
  const reply = (resPayload) => {
    try {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'RESPONSE', id, payload: resPayload }));
      }
    } catch (_) {}
  };

  try {
    if (action === 'LIST_TABS') {
      const tabs = await chrome.tabs.query({ url: 'https://lms-student.rikkei.edu.vn/*' });
      const list = (tabs || []).map((t) => ({
        id: t.id,
        title: t.title || t.url || 'Rikkei LMS',
        url: t.url || '',
        active: Boolean(t.active)
      }));
      list.sort((a, b) => Number(b.active) - Number(a.active));
      reply({ ok: true, tabs: list });
      return;
    }

    if (action === 'TAB_CMD') {
      const tabId = Number(payload.tabId);
      if (!Number.isInteger(tabId)) {
        reply({ ok: false, error: 'tabId không hợp lệ.' });
        return;
      }
      const res = await new Promise((resolve) => {
        chrome.tabs.sendMessage(
          tabId,
          { type: payload.cmd, data: payload.data || {} },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve({
                ok: false,
                error: `Tab chưa nạp cầu nối (${chrome.runtime.lastError.message}). Hãy nhấn F5 tải lại tab LMS.`
              });
              return;
            }
            resolve(response || { ok: false, error: 'Tab không phản hồi.' });
          }
        );
      });
      reply(res);
      return;
    }

    reply({ ok: false, error: `Unknown action: ${action}` });
  } catch (err) {
    reply({ ok: false, error: err.message || String(err) });
  }
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    const sock = new WebSocket(BRIDGE_URL);
    ws = sock;

    sock.onopen = () => {
      if (pingTimer) clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        try {
          if (sock.readyState === WebSocket.OPEN) {
            sock.send(JSON.stringify({ type: 'PING', ts: Date.now() }));
          }
        } catch (_) {}
      }, 20000);
    };

    sock.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        if (msg?.type === 'REQUEST' && msg.id) {
          handleRequest(msg);
        }
      } catch (_) {}
    };

    sock.onclose = () => {
      if (ws === sock) ws = null;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      scheduleReconnect(3500);
    };

    sock.onerror = () => {
      try { sock.close(); } catch (_) {}
    };
  } catch (_) {
    scheduleReconnect(4000);
  }
}

connect();

// Đánh thức Service Worker khi content script ping, khi đổi tab, khi bật lại Chrome hoặc theo chu kỳ alarm
chrome.runtime?.onMessage?.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === 'WAKE_BRIDGE') {
    connect();
    sendResponse({ ok: true, connected: Boolean(ws && ws.readyState === WebSocket.OPEN) });
    return false;
  }
  return false;
});

chrome.runtime?.onStartup?.addListener(() => connect());
chrome.runtime?.onInstalled?.addListener(() => {
  connect();
  try {
    chrome.alarms?.create('rikkei-bridge-wakeup', { periodInMinutes: 0.5 });
  } catch (_) {}
});

try {
  chrome.alarms?.create('rikkei-bridge-wakeup', { periodInMinutes: 0.5 });
  chrome.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm?.name === 'rikkei-bridge-wakeup') connect();
  });
} catch (_) {}

chrome.tabs?.onActivated?.addListener(() => connect());
chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
  if (changeInfo.status === 'complete' && /lms-student\.rikkei\.edu\.vn/i.test(tab?.url || '')) {
    connect();
  }
});
