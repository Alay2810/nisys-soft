const { getAuthPool } = require("../db/authDb");
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");

async function tableExists(pool, name) {
  const [rows] = await pool.query("SHOW TABLES LIKE ?", [name]);
  return Array.isArray(rows) && rows.length > 0;
}

async function getColumns(pool, table) {
  const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table}\``);
  return new Set(rows.map((r) => r.Field));
}

async function ensureUsersTable(pool) {
  const exists = await tableExists(pool, "users");
  if (!exists) {
    await pool.query(`
      CREATE TABLE users (
        id INT NOT NULL AUTO_INCREMENT,
        full_name VARCHAR(150) NULL,
        email VARCHAR(150) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role ENUM('admin','analyst','viewer') NOT NULL DEFAULT 'viewer',
        is_active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        UNIQUE KEY uq_users_email (email)
      )
    `);
    return;
  }

  const cols = await getColumns(pool, "users");

  if (!cols.has("full_name")) {
    await pool.query("ALTER TABLE users ADD COLUMN full_name VARCHAR(200) NULL");
  }
  if (!cols.has("email")) {
    await pool.query("ALTER TABLE users ADD COLUMN email VARCHAR(200) NULL");
    // Best-effort unique index. If duplicates exist, this may fail and should be fixed manually.
    try {
      await pool.query("ALTER TABLE users ADD UNIQUE KEY uq_users_email (email)");
    } catch {
      // ignore
    }
  }

  if (!cols.has("password_hash")) {
    await pool.query("ALTER TABLE users ADD COLUMN password_hash VARCHAR(255) NULL");
  }
  if (!cols.has("role")) {
    await pool.query("ALTER TABLE users ADD COLUMN role ENUM('admin','analyst','viewer') NOT NULL DEFAULT 'viewer'");
  }
  if (!cols.has("is_active")) {
    await pool.query("ALTER TABLE users ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1");
  }
  if (!cols.has("created_at")) {
    await pool.query("ALTER TABLE users ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP");
  }

  // Note: We intentionally do NOT mass-migrate legacy plaintext passwords on startup.
  // Instead, we upgrade a user to bcrypt hash at first successful login.
}

async function ensureDefaultAdmin(pool) {
  // SECURITY: Default credentials are dangerous if enabled in production.
  // This seed is opt-in only.
  if (String(process.env.SEED_DEFAULT_ADMIN || "").toLowerCase() !== "true") return;

  const identifier = process.env.DEFAULT_ADMIN_USERNAME || "nisys software 12ten";
  const password = process.env.DEFAULT_ADMIN_PASSWORD || "logintodash12ten";
  const fullName = process.env.DEFAULT_ADMIN_FULL_NAME || identifier;

  const cols = await getColumns(pool, "users");
  const hasEmail = cols.has("email");
  const hasUsername = cols.has("username");

  // If an admin already exists, do nothing.
  try {
    const [admins] = await pool.query("SELECT id FROM users WHERE role='admin' LIMIT 1");
    if (admins && admins.length) return;
  } catch {
    // ignore
  }

  // If the identifier already exists, do nothing.
  try {
    if (hasEmail) {
      const [existing] = await pool.query("SELECT id FROM users WHERE email=? LIMIT 1", [identifier]);
      if (existing && existing.length) return;
    } else if (hasUsername) {
      const [existing] = await pool.query("SELECT id FROM users WHERE username=? LIMIT 1", [identifier]);
      if (existing && existing.length) return;
    }
  } catch {
    // ignore
  }

  const hash = await bcrypt.hash(String(password), 12);

  if (cols.has("full_name") && cols.has("email")) {
    await pool.query(
      "INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, 'admin', 1)",
      [String(fullName), String(identifier), hash]
    );
  } else if (cols.has("username")) {
    await pool.query(
      "INSERT INTO users (username, password_hash, role, is_active) VALUES (?, ?, 'admin', 1)",
      [String(identifier), hash]
    );
  }
}

async function ensureAccessRequestsTable(pool) {
  const exists = await tableExists(pool, "access_requests");
  if (!exists) {
    await pool.query(`
      CREATE TABLE access_requests (
        id INT NOT NULL AUTO_INCREMENT,
        full_name VARCHAR(150) NOT NULL,
        email VARCHAR(150) NOT NULL,
        phone VARCHAR(20) NULL,
        company VARCHAR(150) NULL,
        department VARCHAR(150) NULL,
        job_title VARCHAR(150) NULL,
        requested_role ENUM('admin','analyst','viewer') NOT NULL DEFAULT 'viewer',
        reason TEXT NOT NULL,
        status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
        reviewed_by INT NULL,
        reviewed_at TIMESTAMP NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_access_requests_email (email),
        KEY idx_access_requests_status (status)
      )
    `);
    return;
  }

  const cols = await getColumns(pool, "access_requests");
  if (!cols.has("requested_role")) {
    // Legacy installs might have access_type instead.
    await pool.query("ALTER TABLE access_requests ADD COLUMN requested_role VARCHAR(20) NULL");
  }
  if (!cols.has("reviewed_by")) {
    await pool.query("ALTER TABLE access_requests ADD COLUMN reviewed_by BIGINT UNSIGNED NULL");
  }
  if (!cols.has("reviewed_at")) {
    await pool.query("ALTER TABLE access_requests ADD COLUMN reviewed_at TIMESTAMP NULL");
  }
  if (!cols.has("created_at")) {
    await pool.query("ALTER TABLE access_requests ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP");
  }
}

