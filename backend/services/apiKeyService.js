const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { getAuthPool } = require("../db/authDb");

const KEY_PREFIX = "nsy";

function base64Url(buf) {
  return Buffer.from(buf)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function normalizeScopes(scopes) {
  if (!Array.isArray(scopes)) return [];
  const cleaned = scopes
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean);
  return Array.from(new Set(cleaned));
}

function serializeScopes(scopes) {
  const list = normalizeScopes(scopes);
  return list.length ? list.join(",") : null;
}

function parseScopes(scopesText) {
  if (!scopesText) return [];
  return normalizeScopes(String(scopesText).split(","));
}

function roleAllowedScopes(role) {
  const r = String(role || "viewer").toLowerCase();
  const common = ["db:read", "schema:read", "query:read", "query:run", "ai:analyze"];
  if (r === "viewer") return new Set(common);
  if (r === "analyst") return new Set([...common, "query:export"]);
  if (r === "admin") {
    return new Set([
      ...common,
      "query:export",
      "db:manage",
      "admin:read",
      "admin:write",
    ]);
  }
  return new Set(common);
}

function assertScopesAllowedForRole({ role, scopes }) {
  const requested = normalizeScopes(scopes);
  const allowed = roleAllowedScopes(role);
  const bad = requested.filter((s) => !allowed.has(s));
  if (bad.length) {
    const err = new Error(`Scopes not allowed for role: ${bad.join(", ")}`);
    err.status = 403;
    throw err;
  }
  return requested;
}

function generateApiKey() {
  const prefix = base64Url(crypto.randomBytes(6)).slice(0, 10);
  const secret = base64Url(crypto.randomBytes(24));
  const token = `${KEY_PREFIX}_${prefix}.${secret}`;
  return { token, prefix, secret };
}

function parseApiKey(token) {
  const raw = String(token || "").trim();
  if (!raw) return null;

  // Expected: nsy_<prefix>.<secret>
  const [left, secret] = raw.split(".");
  if (!left || !secret) return null;

  const underscore = left.indexOf("_");
  if (underscore <= 0) return null;
  const prefixTag = left.slice(0, underscore);
  const prefix = left.slice(underscore + 1);

  if (prefixTag !== KEY_PREFIX) return null;
  if (!prefix || prefix.length < 6) return null;
  if (!secret || secret.length < 12) return null;

  return { prefix, secret };
}

async function createApiKey({ userId, name, role, scopes, expiresAt }) {
  const pool = getAuthPool();

  const requestedScopes = assertScopesAllowedForRole({ role, scopes });
  const { token, prefix, secret } = generateApiKey();
  const keyHash = await bcrypt.hash(secret, 12);

  const scopesText = serializeScopes(requestedScopes);
  const expires = expiresAt ? new Date(expiresAt) : null;

  await pool.query(
    "INSERT INTO api_keys (user_id, name, prefix, key_hash, scopes, expires_at, is_active) VALUES (?, ?, ?, ?, ?, ?, 1)",
    [Number(userId), name ? String(name).slice(0, 100) : null, prefix, keyHash, scopesText, expires]
  );

  return { token, prefix, scopes: requestedScopes, expiresAt: expires };
}

async function listApiKeysForUser(userId) {
  const pool = getAuthPool();
  const [rows] = await pool.query(
    `
    SELECT id, name, prefix, scopes, created_at AS createdAt, last_used_at AS lastUsedAt, expires_at AS expiresAt,
           revoked_at AS revokedAt, is_active AS isActive
    FROM api_keys
    WHERE user_id = ?
    ORDER BY created_at DESC
    `,
    [Number(userId)]
  );

  return (rows || []).map((r) => ({
    id: r.id,
    name: r.name,
    prefix: r.prefix,
    scopes: parseScopes(r.scopes),
    createdAt: r.createdAt,
    lastUsedAt: r.lastUsedAt,
    expiresAt: r.expiresAt,
    revokedAt: r.revokedAt,
    isActive: Number(r.isActive) === 1,
  }));
}

async function revokeApiKey({ userId, keyId }) {
  const pool = getAuthPool();
  const [result] = await pool.query(
    "UPDATE api_keys SET is_active = 0, revoked_at = NOW() WHERE id = ? AND user_id = ?",
    [Number(keyId), Number(userId)]
  );
  return result && result.affectedRows ? true : false;
}

async function authenticateApiKey(token) {
  const parsed = parseApiKey(token);
  if (!parsed) return null;

  const pool = getAuthPool();
  const [rows] = await pool.query(
    `
    SELECT id, user_id AS userId, prefix, key_hash AS keyHash, scopes, expires_at AS expiresAt,
           revoked_at AS revokedAt, is_active AS isActive
    FROM api_keys
    WHERE prefix = ?
    LIMIT 1
    `,
    [parsed.prefix]
  );

  const keyRow = rows && rows[0];
  if (!keyRow) return null;
  if (Number(keyRow.isActive) !== 1) return null;
  if (keyRow.revokedAt) return null;
  if (keyRow.expiresAt && new Date(keyRow.expiresAt).getTime() <= Date.now()) return null;

  const ok = await bcrypt.compare(parsed.secret, String(keyRow.keyHash || ""));
  if (!ok) return null;

  // Update last used timestamp (best-effort)
  try {
    await pool.query("UPDATE api_keys SET last_used_at = NOW() WHERE id = ?", [keyRow.id]);
  } catch {
    // ignore
  }

  // Pull role/username from users table for authorizeRoles compatibility.
  const [userCols] = await pool.query("SHOW COLUMNS FROM `users`");
  const colSet = new Set((userCols || []).map((c) => c.Field));
  const select = ["id"];
  if (colSet.has("role")) select.push("role");
  if (colSet.has("username")) select.push("username");
  if (colSet.has("email")) select.push("email");
  if (colSet.has("full_name")) select.push("full_name");
  if (colSet.has("is_active")) select.push("is_active");

  const [uRows] = await pool.query(
    `SELECT ${select.map((c) => `\`${c}\``).join(", ")} FROM users WHERE id=? LIMIT 1`,
    [Number(keyRow.userId)]
  );
  const user = uRows && uRows[0];
  if (!user) return null;
  if (colSet.has("is_active") && Number(user.is_active) === 0) return null;

  const canonicalUsername = user.username || user.email || user.full_name || null;

  return {
    apiKeyId: keyRow.id,
    user: {
      sub: String(user.id),
      role: user.role || "viewer",
      username: canonicalUsername,
      authType: "apiKey",
      scopes: parseScopes(keyRow.scopes),
    },
  };
}

module.exports = {
  normalizeScopes,
  parseScopes,
  serializeScopes,
  roleAllowedScopes,
  assertScopesAllowedForRole,
  createApiKey,
  listApiKeysForUser,
  revokeApiKey,
  authenticateApiKey,
};
