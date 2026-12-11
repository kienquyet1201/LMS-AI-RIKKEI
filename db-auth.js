/**
 * Rikkei LMS AI Desktop (by 27NETTEAMxBI) — Local MySQL Authentication Module
 * - Lưu tài khoản & lịch sử đăng nhập trên MySQL cục bộ của máy người dùng
 * - Mật khẩu được băm an toàn bằng scrypt + salt ngẫu nhiên (không lưu plaintext)
 * - Tự động tạo database và bảng (users, login_logs) khi kết nối
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const mysql = require('mysql2/promise');

const DEFAULT_DB_CONFIG = {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: '',
  database: 'rikkei_lms_ai'
};

function sanitizeDbName(name) {
  const clean = String(name || 'rikkei_lms_ai').replace(/[^a-zA-Z0-9_]/g, '');
  return clean || 'rikkei_lms_ai';
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = String(storedHash || '').split(':');
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  try {
    const derived = crypto.scryptSync(String(password), salt, 64);
    const storedBuf = Buffer.from(keyHex, 'hex');
    if (derived.length !== storedBuf.length) return false;
    return crypto.timingSafeEqual(derived, storedBuf);
  } catch (_) {
    return false;
  }
}

class LocalMySqlAuth {
  constructor(userDataDir) {
    this.userDataDir = userDataDir;
    this.configPath = path.join(userDataDir, 'mysql-config.json');
    this.sessionPath = path.join(userDataDir, 'auth-session.json');
    this.pool = null;
    this.initializedDbKey = '';
    this.currentUser = null;
  }

  getConfig() {
    try {
      if (fs.existsSync(this.configPath)) {
        const saved = JSON.parse(fs.readFileSync(this.configPath, 'utf8')) || {};
        return {
          host: String(saved.host || DEFAULT_DB_CONFIG.host).trim(),
          port: Number(saved.port) || DEFAULT_DB_CONFIG.port,
          user: String(saved.user || DEFAULT_DB_CONFIG.user).trim(),
          password: String(saved.password ?? DEFAULT_DB_CONFIG.password),
          database: sanitizeDbName(saved.database || DEFAULT_DB_CONFIG.database)
        };
      }
    } catch (_) {}
    return { ...DEFAULT_DB_CONFIG };
  }

  async saveConfig(patch = {}) {
    const cur = this.getConfig();
    const next = {
      host: String(patch.host ?? cur.host).trim() || '127.0.0.1',
      port: Number(patch.port ?? cur.port) || 3306,
      user: String(patch.user ?? cur.user).trim() || 'root',
      password: String(patch.password ?? cur.password),
      database: sanitizeDbName(patch.database ?? cur.database)
    };
    fs.mkdirSync(path.dirname(this.configPath), { recursive: true });
    fs.writeFileSync(this.configPath, JSON.stringify(next, null, 2), 'utf8');
    await this.closePool();
    return next;
  }

  async closePool() {
    this.initializedDbKey = '';
    if (this.pool) {
      try {
        await this.pool.end();
      } catch (_) {}
      this.pool = null;
    }
  }

  async ensureDatabaseAndTables() {
    const cfg = this.getConfig();
    const dbKey = `${cfg.host}:${cfg.port}/${cfg.database}@${cfg.user}`;
    if (this.pool && this.initializedDbKey === dbKey) {
      return this.pool;
    }

    await this.closePool();

    // 1. Kết nối tới MySQL server và tạo database nếu chưa có
    let bootConn;
    try {
      bootConn = await mysql.createConnection({
        host: cfg.host,
        port: cfg.port,
        user: cfg.user,
        password: cfg.password,
        connectTimeout: 5000
      });
      await bootConn.query(
        `CREATE DATABASE IF NOT EXISTS \`${cfg.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
      );
    } catch (err) {
      throw new Error(
        `Không kết nối được MySQL (${cfg.host}:${cfg.port}): ${err.message}. Hãy đảm bảo MySQL / XAMPP / Laragon đã được bật.`
      );
    } finally {
      if (bootConn) await bootConn.end().catch(() => {});
    }

    // 2. Tạo connection pool tới database đã chọn & tạo bảng
    const pool = mysql.createPool({
      host: cfg.host,
      port: cfg.port,
      user: cfg.user,
      password: cfg.password,
      database: cfg.database,
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: 5000
    });

    await pool.query(`
      CREATE TABLE IF NOT EXISTS \`users\` (
        \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        \`username\` VARCHAR(64) NOT NULL,
        \`full_name\` VARCHAR(120) NOT NULL DEFAULT '',
        \`email\` VARCHAR(160) NOT NULL DEFAULT '',
        \`password_hash\` VARCHAR(255) NOT NULL,
        \`role\` ENUM('user', 'admin') NOT NULL DEFAULT 'user',
        \`is_active\` TINYINT(1) NOT NULL DEFAULT 1,
        \`last_login_at\` DATETIME NULL DEFAULT NULL,
        \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        UNIQUE KEY \`uk_users_username\` (\`username\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS \`login_logs\` (
        \`id\` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        \`user_id\` BIGINT UNSIGNED NULL,
        \`username\` VARCHAR(64) NOT NULL,
        \`action\` ENUM('REGISTER', 'LOGIN', 'LOGOUT') NOT NULL,
        \`machine_name\` VARCHAR(120) NOT NULL DEFAULT '',
        \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (\`id\`),
        KEY \`idx_login_logs_user\` (\`user_id\`),
        CONSTRAINT \`fk_login_logs_user\`
          FOREIGN KEY (\`user_id\`) REFERENCES \`users\` (\`id\`)
          ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);

    this.pool = pool;
    this.initializedDbKey = dbKey;
    return pool;
  }

  async testConnection(overrideConfig = null) {
    if (overrideConfig) {
      await this.saveConfig(overrideConfig);
    }
    const pool = await this.ensureDatabaseAndTables();
    const [rows] = await pool.query('SELECT COUNT(*) AS totalUsers FROM users');
    const cfg = this.getConfig();
    return {
      ok: true,
      database: cfg.database,
      host: `${cfg.host}:${cfg.port}`,
      totalUsers: Number(rows?.[0]?.totalUsers || 0)
    };
  }

  _saveRememberedSession(user) {
    try {
      fs.mkdirSync(path.dirname(this.sessionPath), { recursive: true });
      fs.writeFileSync(
        this.sessionPath,
        JSON.stringify({ userId: user.id, username: user.username, savedAt: Date.now() }, null, 2),
        'utf8'
      );
    } catch (_) {}
  }

  _clearRememberedSession() {
    try {
      if (fs.existsSync(this.sessionPath)) fs.unlinkSync(this.sessionPath);
    } catch (_) {}
  }

  async restoreSession() {
    if (this.currentUser) return { ok: true, user: this.currentUser };
    try {
      if (!fs.existsSync(this.sessionPath)) return { ok: true, user: null };
      const saved = JSON.parse(fs.readFileSync(this.sessionPath, 'utf8'));
      if (!saved?.userId) return { ok: true, user: null };

      const pool = await this.ensureDatabaseAndTables();
      const [rows] = await pool.query(
        'SELECT id, username, full_name, email, role, is_active FROM users WHERE id = ? LIMIT 1',
        [saved.userId]
      );
      const u = rows?.[0];
      if (!u || !u.is_active) {
        this._clearRememberedSession();
        return { ok: true, user: null };
      }
      this.currentUser = {
        id: u.id,
        username: u.username,
        fullName: u.full_name || u.username,
        email: u.email || '',
        role: u.role || 'user'
      };
      return { ok: true, user: this.currentUser };
    } catch (err) {
      return { ok: false, user: null, error: err.message };
    }
  }

  async register({ username, password, fullName = '', email = '' }) {
    const uname = String(username || '').trim();
    const pwd = String(password || '');
    if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(uname)) {
      throw new Error('Tên đăng nhập phải từ 3–32 ký tự (chữ, số, _, ., -).');
    }
    if (pwd.length < 6) {
      throw new Error('Mật khẩu phải có ít nhất 6 ký tự.');
    }

    const pool = await this.ensureDatabaseAndTables();
    const [exists] = await pool.query('SELECT id FROM users WHERE username = ? LIMIT 1', [uname]);
    if (exists.length > 0) {
      throw new Error(`Tài khoản "${uname}" đã tồn tại trên MySQL.`);
    }

    const hash = hashPassword(pwd);
    const [result] = await pool.query(
      'INSERT INTO users (username, full_name, email, password_hash, last_login_at) VALUES (?, ?, ?, ?, NOW())',
      [uname, String(fullName || '').trim() || uname, String(email || '').trim(), hash]
    );

    const userId = result.insertId;
    await pool.query(
      'INSERT INTO login_logs (user_id, username, action, machine_name) VALUES (?, ?, ?, ?)',
      [userId, uname, 'REGISTER', os.hostname()]
    );

    this.currentUser = {
      id: userId,
      username: uname,
      fullName: String(fullName || '').trim() || uname,
      email: String(email || '').trim(),
      role: 'user'
    };
    this._saveRememberedSession(this.currentUser);
    return { ok: true, user: this.currentUser };
  }

  async login({ username, password, remember = true }) {
    const uname = String(username || '').trim();
    const pwd = String(password || '');
    if (!uname || !pwd) {
      throw new Error('Hãy nhập đầy đủ tên đăng nhập và mật khẩu.');
    }

    const pool = await this.ensureDatabaseAndTables();
    const [rows] = await pool.query(
      'SELECT id, username, full_name, email, password_hash, role, is_active FROM users WHERE username = ? LIMIT 1',
      [uname]
    );
    const u = rows?.[0];
    if (!u || !verifyPassword(pwd, u.password_hash)) {
      throw new Error('Sai tên đăng nhập hoặc mật khẩu.');
    }
    if (!u.is_active) {
      throw new Error('Tài khoản này đang bị khóa.');
    }

    await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [u.id]);
    await pool.query(
      'INSERT INTO login_logs (user_id, username, action, machine_name) VALUES (?, ?, ?, ?)',
      [u.id, u.username, 'LOGIN', os.hostname()]
    );

    this.currentUser = {
      id: u.id,
      username: u.username,
      fullName: u.full_name || u.username,
      email: u.email || '',
      role: u.role || 'user'
    };
    if (remember) this._saveRememberedSession(this.currentUser);
    else this._clearRememberedSession();

    return { ok: true, user: this.currentUser };
  }

  async logout() {
    if (this.currentUser) {
      try {
        const pool = await this.ensureDatabaseAndTables();
        await pool.query(
          'INSERT INTO login_logs (user_id, username, action, machine_name) VALUES (?, ?, ?, ?)',
          [this.currentUser.id, this.currentUser.username, 'LOGOUT', os.hostname()]
        );
      } catch (_) {}
    }
    this.currentUser = null;
    this._clearRememberedSession();
    return { ok: true };
  }
}

module.exports = { LocalMySqlAuth };
