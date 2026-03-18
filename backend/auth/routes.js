const express = require("express");
const router = express.Router();
const bcrypt = require("bcryptjs");
const { findActiveUserByUsername, verifyPassword, signToken } = require("../services/authService");
const { getAuthPool } = require("../db/authDb");
const { logSecurityEvent } = require("../services/auditService");
const jwtMiddleware = require("../middleware/jwt");
const { ensureActiveUser } = require("../middleware/ensureActiveUser");
const { createApiKey, listApiKeysForUser, revokeApiKey } = require("../services/apiKeyService");

router.post("/login", async (req, res, next) => {
  try {
    const { username, email, password } = req.body || {};
    const identifier = String(email || username || "").trim();
    if (!identifier || !password) {
      return res.status(400).json({ success: false, error: "Missing email/username or password" });
    }

    const user = await findActiveUserByUsername(identifier);
    if (!user) {
      await logSecurityEvent({
        type: "failed_login",
        userId: null,
        username: identifier,
        ip: req.ip,
        details: { reason: "user_not_found" },
      });
      return res.status(401).json({ success: false, error: "Invalid credentials" });
    }

    let ok = false;
    const hasLegacyPassword = user.password !== undefined && user.password !== null;
    if (user.password_hash) {
      ok = await verifyPassword(password, user.password_hash);
    }

    // Backward compatibility: if bcrypt hash doesn't validate but legacy plaintext matches,
    // accept login and upgrade hash.
    if (!ok && hasLegacyPassword) {
      ok = String(password) === String(user.password);
    }
    if (!ok) {
      await logSecurityEvent({
        type: "failed_login",
        userId: user.id || null,
        username: user.username || identifier,
        ip: req.ip,
        details: { reason: "bad_password" },
      });
      return res.status(401).json({ success: false, error: "Invalid credentials" });
    }

    // Upgrade legacy plaintext password to bcrypt hash on first successful login.
    if ((!user.password_hash || !String(user.password_hash).trim()) && hasLegacyPassword) {
      const pool = getAuthPool();
      const hash = await bcrypt.hash(String(password), 12);
      await pool.query("UPDATE users SET password_hash=? WHERE id=?", [hash, user.id]);
    }

    const token = signToken({ id: user.id, username: user.username, role: user.role });
    return res.json({ success: true, token, redirect: "/dashboard" });
  } catch (err) {
    if (err && err.code === "ER_BAD_FIELD_ERROR") {
      return res.status(503).json({
        success: false,
        error: "Users table schema is incompatible. Restart the server to run the auto-migration.",
      });
    }
    if (err && err.code === "ER_ACCESS_DENIED_ERROR") {
      return res.status(503).json({
        success: false,
        error: "Auth database access denied. Check AUTH_DB_USER/AUTH_DB_PASSWORD in backend/.env",
      });
    }
    next(err);
  }
});

router.post("/request-access", async (req, res, next) => {
  try {
    const data = req.body || {};
    const full_name = (data.full_name || "").trim();
    const email = (data.email || "").trim();
    const phone = (data.phone || "").trim();
    const company = (data.company || "").trim();
    const department = (data.department || "").trim();
    const job_title = (data.job_title || "").trim();
    const requested_role = (data.requested_role || data.access_type || "viewer").trim().toLowerCase();
    const reason = (data.reason || "").trim();

    if (!full_name || !email || !reason) {
      return res.status(400).json({ success: false, error: "Missing required fields" });
    }

    const pool = getAuthPool();

    // Keep compatibility with older schemas that still have `access_type` and capitalized `Pending`.
    // Prefer `requested_role` when available.
    const [cols] = await pool.query("SHOW COLUMNS FROM `access_requests`");
    const colSet = new Set((cols || []).map((c) => c.Field));
    const hasRequestedRole = colSet.has("requested_role");
    const hasAccessType = colSet.has("access_type");

    const statusValue = "pending";

    const fields = ["full_name", "email", "phone", "company", "department", "job_title", "reason", "status"];
    const values = [full_name, email, phone, company, department, job_title, reason, statusValue];
    if (hasRequestedRole) {
      fields.splice(6, 0, "requested_role");
      values.splice(6, 0, requested_role);
    } else if (hasAccessType) {
      fields.splice(6, 0, "access_type");
      values.splice(6, 0, requested_role);
    }

    await pool.query(
      `INSERT INTO access_requests (${fields.map((f) => `\`${f}\``).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
      values
    );

    return res.json({ success: true, message: "Request Submitted. Admin will review." });
  } catch (err) {
    next(err);
  }
});

