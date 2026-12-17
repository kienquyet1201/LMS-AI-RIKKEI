/**
 * Rikkei LMS AI Bridge (by 27NETTEAMxBI) — Headless Content Bridge (No UI)
 * Nhận lệnh từ Desktop App qua background.js: đồng bộ ngữ cảnh, quét DOM Quiz (kèm ảnh), tick đáp án & trích xuất bài học.
 */
(function () {
  'use strict';

  if (window.__RIKKEI_BRIDGE_CONTENT_LOADED__) return;
  window.__RIKKEI_BRIDGE_CONTENT_LOADED__ = true;

  const MAIN_SOURCE = 'RIKKEI_LMS_EXT_MAIN';
  const UI_SOURCE = 'RIKKEI_LMS_EXT_UI';

  const meta = {
    apiBase: location.origin,
    token: '',
    quizSessionId: ''
  };

  window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.source !== MAIN_SOURCE) return;
    const { type, payload } = event.data;
    if ((type === 'SYNC_RESPONSE' || type === 'META_UPDATE') && payload) {
      if (payload.apiBase) meta.apiBase = payload.apiBase;
      if (payload.token) meta.token = payload.token;
      if (payload.quizSessionId) meta.quizSessionId = payload.quizSessionId;
    }
  });

  window.postMessage({ source: UI_SOURCE, type: 'SYNC_REQUEST' }, '*');

  // Đánh thức background Service Worker định kỳ mỗi 4 giây để tự kết nối lại ngay khi Desktop App bật lại
  const wakeBridge = () => {
    try {
      chrome.runtime.sendMessage({ type: 'WAKE_BRIDGE' }, () => {
        void chrome.runtime.lastError;
      });
    } catch (_) {}
  };
  wakeBridge();
  setInterval(wakeBridge, 4000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) wakeBridge();
  });

  function parseUrl() {
    const p = location.pathname || '';
    const sp = new URLSearchParams(location.search || '');
    const full = p.match(/courses\/([a-zA-Z0-9_-]+)\/lessons\/([a-zA-Z0-9_-]+)/i);
    const cm = p.match(/courses\/([a-zA-Z0-9_-]+)/i);
    const qm = p.match(/(?:class-)?quiz-sessions?\/([a-zA-Z0-9_-]+)/i);
    return {
      courseId: full ? full[1] : cm ? cm[1] : '',
      lessonId: full ? full[2] : '',
      quizSessionId: sp.get('quizSessionId') || (qm ? qm[1] : '') || meta.quizSessionId || ''
    };
  }

  function findTokenFallback() {
    if (meta.token) return meta.token;
    try {
      for (const store of [localStorage, sessionStorage]) {
        for (let i = 0; i < store.length; i++) {
          const v = String(store.getItem(store.key(i)) || '');
          const m = v.match(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/);
          if (m) return `Bearer ${m[0]}`;
        }
      }
    } catch (_) {}
    return '';
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'BRIDGE_SYNC_META') {
      const ctx = parseUrl();
      sendResponse({
        ok: true,
        meta: {
          apiBase: meta.apiBase || location.origin,
          token: findTokenFallback(),
          courseId: ctx.courseId,
          lessonId: ctx.lessonId,
          quizSessionId: ctx.quizSessionId
        }
      });
      return false;
    }

    if (message.type === 'BRIDGE_SCAN_QUIZ_DOM') {
      if (!window.RikkeiQuizDomScanner?.scan) {
        sendResponse({ ok: false, error: 'Bộ quét DOM chưa sẵn sàng. Hãy F5 lại tab LMS.' });
        return false;
      }
      const scanned = window.RikkeiQuizDomScanner.scan();
      if (!scanned.ok) {
        sendResponse({ ok: false, error: scanned.error });
        return false;
      }
      sendResponse({
        ok: true,
        data: {
          source: 'DOM',
          title: scanned.data.quiz.title,
          remainingSeconds: scanned.data.remainingSeconds || 0,
          imageCount: scanned.data.imageCount || 0,
          questions: scanned.data.quiz.questions
        },
        selectedAnswers: scanned.selectedAnswers || {}
      });
      return false;
    }

    if (message.type === 'BRIDGE_APPLY_QUIZ_DOM') {
      if (!window.RikkeiQuizDomScanner?.applyAnswers) {
        sendResponse({ ok: false, error: 'Bộ điền DOM chưa sẵn sàng.' });
        return false;
      }
      const d = message.data || {};
      window.RikkeiQuizDomScanner.applyAnswers(d.selectedAnswers || {}, {
        submitOnPage: Boolean(d.submitOnPage)
      })
        .then((res) => sendResponse(res))
        .catch((err) => sendResponse({ ok: false, error: err.message }));
      return true;
    }

    if (message.type === 'BRIDGE_EXTRACT_PAGE') {
      const main =
        document.querySelector('#lms-content-panel') ||
        document.querySelector('main') ||
        document.body;
      const text = (main?.innerText || '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, 18000);
      sendResponse({
        ok: true,
        page: {
          title: document.title || '',
          url: location.href,
          text
        }
      });
      return false;
    }

    return false;
  });
})();
