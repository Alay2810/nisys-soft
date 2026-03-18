// services/auditService.js
// Best-effort audit logging. Never throws to callers.

const { getAuthPool } = require("../db/authDb");

let cachedQueryLogCols = null;

async function getQueryLogColumns(pool) {
  if (cachedQueryLogCols) return cachedQueryLogCols;
  const [rows] = await pool.query("SHOW COLUMNS FROM `query_logs`");
  cachedQueryLogCols = new Set((rows || []).map((r) => r.Field));
  return cachedQueryLogCols;
}

async function ensureQueryLogColumns(pool) {
  let cols;
  try {
    cols = await getQueryLogColumns(pool);
  } catch {
    return null;
  }

  // Best-effort, backward-compatible migrations.
  // If the DB user lacks ALTER privileges, inserts will still work (without these columns).
  const toAdd = [];
  if (!cols.has("question_text")) toAdd.push("ALTER TABLE query_logs ADD COLUMN question_text TEXT NULL");
  if (!cols.has("sql_text")) toAdd.push("ALTER TABLE query_logs ADD COLUMN sql_text MEDIUMTEXT NULL");
  if (!cols.has("row_count")) toAdd.push("ALTER TABLE query_logs ADD COLUMN row_count INT NULL");

  if (!toAdd.length) return cols;

  try {
    for (const stmt of toAdd) {
      await pool.query(stmt);
    }
    // Refresh cache after successful ALTERs.
    cachedQueryLogCols = null;
    return await getQueryLogColumns(pool);
  } catch {
    // Keep old cols if ALTER fails.
    return cols;
  }
}

async function safeInsert(sql, params) {
  try {
    const pool = getAuthPool();
    await pool.query(sql, params);
  } catch (err) {
    // Swallow errors to avoid breaking primary flows.
    // Common causes: table not created yet, schema mismatch, DB unavailable.
    // eslint-disable-next-line no-console
    console.warn("auditService insert failed:", err && err.code ? err.code : err);
  }
}

async function logSecurityEvent({ type, userId, username, ip, details }) {
  const eventType = String(type || "").trim().toLowerCase();
  if (!eventType) return;

  await safeInsert(
    "INSERT INTO security_events (event_type, user_id, username, ip, details) VALUES (?, ?, ?, ?, ?)",
    [eventType, userId || null, username || null, ip || null, JSON.stringify(details || {})]
  );
}

async function logQueryEvent({ userId, username, action, database, question, sql, rowCount, executionTimeMs }) {
  try {
    const pool = getAuthPool();
    const cols = await ensureQueryLogColumns(pool);

    const colSet = cols || (await getQueryLogColumns(pool));
    if (!colSet) return;

    const actionCol = colSet.has("action") ? "action" : (colSet.has("event_type") ? "event_type" : null);
    const dbCol = colSet.has("database_name") ? "database_name" : (colSet.has("db_name") ? "db_name" : null);

    const retentionDaysRaw = Number(process.env.RECENT_QUERY_RETENTION_DAYS || 7);
    const retentionDays = Number.isFinite(retentionDaysRaw)
      ? Math.max(1, Math.min(365, Math.floor(retentionDaysRaw)))
      : 7;

    const normalizedQuestion = question ? String(question).trim() : "";

    // De-duplicate: if the same user asks the same question again (same DB + event),
    // update the existing row (so UI shows one card) instead of inserting duplicates.
    const canDedup =
      Boolean(normalizedQuestion) &&
      colSet.has("id") &&
      colSet.has("created_at") &&
      colSet.has("question_text") &&
      colSet.has("user_id") &&
      userId != null;

    if (canDedup) {
      try {
        const whereParts = [
          "user_id = ?",
          "question_text = ?",
          `created_at >= (NOW() - INTERVAL ${retentionDays} DAY)`,
        ];
        const whereParams = [Number(userId), normalizedQuestion];

        if (colSet.has("username")) {
          whereParts.push("username <=> ?");
          whereParams.push(username || null);
        }

        if (dbCol) {
          whereParts.push(`${dbCol} <=> ?`);
          whereParams.push(database || null);
        }
        if (actionCol) {
          whereParts.push(`${actionCol} = ?`);
          whereParams.push(String(action || "run-query"));
        }

        const [existingRows] = await pool.query(
          `SELECT id FROM query_logs WHERE ${whereParts.join(" AND ")} ORDER BY created_at DESC LIMIT 1`,
          whereParams
        );

        const existingId = Array.isArray(existingRows) && existingRows[0] ? existingRows[0].id : null;
        if (existingId) {
          const setParts = ["created_at = NOW()"]; // bump to top
          const setParams = [];

          if (colSet.has("username")) {
            setParts.push("username = ?");
            setParams.push(username || null);
          }
          if (actionCol) {
            setParts.push(`${actionCol} = ?`);
            setParams.push(String(action || "run-query"));
          }
          if (dbCol) {
            setParts.push(`${dbCol} = ?`);
            setParams.push(database || null);
          }
          if (colSet.has("sql_text")) {
            setParts.push("sql_text = ?");
            setParams.push(sql ? String(sql) : null);
          }
          if (colSet.has("row_count")) {
            setParts.push("row_count = ?");
            setParams.push(rowCount == null ? null : Number(rowCount));
          }
          if (colSet.has("execution_time_ms")) {
            setParts.push("execution_time_ms = ?");
            setParams.push(executionTimeMs == null ? null : Number(executionTimeMs));
          }

          await pool.query(
            `UPDATE query_logs SET ${setParts.join(", ")} WHERE id = ?`,
            [...setParams, existingId]
          );
          return;
        }
      } catch {
        // Ignore and fall back to insert.
      }
    }

    const fields = [];
    const params = [];

    if (colSet.has("user_id")) {
      fields.push("user_id");
      params.push(userId || null);
    }
    if (colSet.has("username")) {
      fields.push("username");
      params.push(username || null);
    }
    if (actionCol) {
      fields.push(actionCol);
      params.push(String(action || "run-query"));
    }
    if (dbCol) {
      fields.push(dbCol);
      params.push(database || null);
    }

    if (cols && cols.has("question_text")) {
      fields.push("question_text");
      params.push(normalizedQuestion ? normalizedQuestion : null);
    }
    if (cols && cols.has("sql_text")) {
      fields.push("sql_text");
      params.push(sql ? String(sql) : null);
    }
    if (cols && cols.has("row_count")) {
      fields.push("row_count");
      params.push(rowCount == null ? null : Number(rowCount));
    }

    if (colSet.has("execution_time_ms")) {
      fields.push("execution_time_ms");
      params.push(executionTimeMs == null ? null : Number(executionTimeMs));
    }

    if (!fields.length) return;

    await safeInsert(
      `INSERT INTO query_logs (${fields.join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`,
      params
    );
  } catch {
    // Never throw from audit logging.
  }
}

module.exports = {
  logSecurityEvent,
  logQueryEvent,
};