// Change password (requires valid JWT)
router.post("/change-password", jwtMiddleware, async (req, res, next) => {
  try {
    const userId = req.user?.sub ? Number(req.user.sub) : null;
    if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });

    const { oldPassword, newPassword } = req.body || {};
    const oldPw = String(oldPassword || "");
    const newPw = String(newPassword || "");
    if (!oldPw || !newPw) {
      return res.status(400).json({ success: false, error: "Missing oldPassword or newPassword" });
    }
    if (newPw.length < 8) {
      return res.status(400).json({ success: false, error: "newPassword must be at least 8 characters" });
    }

    const pool = getAuthPool();
    const [userCols] = await pool.query("SHOW COLUMNS FROM `users`");
    const colSet = new Set((userCols || []).map((c) => c.Field));
    const hasPasswordHash = colSet.has("password_hash");
    const hasLegacyPassword = colSet.has("password");

    const selectCols = ["id"];
    if (colSet.has("email")) selectCols.push("email");
    if (colSet.has("username")) selectCols.push("username");
    if (hasPasswordHash) selectCols.push("password_hash");
    if (hasLegacyPassword) selectCols.push("password");

    const [rows] = await pool.query(
      `SELECT ${selectCols.map((c) => `\`${c}\``).join(", ")} FROM users WHERE id=? LIMIT 1`,
      [userId]
    );
    if (!rows || !rows.length) {
      return res.status(404).json({ success: false, error: "User not found" });
    }

    const user = rows[0];
    let ok = false;
    if (user.password_hash) {
      ok = await verifyPassword(oldPw, user.password_hash);
    }
    if (!ok && hasLegacyPassword && user.password !== undefined && user.password !== null) {
      ok = String(oldPw) === String(user.password);
    }
    if (!ok) {
      await logSecurityEvent({
        type: "change_password_failed",
        userId,
        username: user.username || user.email || null,
        ip: req.ip,
        details: { reason: "bad_old_password" },
      });
      return res.status(401).json({ success: false, error: "Old password is incorrect" });
    }

    const hash = await bcrypt.hash(newPw, 12);
    if (hasPasswordHash && hasLegacyPassword) {
      await pool.query("UPDATE users SET password_hash=?, password=NULL WHERE id=?", [hash, userId]);
    } else if (hasPasswordHash) {
      await pool.query("UPDATE users SET password_hash=? WHERE id=?", [hash, userId]);
    } else if (hasLegacyPassword) {
      // Fallback only if legacy table exists (not recommended)
      await pool.query("UPDATE users SET password=? WHERE id=?", [newPw, userId]);
    } else {
      return res.status(503).json({ success: false, error: "Users table has no password column" });
    }

    await logSecurityEvent({
      type: "password_changed",
      userId,
      username: user.username || user.email || null,
      ip: req.ip,
      details: {},
    });

    return res.json({ success: true, message: "Password updated" });
  } catch (err) {
    next(err);
  }
});

// API Keys (scoped)
// These endpoints require JWT login. API keys are for programmatic access to /api/*.

// GET /auth/api-keys
// Lists the current user's API keys (never returns the secret).
router.get("/api-keys", jwtMiddleware, ensureActiveUser(), async (req, res, next) => {
  try {
    const userId = req.user?.sub ? Number(req.user.sub) : null;
    if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });
    const keys = await listApiKeysForUser(userId);
    return res.json({ success: true, keys });
  } catch (err) {
    next(err);
  }
});

// POST /auth/api-keys
// Body: { name?: string, scopes: string[], expiresInDays?: number }
// Returns the plaintext token once.
router.post("/api-keys", jwtMiddleware, ensureActiveUser(), async (req, res, next) => {
  try {
    const userId = req.user?.sub ? Number(req.user.sub) : null;
    if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });

    const { name, scopes, expiresInDays } = req.body || {};

    const daysRaw = expiresInDays === undefined || expiresInDays === null ? null : Number(expiresInDays);
    const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(3650, Math.floor(daysRaw))) : null;
    const expiresAt = days ? new Date(Date.now() + days * 24 * 60 * 60 * 1000) : null;

    const created = await createApiKey({
      userId,
      name,
      role: req.user?.role || "viewer",
      scopes,
      expiresAt,
    });

    await logSecurityEvent({
      type: "api_key_created",
      userId,
      username: req.user?.username || null,
      ip: req.ip,
      details: { prefix: created.prefix, scopes: created.scopes, expiresAt: created.expiresAt },
    });

    return res.json({ success: true, token: created.token, prefix: created.prefix, scopes: created.scopes, expiresAt });
  } catch (err) {
    next(err);
  }
});

// DELETE /auth/api-keys/:id
router.delete("/api-keys/:id", jwtMiddleware, ensureActiveUser(), async (req, res, next) => {
  try {
    const userId = req.user?.sub ? Number(req.user.sub) : null;
    if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });
    const id = Number(req.params.id);
    if (!id) return res.status(400).json({ success: false, error: "Invalid key id" });

    const ok = await revokeApiKey({ userId, keyId: id });
    if (!ok) return res.status(404).json({ success: false, error: "API key not found" });

    await logSecurityEvent({
      type: "api_key_revoked",
      userId,
      username: req.user?.username || null,
      ip: req.ip,
      details: { keyId: id },
    });

    return res.json({ success: true, message: "API key revoked" });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
