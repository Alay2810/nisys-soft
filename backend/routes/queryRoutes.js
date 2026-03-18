// routes/queryRoutes.js

const express = require("express");
const router = express.Router();
const { validateRequired } = require("../middleware/validate");
const { executeSelect } = require("../services/queryExecutor");
const { authorizeRoles } = require("../middleware/authorizeRoles");
const { requireScope } = require("../middleware/requireScope");
const { logQueryEvent } = require("../services/auditService");
const { getAuthPool } = require("../db/authDb");

async function getQueryLogColumns(pool) {
  const [rows] = await pool.query("SHOW COLUMNS FROM `query_logs`");
  return new Set((rows || []).map((r) => r.Field));
}

function toCsvValue(v) {
  if (v === null || v === undefined) return "";
  const s = String(v);
  if (/["\n\r,]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function rowsToCsv(columns, rows) {
  const cols = Array.isArray(columns) ? columns : [];
  const header = cols.map(toCsvValue).join(",");
  const lines = (Array.isArray(rows) ? rows : []).map((row) => {
    const record = row && typeof row === "object" ? row : {};
    return cols.map((c) => toCsvValue(record[c])).join(",");
  });
  return [header, ...lines].join("\n");
}

// GET /api/recent-queries?limit=12
// Returns recent query activity for the current user.
router.get(
  "/recent-queries",
  authorizeRoles("admin", "analyst", "viewer"),
  requireScope("query:read"),
  async (req, res, next) => {
  try {
    const userId = req.user?.sub ? Number(req.user.sub) : null;
    if (!userId) return res.status(401).json({ success: false, error: "Invalid token" });

    const tokenUsername = String(req.user?.username || "").trim();

    const retentionDaysRaw = Number(process.env.RECENT_QUERY_RETENTION_DAYS || 7);
    const retentionDays = Number.isFinite(retentionDaysRaw)
      ? Math.max(1, Math.min(365, Math.floor(retentionDaysRaw)))
      : 7;

    const limit = Math.max(1, Math.min(50, Number(req.query.limit || 12)));
    const fetchLimit = Math.max(limit, Math.min(200, limit * 5));
    const pool = getAuthPool();

    const cols = await getQueryLogColumns(pool);
    const hasUsernameCol = cols.has("username") && !!tokenUsername;

    // Best-effort cleanup: keep query logs small and aligned to the UI requirement.
    // If DELETE fails (permissions), we still return filtered results.
    try {
      if (hasUsernameCol) {
        await pool.query(
          `DELETE FROM query_logs WHERE user_id = ? AND username = ? AND created_at < (NOW() - INTERVAL ${retentionDays} DAY)`,
          [userId, tokenUsername]
        );
      } else {
        await pool.query(
          `DELETE FROM query_logs WHERE user_id = ? AND created_at < (NOW() - INTERVAL ${retentionDays} DAY)`,
          [userId]
        );
      }
    } catch {
      // ignore
    }

    const actionExpr = cols.has("action") ? "action" : (cols.has("event_type") ? "event_type" : "NULL");
    const dbExpr = cols.has("database_name") ? "database_name" : (cols.has("db_name") ? "db_name" : "NULL");
    const execTimeExpr = cols.has("execution_time_ms") ? "execution_time_ms" : "NULL";

    const fields = [
      "id",
      `${actionExpr} AS action`,
      `${dbExpr} AS db`,
      `${execTimeExpr} AS \`executionTimeMs\``,
      "created_at AS `createdAt`",
    ];
    if (cols.has("question_text")) fields.push("question_text AS `question`");
    if (cols.has("sql_text")) fields.push("sql_text AS `sql`");
    if (cols.has("row_count")) fields.push("row_count AS `rowCount`");

    const params = [userId];
    const usernameClause = hasUsernameCol ? "AND username = ?" : "";
    if (hasUsernameCol) params.push(tokenUsername);

    const [rows] = await pool.query(
      `
      SELECT
        ${fields.join(",\n        ")}
      FROM query_logs
      WHERE user_id = ?
        ${usernameClause}
        AND created_at >= (NOW() - INTERVAL ${retentionDays} DAY)
      ORDER BY created_at DESC
      LIMIT ${fetchLimit}
      `,
      params
    );

    // Dedupe for UI: one card per repeated question.
    const list = Array.isArray(rows) ? rows : [];
    const seen = new Set();
    const deduped = [];
    for (const q of list) {
      const question = String(q?.question || "").trim().toLowerCase();
      const db = String(q?.db || "").trim().toLowerCase();
      const action = String(q?.action || "").trim().toLowerCase();
      const key = question ? `${action}|${db}|${question}` : `${action}|${db}|${q?.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(q);
      if (deduped.length >= limit) break;
    }

    return res.json({ success: true, queries: deduped });
  } catch (err) {
    next(err);
  }
  }
);

// POST /api/run-query
// Body: { sql: string, database: string, question?: string }
router.post(
  "/run-query",
  authorizeRoles("admin", "analyst", "viewer"),
  requireScope("query:run"),
  async (req, res, next) => {
  try {
    const missing = validateRequired(req.body, ["sql", "database"]);
    if (missing.length) {
      return res.status(400).json({ success: false, error: `Missing: ${missing.join(", ")}` });
    }

    const { sql, database, question } = req.body || {};
    const result = await executeSelect({
      sql,
      database,
      maxRows: Number(process.env.SQL_MAX_ROWS || 500),
    });

    await logQueryEvent({
      userId: req.user?.sub ? Number(req.user.sub) : null,
      username: req.user?.username || null,
      action: "run-query",
      database,
      question,
      sql,
      rowCount: result.rowCount,
      executionTimeMs: result.executionTimeMs,
    });

    return res.json({
      success: true,
      columns: result.columns,
      rows: result.rows,
      rowCount: result.rowCount,
      executionTimeMs: result.executionTimeMs,
    });
  } catch (err) {
    // Best-effort logging for failed attempts too (do not block the error response).
    try {
      const { sql, database, question } = req.body || {};
      await logQueryEvent({
        userId: req.user?.sub ? Number(req.user.sub) : null,
        username: req.user?.username || null,
        action: "run-query-failed",
        database,
        question,
        sql,
        rowCount: null,
        executionTimeMs: null,
      });
    } catch {
      // ignore
    }
    next(err);
  }
  }
);

// POST /api/export
// Body: { sql: string, database: string, question?: string }
// Produces CSV export of a validated SELECT.
router.post(
  "/export",
  authorizeRoles("admin", "analyst"),
  requireScope("query:export"),
  async (req, res, next) => {
  try {
    const missing = validateRequired(req.body, ["sql", "database"]);
    if (missing.length) {
      return res.status(400).json({ success: false, error: `Missing: ${missing.join(", ")}` });
    }

    const { sql, database, question } = req.body || {};
    const result = await executeSelect({
      sql,
      database,
      maxRows: Number(process.env.SQL_MAX_ROWS_EXPORT || process.env.SQL_MAX_ROWS || 2000),
    });

    await logQueryEvent({
      userId: req.user?.sub ? Number(req.user.sub) : null,
      username: req.user?.username || null,
      action: "export",
      database,
      question,
      sql,
      rowCount: result.rowCount,
      executionTimeMs: result.executionTimeMs,
    });

    const csv = rowsToCsv(result.columns, result.rows);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="export-${database}.csv"`);
    return res.status(200).send(csv);
  } catch (err) {
    // Best-effort logging for failed export attempts too.
    try {
      const { sql, database, question } = req.body || {};
      await logQueryEvent({
        userId: req.user?.sub ? Number(req.user.sub) : null,
        username: req.user?.username || null,
        action: "export-failed",
        database,
        question,
        sql,
        rowCount: null,
        executionTimeMs: null,
      });
    } catch {
      // ignore
    }
    next(err);
  }
  }
);

module.exports = router;