async function ensureQueryLogsTable(pool) {
  const exists = await tableExists(pool, "query_logs");
  if (!exists) {
    await pool.query(`
      CREATE TABLE query_logs (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NULL,
        username VARCHAR(200) NULL,
        event_type VARCHAR(50) NOT NULL,
        database_name VARCHAR(200) NULL,
        question_text TEXT NULL,
        sql_text MEDIUMTEXT NULL,
        row_count INT NULL,
        execution_time_ms DOUBLE NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (id),
        KEY idx_query_logs_created_at (created_at),
        KEY idx_query_logs_user_id (user_id),
        KEY idx_query_logs_db (database_name)
      )
    `);
    return;
  }

  // Backward-compatible migrations for existing installs.
  const cols = await getColumns(pool, "query_logs");
  // Support both legacy "action" and new "event_type".
  if (!cols.has("action") && !cols.has("event_type")) {
    await pool.query("ALTER TABLE query_logs ADD COLUMN event_type VARCHAR(50) NULL");
  }
  if (!cols.has("question_text")) {
    await pool.query("ALTER TABLE query_logs ADD COLUMN question_text TEXT NULL");
  }
  if (!cols.has("sql_text")) {
    await pool.query("ALTER TABLE query_logs ADD COLUMN sql_text MEDIUMTEXT NULL");
  }
  if (!cols.has("row_count")) {
    await pool.query("ALTER TABLE query_logs ADD COLUMN row_count INT NULL");
  }
}

async function ensureSecurityEventsTable(pool) {
  const exists = await tableExists(pool, "security_events");
  if (exists) return;

  await pool.query(`
    CREATE TABLE security_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      event_type VARCHAR(50) NOT NULL,
      user_id BIGINT UNSIGNED NULL,
      username VARCHAR(200) NULL,
      ip VARCHAR(100) NULL,
      details JSON NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_security_events_created_at (created_at),
      KEY idx_security_events_type (event_type)
    )
  `);
}

async function ensureApiKeysTable(pool) {
  const exists = await tableExists(pool, "api_keys");
  if (!exists) {
    await pool.query(`
      CREATE TABLE api_keys (
        id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
        user_id BIGINT UNSIGNED NOT NULL,
        name VARCHAR(100) NULL,
        prefix VARCHAR(24) NOT NULL,
        key_hash VARCHAR(255) NOT NULL,
        scopes TEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        last_used_at TIMESTAMP NULL,
        expires_at TIMESTAMP NULL,
        revoked_at TIMESTAMP NULL,
        is_active TINYINT(1) NOT NULL DEFAULT 1,
        PRIMARY KEY (id),
        UNIQUE KEY uq_api_keys_prefix (prefix),
        KEY idx_api_keys_user_id (user_id),
        KEY idx_api_keys_active (is_active)
      )
    `);
    return;
  }

  const cols = await getColumns(pool, "api_keys");
  if (!cols.has("user_id")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN user_id BIGINT UNSIGNED NULL");
  }
  if (!cols.has("name")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN name VARCHAR(100) NULL");
  }
  if (!cols.has("prefix")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN prefix VARCHAR(24) NULL");
    try {
      await pool.query("ALTER TABLE api_keys ADD UNIQUE KEY uq_api_keys_prefix (prefix)");
    } catch {
      // ignore
    }
  }
  if (!cols.has("key_hash")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN key_hash VARCHAR(255) NULL");
  }
  if (!cols.has("scopes")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN scopes TEXT NULL");
  }
  if (!cols.has("created_at")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP");
  }
  if (!cols.has("last_used_at")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN last_used_at TIMESTAMP NULL");
  }
  if (!cols.has("expires_at")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN expires_at TIMESTAMP NULL");
  }
  if (!cols.has("revoked_at")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN revoked_at TIMESTAMP NULL");
  }
  if (!cols.has("is_active")) {
    await pool.query("ALTER TABLE api_keys ADD COLUMN is_active TINYINT(1) NOT NULL DEFAULT 1");
  }
}

async function ensureAuthSchema() {
  const pool = getAuthPool();
  try {
    await ensureUsersTable(pool);
    await ensureAccessRequestsTable(pool);
    await ensureQueryLogsTable(pool);
    await ensureSecurityEventsTable(pool);
    await ensureApiKeysTable(pool);
    await ensureDefaultAdmin(pool);
  } catch (err) {
    // If the configured database doesn't exist yet, create it and retry.
    if (err && (err.code === "ER_BAD_DB_ERROR" || /Unknown database/i.test(String(err.message || "")))) {
      const host = process.env.AUTH_DB_HOST || "localhost";
      const port = Number(process.env.AUTH_DB_PORT || 3306);
      const database = process.env.AUTH_DB_NAME || "loan_platform";
      const user = process.env.AUTH_DB_USER || "root";
      const password = process.env.AUTH_DB_PASSWORD || "";

      const adminPool = mysql.createPool({
        host,
        port,
        user,
        password,
        waitForConnections: true,
        connectionLimit: 2,
        queueLimit: 0,
        multipleStatements: false,
      });
      await adminPool.query(`CREATE DATABASE IF NOT EXISTS \`${database}\``);
      await adminPool.end();

      await ensureUsersTable(pool);
      await ensureAccessRequestsTable(pool);
      await ensureQueryLogsTable(pool);
      await ensureSecurityEventsTable(pool);
      await ensureApiKeysTable(pool);
      await ensureDefaultAdmin(pool);
      return;
    }
    throw err;
  }
}

module.exports = { ensureAuthSchema };
