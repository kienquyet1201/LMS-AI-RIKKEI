/**
 * Rikkei LMS AI Desktop (by 27NETTEAMxBI) — Supabase Auth & Cloud Data Client
 * - Xác thực tài khoản qua Supabase Auth (Email + Password, JWT + Refresh Token)
 * - Lưu hồ sơ người dùng, ghi chú học tập & lịch sử đăng nhập lên Supabase (profiles, login_logs)
 * - Không cần cài MySQL / XAMPP cục bộ
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_SUPABASE_CONFIG = {
  url: 'https://hslujemclbblxsxlyzyg.supabase.co',
  anonKey: 'sb_publishable_Frn9zy3tIsuuUoFEhuNnQg_YsKRBh4U'
};

function normalizeSupabaseUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    // Nếu người dùng dán link Dashboard: https://supabase.com/dashboard/project/<ref>/...
    const dashMatch = u.hostname.includes('supabase.com')
      ? u.pathname.match(/\/project\/([a-z0-9]+)/i)
      : null;
    if (dashMatch) {
      return `https://${dashMatch[1]}.supabase.co`;
    }
    // Nếu dán link Data API có đuôi /rest/v1 hoặc /auth/v1 -> chỉ lấy origin gốc https://<ref>.supabase.co
    return u.origin.replace(/\/+$/, '');
  } catch (_) {
    return s.replace(/\/+$/, '');
  }
}

class SupabaseAuthClient {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'supabase-config.json');
    this.sessionPath = path.join(userDataDir, 'supabase-session.json');
    this.currentSession = null; // { accessToken, refreshToken, user }
  }

  getConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const saved = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) || {};
        return {
          url: normalizeSupabaseUrl(saved.url || DEFAULT_SUPABASE_CONFIG.url),
          anonKey: String(saved.anonKey || DEFAULT_SUPABASE_CONFIG.anonKey || '').trim()
        };
      }
    } catch (_) {}
    return {
      url: normalizeSupabaseUrl(DEFAULT_SUPABASE_CONFIG.url),
      anonKey: String(DEFAULT_SUPABASE_CONFIG.anonKey || '').trim()
    };
  }

  saveConfig(patch = {}) {
    const cur = this.getConfig();
    const next = {
      url: normalizeSupabaseUrl(patch.url ?? cur.url),
      anonKey: String(patch.anonKey ?? cur.anonKey).trim()
    };
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), 'utf8');
    return next;
  }

  _requireConfig() {
    const cfg = this.getConfig();
    if (!cfg.url || !/^https?:\/\//i.test(cfg.url)) {
      throw new Error('Chưa cấu hình địa chỉ máy chủ đăng nhập.');
    }
    if (!cfg.anonKey) {
      throw new Error('Chưa cấu hình khóa kết nối máy chủ.');
    }
    return cfg;
  }

  async _fetchJson(url, options = {}, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...options, signal: controller.signal });
      const rawText = await res.text();
      let data = null;
      try {
        data = rawText ? JSON.parse(rawText) : null;
      } catch (_) {
        data = rawText;
      }
      return { ok: res.ok, status: res.status, data, rawText };
    } finally {
      clearTimeout(timer);
    }
  }

  _buildHeaders(cfg, accessToken = '') {
    const headers = {
      apikey: cfg.anonKey,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    } else if (/^eyJ/i.test(cfg.anonKey || '')) {
      headers.Authorization = `Bearer ${cfg.anonKey}`;
    }
    return headers;
  }

  _saveSession(session) {
    try {
      fs.mkdirSync(path.dirname(this.sessionPath), { recursive: true });
      fs.writeFileSync(this.sessionPath, JSON.stringify(session, null, 2), 'utf8');
    } catch (_) {}
  }

  _clearSession() {
    try {
      if (fs.existsSync(this.sessionPath)) fs.unlinkSync(this.sessionPath);
    } catch (_) {}
  }

  async testConnection(overrideConfig = null) {
    if (overrideConfig) this.saveConfig(overrideConfig);
    const cfg = this._requireConfig();

    const authRes = await this._fetchJson(`${cfg.url}/auth/v1/settings`, {
      method: 'GET',
      headers: { apikey: cfg.anonKey }
    });
    if (!authRes.ok) {
      throw new Error(`Không kết nối được máy chủ đăng nhập (mã ${authRes.status}).`);
    }

    const restRes = await this._fetchJson(`${cfg.url}/rest/v1/profiles?select=id&limit=1`, {
      method: 'GET',
      headers: this._buildHeaders(cfg)
    });
    const hasSchema = restRes.ok || restRes.status === 401 || restRes.status === 403;

    return {
      ok: true,
      url: cfg.url,
      hasSchema,
      message: hasSchema
        ? 'Kết nối máy chủ thành công! Đã sẵn sàng đăng ký & đăng nhập.'
        : 'Đã kết nối máy chủ nhưng dữ liệu tài khoản chưa sẵn sàng.'
    };
  }

  async _upsertProfile(cfg, accessToken, user, extra = {}) {
    try {
      await this._fetchJson(`${cfg.url}/rest/v1/profiles`, {
        method: 'POST',
        headers: {
          ...this._buildHeaders(cfg, accessToken),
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

  async _writeLoginLog(cfg, accessToken, user, action) {
    try {
      await this._fetchJson(`${cfg.url}/rest/v1/login_logs`, {
        method: 'POST',
        headers: {
          ...this._buildHeaders(cfg, accessToken),
          Prefer: 'return=minimal'
        },
        body: JSON.stringify({
          user_id: user.id,
          email: user.email || '',
          action,
          machine_name: os.hostname()
        })
      });
    } catch (_) {}
  }

  async _fetchProfile(cfg, accessToken, userId) {
    try {
      const res = await this._fetchJson(
        `${cfg.url}/rest/v1/profiles?id=eq.${encodeURIComponent(userId)}&select=full_name,role,notes&limit=1`,
        { method: 'GET', headers: this._buildHeaders(cfg, accessToken) }
      );
      if (res.ok && Array.isArray(res.data) && res.data[0]) return res.data[0];
    } catch (_) {}
    return null;
  }

  async restoreSession() {
    if (this.currentSession?.user) {
      return { ok: true, user: this.currentSession.user };
    }
    try {
      if (!fs.existsSync(this.sessionPath)) return { ok: true, user: null };
      const saved = JSON.parse(fs.readFileSync(this.sessionPath, 'utf8'));
      if (!saved?.accessToken && !saved?.refreshToken) return { ok: true, user: null };

      const cfg = this.getConfig();
      if (!cfg.url || !cfg.anonKey) return { ok: true, user: null };

      // 1. Thử xác thực bằng accessToken hiện tại
      let accessToken = saved.accessToken || '';
      let refreshToken = saved.refreshToken || '';
      let userObj = null;

      if (accessToken) {
        const uRes = await this._fetchJson(`${cfg.url}/auth/v1/user`, {
          method: 'GET',
          headers: this._buildHeaders(cfg, accessToken)
        });
        if (uRes.ok && uRes.data?.id) {
          userObj = uRes.data;
        }
      }

      // 2. Nếu accessToken hết hạn -> dùng refreshToken để cấp lại
      if (!userObj && refreshToken) {
        const refRes = await this._fetchJson(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: this._buildHeaders(cfg),
          body: JSON.stringify({ refresh_token: refreshToken })
        });
        if (refRes.ok && refRes.data?.access_token && refRes.data?.user?.id) {
          accessToken = refRes.data.access_token;
          refreshToken = refRes.data.refresh_token || refreshToken;
          userObj = refRes.data.user;
        }
      }

      if (!userObj) {
        this._clearSession();
        return { ok: true, user: null };
      }

      const prof = await this._fetchProfile(cfg, accessToken, userObj.id);
      const user = {
        id: userObj.id,
        email: userObj.email || '',
        fullName: prof?.full_name || userObj.user_metadata?.full_name || userObj.email || '',
        role: prof?.role || 'user',
        notes: prof?.notes ?? null
      };

      this.currentSession = { accessToken, refreshToken, user };
      this._saveSession({ accessToken, refreshToken, savedAt: Date.now() });
      return { ok: true, user };
    } catch (err) {
      return { ok: false, user: null, error: err.message };
    }
  }

  async register({ email, password, fullName = '' }) {
    const mail = String(email || '').trim().toLowerCase();
    const pwd = String(password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      throw new Error('Hãy nhập địa chỉ Email hợp lệ.');
    }
    if (pwd.length < 6) {
      throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
    }

    const cfg = this._requireConfig();
    const res = await this._fetchJson(`${cfg.url}/auth/v1/signup`, {
      method: 'POST',
      headers: this._buildHeaders(cfg),
      body: JSON.stringify({
        email: mail,
        password: pwd,
        data: { full_name: String(fullName || '').trim() || mail.split('@')[0] }
      })
    });

    if (!res.ok) {
      const msg = res.data?.msg || res.data?.error_description || res.data?.message || `HTTP ${res.status}`;
      throw new Error(`Đăng ký thất bại: ${msg}`);
    }

    const accessToken = res.data?.access_token || '';
    const refreshToken = res.data?.refresh_token || '';
    const userObj = res.data?.user || res.data;

    if (!accessToken) {
      return {
        ok: false,
        needsEmailConfirm: true,
        error: 'Đăng ký thành công! Hãy kiểm tra hộp thư Email để xác nhận tài khoản rồi đăng nhập.'
      };
    }

    const user = {
      id: userObj.id,
      email: userObj.email || mail,
      fullName: String(fullName || '').trim() || mail.split('@')[0],
      role: 'user',
      notes: ''
    };

    await this._upsertProfile(cfg, accessToken, user, { fullName: user.fullName });
    await this._writeLoginLog(cfg, accessToken, user, 'REGISTER');

    this.currentSession = { accessToken, refreshToken, user };
    this._saveSession({ accessToken, refreshToken, savedAt: Date.now() });
    return { ok: true, user };
  }

  async login({ email, password, remember = true }) {
    const mail = String(email || '').trim().toLowerCase();
    const pwd = String(password || '');
    if (!mail || !pwd) {
      throw new Error('Hãy nhập đầy đủ Email và mật khẩu.');
    }

    const cfg = this._requireConfig();
    const res = await this._fetchJson(`${cfg.url}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: this._buildHeaders(cfg),
      body: JSON.stringify({ email: mail, password: pwd })
    });

    if (!res.ok) {
      const msg = res.data?.error_description || res.data?.msg || res.data?.message || `HTTP ${res.status}`;
      throw new Error(`Đăng nhập thất bại: ${msg}`);
    }

    const accessToken = res.data?.access_token || '';
    const refreshToken = res.data?.refresh_token || '';
    const userObj = res.data?.user || {};
    const prof = await this._fetchProfile(cfg, accessToken, userObj.id);

    const user = {
      id: userObj.id,
      email: userObj.email || mail,
      fullName: prof?.full_name || userObj.user_metadata?.full_name || mail.split('@')[0],
      role: prof?.role || 'user',
      notes: prof?.notes ?? null
    };

    await this._upsertProfile(cfg, accessToken, user, { fullName: user.fullName });
    await this._writeLoginLog(cfg, accessToken, user, 'LOGIN');

    this.currentSession = { accessToken, refreshToken, user };
    if (remember) this._saveSession({ accessToken, refreshToken, savedAt: Date.now() });
    else this._clearSession();

    return { ok: true, user };
  }

  _isJwtExpiringSoon(token, bufferSec = 120) {
    try {
      const parts = String(token || '').split('.');
      if (parts.length !== 3) return true;
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
      const exp = Number(payload?.exp || 0);
      if (!exp) return false;
      return Date.now() / 1000 >= exp - bufferSec;
    } catch (_) {
      return false;
    }
  }

  async getAccessToken(forceRefresh = false) {
    if (!this.currentSession?.accessToken) {
      await this.restoreSession();
    }
    if (!this.currentSession?.accessToken) return '';

    const needsRefresh =
      Boolean(forceRefresh) || this._isJwtExpiringSoon(this.currentSession.accessToken, 120);
    if (needsRefresh && this.currentSession.refreshToken) {
      try {
        const cfg = this.getConfig();
        if (cfg.url && cfg.anonKey) {
          const refRes = await this._fetchJson(`${cfg.url}/auth/v1/token?grant_type=refresh_token`, {
            method: 'POST',
            headers: this._buildHeaders(cfg),
            body: JSON.stringify({ refresh_token: this.currentSession.refreshToken })
          });
          if (refRes.ok && refRes.data?.access_token) {
            this.currentSession.accessToken = refRes.data.access_token;
            this.currentSession.refreshToken =
              refRes.data.refresh_token || this.currentSession.refreshToken;
            if (fs.existsSync(this.sessionPath)) {
              this._saveSession({
                accessToken: this.currentSession.accessToken,
                refreshToken: this.currentSession.refreshToken,
                savedAt: Date.now()
              });
            }
          }
        }
      } catch (_) {}
    }

    return this.currentSession?.accessToken || '';
  }

  async syncNotes(notesText) {
    if (!this.currentSession?.accessToken || !this.currentSession?.user?.id) {
      return { ok: false, error: 'Chưa đăng nhập.' };
    }
    const cfg = this.getConfig();
    if (!cfg.url || !cfg.anonKey) return { ok: false };
    await this._upsertProfile(cfg, this.currentSession.accessToken, this.currentSession.user, {
      notes: String(notesText || '')
    });
    this.currentSession.user.notes = String(notesText || '');
    return { ok: true };
  }

  async logout() {
    if (this.currentSession?.accessToken) {
      try {
        const cfg = this.getConfig();
        if (cfg.url && cfg.anonKey) {
          await this._writeLoginLog(cfg, this.currentSession.accessToken, this.currentSession.user, 'LOGOUT');
          await this._fetchJson(`${cfg.url}/auth/v1/logout`, {
            method: 'POST',
            headers: this._buildHeaders(cfg, this.currentSession.accessToken)
          });
        }
      } catch (_) {}
    }
    this.currentSession = null;
    this._clearSession();
    return { ok: true };
  }
}

module.exports = { SupabaseAuthClient };
