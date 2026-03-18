// middleware/ensureActiveUser.js
// Ensures the authenticated user still exists and is active.
// Also refreshes role from DB so role changes take effect immediately.

const { getAuthPool } = require("../db/authDb");

let cachedCols = null;

async function getUserCols(pool) {
  if (cachedCols) return cachedCols;
  const [rows] = await pool.query("SHOW COLUMNS FROM `users`");
  cachedCols = new Set((rows || []).map((r) => r.Field));
  return cachedCols;
}

function ensureActiveUser() {
  return async (req, res, next) => {
    try {
      const userId = req.user?.sub ? Number(req.user.sub) : null;
      if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });

      const pool = getAuthPool();
      const cols = await getUserCols(pool);
      const select = ["id"];
      if (cols.has("role")) select.push("role");
      if (cols.has("is_active")) select.push("is_active");
      if (cols.has("username")) select.push("username");
      if (cols.has("email")) select.push("email");
      if (cols.has("full_name")) select.push("full_name");

      const [rows] = await pool.query(
        `SELECT ${select.map((c) => `\`${c}\``).join(", ")} FROM users WHERE id=? LIMIT 1`,
        [userId]
      );
      const user = rows && rows[0];
      if (!user) return res.status(401).json({ success: false, error: "User not found" });
      if (cols.has("is_active") && Number(user.is_active) === 0) {
        return res.status(401).json({ success: false, error: "User is inactive" });
      }

      if (cols.has("role") && user.role) {
        req.user.role = user.role;
      }

      // Keep username consistent across requests (helps isolate per-user query logs).
      const canonicalUsername = user.username || user.email || user.full_name || null;
      if (canonicalUsername) {
        req.user.username = canonicalUsername;
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { ensureActiveUser };
