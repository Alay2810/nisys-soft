// controllers/adminController.js

const { getAdminStatsSnapshot, getRecentQueryActivity } = require("../services/statsService");
const { getAuthPool } = require("../db/authDb");
const { logSecurityEvent } = require("../services/auditService");

async function getAdminStats(req, res, next) {
  try {
    const stats = await getAdminStatsSnapshot();
    return res.json({ success: true, stats });
  } catch (err) {
    next(err);
  }
}

async function getRecentActivity(req, res, next) {
  try {
    const activity = await getRecentQueryActivity({ limit: 20 });
    return res.json({ success: true, activity });
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getAdminStats,
  getRecentActivity,
  listAccessRequests,
  listUsers,
  updateUser,
  deleteUser,
};

async function listAccessRequests(req, res, next) {
  try {
    const pool = getAuthPool();
    const status = String(req.query.status || "pending").trim().toLowerCase();
    const safeStatus = status === "approved" || status === "rejected" || status === "pending" ? status : "pending";
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 50)));

    const [rows] = await pool.query(
      `
      SELECT
        id,
        full_name,
        email,
        phone,
        company,
        department,
        job_title,
        requested_role,
        reason,
        status,
        reviewed_by,
        reviewed_at,
        created_at
      FROM access_requests
      WHERE status = ?
      ORDER BY created_at DESC
      LIMIT ${limit}
      `,
      [safeStatus]
    );

    return res.json({ success: true, requests: rows || [] });
  } catch (err) {
    next(err);
  }
}

