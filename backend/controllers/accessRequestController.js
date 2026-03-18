// controllers/accessRequestController.js

const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const { getAuthPool } = require("../db/authDb");
const { logSecurityEvent } = require("../services/auditService");

function generateTempPassword() {
  // 16 chars base64url (no symbols that break copy/paste).
  return crypto.randomBytes(12).toString("base64url");
}

function normalizeRole(value) {
  const v = String(value || "viewer").trim().toLowerCase();
  if (v === "admin" || v === "analyst" || v === "viewer") return v;
  return "viewer";
}

async function getEnumMapping(pool, table, column) {
  const [rows] = await pool.query(`SHOW COLUMNS FROM \`${table}\` LIKE ?`, [column]);
  const col = rows && rows[0];
  const type = String(col?.Type || "");
  const match = type.match(/^enum\((.+)\)$/i);
  if (!match) return null;
  const raw = match[1];
  const values = raw
    .split(",")
    .map((s) => s.trim())
    .map((s) => s.replace(/^'/, "").replace(/'$/, ""));
  return values;
}

function mapEnumValue(values, desired) {
  if (!values || !values.length) return desired;
  const want = String(desired || "").toLowerCase();
  const found = values.find((v) => String(v).toLowerCase() === want);
  return found || desired;
}

async function approveAccessRequest(req, res, next) {
  try {
    const requestId = Number(req.params.id);
    if (!requestId) return res.status(400).json({ success: false, error: "Invalid request id" });

    const pool = getAuthPool();
    const [cols] = await pool.query("SHOW COLUMNS FROM `access_requests`");
    const colSet = new Set((cols || []).map((c) => c.Field));
    const roleCol = colSet.has("requested_role") ? "requested_role" : (colSet.has("access_type") ? "access_type" : null);

    const selectFields = ["id", "full_name", "email", "status", "reason"];
    if (roleCol) selectFields.push(roleCol);

    const [rows] = await pool.query(
      `SELECT ${selectFields.map((f) => `\`${f}\``).join(", ")} FROM access_requests WHERE id=? LIMIT 1`,
      [requestId]
    );
    if (!rows || !rows.length) return res.status(404).json({ success: false, error: "Request not found" });

    const accessRequest = rows[0];
    const status = String(accessRequest.status || "").toLowerCase();
    if (status !== "pending") {
      return res.status(409).json({ success: false, error: "Request is not pending" });
    }

    const requestedRole = normalizeRole(roleCol ? accessRequest[roleCol] : "viewer");

    // Admin provides a temporary password (manual sharing via WhatsApp).
    const provided = (req.body && req.body.tempPassword) ? String(req.body.tempPassword).trim() : "";
    const tempPassword = provided;
    if (!tempPassword) {
      return res.status(400).json({ success: false, error: "tempPassword is required" });
    }
    if (tempPassword.length < 8) {
      return res.status(400).json({ success: false, error: "tempPassword must be at least 8 characters" });
    }
    const hash = await bcrypt.hash(String(tempPassword), 12);

    // Ensure user doesn't already exist.
    const [userCols] = await pool.query("SHOW COLUMNS FROM `users`");
    const userColSet = new Set((userCols || []).map((c) => c.Field));
    const hasEmail = userColSet.has("email");
    const hasUsername = userColSet.has("username");
    const identifier = String(accessRequest.email).trim();

    if (hasEmail) {
      const [existing] = await pool.query("SELECT id FROM users WHERE email=? LIMIT 1", [identifier]);
      if (existing && existing.length) {
        return res.status(409).json({ success: false, error: "A user with this email already exists" });
      }
    }
    if (!hasEmail && hasUsername) {
      const [existing] = await pool.query("SELECT id FROM users WHERE username=? LIMIT 1", [identifier]);
      if (existing && existing.length) {
        return res.status(409).json({ success: false, error: "A user with this username already exists" });
      }
    }

    // Create user.
    if (userColSet.has("full_name") && userColSet.has("email")) {
      await pool.query(
        "INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
        [String(accessRequest.full_name || "").trim(), identifier, hash, requestedRole]
      );
    } else {
      // Legacy schema fallback.
      await pool.query(
        "INSERT INTO users (username, password_hash, role, is_active) VALUES (?, ?, ?, 1)",
        [identifier, hash, requestedRole]
      );
    }

    const adminUserId = req.user?.sub ? Number(req.user.sub) : null;
    const statusEnumValues = await getEnumMapping(pool, "access_requests", "status");
    const approvedValue = mapEnumValue(statusEnumValues, "approved");

    const updateFields = ["status=?", "reviewed_by=?", "reviewed_at=NOW()"];
    // Only set reviewer fields if columns exist.
    if (!colSet.has("reviewed_by")) {
      const idx = updateFields.indexOf("reviewed_by=?");
      if (idx >= 0) updateFields.splice(idx, 1);
    }
    if (!colSet.has("reviewed_at")) {
      const idx = updateFields.indexOf("reviewed_at=NOW()");
      if (idx >= 0) updateFields.splice(idx, 1);
    }

    const finalParams = [];
    for (const f of updateFields) {
      if (f === "status=?") finalParams.push(approvedValue);
      if (f === "reviewed_by=?") finalParams.push(adminUserId);
    }
    finalParams.push(requestId);

    await pool.query(
      `UPDATE access_requests SET ${updateFields.join(", ")} WHERE id=?`,
      finalParams
    );

    await logSecurityEvent({
      type: "admin_approved_request",
      userId: adminUserId,
      username: req.user?.username || null,
      ip: req.ip,
      details: { requestId, createdUserIdentifier: identifier, requestedRole },
    });

    return res.json({
      success: true,
      message: "Request approved",
      // We do NOT auto-send WhatsApp here. Admin UI opens WhatsApp for manual send.
    });
  } catch (err) {
    next(err);
  }
}

async function rejectAccessRequest(req, res, next) {
  try {
    const requestId = Number(req.params.id);
    if (!requestId) return res.status(400).json({ success: false, error: "Invalid request id" });

    const pool = getAuthPool();
    const [cols] = await pool.query("SHOW COLUMNS FROM `access_requests`");
    const colSet = new Set((cols || []).map((c) => c.Field));

    const [rows] = await pool.query("SELECT id, status FROM access_requests WHERE id=? LIMIT 1", [requestId]);
    if (!rows || !rows.length) return res.status(404).json({ success: false, error: "Request not found" });

    const status = String(rows[0].status || "").toLowerCase();
    if (status !== "pending") {
      return res.status(409).json({ success: false, error: "Request is not pending" });
    }

    const adminUserId = req.user?.sub ? Number(req.user.sub) : null;
    const statusEnumValues = await getEnumMapping(pool, "access_requests", "status");
    const rejectedValue = mapEnumValue(statusEnumValues, "rejected");

    const updateFields = ["status=?", "reviewed_by=?", "reviewed_at=NOW()"];
    if (!colSet.has("reviewed_by")) {
      const idx = updateFields.indexOf("reviewed_by=?");
      if (idx >= 0) updateFields.splice(idx, 1);
    }
    if (!colSet.has("reviewed_at")) {
      const idx = updateFields.indexOf("reviewed_at=NOW()");
      if (idx >= 0) updateFields.splice(idx, 1);
    }

    const finalParams = [];
    for (const f of updateFields) {
      if (f === "status=?") finalParams.push(rejectedValue);
      if (f === "reviewed_by=?") finalParams.push(adminUserId);
    }
    finalParams.push(requestId);

    await pool.query(
      `UPDATE access_requests SET ${updateFields.join(", ")} WHERE id=?`,
      finalParams
    );

    await logSecurityEvent({
      type: "admin_rejected_request",
      userId: adminUserId,
      username: req.user?.username || null,
      ip: req.ip,
      details: { requestId },
    });

    return res.json({ success: true, message: "Request rejected" });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  approveAccessRequest,
  rejectAccessRequest,
};
