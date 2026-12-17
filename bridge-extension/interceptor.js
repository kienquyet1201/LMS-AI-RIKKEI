/**
 * Rikkei LMS AI Study Assistant — Auth & Visibility Bridge (MAIN World)
 * Chạy tại document_start trong MAIN world để:
 * 1. Giữ trạng thái hiển thị ổn định trên trang LMS (anti-blur)
 * 2. Tự động nhận diện Bearer Token & API Base từ request /v1/student/* để đồng bộ sang controller
 */
(function () {
  'use strict';

  if (window.__RIKKEI_INTERCEPTOR_LOADED__) return;
  window.__RIKKEI_INTERCEPTOR_LOADED__ = true;

  const MSG_SOURCE = 'RIKKEI_LMS_EXT_MAIN';
  const UI_SOURCE = 'RIKKEI_LMS_EXT_UI';

  // 1. Anti-blur trên trang LMS
  try {
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    Object.defineProperty(document, 'visibilityState', { get: () => 'visible', configurable: true });
  } catch (_) {}

  const blockVisibilityEvent = (e) => {
    e.stopImmediatePropagation();
  };
  window.addEventListener('blur', blockVisibilityEvent, true);
  window.addEventListener('visibilitychange', blockVisibilityEvent, true);
  document.addEventListener('visibilitychange', blockVisibilityEvent, true);

  // 2. State & postMessage bridge
  const buffer = {
    apiBase: location.origin,
    token: '',
    quizSessionId: ''
  };

  const postToController = (type, payload) => {
    try {
      window.postMessage({ source: MSG_SOURCE, type, payload }, '*');
    } catch (_) {}
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data) return;
    if (event.data.source !== UI_SOURCE) return;

    if (event.data.type === 'SYNC_REQUEST') {
      postToController('SYNC_RESPONSE', {
        apiBase: buffer.apiBase,
        token: buffer.token,
        quizSessionId: buffer.quizSessionId
      });
    }
  });

  // 3. Lightweight auth & apiBase capture
  const extractAuthHeader = (headers) => {
    if (!headers) return '';
    try {
      if (headers instanceof Headers) {
        return headers.get('Authorization') || headers.get('authorization') || '';
      }
      if (Array.isArray(headers)) {
        for (const pair of headers) {
          if (Array.isArray(pair) && String(pair[0]).toLowerCase() === 'authorization') {
            return String(pair[1] || '');
          }
        }
        return '';
      }
      if (typeof headers === 'object') {
        for (const key of Object.keys(headers)) {
          if (key.toLowerCase() === 'authorization') {
            return String(headers[key] || '');
          }
        }
      }
    } catch (_) {}
    return '';
  };

  const captureMeta = (rawUrl, authHeader) => {
    let metaChanged = false;
    try {
      const u = new URL(rawUrl, location.origin);
      if (u.pathname.includes('/v1/student/') && buffer.apiBase !== u.origin) {
        buffer.apiBase = u.origin;
        metaChanged = true;
      }
      if (u.pathname.includes('/v1/student/class-quiz-sessions')) {
        const qsid = u.searchParams.get('quizSessionId') || '';
        if (qsid && buffer.quizSessionId !== qsid) {
          buffer.quizSessionId = qsid;
          metaChanged = true;
        }
      }
    } catch (_) {}

    if (authHeader && authHeader.toLowerCase().startsWith('bearer ') && buffer.token !== authHeader) {
      buffer.token = authHeader;
      metaChanged = true;
    }

    if (metaChanged) {
      postToController('META_UPDATE', {
        apiBase: buffer.apiBase,
        token: buffer.token,
        quizSessionId: buffer.quizSessionId
      });
    }
  };

  // 4. Hook window.fetch (không clone hay đọc response body)
  const origFetch = window.fetch;
  window.fetch = function (...args) {
    const [resource, config = {}] = args;
    const isRequestObj = typeof Request !== 'undefined' && resource instanceof Request;
    const url = typeof resource === 'string' ? resource : resource?.url || '';
    const auth =
      extractAuthHeader(config.headers) ||
      (isRequestObj ? extractAuthHeader(resource.headers) : '');

    captureMeta(url, auth);
    return origFetch.apply(this, args);
  };

  // 5. Hook XMLHttpRequest (chỉ đọc header Authorization & URL)
  const origOpen = XMLHttpRequest.prototype.open;
  const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (_method, url) {
    this.__rkUrl = typeof url === 'string' ? url : String(url || '');
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (key, value) {
    if (typeof key === 'string' && key.toLowerCase() === 'authorization') {
      captureMeta(this.__rkUrl || '', String(value || ''));
    }
    return origSetHeader.apply(this, arguments);
  };
})();