async function listUsers(req, res, next) {
  try {
    const pool = getAuthPool();
    const status = String(req.query.status || "all").trim().toLowerCase();
    const limit = Math.max(1, Math.min(500, Number(req.query.limit || 200)));

    const [cols] = await pool.query("SHOW COLUMNS FROM `users`");
    const colSet = new Set((cols || []).map((c) => c.Field));

    const fields = ["id"];
    if (colSet.has("full_name")) fields.push("full_name");
    if (colSet.has("email")) fields.push("email");
    if (colSet.has("username")) fields.push("username");
    if (colSet.has("role")) fields.push("role");
    if (colSet.has("is_active")) fields.push("is_active");
    if (colSet.has("created_at")) fields.push("created_at");

    let where = "";
    const params = [];
    if (status === "active" && colSet.has("is_active")) {
      where = "WHERE is_active=1";
    } else if ((status === "inactive" || status === "disabled") && colSet.has("is_active")) {
      where = "WHERE is_active=0";
    }

    const [rows] = await pool.query(
      `SELECT ${fields.map((f) => `\`${f}\``).join(", ")} FROM users ${where} ORDER BY id DESC LIMIT ${limit}`,
      params
    );

    const users = (rows || []).map((u) => {
      const identifier = u.email || u.username || "";
      return {
        id: u.id,
        full_name: u.full_name || null,
        email: u.email || null,
        username: u.username || null,
        identifier,
        role: u.role || null,
        is_active: colSet.has("is_active") ? Number(u.is_active) : 1,
        created_at: u.created_at || null,
      };
    });

    return res.json({ success: true, users });
  } catch (err) {
    next(err);
  }
}

function normalizeRole(role) {
  const v = String(role || "").trim().toLowerCase();
  if (v === "admin" || v === "analyst" || v === "viewer") return v;
  return null;
}

async function updateUser(req, res, next) {
  try {
    const targetUserId = Number(req.params.id);
    if (!targetUserId) return res.status(400).json({ success: false, error: "Invalid user id" });

    const requesterId = req.user?.sub ? Number(req.user.sub) : null;
    const body = req.body || {};

    const newRole = body.role !== undefined ? normalizeRole(body.role) : undefined;
    const newIsActive = body.is_active !== undefined ? (Number(body.is_active) ? 1 : 0) : undefined;

    if (newRole === null) {
      return res.status(400).json({ success: false, error: "Invalid role" });
    }
    if (newRole === undefined && newIsActive === undefined) {
      return res.status(400).json({ success: false, error: "Nothing to update" });
    }

    // Prevent admin from locking themselves out accidentally.
    if (requesterId && targetUserId === requesterId) {
      if (newIsActive === 0) {
        return res.status(400).json({ success: false, error: "You cannot deactivate your own account" });
      }
      if (newRole && newRole !== "admin") {
        return res.status(400).json({ success: false, error: "You cannot change your own role" });
      }
    }

    const pool = getAuthPool();
    const [cols] = await pool.query("SHOW COLUMNS FROM `users`");
    const colSet = new Set((cols || []).map((c) => c.Field));
    if (!colSet.has("role") && newRole !== undefined) {
      return res.status(503).json({ success: false, error: "Users table has no role column" });
    }
    if (!colSet.has("is_active") && newIsActive !== undefined) {
      return res.status(503).json({ success: false, error: "Users table has no is_active column" });
    }

    const existingFields = ["id"];
    if (colSet.has("role")) existingFields.push("role");
    if (colSet.has("is_active")) existingFields.push("is_active");
    if (colSet.has("email")) existingFields.push("email");
    if (colSet.has("username")) existingFields.push("username");

    const [existingRows] = await pool.query(
      `SELECT ${existingFields.map((f) => `\`${f}\``).join(", ")} FROM users WHERE id=? LIMIT 1`,
      [targetUserId]
    );
    if (!existingRows || !existingRows.length) {
      return res.status(404).json({ success: false, error: "User not found" });
    }
    const existing = existingRows[0];

    const sets = [];
    const params = [];
    if (newRole !== undefined) {
      sets.push("role=?");
      params.push(newRole);
    }
    if (newIsActive !== undefined) {
      sets.push("is_active=?");
      params.push(newIsActive);
    }
    params.push(targetUserId);

    await pool.query(`UPDATE users SET ${sets.join(", ")} WHERE id=?`, params);

    await logSecurityEvent({
      type: "admin_updated_user",
      userId: requesterId,
      username: req.user?.username || null,
      ip: req.ip,
      details: {
        targetUserId,
        targetIdentifier: existing.email || existing.username || null,
        oldRole: existing.role ?? null,
        oldIsActive: existing.is_active ?? 1,
        newRole: newRole !== undefined ? newRole : (existing.role ?? null),
        newIsActive: newIsActive !== undefined ? newIsActive : (existing.is_active ?? 1),
      },
    });

    return res.json({ success: true, message: "User updated" });
  } catch (err) {
    next(err);
  }
}

async function deleteUser(req, res, next) {
  try {
    const targetUserId = Number(req.params.id);
    if (!targetUserId) return res.status(400).json({ success: false, error: "Invalid user id" });

    const requesterId = req.user?.sub ? Number(req.user.sub) : null;
    if (requesterId && targetUserId === requesterId) {
      return res.status(400).json({ success: false, error: "You cannot delete your own account" });
    }

    const pool = getAuthPool();
    const [cols] = await pool.query("SHOW COLUMNS FROM `users`");
    const colSet = new Set((cols || []).map((c) => c.Field));
    if (!colSet.has("id")) {
      return res.status(503).json({ success: false, error: "Users table has no id column" });
    }

    const select = ["id"];
    if (colSet.has("email")) select.push("email");
    if (colSet.has("username")) select.push("username");
    if (colSet.has("full_name")) select.push("full_name");
    if (colSet.has("role")) select.push("role");
    if (colSet.has("is_active")) select.push("is_active");

    const [rows] = await pool.query(
      `SELECT ${select.map((c) => `\`${c}\``).join(", ")} FROM users WHERE id=? LIMIT 1`,
      [targetUserId]
    );
    const existing = rows && rows[0];
    if (!existing) {
      return res.status(404).json({ success: false, error: "User not found" });
    }

    await pool.query("DELETE FROM users WHERE id=? LIMIT 1", [targetUserId]);

    await logSecurityEvent({
      type: "admin_deleted_user",
      userId: requesterId,
      username: req.user?.username || null,
      ip: req.ip,
      details: {
        targetUserId,
        targetIdentifier: existing.email || existing.username || existing.full_name || null,
        targetRole: existing.role ?? null,
        targetIsActive: existing.is_active ?? 1,
      },
    });

    return res.json({ success: true, message: "User deleted" });
  } catch (err) {
    next(err);
  }
}
