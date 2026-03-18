const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { getAuthPool } = require("../db/authDb");

let cachedUserColumns = null;

async function getUserColumns(pool) {
  if (cachedUserColumns) return cachedUserColumns;
  const [rows] = await pool.query("SHOW COLUMNS FROM `users`");
  cachedUserColumns = new Set((rows || []).map((r) => r.Field));
  return cachedUserColumns;
}

function pickExistingColumns(cols, desired) {
  return desired.filter((c) => cols.has(c));
}

async function findActiveUserByUsername(username) {
  const pool = getAuthPool();

  const identifier = String(username || "").trim();
  if (!identifier) return null;

  // Support both new schema (full_name/email/password_hash/role/is_active)
  // and legacy schema (username/password).
  const cols = await getUserColumns(pool);
  const selectCols = pickExistingColumns(cols, [
    "id",
    "full_name",
    "email",
    "username",
    "password_hash",
    "password",
    "role",
    "is_active",
  ]);

  const hasEmail = cols.has("email");
  const hasUsername = cols.has("username");

  let where = "";
  let params = [];
  if (hasEmail && hasUsername) {
    where = "(email=? OR username=?)";
    params = [identifier, identifier];
  } else if (hasEmail) {
    where = "email=?";
    params = [identifier];
  } else if (hasUsername) {
    where = "username=?";
    params = [identifier];
  } else {
    // No usable identifier column.
    return null;
  }

  // Deterministic selection if duplicates exist (prevents "sometimes denied" due to LIMIT 1 without ordering).
  const orderParts = [];
  if (cols.has("is_active")) orderParts.push("is_active DESC");
  if (cols.has("role")) {
    orderParts.push(
      "CASE LOWER(COALESCE(role,'')) WHEN 'admin' THEN 0 WHEN 'analyst' THEN 1 WHEN 'viewer' THEN 2 ELSE 3 END"
    );
  }
  if (cols.has("id")) orderParts.push("id DESC");
  const orderClause = orderParts.length ? ` ORDER BY ${orderParts.join(", ")}` : "";

  const [rows] = await pool.query(
    `SELECT ${selectCols.map((c) => `\`${c}\``).join(", ")} FROM users WHERE ${where}${orderClause} LIMIT 1`,
    params
  );

  if (!rows || !rows.length) return null;
  const user = rows[0];
  if (cols.has("is_active") && user.is_active === 0) return null;

  // Normalize a "username" field for downstream code/JWT.
  if (!user.username) user.username = user.email || user.full_name || identifier;
  return user;
}

async function verifyPassword(plain, hash) {
  if (!hash) return false;
  return bcrypt.compare(String(plain), String(hash));
}

function signToken({ id, username, role }) {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    const err = new Error("JWT_SECRET not configured");
    err.status = 500;
    throw err;
  }

  return jwt.sign(
    { sub: String(id), username, role },
    secret,
    { expiresIn: process.env.JWT_EXPIRES_IN || "8h" }
  );
}

module.exports = {
  findActiveUserByUsername,
  verifyPassword,
  signToken,
};
