/**
 * Rikkei LMS AI Desktop Companion (by 27NETTEAMxBI) — Renderer Controller
 * Tích hợp đầy đủ: Auto Bypass Session + Quiz lớp (DOM Vision & API POST) + Tóm tắt AI + Ghi chú
 * Kết nối trực tiếp tab Google Chrome thật qua CDP (port 9222).
 */
(function () {
  'use strict';

  const LMS_HOME_URL = 'https://lms-student.rikkei.edu.vn';
  const api = window.RikkeiDesktopAPI;

  const state = {
    theme: 'dark',
    pinned: false,
    chromeConnected: false,
    tabs: [],
    selectedWsUrl: '',
    apiBase: LMS_HOME_URL,
    capturedToken: '',
    courseId: '',
    lastAutoCourseId: '',
    lessonId: '',
    quizSessionId: '',
    lastAutoQuizSessionId: '',
    sessions: [],
    runnerStatus: 'idle',
    quizData: null,
    selectedAnswers: {},
    usedModel: '',
    currentSummary: null,
    busy: false,
    mandatoryUpdate: null,
    lastUpdateCheckAt: 0
  };

  const el = {
    btnSystemRefresh: document.getElementById('btn-system-refresh'),
    btnPin: document.getElementById('btn-pin'),
    btnTheme: document.getElementById('btn-theme'),
    chromeStatus: document.getElementById('chrome-status'),
    btnSetupBridge: document.getElementById('btn-setup-bridge'),
    btnLaunchChrome: document.getElementById('btn-launch-chrome'),
    btnRefreshTabs: document.getElementById('btn-refresh-tabs'),
    chromeTabSelect: document.getElementById('chrome-tab-select'),
    configDetails: document.getElementById('config-details'),
    aiStatus: document.getElementById('ai-status'),
    aiKey: document.getElementById('ai-key'),
    aiModel: document.getElementById('ai-model'),
    btnRefreshModels: document.getElementById('btn-refresh-models'),
    manualToken: document.getElementById('manual-token'),
    updateManifestUrl: document.getElementById('update-manifest-url'),
    userStrip: document.getElementById('user-strip'),
    userDisplayName: document.getElementById('user-display-name'),
    btnFeedback: document.getElementById('btn-feedback'),
    btnLogout: document.getElementById('btn-logout'),
    authOverlay: document.getElementById('auth-overlay'),
    authTabLogin: document.getElementById('auth-tab-login'),
    authTabRegister: document.getElementById('auth-tab-register'),
    authForm: document.getElementById('auth-form'),
    authFullname: document.getElementById('auth-fullname'),
    authEmail: document.getElementById('auth-email'),
    authPassword: document.getElementById('auth-password'),
    authRememberRow: document.getElementById('auth-remember-row'),
    authRemember: document.getElementById('auth-remember'),
    authError: document.getElementById('auth-error'),
    btnAuthSubmit: document.getElementById('btn-auth-submit'),
    authDbDetails: document.getElementById('auth-db-details'),
    sbUrl: document.getElementById('sb-url'),
    sbAnonKey: document.getElementById('sb-anon-key'),
    btnDbTest: document.getElementById('btn-db-test'),
    dbTestMsg: document.getElementById('db-test-msg'),
    updateOverlay: document.getElementById('update-overlay'),
    updateBadge: document.getElementById('update-badge'),
    updateDate: document.getElementById('update-date'),
    updateTitle: document.getElementById('update-title'),
    updateVerRow: document.getElementById('update-ver-row'),
    updateChangelog: document.getElementById('update-changelog'),
    updateProgressWrap: document.getElementById('update-progress-wrap'),
    updateProgressText: document.getElementById('update-progress-text'),
    updateProgressPct: document.getElementById('update-progress-pct'),
    updateProgressBar: document.getElementById('update-progress-bar'),
    btnUpdateNow: document.getElementById('btn-update-now'),
    btnUpdateLater: document.getElementById('btn-update-later'),
    tabBtns: document.querySelectorAll('.tab-btn'),
    panes: {
      auto: document.getElementById('pane-auto'),
      quiz: document.getElementById('pane-quiz'),
      summary: document.getElementById('pane-summary'),
      notes: document.getElementById('pane-notes')
    },
    courseId: document.getElementById('course-id'),
    btnLoadSessions: document.getElementById('btn-load-sessions'),
    sessionSelect: document.getElementById('session-select'),
    skipCompleted: document.getElementById('skip-completed'),
    skipLocked: document.getElementById('skip-locked'),
    delayMs: document.getElementById('delay-ms'),
    lessonList: document.getElementById('lesson-list'),
    btnRunStart: document.getElementById('btn-run-start'),
    btnRunPause: document.getElementById('btn-run-pause'),
    btnRunStop: document.getElementById('btn-run-stop'),
    progressLabel: document.getElementById('progress-label'),
    progressPct: document.getElementById('progress-pct'),
    progressBar: document.getElementById('progress-bar'),
    quizStatus: document.getElementById('quiz-status'),
    quizSessionId: document.getElementById('quiz-session-id'),
    btnQuizLoadApi: document.getElementById('btn-quiz-load-api'),
    btnQuizScan: document.getElementById('btn-quiz-scan'),
    btnQuizAuto: document.getElementById('btn-quiz-auto'),
    btnQuizAutoApi: document.getElementById('btn-quiz-auto-api'),
    btnQuizSolve: document.getElementById('btn-quiz-solve'),
    btnQuizApply: document.getElementById('btn-quiz-apply'),
    btnQuizSubmitApi: document.getElementById('btn-quiz-submit-api'),
    quizAutoSubmit: document.getElementById('quiz-autosubmit'),
    quizMeta: document.getElementById('quiz-meta'),
    quizList: document.getElementById('quiz-list'),
    summaryStatus: document.getElementById('summary-status'),
    btnSummarize: document.getElementById('btn-summarize'),
    btnCopySummary: document.getElementById('btn-copy-summary'),
    btnSaveToNotes: document.getElementById('btn-save-to-notes'),
    summaryOutput: document.getElementById('summary-output'),
    notesEditor: document.getElementById('notes-editor'),
    btnExportNotes: document.getElementById('btn-export-notes'),
    consoleBox: document.getElementById('console-box')
  };

  const escapeHtml = (str) =>
    String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const log = (level, msg) => {
    const line = document.createElement('div');
    const time = new Date().toLocaleTimeString('vi-VN', { hour12: false });
    const cls = level === 'OK' ? 'log-ok' : level === 'ERR' ? 'log-err' : 'log-info';
    line.innerHTML = `<span class="${cls}">[${time} ${level}]</span> ${escapeHtml(msg)}`;
    el.consoleBox.appendChild(line);
    el.consoleBox.scrollTop = el.consoleBox.scrollHeight;
  };

  const setPill = (node, type, text) => {
    node.className = `pill pill-${type}`;
    node.textContent = text;
  };

  const parseJsonLoose = (text) => {
    const cleaned = String(text || '')
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    try {
      return JSON.parse(cleaned);
    } catch (_) {
      const s = cleaned.indexOf('{');
      const e = cleaned.lastIndexOf('}');
      if (s !== -1 && e > s) return JSON.parse(cleaned.slice(s, e + 1));
      throw new Error('Không thể đọc dữ liệu trả về từ Trợ lý AI.');
    }
  };

  const hashCacheKey = async (prefix, raw) => {
    const input = String(raw || '');
    try {
      if (window.crypto?.subtle) {
        const buf = new TextEncoder().encode(input);
        const digest = await window.crypto.subtle.digest('SHA-256', buf);
        const hex = Array.from(new Uint8Array(digest))
          .map((b) => b.toString(16).padStart(2, '0'))
          .join('');
        return `${prefix}:${hex.slice(0, 40)}`;
      }
    } catch (_) {}
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `${prefix}:${(h >>> 0).toString(16)}`;
  };

  const getActiveWsUrl = () => el.chromeTabSelect.value || state.selectedWsUrl || '';
  const getBridgeTabId = (wsUrl = getActiveWsUrl()) => {
    const m = String(wsUrl || '').match(/^bridge:\/\/tab\/(\d+)$/);
    return m ? Number(m[1]) : null;
  };
  const getAuthToken = () => el.manualToken.value.trim() || state.capturedToken || '';

  const runner = new window.DesktopLmsRunner({
    getAuth: getAuthToken,
    getApiBase: () => state.apiBase || LMS_HOME_URL,
    getAiConfig: () => ({
      apiKey: el.aiKey.value.trim(),
      model: el.aiModel.value || 'auto'
    }),
    onLog: log,
    onProgress: (cur, tot, label) => {
      const pct = tot > 0 ? Math.min(100, Math.round((cur / tot) * 100)) : 0;
      el.progressLabel.textContent = label || 'Sẵn sàng';
      el.progressPct.textContent = `${pct}%`;
      el.progressBar.style.width = `${pct}%`;
    },
    onStateChange: (status) => {
      state.runnerStatus = status;
      syncButtons();
    },
    onModelUsed: (m) => {
      state.usedModel = m;
      updateAiPill();
    },
    onSessionsUpdated: (freshSessions) => {
      if (Array.isArray(freshSessions) && freshSessions.length) {
        state.sessions = freshSessions;
        renderSessions({ preserveChecks: true });
      }
    }
  });

  const setBusy = (busy) => {
    state.busy = Boolean(busy);
    syncButtons();
  };

  const syncButtons = () => {
    const hasTab = Boolean(getActiveWsUrl());
    const hasToken = Boolean(getAuthToken());
    const running = runner.isRunning();
    const hasQuiz = Boolean(state.quizData?.questions?.length);
    const isDomQuiz = state.quizData?.source === 'DOM';
    const answered = Object.values(state.selectedAnswers || {}).filter((a) => a?.length > 0).length;

    el.btnLoadSessions.disabled = running || (!hasToken && !hasTab);
    el.btnRunStart.disabled = running || state.sessions.length === 0;
    el.btnRunPause.disabled = !running;
    el.btnRunPause.textContent = state.runnerStatus === 'paused' ? 'Tiếp tục' : 'Tạm dừng';
    el.btnRunStop.disabled = !running;

    el.btnQuizLoadApi.disabled = state.busy || (!hasToken && !hasTab);
    el.btnQuizAutoApi.disabled = state.busy || (!hasToken && !hasTab);
    el.btnQuizScan.disabled = state.busy || !hasTab;
    el.btnQuizAuto.disabled = state.busy || !hasTab;
    el.btnQuizSolve.disabled = state.busy || !hasQuiz;
    el.btnQuizApply.disabled = state.busy || !hasTab || !hasQuiz || !isDomQuiz || answered === 0;
    el.btnQuizSubmitApi.disabled = state.busy || !hasQuiz || isDomQuiz || answered === 0;
    el.btnSummarize.disabled = state.busy || !hasTab;
  };

  const updateAiPill = () => {
    setPill(el.aiStatus, 'ok', 'Sẵn sàng');
  };

  // =========================================================================
  // CHROME CDP CONTEXT & TOKEN CAPTURE
  // =========================================================================
  const CHROME_SYNC_META_SCRIPT = `(() => {
    if (!window.__RK_DESKTOP_HOOKED__) {
      window.__RK_DESKTOP_HOOKED__ = true;
      window.__RK_DESKTOP_META__ = { apiBase: location.origin, token: '', quizSessionId: '' };
      const capture = (rawUrl, auth) => {
        try {
          const u = new URL(rawUrl, location.origin);
          if (u.pathname.includes('/v1/student/')) window.__RK_DESKTOP_META__.apiBase = u.origin;
          if (u.pathname.includes('/v1/student/class-quiz-sessions')) {
            const qs = u.searchParams.get('quizSessionId');
            if (qs) window.__RK_DESKTOP_META__.quizSessionId = qs;
          }
        } catch (_) {}
        if (auth && String(auth).toLowerCase().startsWith('bearer ')) {
          window.__RK_DESKTOP_META__.token = String(auth);
        }
      };
      const origFetch = window.fetch;
      window.fetch = function (...args) {
        const [res, cfg = {}] = args;
        const url = typeof res === 'string' ? res : res?.url || '';
        let auth = '';
        try {
          const h = cfg.headers || (res instanceof Request ? res.headers : null);
          if (h instanceof Headers) auth = h.get('Authorization') || '';
          else if (h && typeof h === 'object') auth = h.Authorization || h.authorization || '';
        } catch (_) {}
        capture(url, auth);
        return origFetch.apply(this, args);
      };
      const origOpen = XMLHttpRequest.prototype.open;
      const origSet = XMLHttpRequest.prototype.setRequestHeader;
      XMLHttpRequest.prototype.open = function (_m, u) { this.__rkU = String(u || ''); return origOpen.apply(this, arguments); };
      XMLHttpRequest.prototype.setRequestHeader = function (k, v) {
        if (String(k).toLowerCase() === 'authorization') capture(this.__rkU || '', v);
        return origSet.apply(this, arguments);
      };
    }

    const meta = window.__RK_DESKTOP_META__ || { apiBase: location.origin, token: '', quizSessionId: '' };
    if (!meta.token) {
      const scanStorage = (store) => {
        try {
          for (let i = 0; i < store.length; i++) {
            const k = store.key(i);
            const v = String(store.getItem(k) || '');
            const m = v.match(/eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}/);
            if (m) return 'Bearer ' + m[0];
          }
        } catch (_) {}
        return '';
      };
      meta.token = scanStorage(localStorage) || scanStorage(sessionStorage) || '';
    }

    const p = location.pathname || '';
    const full = p.match(/courses\\/([a-zA-Z0-9_-]+)\\/lessons\\/([a-zA-Z0-9_-]+)/i);
    const cm = p.match(/courses\\/([a-zA-Z0-9_-]+)/i);
    const sp = new URLSearchParams(location.search || '');
    const qsid = sp.get('quizSessionId') || meta.quizSessionId || '';

    return {
      apiBase: meta.apiBase || location.origin,
      token: meta.token || '',
      courseId: full ? full[1] : cm ? cm[1] : '',
      lessonId: full ? full[2] : '',
      quizSessionId: qsid
    };
  })()`;

  async function evalInSelectedTab(expression) {
    let wsUrl = getActiveWsUrl();
    if (!wsUrl) {
      const tabs = await refreshChromeTabs(true);
      wsUrl = tabs[0]?.wsUrl || '';
    }
    if (!wsUrl) throw new Error('Chưa kết nối tab Chrome. Hãy bấm "Mở Chrome LMS" trước.');
    const res = await api.evalInChromeTab(wsUrl, expression);
    if (!res.ok) {
      await refreshChromeTabs(true);
      throw new Error(res.error || 'Lỗi chạy script trên tab Chrome.');
    }
    return res.value;
  }

  async function syncMetaFromChrome(silent = true) {
    const wsUrl = getActiveWsUrl();
    if (!wsUrl) return;
    try {
      const bridgeTabId = getBridgeTabId(wsUrl);
      let meta = null;
      if (bridgeTabId !== null) {
        const bRes = await api.sendBridgeTabCmd(bridgeTabId, 'BRIDGE_SYNC_META');
        if (bRes?.ok) meta = bRes.meta;
      } else {
        meta = await evalInSelectedTab(CHROME_SYNC_META_SCRIPT);
      }
      if (!meta) return;

      const prevCourseId = state.courseId;
      const prevLessonId = state.lessonId;

      if (meta.apiBase) state.apiBase = meta.apiBase;
      if (meta.token) state.capturedToken = meta.token;

      const nextCourseId = String(meta.courseId || '');
      const nextLessonId = String(meta.lessonId || '');
      const nextQuizSessionId = String(meta.quizSessionId || '');

      const courseChanged = Boolean(nextCourseId && prevCourseId && nextCourseId !== prevCourseId);
      const lessonChanged = nextLessonId !== prevLessonId;

      if (nextCourseId) {
        state.courseId = nextCourseId;
        const curInput = el.courseId.value.trim();
        if (!curInput || curInput === state.lastAutoCourseId) {
          el.courseId.value = nextCourseId;
        }
        state.lastAutoCourseId = nextCourseId;
      }

      state.lessonId = nextLessonId;

      if (nextQuizSessionId) {
        state.quizSessionId = nextQuizSessionId;
        const curQInput = el.quizSessionId.value.trim();
        if (!curQInput || curQInput === state.lastAutoQuizSessionId) {
          el.quizSessionId.value = nextQuizSessionId;
        }
        state.lastAutoQuizSessionId = nextQuizSessionId;
      }

      if (courseChanged) {
        state.sessions = [];
        state.quizData = null;
        state.selectedAnswers = {};
        el.sessionSelect.value = '__current__';
        renderSessions();
        renderQuiz();
        log('INFO', `Phát hiện chuyển khóa học mới (${nextCourseId}) — đang tải lại Session...`);
        if (getAuthToken() && !runner.isRunning()) {
          runner
            .loadSessions(nextCourseId)
            .then((sessions) => {
              state.sessions = sessions;
              renderSessions();
            })
            .catch(() => {});
        }
      } else if (lessonChanged && state.sessions.length > 0) {
        // Nếu chuyển sang bài thuộc Session khác, tự động đồng bộ dropdown sang Session hiện tại
        if (nextLessonId) {
          const matchedSession = state.sessions.find((s) =>
            s.lessons.some((l) => l.id === nextLessonId)
          );
          if (
            matchedSession &&
            el.sessionSelect.value !== '__all__' &&
            el.sessionSelect.value !== '__current__' &&
            el.sessionSelect.value !== matchedSession.id
          ) {
            el.sessionSelect.value = '__current__';
          }
        }
        renderSessions();
      }

      const tokenTag = getAuthToken() ? ' • Đã sẵn sàng' : '';
      const isBridge = getBridgeTabId(wsUrl) !== null;
      const lmsCount = state.tabs.filter((t) => t.isLms).length;
      setPill(
        el.chromeStatus,
        'ok',
        `${isBridge ? 'Chrome chính' : lmsCount ? 'LMS' : 'Chrome'}${tokenTag}`
      );
      syncButtons();
    } catch (err) {
      if (!silent) log('ERR', err.message);
    }
  }

  const renderChromeTabs = (tabs, browserScan = null) => {
    state.tabs = Array.isArray(tabs) ? tabs : [];
    const prev = el.chromeTabSelect.value || state.selectedWsUrl;

    if (!state.tabs.length) {
      state.chromeConnected = false;
      state.selectedWsUrl = '';
      if (browserScan?.totalProcesses > 0) {
        setPill(
          el.chromeStatus,
          'err',
          browserScan.hasLmsWindow
            ? 'Thấy LMS (chưa kết nối)'
            : `Chrome đang mở (${browserScan.totalProcesses}) — chưa kết nối`
        );
        el.chromeTabSelect.innerHTML =
          '<option value="">(Chrome đang chạy thường — bấm "Cài cầu nối Chrome" hoặc "Chrome riêng")</option>';
      } else {
        setPill(el.chromeStatus, 'idle', 'Chưa kết nối');
        el.chromeTabSelect.innerHTML =
          '<option value="">(Chưa thấy tab Chrome — bấm "Cài cầu nối Chrome" hoặc "Chrome riêng")</option>';
      }
      syncButtons();
      return;
    }

    state.chromeConnected = true;
    el.chromeTabSelect.innerHTML = state.tabs
      .map((t) => {
        const prefix = t.isLms ? '[LMS] ' : '';
        return `<option value="${escapeHtml(t.wsUrl)}">${escapeHtml(`${prefix}${t.title}`.slice(0, 68))}</option>`;
      })
      .join('');

    el.chromeTabSelect.value =
      prev && state.tabs.some((t) => t.wsUrl === prev) ? prev : state.tabs[0].wsUrl;
    state.selectedWsUrl = el.chromeTabSelect.value;
    syncMetaFromChrome(true);
    syncButtons();
  };

  async function refreshChromeTabs(silent = false) {
    const res = await api.listChromeTabs({ scanProcesses: !silent });
    if (!res.ok) {
      renderChromeTabs([], res.browserScan || null);
      if (!silent) log('INFO', res.error || 'Chưa kết nối được Chrome.');
      return [];
    }
    renderChromeTabs(res.tabs || [], res.browserScan || null);
    if (!silent) log('OK', `Đã đồng bộ ${(res.tabs || []).length} tab Chrome.`);
    return res.tabs || [];
  }

  // =========================================================================
  // TAB 1: SESSION AUTO-RUNNER UI
  // =========================================================================
  const getSelectedSessionLessons = () => {
    const key = el.sessionSelect.value;
    if (!state.sessions.length) return [];
    if (key === '__all__') return state.sessions.flatMap((s) => s.lessons);
    if (key === '__current__') {
      const byLesson = state.lessonId
        ? state.sessions.find((s) => s.lessons.some((l) => l.id === state.lessonId))
        : null;
      const cur =
        byLesson ||
        state.sessions.find((s) => s.status === 'IN_PROGRESS' && s.lessons.length > 0) ||
        state.sessions.find((s) => s.lessons.length > 0) ||
        state.sessions[0];
      return cur ? cur.lessons : [];
    }
    const found = state.sessions.find((s) => s.id === key);
    return found ? found.lessons : [];
  };

  const renderLessons = (opts = {}) => {
    const preserveChecks = Boolean(opts?.preserveChecks);
    const prevChecks = new Map();
    if (preserveChecks) {
      el.lessonList.querySelectorAll('.lesson-chk').forEach((chk) => {
        if (chk.dataset.id) prevChecks.set(chk.dataset.id, chk.checked);
      });
    }
    const lessons = getSelectedSessionLessons();
    if (!lessons.length) {
      el.lessonList.innerHTML =
        '<div class="empty-state">Không có bài học nào trong lựa chọn này.</div>';
      return;
    }
    el.lessonList.innerHTML = lessons
      .map((l, idx) => {
        const badge = l.isCompleted ? 'Done' : l.isLocked ? 'Locked' : 'Pending';
        const cls = l.isCompleted ? 'pill-ok' : l.isLocked ? 'pill-err' : 'pill-info';
        const isChecked = prevChecks.has(l.id) ? prevChecks.get(l.id) : true;
        return `
        <label class="lesson-row" title="${escapeHtml(l.title)}">
          <input type="checkbox" class="lesson-chk" data-id="${escapeHtml(l.id)}" ${isChecked ? 'checked' : ''} />
          <span class="lesson-row-title">${idx + 1}. ${escapeHtml(l.title)}</span>
          <span class="pill ${cls}">${badge}</span>
        </label>
      `;
      })
      .join('');
  };

  const renderSessions = (opts = {}) => {
    const prevSelected = el.sessionSelect.value || '__current__';
    if (!state.sessions.length) {
      el.sessionSelect.innerHTML = '<option value="__current__">Session hiện tại (chưa tải)</option>';
      renderLessons(opts);
      syncButtons();
      return;
    }
    const curSession = state.lessonId
      ? state.sessions.find((s) => s.lessons.some((l) => l.id === state.lessonId))
      : state.sessions.find((s) => s.status === 'IN_PROGRESS' && s.lessons.length > 0) ||
        state.sessions.find((s) => s.lessons.length > 0);
    const totalAll = state.sessions.reduce((s, x) => s + x.lessons.length, 0);
    el.sessionSelect.innerHTML = [
      `<option value="__current__">[Current] ${curSession ? escapeHtml(curSession.title) : 'Session hiện tại'}</option>`,
      `<option value="__all__">[All] Toàn bộ khóa học (${totalAll} bài)</option>`,
      ...state.sessions.map((s, idx) => {
        const done = s.lessons.filter((l) => l.isCompleted).length;
        return `<option value="${escapeHtml(s.id)}">${idx + 1}. ${escapeHtml(s.title)} (${done}/${s.lessons.length})${s.isLocked ? ' [Locked]' : ''}</option>`;
      })
    ].join('');
    if (
      prevSelected === '__current__' ||
      prevSelected === '__all__' ||
      state.sessions.some((s) => s.id === prevSelected)
    ) {
      el.sessionSelect.value = prevSelected;
    } else {
      el.sessionSelect.value = '__current__';
    }
    renderLessons(opts);
    syncButtons();
  };

  // =========================================================================
  // TAB 2: QUIZ LỚP (DOM VISION + API POST)
  // =========================================================================
  const CHROME_SCAN_QUIZ_SCRIPT = `(() => {
    const QUIZ_PANE = '#lms-content-panel';
    const KEY_RE = /^(?:[A-Z]|[1-9]\\d?)$/u;
    const TIMER_RE = /^(\\d{2,3}):([0-5]\\d)$/u;
    const PROGRESS_RE = /^Đã trả lời (\\d+)\\/(\\d+) câu$/u;
    const VISUAL = 'img,video,canvas,iframe,svg:not(.katex svg)';
    const norm = (v) => String(v ?? '').replace(/\\s+/gu, ' ').trim();
    const txt = (n) => (n?.innerText ?? n?.textContent ?? '').replace(/\\r\\n?/gu, '\\n').trim();
    const lbl = (n) => norm(txt(n));
    const vis = (n) => Boolean(n?.isConnected && n.getClientRects?.().length && !n.closest('[hidden],[inert],[aria-hidden="true"]'));
    const qVis = (root, sel) => Array.from(root?.querySelectorAll(sel) ?? []).filter(vis);
    const uniq = (a) => (a.length === 1 ? a[0] : null);
    const isSel = (btn) => btn.classList.contains('border-brand-500') && btn.classList.contains('bg-brand-50') && btn.classList.contains('text-brand-500');

    const encodeImg = (img) => {
      if (!img.complete || !img.naturalWidth || !img.naturalHeight) return null;
      const c = document.createElement('canvas');
      const ctx = c.getContext('2d', { alpha: false });
      if (!ctx) return null;
      for (const max of [1200, 900, 700]) {
        const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        c.width = Math.max(1, Math.round(img.naturalWidth * s));
        c.height = Math.max(1, Math.round(img.naturalHeight * s));
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        try {
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const url = c.toDataURL('image/jpeg', 0.82);
          if (url.length <= 180 * 1024) return url;
        } catch (_) { return null; }
      }
      return null;
    };

    const readContent = (node) => {
      const text = txt(node);
      const imgs = [...(node.matches?.(VISUAL) ? [node] : []), ...node.querySelectorAll(VISUAL)]
        .filter(vis).filter((el) => el.localName === 'img').slice(0, 4).map(encodeImg).filter(Boolean);
      return { text, images: imgs };
    };

    const pane = uniq(qVis(document, QUIZ_PANE));
    if (!pane) return { ok: false, error: 'Hãy mở mục Quiz trong trang chi tiết môn học trên Chrome.' };
    const header = uniq(qVis(pane, ':scope > div > header'));
    if (!header || lbl(uniq(qVis(header, 'h2'))) !== 'Quiz') {
      return { ok: false, error: 'Chưa mở tab Quiz trong khung nội dung LMS trên Chrome.' };
    }
    const content = header.nextElementSibling;
    const lists = qVis(content, 'div > ol').filter((l) => !l.parentElement?.closest('ol'));
    let board = null;
    for (const list of lists) {
      const scroll = list.parentElement;
      const root = scroll?.parentElement;
      if (!root || root.children.length !== 4 || root.children[2] !== scroll) continue;
      const [h, prog, , submit] = root.children;
      const heading = uniq(qVis(h, ':scope > h2'));
      const cm = PROGRESS_RE.exec(lbl(prog));
      const tm = TIMER_RE.exec(lbl(uniq(qVis(h, ':scope > span'))));
      if (heading && cm && tm && submit?.matches('button[type="button"]')) {
        board = { root, list, submit, title: lbl(heading), remainingSeconds: Number(tm[1]) * 60 + Number(tm[2]) };
        break;
      }
    }
    if (!board) return { ok: false, error: 'Chưa thấy bảng câu hỏi Quiz đang mở. Hãy bấm "Mở đề" trên Chrome trước.' };

    const cards = Array.from(board.list.children).filter((c) => c.matches('li') && vis(c));
    const questions = [];
    const selectedAnswers = {};
    let totalImages = 0;

    cards.forEach((card, qIdx) => {
      const [prompt, row] = card.children;
      if (!prompt || !row) return;
      const pContent = readContent(prompt);
      totalImages += pContent.images.length;
      const buttons = Array.from(row.children).filter((b) => b.matches('button[type="button"]') && vis(b));
      let qType = 'SINGLE_CHOICE';
      const options = [];
      const qid = 'q-' + qIdx;

      buttons.forEach((btn, oIdx) => {
        const [letterEl, bodyEl, checkboxEl] = btn.children;
        const key = lbl(letterEl);
        if (!KEY_RE.test(key) || !bodyEl) return;
        if (checkboxEl) qType = 'MULTIPLE_CHOICE';
        const oContent = readContent(bodyEl);
        totalImages += oContent.images.length;
        const oid = qid + '-opt-' + oIdx;
        const sel = isSel(btn);
        if (sel) {
          selectedAnswers[qid] = selectedAnswers[qid] || [];
          selectedAnswers[qid].push(oid);
        }
        options.push({
          id: oid, optIndex: oIdx, label: key,
          content: oContent.text || '[Ảnh đáp án ' + key + ']',
          images: oContent.images, selected: sel
        });
      });

      if (options.length >= 2) {
        questions.push({
          index: qIdx + 1, qIndex: qIdx, id: qid, type: qType,
          content: pContent.text || '[Câu hỏi hình ảnh #' + (qIdx + 1) + ']',
          images: pContent.images, options
        });
      }
    });

    if (!questions.length) return { ok: false, error: 'Không đọc được câu hỏi nào từ bảng Quiz.' };
    return {
      ok: true,
      data: { source: 'DOM', title: board.title, remainingSeconds: board.remainingSeconds, imageCount: totalImages, questions },
      selectedAnswers
    };
  })()`;

  function buildApplyQuizScript(planPairs, submitOnPage) {
    return `(async () => {
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      const vis = (n) => Boolean(n?.isConnected && n.getClientRects?.().length && !n.closest('[hidden],[inert],[aria-hidden="true"]'));
      const qVis = (root, sel) => Array.from(root?.querySelectorAll(sel) ?? []).filter(vis);
      const isSel = (btn) => btn.classList.contains('border-brand-500') && btn.classList.contains('bg-brand-50') && btn.classList.contains('text-brand-500');
      const pane = document.querySelector('#lms-content-panel');
      if (!pane) return { ok: false, error: 'Không thấy khung Quiz trên trang Chrome.' };
      const lists = qVis(pane, 'div > ol').filter((l) => !l.parentElement?.closest('ol'));
      const list = lists[0];
      if (!list) return { ok: false, error: 'Không tìm thấy danh sách câu hỏi đang mở.' };
      const root = list.parentElement?.parentElement;
      const submitBtn = root?.children?.[3];
      const cards = Array.from(list.children).filter((c) => c.matches('li') && vis(c));
      const plan = ${JSON.stringify(planPairs)};
      let appliedCount = 0;

      for (const item of plan) {
        const card = cards[item.qIndex];
        if (!card) continue;
        const row = card.children[1];
        if (!row) continue;
        const buttons = Array.from(row.children).filter((b) => b.matches('button[type="button"]') && vis(b));
        const wanted = new Set(item.optIndices);
        for (let i = 0; i < buttons.length; i++) {
          const btn = buttons[i];
          const desired = wanted.has(i);
          if (isSel(btn) === desired) continue;
          if (!desired && item.type === 'SINGLE_CHOICE') continue;
          btn.scrollIntoView({ behavior: 'instant', block: 'nearest' });
          btn.click();
          await sleep(90);
        }
        appliedCount++;
      }

      let submitted = false;
      if (${Boolean(submitOnPage)} && submitBtn && submitBtn.matches('button[type="button"]') && !submitBtn.disabled) {
        submitBtn.scrollIntoView({ behavior: 'instant', block: 'nearest' });
        submitBtn.click();
        submitted = true;
      }
      return { ok: true, appliedCount, submitted };
    })()`;
  }

  const CHROME_EXTRACT_PAGE_SCRIPT = `(() => {
    const title = document.title || '';
    const main = document.querySelector('#lms-content-panel') || document.querySelector('main') || document.body;
    const text = (main?.innerText || '').replace(/\\r\\n?/g, '\\n').replace(/[ \\t]+/g, ' ').replace(/\\n{3,}/g, '\\n\\n').trim();
    return { title, url: location.href, text: text.slice(0, 18000) };
  })()`;

  const renderQuiz = () => {
    const data = state.quizData;
    const questions = data?.questions || [];
    if (!questions.length) {
      el.quizMeta.hidden = true;
      el.quizList.innerHTML =
        '<div class="empty-state">Mở bài Quiz trên Chrome: dùng <b>AI quét &amp; Tick Chrome</b> (hỗ trợ câu có hình ảnh) hoặc <b>AI giải &amp; Nộp nhanh</b> để gửi trực tiếp.</div>';
      syncButtons();
      return;
    }

    const answered = questions.filter((q) => (state.selectedAnswers[q.id] || []).length > 0).length;
    el.quizMeta.hidden = false;
    el.quizMeta.textContent = `[${data.source}] ${data.title} • ${questions.length} câu${data.imageCount ? ` • ${data.imageCount} ảnh` : ''} • Đã chọn ${answered}/${questions.length}`;
    setPill(el.quizStatus, answered === questions.length ? 'ok' : 'info', `${answered}/${questions.length} câu`);

    el.quizList.innerHTML = questions
      .map((q) => {
        const picked = new Set(state.selectedAnswers[q.id] || []);
        const inputType = q.type === 'MULTIPLE_CHOICE' ? 'checkbox' : 'radio';
        const qImg = q.images?.length ? `<span class="img-badge">${q.images.length} ảnh</span>` : '';
        const optsHtml = q.options
          .map((o) => {
            const checked = picked.has(o.id);
            const oImg = o.images?.length ? `<span class="img-badge">${o.images.length} ảnh</span>` : '';
            return `
            <label class="q-opt ${checked ? 'is-selected' : ''}" data-qid="${escapeHtml(q.id)}" data-oid="${escapeHtml(o.id)}">
              <input type="${inputType}" name="dq-${escapeHtml(q.id)}" ${checked ? 'checked' : ''} />
              <span><b>${escapeHtml(o.label)}.</b> ${escapeHtml(o.content)}${oImg}</span>
            </label>
          `;
          })
          .join('');
        return `<div class="q-card"><div class="q-text">Câu ${q.index}: ${escapeHtml(q.content)}${qImg}</div>${optsHtml}</div>`;
      })
      .join('');

    el.quizList.querySelectorAll('.q-opt input').forEach((inp) => {
      inp.addEventListener('change', () => {
        const lbl = inp.closest('.q-opt');
        const qid = lbl?.dataset.qid;
        const oid = lbl?.dataset.oid;
        if (!qid || !oid) return;
        if (inp.type === 'radio') state.selectedAnswers[qid] = [oid];
        else {
          const cur = new Set(state.selectedAnswers[qid] || []);
          if (inp.checked) cur.add(oid);
          else cur.delete(oid);
          state.selectedAnswers[qid] = Array.from(cur);
        }
        renderQuiz();
      });
    });
    syncButtons();
  };

  async function scanQuizDom() {
    setPill(el.quizStatus, 'info', 'Đang quét đề...');
    const bridgeTabId = getBridgeTabId();
    let res = null;
    if (bridgeTabId !== null) {
      res = await api.sendBridgeTabCmd(bridgeTabId, 'BRIDGE_SCAN_QUIZ_DOM');
    } else {
      res = await evalInSelectedTab(CHROME_SCAN_QUIZ_SCRIPT);
    }
    if (!res?.ok) {
      setPill(el.quizStatus, 'err', 'Không thấy đề');
      throw new Error(res?.error || 'Không quét được Quiz trên tab Chrome.');
    }
    state.quizData = res.data;
    state.selectedAnswers = res.selectedAnswers || {};
    renderQuiz();
    log('OK', `Đã quét đề: "${res.data.title}" (${res.data.questions.length} câu, ${res.data.imageCount || 0} ảnh).`);
    return res.data;
  }

  async function loadQuizApi() {
    await syncMetaFromChrome(true);
    setPill(el.quizStatus, 'info', 'Đang tải đề...');
    const qsid = el.quizSessionId.value.trim() || state.quizSessionId;
    const data = await runner.fetchClassQuizApi(qsid);
    if (data.quizSessionId) {
      state.quizSessionId = data.quizSessionId;
      el.quizSessionId.value = data.quizSessionId;
    }
    state.quizData = data;
    state.selectedAnswers = data.selectedAnswers || {};
    renderQuiz();
    log('OK', `Đã tải đề: "${data.title}" (${data.questions.length} câu).`);
    return data;
  }

  async function solveCurrentQuizAI() {
    const questions = state.quizData?.questions || [];
    if (!questions.length) throw new Error('Chưa có câu hỏi Quiz. Hãy bấm Quét trang hoặc Tải đề.');

    setPill(el.quizStatus, 'info', 'AI đang giải...');
    log('INFO', `Trợ lý AI đang phân tích ${questions.length} câu hỏi...`);

    const jsonQs = questions.map((q) => ({
      index: q.index, questionId: q.id, type: q.type, question: q.content,
      options: q.options.map((o) => ({ optionId: o.id, label: o.label, content: o.content }))
    }));

    const cacheSig = [
      state.quizData?.title || '',
      ...questions.map((q) => {
        const qImgs = (q.images || []).map((im) => `${im.length}:${im.slice(-24)}`).join(',');
        const opts = q.options
          .map((o) => `${o.content}#${(o.images || []).map((im) => `${im.length}:${im.slice(-24)}`).join(',')}`)
          .join('|');
        return `${q.type}|${q.content}|${qImgs}|${opts}`;
      })
    ].join('\n');
    const cacheKey = await hashCacheKey('class-quiz', cacheSig);

    const prompt = [
      'Bạn là chuyên gia giải trắc nghiệm lập trình & khoa học máy tính trên Rikkei LMS.',
      'Phân tích kỹ từng câu (trace code, con trỏ, độ phức tạp & đọc ảnh đính kèm nếu có) rồi ghi suy luận ngắn vào "reason" TRƯỚC khi chốt "selectedOptionIds" để đạt độ chính xác >= 90-100%.',
      'Giữ đúng nguyên chuỗi "questionId" và "optionId".',
      'Chỉ trả về JSON hợp lệ: {"answers":[{"questionId":"...","reason":"...","selectedOptionIds":["..."]}]}',
      `TIÊU ĐỀ: ${state.quizData.title || ''}`,
      JSON.stringify(jsonQs, null, 2)
    ].join('\n');

    const imageParts = [];
    const pushImg = (labelText, dataUrl) => {
      const m = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
      if (!m) return;
      imageParts.push({ text: labelText }, { inline_data: { mime_type: m[1], data: m[2] } });
    };
    for (const q of questions) {
      (q.images || []).forEach((img, idx) => pushImg(`Ảnh #${idx + 1} của Câu ${q.index} (${q.id}):`, img));
      for (const o of q.options) {
        (o.images || []).forEach((img, idx) => pushImg(`Ảnh #${idx + 1} Đáp án ${o.label} (Câu ${q.index}, ${o.id}):`, img));
      }
    }

    const res = await api.generateGemini({
      model: 'auto',
      prompt,
      parts: imageParts.length ? [{ text: prompt }, ...imageParts] : undefined,
      temperature: 0.0,
      cacheKey,
      kind: 'class-quiz'
    });
    if (!res.ok) throw new Error(res.error || 'Trợ lý AI tạm thời gặp lỗi.');
    if (res.usedModel) { state.usedModel = res.usedModel; updateAiPill(); }

    const mapClassQuizAnswers = (targetQs, rawList) => {
      const list = Array.isArray(rawList) ? rawList : [];
      const outMap = {};
      const usedIdx = new Set();
      for (const q of targetQs) {
        const validIds = new Set(q.options.map((o) => o.id));
        let hitIdx = list.findIndex(
          (a, idx) => !usedIdx.has(idx) && String(a?.questionId || a?.id || '').trim() === q.id
        );
        if (hitIdx < 0) {
          hitIdx = list.findIndex((a, idx) => {
            if (usedIdx.has(idx)) return false;
            const numIdx = Number(a?.index ?? a?.questionIndex);
            return (Number.isFinite(numIdx) && numIdx === q.index) || String(a?.questionId || '').trim() === String(q.index);
          });
        }
        if (hitIdx < 0) continue;
        usedIdx.add(hitIdx);
        const found = list[hitIdx];
        let picked = Array.isArray(found?.selectedOptionIds)
          ? found.selectedOptionIds.map(String).filter((id) => validIds.has(id))
          : [];
        if (q.type === 'SINGLE_CHOICE' && picked.length > 1) picked = [picked[0]];
        if (picked.length) outMap[q.id] = picked;
      }
      return outMap;
    };

    const parsed = parseJsonLoose(res.text);
    const rawAnswers = Array.isArray(parsed) ? parsed : parsed?.answers || [];
    const nextMap = mapClassQuizAnswers(questions, rawAnswers);
    let usedModel = res.usedModel || 'auto';
    let wasCached = Boolean(res.cached);

    // Nếu bị sót câu -> tự động bổ sung các câu thiếu trước khi áp dụng
    const missingQs = questions.filter((q) => !nextMap[q.id]?.length);
    if (missingQs.length > 0 && missingQs.length < questions.length) {
      if (wasCached) {
        api.invalidateAiCache?.(cacheKey).catch?.(() => {});
        wasCached = false;
      }
      log('INFO', `Phát hiện thiếu ${missingQs.length} câu — đang tự động bổ sung...`);
      const missingJsonQs = missingQs.map((q) => ({
        index: q.index, questionId: q.id, type: q.type, question: q.content,
        options: q.options.map((o) => ({ optionId: o.id, label: o.label, content: o.content }))
      }));
      const missingImgs = [];
      for (const q of missingQs) {
        (q.images || []).forEach((img, idx) => {
          const m = String(img || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
          if (m) missingImgs.push({ text: `Ảnh #${idx + 1} của Câu ${q.index} (${q.id}):` }, { inline_data: { mime_type: m[1], data: m[2] } });
        });
        for (const o of q.options) {
          (o.images || []).forEach((img, idx) => {
            const m = String(img || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
            if (m) missingImgs.push({ text: `Ảnh #${idx + 1} Đáp án ${o.label} (Câu ${q.index}, ${o.id}):` }, { inline_data: { mime_type: m[1], data: m[2] } });
          });
        }
      }
      const patchPrompt = [
        'Bạn là chuyên gia giải trắc nghiệm trên Rikkei LMS. Hãy giải CHÍNH XÁC các câu hỏi bị thiếu dưới đây.',
        'Giữ đúng nguyên chuỗi "index", "questionId" và "optionId".',
        'Chỉ trả về JSON hợp lệ: {"answers":[{"index":1,"questionId":"...","reason":"...","selectedOptionIds":["..."]}]}',
        `TIÊU ĐỀ: ${state.quizData.title || ''}`,
        JSON.stringify(missingJsonQs, null, 2)
      ].join('\n');
      const patchRes = await api.generateGemini({
        model: 'auto',
        prompt: patchPrompt,
        parts: missingImgs.length ? [{ text: patchPrompt }, ...missingImgs] : undefined,
        temperature: 0.1,
        cacheKey: '',
        kind: 'class-quiz',
        skipCache: true,
        strongModel: true
      });
      if (patchRes?.ok) {
        if (patchRes.usedModel) {
          usedModel = patchRes.usedModel;
          state.usedModel = usedModel;
          updateAiPill();
        }
        try {
          const pParsed = parseJsonLoose(patchRes.text);
          const pArr = Array.isArray(pParsed) ? pParsed : pParsed?.answers || [];
          Object.assign(nextMap, mapClassQuizAnswers(missingQs, pArr));
        } catch (_) {}
      }
    }

    const canonicalAnswers = questions
      .filter((q) => nextMap[q.id]?.length)
      .map((q) => ({ index: q.index, questionId: q.id, selectedOptionIds: nextMap[q.id] }));

    state.selectedAnswers = nextMap;
    state.lastClassQuizSolve = {
      cacheKey,
      responseText: JSON.stringify({ answers: canonicalAnswers }),
      usedModel,
      cached: wasCached
    };
    renderQuiz();
    log(
      'OK',
      wasCached
        ? `Đã lấy đáp án chuẩn (${Object.keys(nextMap).length}/${questions.length} câu) từ dữ liệu dùng chung.`
        : `Trợ lý AI đã chọn ${Object.keys(nextMap).length}/${questions.length} câu.`
    );
    return nextMap;
  }

  async function applyQuizToChrome() {
    const bridgeTabId = getBridgeTabId();
    const submitOnPage = Boolean(el.quizAutoSubmit.checked);

    if (bridgeTabId !== null) {
      setPill(el.quizStatus, 'info', 'Đang tick Chrome...');
      const res = await api.sendBridgeTabCmd(bridgeTabId, 'BRIDGE_APPLY_QUIZ_DOM', {
        selectedAnswers: state.selectedAnswers || {},
        submitOnPage
      });
      if (!res?.ok) throw new Error(res?.error || 'Không thể tick lên Chrome.');
      setPill(el.quizStatus, 'ok', res.submittedOnPage ? 'Đã nộp' : `Đã tick ${res.appliedCount}`);
      log(
        'OK',
        res.submittedOnPage
          ? `Đã tick ${res.appliedCount} câu & bấm Nộp bài!`
          : `Đã tick ${res.appliedCount} câu lên Chrome chính.`
      );
      return;
    }

    const questions = state.quizData?.questions || [];
    const planPairs = [];
    for (const q of questions) {
      const chosenIds = new Set(state.selectedAnswers[q.id] || []);
      const optIndices = q.options.filter((o) => chosenIds.has(o.id)).map((o) => o.optIndex);
      if (optIndices.length) planPairs.push({ qIndex: q.qIndex, type: q.type, optIndices });
    }
    if (!planPairs.length) throw new Error('Chưa có đáp án nào để tick lên Chrome.');
    setPill(el.quizStatus, 'info', 'Đang tick Chrome...');
    const res = await evalInSelectedTab(buildApplyQuizScript(planPairs, submitOnPage));
    if (!res?.ok) throw new Error(res?.error || 'Không thể tick lên Chrome.');
    setPill(el.quizStatus, 'ok', res.submitted ? 'Đã nộp' : `Đã tick ${res.appliedCount}`);
    log('OK', res.submitted ? `Đã tick ${res.appliedCount} câu & bấm Nộp bài!` : `Đã tick ${res.appliedCount} câu lên Chrome.`);
  }

  async function submitQuizApi() {
    const qsid = el.quizSessionId.value.trim() || state.quizData?.quizSessionId || state.quizSessionId;
    setPill(el.quizStatus, 'info', 'Đang nộp bài...');
    const res = await runner.submitClassQuizApi(qsid, state.selectedAnswers);
    const scoreText = res.score !== null && res.score !== undefined ? `${res.score}%` : '';
    if (res.passed === false) {
      setPill(el.quizStatus, 'err', `Chưa đạt (${scoreText})`);
      log('ERR', `Class Quiz CHƯA ĐẠT (${scoreText} < 90%).`);
      if (state.lastClassQuizSolve?.cached && state.lastClassQuizSolve?.cacheKey) {
        api.invalidateAiCache?.(state.lastClassQuizSolve.cacheKey).catch?.(() => {});
      }
    } else {
      setPill(el.quizStatus, 'ok', scoreText ? `ĐẠT (${scoreText})` : 'Đã nộp bài');
      log('OK', `Class Quiz ĐẠT!${scoreText ? ` Điểm: ${scoreText}` : ''}`);
      const isPerfect = Number.isFinite(Number(res.score)) && Number(res.score) >= 100;
      if (isPerfect && state.lastClassQuizSolve && !state.lastClassQuizSolve.cached && state.lastClassQuizSolve.responseText) {
        api.saveAiCache?.({
          cacheKey: state.lastClassQuizSolve.cacheKey,
          kind: 'class-quiz',
          responseText: state.lastClassQuizSolve.responseText,
          usedModel: state.lastClassQuizSolve.usedModel
        }).catch?.(() => {});
      }
    }
  }

  // =========================================================================
  // TAB 3: TÓM TẮT AI
  // =========================================================================
  function summaryToMarkdown(s) {
    if (!s) return '';
    const lines = [`# ${s.title || 'Tóm tắt bài học'}`, ''];
    if (s.overview) lines.push('## Tổng quan', s.overview, '');
    if (s.keyPoints?.length) { lines.push('## Kiến thức cốt lõi'); s.keyPoints.forEach((p) => lines.push(`- ${p}`)); lines.push(''); }
    if (s.commonMistakes?.length) { lines.push('## Lỗi thường gặp'); s.commonMistakes.forEach((m) => lines.push(`- ${m}`)); lines.push(''); }
    if (s.reviewQuestions?.length) {
      lines.push('## Câu hỏi ôn tập nhanh');
      s.reviewQuestions.forEach((q, idx) => { lines.push(`**${idx + 1}. ${q.question}**`, `> ${q.answer}`, ''); });
    }
    return lines.join('\n').trim() + '\n';
  }

  function renderSummary(s) {
    state.currentSummary = s;
    el.btnCopySummary.disabled = !s;
    el.btnSaveToNotes.disabled = !s;
    if (!s) return;
    const blocks = [];
    if (s.overview) blocks.push(`<div class="summary-block"><h4>Tổng quan</h4><div>${escapeHtml(s.overview)}</div></div>`);
    if (s.keyPoints?.length) blocks.push(`<div class="summary-block"><h4>Kiến thức cốt lõi</h4><ul>${s.keyPoints.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul></div>`);
    if (s.commonMistakes?.length) blocks.push(`<div class="summary-block"><h4>Lỗi hay gặp</h4><ul>${s.commonMistakes.map((m) => `<li>${escapeHtml(m)}</li>`).join('')}</ul></div>`);
    if (s.reviewQuestions?.length) blocks.push(`<div class="summary-block"><h4>Ôn tập nhanh</h4>${s.reviewQuestions.map((q, idx) => `<div style="margin-bottom:6px;"><b>${idx + 1}. ${escapeHtml(q.question)}</b><br/><span style="color:var(--ok);">${escapeHtml(q.answer)}</span></div>`).join('')}</div>`);
    el.summaryOutput.innerHTML = blocks.join('');
  }

  // =========================================================================
  // SUPABASE AUTH GATE
  // =========================================================================
  let authMode = 'login'; // 'login' | 'register'

  const setAuthMode = (mode) => {
    authMode = mode;
    const isReg = mode === 'register';
    el.authTabLogin.classList.toggle('active', !isReg);
    el.authTabRegister.classList.toggle('active', isReg);
    el.authFullname.hidden = !isReg;
    el.authRememberRow.hidden = isReg;
    el.btnAuthSubmit.textContent = isReg ? 'Đăng ký & Đăng nhập' : 'Đăng nhập';
    el.authError.hidden = true;
  };

  const setPinState = async (pinned) => {
    state.pinned = Boolean(pinned);
    document.body.classList.toggle('is-mini-pinned', state.pinned);
    el.btnPin.classList.toggle('is-pinned', state.pinned);
    el.btnPin.textContent = state.pinned ? 'Đã ghim' : 'Ghim';
    el.btnPin.title = state.pinned
      ? 'Bỏ ghim và mở rộng lại cửa sổ'
      : 'Ghim nổi và thu gọn cửa sổ trên Chrome';
    try {
      await api.setAlwaysOnTop(state.pinned);
    } catch (_) {}
  };

  const applyLoggedInUser = (user) => {
    if (user) {
      el.authOverlay.hidden = true;
      currentLoggedInUser = user;
      el.userStrip.hidden = false;
      el.userDisplayName.textContent = user.fullName || user.email || 'User';
      if (typeof user.notes === 'string' && user.notes.trim() && !el.notesEditor.value.trim()) {
        el.notesEditor.value = user.notes;
      }
      log('OK', `Đã đăng nhập ${user.email || user.fullName}.`);
    } else {
      if (state.pinned) setPinState(false);
      el.userStrip.hidden = true;
      el.authOverlay.hidden = false;
    }
  };

  const readSupabaseFormConfig = () => ({
    url: el.sbUrl.value.trim(),
    anonKey: el.sbAnonKey.value.trim()
  });

  el.authTabLogin.addEventListener('click', () => setAuthMode('login'));
  el.authTabRegister.addEventListener('click', () => setAuthMode('register'));

  el.btnDbTest.addEventListener('click', async () => {
    el.btnDbTest.disabled = true;
    el.dbTestMsg.hidden = false;
    el.dbTestMsg.className = 'auth-db-msg';
    el.dbTestMsg.textContent = 'Đang kiểm tra kết nối máy chủ...';
    try {
      const res = await api.authTestDb(readSupabaseFormConfig());
      if (res?.ok) {
        el.dbTestMsg.className = res.hasSchema ? 'auth-db-msg is-ok' : 'auth-db-msg';
        el.dbTestMsg.textContent = res.message || 'Kết nối máy chủ thành công!';
      } else {
        el.dbTestMsg.className = 'auth-db-msg is-err';
        el.dbTestMsg.textContent = res?.error || 'Không kết nối được máy chủ.';
      }
    } finally {
      el.btnDbTest.disabled = false;
    }
  });

  el.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(await ensureUpdateAllowed(false))) return;
    el.authError.hidden = true;
    el.btnAuthSubmit.disabled = true;
    const prevText = el.btnAuthSubmit.textContent;
    el.btnAuthSubmit.textContent = authMode === 'register' ? 'Đang đăng ký...' : 'Đang đăng nhập...';
    try {
      await api.authSaveConfig(readSupabaseFormConfig());
      const res =
        authMode === 'register'
          ? await api.authRegister({
              email: el.authEmail.value.trim(),
              fullName: el.authFullname.value.trim(),
              password: el.authPassword.value
            })
          : await api.authLogin({
              email: el.authEmail.value.trim(),
              password: el.authPassword.value,
              remember: el.authRemember.checked
            });

      if (res?.ok && res.user) {
        el.authPassword.value = '';
        applyLoggedInUser(res.user);
        if (authMode === 'register' && !state.chromeConnected && api.setupBridgeExtension) {
          const setupRes = await api.setupBridgeExtension({ openFolder: true });
          if (setupRes?.ok) {
            log(
              'OK',
              `Đã xuất sẵn cầu nối Chrome tại: ${setupRes.dir} (đã copy đường dẫn). Mở chrome://extensions → bật Developer mode → Load unpacked → chọn thư mục trên!`
            );
          }
        }
      } else {
        el.authError.hidden = false;
        el.authError.textContent = res?.error || 'Xác thực thất bại.';
        if (/supabase|url|key|kết nối/i.test(res?.error || '')) {
          el.authDbDetails.open = true;
        }
      }
    } finally {
      el.btnAuthSubmit.disabled = false;
      el.btnAuthSubmit.textContent = prevText;
    }
  });

  let currentLoggedInUser = null;
  if (el.btnFeedback) {
    el.btnFeedback.addEventListener('click', async () => {
      const params = new URLSearchParams({ feedback: '1' });
      const u = currentLoggedInUser || {};
      if (u.fullName) params.set('name', u.fullName);
      if (u.email) params.set('email', u.email);
      try {
        const ver = await api.getAppVersion?.();
        if (ver) params.set('ver', String(ver));
      } catch (_) {}
      const targetUrl = `https://rikkei-lms-ai-portal.vercel.app/?${params.toString()}#feedback-section`;
      if (typeof api.openExternal === 'function') {
        await api.openExternal(targetUrl);
      } else {
        window.open(targetUrl, '_blank', 'noopener');
      }
      log('INFO', 'Đã mở trang Đóng góp ý kiến trên trình duyệt.');
    });
  }

  el.btnLogout.addEventListener('click', async () => {
    currentLoggedInUser = null;
    await api.authLogout();
    applyLoggedInUser(null);
    log('INFO', 'Đã đăng xuất tài khoản.');
  });

  // =========================================================================
  // MANDATORY UPDATE MODAL
  // =========================================================================
  const showUpdateModal = (info) => {
    if (!info) return;
    if (info.mandatory) {
      state.mandatoryUpdate = info;
      if (runner.isRunning()) {
        runner.stop();
      }
    }
    if (state.pinned) setPinState(false);
    el.updateOverlay.hidden = false;
    el.updateBadge.textContent = info.mandatory ? 'BẮT BUỘC CẬP NHẬT' : 'BẢN CẬP NHẬT MỚI';
    el.updateDate.textContent = info.releaseDate || '';
    el.updateTitle.textContent = `Phiên bản mới v${info.version}`;
    el.updateVerRow.textContent = `v${info.currentVersion} → v${info.version}`;
    const list = Array.isArray(info.changelog) && info.changelog.length
      ? info.changelog
      : ['Cải thiện hiệu năng và sửa lỗi hệ thống.'];
    el.updateChangelog.innerHTML = list.map((item) => `<li>${escapeHtml(item)}</li>`).join('');
    el.btnUpdateLater.hidden = Boolean(info.mandatory);
    el.btnUpdateNow.disabled = false;
    el.btnUpdateNow.textContent = 'Cập nhật ngay';
    el.updateProgressWrap.hidden = true;
  };

  const ensureUpdateAllowed = async (forceCheck = false) => {
    if (state.mandatoryUpdate) {
      showUpdateModal(state.mandatoryUpdate);
      return false;
    }
    if (!forceCheck && Date.now() - state.lastUpdateCheckAt < 45000) {
      return true;
    }
    try {
      const checkRes = await api.checkForUpdate(el.updateManifestUrl.value.trim());
      if (checkRes?.ok) {
        state.lastUpdateCheckAt = Date.now();
      }
      if (checkRes?.hasUpdate && checkRes.update) {
        showUpdateModal(checkRes.update);
        if (checkRes.update.mandatory) return false;
      }
    } catch (_) {}
    return !state.mandatoryUpdate;
  };

  if (api.onUpdateAvailable) {
    api.onUpdateAvailable((info) => {
      if (!info) return;
      state.lastUpdateCheckAt = Date.now();
      log('INFO', `Phát hiện bản cập nhật mới v${info.version}${info.mandatory ? ' (Bắt buộc)' : ''}.`);
      showUpdateModal(info);
    });
  }

  if (api.onUpdateProgress) {
    api.onUpdateProgress((p) => {
      el.updateProgressWrap.hidden = false;
      const pct = Math.max(0, Math.min(100, Number(p?.pct || 0)));
      el.updateProgressText.textContent = p?.text || 'Đang cập nhật...';
      el.updateProgressPct.textContent = `${pct}%`;
      el.updateProgressBar.style.width = `${pct}%`;
      if (p?.stage === 'error') {
        el.btnUpdateNow.disabled = false;
        el.btnUpdateNow.textContent = 'Thử cập nhật lại';
      }
    });
  }

  el.btnUpdateNow.addEventListener('click', async () => {
    el.btnUpdateNow.disabled = true;
    el.btnUpdateNow.textContent = 'Đang cập nhật chạy ngầm...';
    el.updateProgressWrap.hidden = false;
    el.updateProgressText.textContent = 'Đang bắt đầu tải bản cập nhật...';
    el.updateProgressPct.textContent = '0%';
    el.updateProgressBar.style.width = '0%';
    const res = await api.installUpdate();
    if (!res?.ok) {
      el.btnUpdateNow.disabled = false;
      el.btnUpdateNow.textContent = 'Thử cập nhật lại';
      el.updateProgressText.textContent = res?.error || 'Cập nhật thất bại.';
    }
  });

  el.btnUpdateLater.addEventListener('click', () => {
    if (state.mandatoryUpdate) return;
    el.updateOverlay.hidden = true;
  });

  document.addEventListener('keydown', (e) => {
    if (state.mandatoryUpdate && e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  // =========================================================================
  // EVENTS
  // =========================================================================
  el.btnSystemRefresh.addEventListener('click', async () => {
    el.btnSystemRefresh.disabled = true;
    el.btnSystemRefresh.textContent = 'Đang kiểm tra...';
    log('INFO', 'Đang kiểm tra bản cập nhật mới & đồng bộ lại hệ thống...');
    try {
      const checkRes = await api.checkForUpdate(el.updateManifestUrl.value.trim());
      if (checkRes?.hasUpdate && checkRes.update) {
        showUpdateModal(checkRes.update);
        el.btnSystemRefresh.disabled = false;
        el.btnSystemRefresh.textContent = '↻ Cập nhật';
        return;
      }
      if (checkRes?.configured && checkRes?.ok) {
        log('OK', `Bạn đang dùng bản mới nhất (v${checkRes.currentVersion}).`);
      } else if (checkRes?.error) {
        log('ERR', checkRes.error);
      }
      await api.refreshSystem({ hardReload: true });
    } catch (err) {
      log('ERR', `Lỗi cập nhật: ${err.message}`);
      el.btnSystemRefresh.disabled = false;
      el.btnSystemRefresh.textContent = '↻ Cập nhật';
    }
  });

  el.btnPin.addEventListener('click', async () => {
    await setPinState(!state.pinned);
  });

  el.btnTheme.addEventListener('click', () => {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', state.theme);
    api.setSettings({ theme: state.theme });
  });

  el.btnSetupBridge.addEventListener('click', async () => {
    const res = await api.setupBridgeExtension({ openFolder: true });
    if (!res?.ok) {
      log('ERR', res?.error || 'Không xuất được gói cầu nối Chrome.');
      return;
    }
    log(
      'OK',
      `Đã xuất cầu nối Chrome (không giao diện) tại: ${res.dir} (đã copy đường dẫn). Vào chrome://extensions → bật Developer mode → Load unpacked → dán đường dẫn này là xong!`
    );
  });

  el.btnLaunchChrome.addEventListener('click', async () => {
    el.btnLaunchChrome.disabled = true;
    log('INFO', 'Đang mở cửa sổ Chrome riêng...');
    try {
      const res = await api.launchChrome(LMS_HOME_URL);
      if (!res.ok) log('ERR', res.error || 'Không mở được Chrome.');
      else {
        renderChromeTabs(res.tabs || []);
        log('OK', res.alreadyRunning ? 'Đã kết nối Chrome đang chạy.' : 'Đã mở Chrome LMS.');
      }
    } finally {
      el.btnLaunchChrome.disabled = false;
    }
  });

  el.btnRefreshTabs.addEventListener('click', async () => {
    await refreshChromeTabs(false);
    await syncMetaFromChrome(false);
  });

  el.chromeTabSelect.addEventListener('change', () => {
    state.selectedWsUrl = el.chromeTabSelect.value;
    syncMetaFromChrome(true);
    syncButtons();
  });

  el.tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      el.tabBtns.forEach((b) => b.classList.toggle('active', b === btn));
      Object.entries(el.panes).forEach(([k, pane]) => pane.classList.toggle('active', k === target));
    });
  });

  el.aiKey.addEventListener('input', () => { api.setSettings({ geminiApiKey: el.aiKey.value.trim() }); updateAiPill(); });
  el.aiModel.addEventListener('change', () => { state.usedModel = ''; api.setSettings({ geminiModel: el.aiModel.value }); updateAiPill(); });
  el.manualToken.addEventListener('input', () => { api.setSettings({ manualToken: el.manualToken.value.trim() }); syncButtons(); });
  el.updateManifestUrl.addEventListener('input', () => { api.setSettings({ updateManifestUrl: el.updateManifestUrl.value.trim() }); });

  el.btnRefreshModels.addEventListener('click', async () => {
    const apiKey = el.aiKey.value.trim();
    if (!apiKey) { log('ERR', 'Hãy dán Gemini API Key trước.'); return; }
    el.btnRefreshModels.disabled = true;
    try {
      const res = await api.listGeminiModels(apiKey, true);
      if (!res.ok) { log('ERR', res.error || 'Không tải được model.'); return; }
      const prev = el.aiModel.value || 'auto';
      el.aiModel.innerHTML = [
        '<option value="auto">Auto (Tự chọn)</option>',
        ...(res.models || []).map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.id)}</option>`)
      ].join('');
      if (prev === 'auto' || (res.models || []).some((m) => m.id === prev)) el.aiModel.value = prev;
      log('OK', `Đã tải ${res.models.length} model Gemini (khuyên dùng: ${res.recommended}).`);
    } finally {
      el.btnRefreshModels.disabled = false;
    }
  });

  // Tab 1: Session Auto-Runner events
  el.btnLoadSessions.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    await syncMetaFromChrome(true);
    const cid = el.courseId.value.trim() || state.courseId;
    if (!cid) { log('ERR', 'Chưa có mã khóa học. Hãy mở trang khóa học trên Chrome hoặc nhập thủ công.'); return; }
    el.btnLoadSessions.disabled = true;
    try {
      state.sessions = await runner.loadSessions(cid);
      renderSessions();
    } catch (err) {
      log('ERR', err.message);
    } finally {
      syncButtons();
    }
  });

  el.sessionSelect.addEventListener('change', () => renderLessons());

  el.btnRunStart.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    await syncMetaFromChrome(true);
    const cid = el.courseId.value.trim() || state.courseId;
    const all = getSelectedSessionLessons();
    const checkedIds = new Set(Array.from(el.lessonList.querySelectorAll('.lesson-chk:checked')).map((c) => c.dataset.id));
    const selected = all.filter((l) => checkedIds.has(l.id));
    if (!selected.length) { log('ERR', 'Hãy chọn ít nhất 1 bài học.'); return; }
    await runner.runLessons(selected, {
      courseId: cid,
      delayMs: Math.max(800, Number(el.delayMs.value) || 2500),
      skipCompleted: el.skipCompleted.checked,
      skipLocked: el.skipLocked.checked
    });
    if (cid && getAuthToken()) {
      try {
        state.sessions = await runner.loadSessions(cid, { silent: true });
        renderSessions({ preserveChecks: true });
      } catch (_) {}
    }
  });

  el.btnRunPause.addEventListener('click', () => {
    if (runner.status === 'running') runner.pause();
    else if (runner.status === 'paused') runner.resume();
  });

  el.btnRunStop.addEventListener('click', () => runner.stop());

  // Tab 2: Quiz events
  el.btnQuizLoadApi.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await loadQuizApi(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi tải đề'); log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizScan.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await scanQuizDom(); } catch (err) { log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizSolve.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await solveCurrentQuizAI(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi AI'); log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizApply.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await applyQuizToChrome(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi chọn đáp án'); log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizSubmitApi.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await submitQuizApi(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi nộp bài'); log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizAuto.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await scanQuizDom(); await solveCurrentQuizAI(); await applyQuizToChrome(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi'); log('ERR', err.message); } finally { setBusy(false); }
  });
  el.btnQuizAutoApi.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    try { await loadQuizApi(); await solveCurrentQuizAI(); await submitQuizApi(); } catch (err) { setPill(el.quizStatus, 'err', 'Lỗi'); log('ERR', err.message); } finally { setBusy(false); }
  });

  // Tab 3 & 4: Summary & Notes
  el.btnSummarize.addEventListener('click', async () => {
    if (!(await ensureUpdateAllowed(false))) return;
    setBusy(true);
    setPill(el.summaryStatus, 'info', 'Đang đọc Chrome...');
    try {
      const bridgeTabId = getBridgeTabId();
      let page = null;
      if (bridgeTabId !== null) {
        const bRes = await api.sendBridgeTabCmd(bridgeTabId, 'BRIDGE_EXTRACT_PAGE');
        if (bRes?.ok) page = bRes.page;
      } else {
        page = await evalInSelectedTab(CHROME_EXTRACT_PAGE_SCRIPT);
      }
      if (!page?.text || page.text.length < 40) throw new Error('Tab Chrome chưa có đủ nội dung bài học.');
      setPill(el.summaryStatus, 'info', 'AI đang tóm tắt...');
      const cacheKey = await hashCacheKey('summary', `${page.url || ''}|${page.text.slice(0, 1200)}`);
      const prompt = [
        'Bạn là trợ giảng Rikkei LMS. Hãy tóm tắt nội dung trang học dưới đây bằng tiếng Việt súc tích, dễ nhớ.',
        'Chỉ trả về JSON hợp lệ: {"title":"...","overview":"...","keyPoints":["..."],"commonMistakes":["..."],"reviewQuestions":[{"question":"...","answer":"..."}]}',
        `TIÊU ĐỀ: ${page.title}`,
        `NỘI DUNG:\n${page.text}`
      ].join('\n');
      const res = await api.generateGemini({
        model: 'auto',
        prompt,
        temperature: 0.25,
        cacheKey,
        kind: 'summary'
      });
      if (!res.ok) throw new Error(res.error || 'Trợ lý AI gặp lỗi khi tóm tắt.');
      if (res.usedModel) { state.usedModel = res.usedModel; updateAiPill(); }
      renderSummary(parseJsonLoose(res.text));
      setPill(el.summaryStatus, 'ok', 'Đã xong');
      log('OK', res.cached ? 'Đã tóm tắt trang hiện tại (từ dữ liệu dùng chung).' : 'Đã tóm tắt trang hiện tại.');
    } catch (err) {
      setPill(el.summaryStatus, 'err', 'Lỗi');
      log('ERR', err.message);
    } finally {
      setBusy(false);
    }
  });

  el.btnCopySummary.addEventListener('click', async () => {
    if (!state.currentSummary) return;
    await navigator.clipboard.writeText(summaryToMarkdown(state.currentSummary));
    log('OK', 'Đã sao chép nội dung tóm tắt.');
  });

  el.btnSaveToNotes.addEventListener('click', () => {
    if (!state.currentSummary) return;
    const md = summaryToMarkdown(state.currentSummary);
    const cur = el.notesEditor.value.trim();
    el.notesEditor.value = cur ? `${cur}\n\n---\n\n${md}` : md;
    api.setSettings({ notes: el.notesEditor.value });
    log('OK', 'Đã lưu tóm tắt vào tab Ghi chú.');
  });

  let notesTimer = null;
  el.notesEditor.addEventListener('input', () => {
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => {
      const txt = el.notesEditor.value;
      api.setSettings({ notes: txt });
      api.authSyncNotes?.(txt);
    }, 600);
  });

  el.btnExportNotes.addEventListener('click', () => {
    const blob = new Blob([el.notesEditor.value || ''], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rikkei-study-notes.md';
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });

  // Init
  (async () => {
    const saved = await api.getSettings();
    if (saved.theme === 'light' || saved.theme === 'dark') {
      state.theme = saved.theme;
      document.documentElement.setAttribute('data-theme', state.theme);
    }
    if (saved.geminiApiKey) el.aiKey.value = saved.geminiApiKey;
    if (saved.manualToken) el.manualToken.value = saved.manualToken;
    if (saved.updateManifestUrl) el.updateManifestUrl.value = saved.updateManifestUrl;
    if (saved.geminiModel) {
      const exists = Array.from(el.aiModel.options).some((o) => o.value === saved.geminiModel);
      if (!exists) {
        const opt = document.createElement('option');
        opt.value = saved.geminiModel;
        opt.textContent = saved.geminiModel;
        el.aiModel.appendChild(opt);
      }
      el.aiModel.value = saved.geminiModel;
    }
    if (typeof saved.notes === 'string') el.notesEditor.value = saved.notes;

    // Kiểm tra bắt buộc cập nhật NGAY khi mở ứng dụng (chặn sử dụng nếu có bản mới)
    const allowedToContinue = await ensureUpdateAllowed(true);

    // Tải cấu hình tài khoản & kiểm tra phiên đăng nhập
    try {
      const sbCfg = await api.authGetConfig();
      if (sbCfg) {
        el.sbUrl.value = sbCfg.url || '';
        el.sbAnonKey.value = sbCfg.anonKey || '';
        if (!sbCfg.url || !sbCfg.anonKey) {
          el.authDbDetails.open = true;
        }
      }
      const sess = await api.authSession();
      if (sess?.ok && sess.user) {
        applyLoggedInUser(sess.user);
      } else {
        applyLoggedInUser(null);
        if (sess?.error) {
          el.authError.hidden = false;
          el.authError.textContent = sess.error;
          el.authDbDetails.open = true;
        }
      }
    } catch (_) {
      applyLoggedInUser(null);
    }

    updateAiPill();
    if (allowedToContinue) {
      await refreshChromeTabs(true);
    }
    setInterval(() => {
      if (!state.mandatoryUpdate && !state.busy && !runner.isRunning()) refreshChromeTabs(true);
    }, 5000);
    log('INFO', 'Rikkei LMS AI (by 27NETTEAMxBI) đã sẵn sàng — đầy đủ Tiến độ + Quiz lớp + Tóm tắt + Ghi chú.');
  })();
})();
