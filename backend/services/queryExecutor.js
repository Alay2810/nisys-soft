// services/queryExecutor.js
// Executes validated SELECT queries safely with hard row limits.

const { ensureDatabase, getClient } = require("../db/connectionManager");
const { validateSQL } = require("./sqlValidator");

function enforceLimit(sql, limit) {
  const safeLimit = Number(limit || 500);
  const s = String(sql || "").trim();

  // If there is an existing LIMIT, keep it if <= safeLimit.
  const limitMatch = s.match(/\blimit\s+(\d+)\b/i);
  if (limitMatch) {
    const existing = Number(limitMatch[1]);
    if (!Number.isNaN(existing) && existing > 0 && existing <= safeLimit) {
      return s;
    }
  }

  // If there is no LIMIT, append one (works for SELECT and WITH..SELECT).
  if (!limitMatch) {
    return `${s} LIMIT ${safeLimit}`;
  }

  // Existing LIMIT is larger/unknown: wrap to enforce the cap.
  return `SELECT * FROM ( ${s} ) AS _q LIMIT ${safeLimit}`;
}

async function executeSelect({ sql, database, maxRows = 500 }) {
  ensureDatabase(database);

  const validation = validateSQL(sql);
  if (!validation.isValid) {
    const err = new Error(validation.error || "Invalid SQL");
    err.status = 400;
    throw err;
  }

  const client = getClient(database);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }

  const limitedSql = enforceLimit(sql, maxRows);

  const start = process.hrtime.bigint();
  try {
    if (client.type === "postgresql") {
      const result = await client.raw.query(limitedSql);
      const end = process.hrtime.bigint();
      const executionTimeMs = Number(end - start) / 1e6;

      const columns = Array.isArray(result.fields)
        ? result.fields.map((f) => f.name)
        : (result.rows && result.rows[0] ? Object.keys(result.rows[0]) : []);

      return {
        columns,
        rows: result.rows || [],
        rowCount: Number(result.rowCount || (result.rows ? result.rows.length : 0)),
        executionTimeMs,
      };
    }

    const [rows, fields] = await client.raw.query(limitedSql);
    const end = process.hrtime.bigint();
    const executionTimeMs = Number(end - start) / 1e6;

    const columns = Array.isArray(fields)
      ? fields.map((f) => f.name)
      : (rows && rows[0] ? Object.keys(rows[0]) : []);

    return {
      columns,
      rows: rows || [],
      rowCount: Array.isArray(rows) ? rows.length : 0,
      executionTimeMs,
    };
  } catch (e) {
    const err = new Error(e?.message || "Query execution failed");
    err.status = 500;
    throw err;
  }
}

module.exports = { executeSelect };
