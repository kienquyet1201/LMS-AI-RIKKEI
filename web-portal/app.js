/**
 * Rikkei LMS AI Web Portal (by 27NETTEAMxBI)
 * - Đăng ký / Đăng nhập trực tiếp qua Supabase Auth (dùng chung tài khoản với App Desktop)
 * - Đồng bộ ghi chú học tập Cloud (public.profiles)
 * - Tự lấy phiên bản & link tải Rikkei-LMS-AI-Portable.exe mới nhất từ GitHub Releases
 */
(function () {
  'use strict';

  const CFG = window.RIKKEI_PORTAL_CONFIG || {};
  const SESSION_KEY = 'rk_portal_sb_session_v1';
  const OVERRIDE_KEY = 'rk_portal_sb_cfg_v1';
  const THEME_KEY = 'rk_portal_theme';

  let mode = 'register'; // 'register' | 'login'
  let session = null; // { accessToken, refreshToken, user }

  const el = {
    btnTheme: document.getElementById('btn-theme'),
    navVerPill: document.getElementById('nav-version-pill'),
    heroVer: document.getElementById('hero-ver'),
    btnDownloadHero: document.getElementById('btn-download-hero'),
    btnDownloadMember: document.getElementById('btn-download-member'),
    releaseMetaText: document.getElementById('release-meta-text'),
    guestView: document.getElementById('guest-view'),
    memberView: document.getElementById('member-view'),
    tabRegister: document.getElementById('tab-register'),
    tabLogin: document.getElementById('tab-login'),
    authForm: document.getElementById('auth-form'),
    fieldFullname: document.getElementById('field-fullname'),
    fieldConfirm: document.getElementById('field-confirm'),
    inputFullname: document.getElementById('input-fullname'),
    inputEmail: document.getElementById('input-email'),
    inputPassword: document.getElementById('input-password'),
    inputConfirm: document.getElementById('input-confirm'),
    authAlert: document.getElementById('auth-alert'),
    btnSubmitAuth: document.getElementById('btn-submit-auth'),
    sbConfigBox: document.getElementById('sb-config-box'),
    cfgSbUrl: document.getElementById('cfg-sb-url'),
    cfgSbKey: document.getElementById('cfg-sb-key'),
    btnSaveSb: document.getElementById('btn-save-sb'),
    memberAvatar: document.getElementById('member-avatar'),
    memberName: document.getElementById('member-name'),
    memberEmail: document.getElementById('member-email'),
    btnLogout: document.getElementById('btn-logout'),
    memberNotes: document.getElementById('member-notes'),
    notesSaveStatus: document.getElementById('notes-save-status'),
    feedbackCard: document.getElementById('feedback-card'),
    feedbackForm: document.getElementById('feedback-form'),
    fbName: document.getElementById('fb-name'),
    fbEmail: document.getElementById('fb-email'),
    fbCategory: document.getElementById('fb-category'),
    fbMessage: document.getElementById('fb-message'),
    fbWebsite: document.getElementById('fb-website'),
    fbAlert: document.getElementById('fb-alert'),
    btnSubmitFeedback: document.getElementById('btn-submit-feedback')
  };

  function normalizeSupabaseUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
    try {
      const u = new URL(s);
      const dash = u.hostname.includes('supabase.com')
        ? u.pathname.match(/\/project\/([a-z0-9]+)/i)
        : null;
      if (dash) return `https://${dash[1]}.supabase.co`;
      return u.origin.replace(/\/+$/, '');
    } catch (_) {
      return s.replace(/\/+$/, '');
    }
  }

  function getSupabaseConfig() {
    if (CFG.supabaseUrl && CFG.supabasePublishableKey) {
      return {
        url: normalizeSupabaseUrl(CFG.supabaseUrl),
        key: String(CFG.supabasePublishableKey).trim()
      };
    }
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(OVERRIDE_KEY) || '{}') || {};
    } catch (_) {}
    return {
      url: normalizeSupabaseUrl(saved.url || CFG.supabaseUrl || ''),
      key: String(saved.key || CFG.supabasePublishableKey || '').trim()
    };
  }

  function buildHeaders(sbCfg, accessToken = '') {
    const h = {
      apikey: sbCfg.key,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (accessToken) h.Authorization = `Bearer ${accessToken}`;
    else if (/^eyJ/i.test(sbCfg.key || '')) h.Authorization = `Bearer ${sbCfg.key}`;
    return h;
  }

  function showAlert(type, text) {
    if (!text) {
      el.authAlert.hidden = true;
      return;
    }
    el.authAlert.hidden = false;
    el.authAlert.className = `alert ${type === 'ok' ? 'is-ok' : 'is-err'}`;
    el.authAlert.textContent = text;
  }

  function setAuthMode(next) {
    mode = next;
    const isReg = next === 'register';
    el.tabRegister.classList.toggle('active', isReg);
    el.tabLogin.classList.toggle('active', !isReg);
    el.fieldFullname.hidden = !isReg;
    el.fieldConfirm.hidden = !isReg;
    el.inputPassword.autocomplete = isReg ? 'new-password' : 'current-password';
    el.btnSubmitAuth.textContent = isReg ? 'Tạo tài khoản ngay' : 'Đăng nhập';
    showAlert('', '');
  }

  function getInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'SV';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[parts.length - 2][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function renderMember(user) {
    if (user) {
      el.guestView.hidden = true;
      el.memberView.hidden = false;
      el.memberName.textContent = user.fullName || user.email;
      el.memberEmail.textContent = user.email || '';
      el.memberAvatar.textContent = getInitials(user.fullName || user.email);
      el.memberNotes.value = user.notes || '';
      if (el.fbName && !el.fbName.value.trim()) el.fbName.value = user.fullName || '';
      if (el.fbEmail && !el.fbEmail.value.trim()) el.fbEmail.value = user.email || '';
    } else {
      el.memberView.hidden = true;
      el.guestView.hidden = false;
    }
  }

  async function fetchJson(url, opts = {}) {
    const res = await fetch(url, opts);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (_) {
      data = text;
    }
    return { ok: res.ok, status: res.status, data };
  }

  async function upsertProfile(sbCfg, accessToken, user, extra = {}) {
    try {
      await fetchJson(`${sbCfg.url}/rest/v1/profiles`, {
        method: 'POST',
        headers: {
          ...buildHeaders(sbCfg, accessToken),
          Prefer: 'resolution=merge-duplicates,return=minimal'
        },
        body: JSON.stringify({
          id: user.id,
          email: user.email || '',
          full_name: extra.fullName || user.fullName || '',
          last_login_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          ...(extra.notes !== undefined ? { notes: String(extra.notes) } : {})
        })
      });
    } catch (_) {}
  }

  async function logAuthEvent(sbCfg, accessToken, userId, action) {
    try {
      await fetchJson(`${sbCfg.url}/rest/v1/login_logs`, {
        method: 'POST',
        headers: {
          ...buildHeaders(sbCfg, accessToken),
          Prefer: 'return=minimal'
        },
        body: JSON.stringify({
          user_id: userId,
          action,
          machine_name: `web:${(navigator.platform || 'browser').slice(0, 60)}`
        })
      });
    } catch (_) {}
  }

  async function fetchProfile(sbCfg, accessToken, userId) {
    try {
      const res = await fetchJson(
        `${sbCfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=full_name,notes&limit=1`,
        { method: 'GET', headers: buildHeaders(sbCfg, accessToken) }
      );
      if (res.ok && Array.isArray(res.data) && res.data[0]) return res.data[0];
    } catch (_) {}
    return null;
  }

  function saveSession(next) {
    session = next;
    try {
      if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      else localStorage.removeItem(SESSION_KEY);
    } catch (_) {}
  }

  async function restoreSession() {
    const sbCfg = getSupabaseConfig();
    if (!sbCfg.url || !sbCfg.key) {
      el.sbConfigBox.open = true;
      return;
    }
    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch (_) {}
    if (!saved?.accessToken) return;

    const uRes = await fetchJson(`${sbCfg.url}/auth/v1/user`, {
      method: 'GET',
      headers: buildHeaders(sbCfg, saved.accessToken)
    });
    if (!uRes.ok || !uRes.data?.id) {
      saveSession(null);
      return;
    }
    const prof = await fetchProfile(sbCfg, saved.accessToken, uRes.data.id);
    const user = {
      id: uRes.data.id,
      email: uRes.data.email || '',
      fullName: prof?.full_name || uRes.data.user_metadata?.full_name || uRes.data.email,
      notes: prof?.notes || ''
    };
    saveSession({ ...saved, user });
    renderMember(user);
  }

  // Load latest GitHub Release info (ưu tiên .msi -> fallback .exe)
  async function loadLatestRelease() {
    const apiUrl = CFG.githubReleasesApi;
    if (!apiUrl) return;
    try {
      const res = await fetchJson(apiUrl, { headers: { Accept: 'application/json' } });
      if (!res.ok || !res.data?.tag_name) return;
      const tag = res.data.tag_name;
      const assets = res.data.assets || [];
      const installerAsset =
        assets.find((a) => /\.msi$/i.test(a.name || '')) ||
        assets.find((a) => /setup.*\.exe$/i.test(a.name || '')) ||
        assets.find((a) => /portable.*\.exe$/i.test(a.name || '')) ||
        assets.find((a) => /\.exe$/i.test(a.name || ''));
      const dlUrl = installerAsset?.browser_download_url || CFG.directMsiUrl || CFG.fallbackDownloadUrl;
      const assetName = installerAsset?.name || 'Rikkei-LMS-AI-Setup.msi';
      const isMsi = /\.msi$/i.test(assetName);
      const mb = installerAsset?.size ? `${(installerAsset.size / (1024 * 1024)).toFixed(1)} MB` : '';
      const dateStr = String(res.data.published_at || '').slice(0, 10);

      el.navVerPill.textContent = tag;
      el.heroVer.textContent = tag;
      if (dlUrl) {
        el.btnDownloadHero.href = dlUrl;
        el.btnDownloadMember.href = dlUrl;
      }
      el.btnDownloadHero.innerHTML = isMsi
        ? `⬇ Tải bộ cài Windows (.msi) — <span id="hero-ver">${tag}</span>`
        : `⬇ Tải bản cài đặt (${tag})`;
      el.btnDownloadMember.textContent = `⬇ Tải ${assetName} (${tag})`;
      el.releaseMetaText.textContent = `Bản mới nhất: ${tag} (${isMsi ? 'Windows Installer .msi' : assetName})${mb ? ` • ${mb}` : ''}${dateStr ? ` • ${dateStr}` : ''}`;
    } catch (_) {
      el.releaseMetaText.textContent = 'Sẵn sàng tải bộ cài Windows (.msi) mới nhất.';
    }
  }

  // Events
  el.tabRegister.addEventListener('click', () => setAuthMode('register'));
  el.tabLogin.addEventListener('click', () => setAuthMode('login'));

  el.btnSaveSb.addEventListener('click', () => {
    const url = normalizeSupabaseUrl(el.cfgSbUrl.value);
    const key = el.cfgSbKey.value.trim();
    if (!url || !key) {
      showAlert('err', 'Hãy nhập đầy đủ địa chỉ máy chủ và khóa kết nối.');
      return;
    }
    localStorage.setItem(OVERRIDE_KEY, JSON.stringify({ url, key }));
    el.cfgSbUrl.value = url;
    showAlert('ok', 'Đã lưu cấu hình máy chủ. Bạn có thể đăng ký/đăng nhập ngay!');
  });

  el.authForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    showAlert('', '');

    const sbCfg = getSupabaseConfig();
    if (!sbCfg.url || !sbCfg.key) {
      el.sbConfigBox.open = true;
      showAlert('err', 'Chưa cấu hình kết nối máy chủ.');
      return;
    }

    const email = el.inputEmail.value.trim().toLowerCase();
    const password = el.inputPassword.value;
    const fullName = el.inputFullname.value.trim();

    if (mode === 'register' && el.inputConfirm.value !== password) {
      showAlert('err', 'Mật khẩu nhập lại không khớp.');
      return;
    }

    el.btnSubmitAuth.disabled = true;
    const oldLabel = el.btnSubmitAuth.textContent;
    el.btnSubmitAuth.textContent = mode === 'register' ? 'Đang tạo tài khoản...' : 'Đang đăng nhập...';

    try {
      if (mode === 'register') {
        const res = await fetchJson(`${sbCfg.url}/auth/v1/signup`, {
          method: 'POST',
          headers: buildHeaders(sbCfg),
          body: JSON.stringify({
            email,
            password,
            data: { full_name: fullName || email.split('@')[0] }
          })
        });
        if (!res.ok) {
          throw new Error(res.data?.msg || res.data?.error_description || res.data?.message || `HTTP ${res.status}`);
        }
        const accessToken = res.data?.access_token || '';
        const refreshToken = res.data?.refresh_token || '';
        const uObj = res.data?.user || res.data;

        if (!accessToken) {
          showAlert('ok', 'Đăng ký thành công! Hãy kiểm tra email xác nhận rồi chuyển sang tab Đăng nhập.');
          return;
        }

        const user = {
          id: uObj.id,
          email: uObj.email || email,
          fullName: fullName || email.split('@')[0],
          notes: ''
        };
        await upsertProfile(sbCfg, accessToken, user, { fullName: user.fullName });
        await logAuthEvent(sbCfg, accessToken, user.id, 'web_register');
        saveSession({ accessToken, refreshToken, user });
        renderMember(user);
      } else {
        const res = await fetchJson(`${sbCfg.url}/auth/v1/token?grant_type=password`, {
          method: 'POST',
          headers: buildHeaders(sbCfg),
          body: JSON.stringify({ email, password })
        });
        if (!res.ok) {
          throw new Error(res.data?.error_description || res.data?.msg || res.data?.message || `HTTP ${res.status}`);
        }
        const accessToken = res.data?.access_token || '';
        const refreshToken = res.data?.refresh_token || '';
        const uObj = res.data?.user || {};
        const prof = await fetchProfile(sbCfg, accessToken, uObj.id);
        const user = {
          id: uObj.id,
          email: uObj.email || email,
          fullName: prof?.full_name || uObj.user_metadata?.full_name || email.split('@')[0],
          notes: prof?.notes || ''
        };
        await upsertProfile(sbCfg, accessToken, user, { fullName: user.fullName });
        await logAuthEvent(sbCfg, accessToken, user.id, 'web_login');
        saveSession({ accessToken, refreshToken, user });
        renderMember(user);
      }
    } catch (err) {
      const msg = err?.message || 'Xác thực thất bại.';
      if (/failed to fetch|networkerror|load failed/i.test(msg)) {
        showAlert('err', 'Không kết nối được tới máy chủ. Vui lòng kiểm tra lại kết nối mạng và thử lại.');
      } else {
        showAlert('err', msg);
      }
    } finally {
      el.btnSubmitAuth.disabled = false;
      el.btnSubmitAuth.textContent = oldLabel;
    }
  });

  el.btnLogout.addEventListener('click', () => {
    saveSession(null);
    renderMember(null);
    setAuthMode('login');
  });

  let notesTimer = null;
  el.memberNotes.addEventListener('input', () => {
    clearTimeout(notesTimer);
    el.notesSaveStatus.textContent = 'Đang lưu...';
    notesTimer = setTimeout(async () => {
      if (!session?.accessToken || !session?.user) return;
      const sbCfg = getSupabaseConfig();
      await upsertProfile(sbCfg, session.accessToken, session.user, { notes: el.memberNotes.value });
      session.user.notes = el.memberNotes.value;
      saveSession(session);
      el.notesSaveStatus.textContent = 'Đã đồng bộ ✓';
    }, 650);
  });

  // Copy buttons
  document.querySelectorAll('.copy-chip').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = btn.dataset.copy || '';
      try {
        await navigator.clipboard.writeText(val);
        const orig = btn.textContent;
        btn.textContent = 'Đã copy ✓';
        setTimeout(() => (btn.textContent = orig), 1400);
      } catch (_) {}
    });
  });

  // Theme toggle
  const savedTheme = localStorage.getItem(THEME_KEY);
  if (savedTheme === 'light' || savedTheme === 'dark') {
    document.documentElement.setAttribute('data-theme', savedTheme);
  }
  el.btnTheme.addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    localStorage.setItem(THEME_KEY, next);
  });

  // Feedback form & deep-link (?feedback=1)
  const showFbAlert = (type, text, mailtoUrl = '') => {
    if (!el.fbAlert) return;
    if (!text) {
      el.fbAlert.hidden = true;
      return;
    }
    el.fbAlert.hidden = false;
    el.fbAlert.className = `alert ${type === 'ok' ? 'is-ok' : 'is-err'}`;
    el.fbAlert.textContent = text;
    if (mailtoUrl) {
      const a = document.createElement('a');
      a.href = mailtoUrl;
      a.textContent = ' Mở Gmail gửi ngay →';
      a.style.fontWeight = '700';
      el.fbAlert.appendChild(a);
    }
  };

  let appVersionFromQuery = '';
  try {
    const qp = new URLSearchParams(window.location.search);
    if (qp.get('name') && el.fbName) el.fbName.value = qp.get('name');
    if (qp.get('email') && el.fbEmail) el.fbEmail.value = qp.get('email');
    if (qp.get('ver')) appVersionFromQuery = qp.get('ver');
    if (qp.get('feedback') === '1' || window.location.hash === '#feedback-section') {
      setTimeout(() => {
        const sec = document.getElementById('feedback-section');
        if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (el.feedbackCard) {
          el.feedbackCard.classList.add('is-highlighted');
          setTimeout(() => el.feedbackCard.classList.remove('is-highlighted'), 2800);
        }
        if (el.fbMessage) el.fbMessage.focus({ preventScroll: true });
      }, 220);
    }
  } catch (_) {}

  if (el.feedbackForm) {
    el.feedbackForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      showFbAlert('', '');
      const message = String(el.fbMessage.value || '').trim();
      if (message.length < 5) {
        showFbAlert('err', 'Vui lòng nhập nội dung góp ý (tối thiểu 5 ký tự).');
        return;
      }

      el.btnSubmitFeedback.disabled = true;
      const oldText = el.btnSubmitFeedback.textContent;
      el.btnSubmitFeedback.textContent = 'Đang gửi đóng góp...';
      try {
        const res = await fetchJson('/api/feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            name: String(el.fbName?.value || '').trim(),
            email: String(el.fbEmail?.value || '').trim(),
            category: String(el.fbCategory?.value || 'Đóng góp chung'),
            message,
            appVersion: appVersionFromQuery || (el.navVerPill?.textContent || '').trim(),
            website: String(el.fbWebsite?.value || '')
          })
        });
        if (!res.ok || !res.data?.ok) {
          showFbAlert(
            'err',
            res.data?.error || 'Không thể gửi đóng góp lúc này. Vui lòng thử lại.',
            res.data?.mailtoUrl || ''
          );
          return;
        }
        showFbAlert('ok', res.data.message || 'Đã gửi đóng góp ý kiến thành công! Cảm ơn bạn.');
        el.fbMessage.value = '';
      } catch (_) {
        showFbAlert('err', 'Mất kết nối mạng khi gửi góp ý. Vui lòng thử lại.');
      } finally {
        el.btnSubmitFeedback.disabled = false;
        el.btnSubmitFeedback.textContent = oldText;
      }
    });
  }

  // Init
  if (CFG.supabaseUrl && CFG.supabasePublishableKey) {
    try { localStorage.removeItem(OVERRIDE_KEY); } catch (_) {}
  }
  const sbCfgInit = getSupabaseConfig();
  if (sbCfgInit.url) el.cfgSbUrl.value = sbCfgInit.url;
  if (sbCfgInit.key) el.cfgSbKey.value = sbCfgInit.key;
  if (CFG.supabaseUrl && CFG.supabasePublishableKey) {
    el.sbConfigBox.hidden = true;
  } else if (!sbCfgInit.url || !sbCfgInit.key) {
    el.sbConfigBox.open = true;
  }

  loadLatestRelease();
  restoreSession();
})();
