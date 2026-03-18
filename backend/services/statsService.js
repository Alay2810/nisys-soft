// services/statsService.js

const { getAuthPool } = require("../db/authDb");
const { listDatabases } = require("../db/connectionManager");
const { getTables } = require("../schema/schemaReader");

async function getColumns(pool, tableName) {
  const [rows] = await pool.query(`SHOW COLUMNS FROM \`${tableName}\``);
  return new Set((rows || []).map((r) => r.Field));
}

async function safeScalar(pool, sql, params = [], key = "v") {
  try {
    const [rows] = await pool.query(sql, params);
    const v = rows && rows[0] ? rows[0][key] : 0;
    return Number(v || 0);
  } catch {
    return 0;
  }
}

async function safeRow(pool, sql, params = []) {
  try {
    const [rows] = await pool.query(sql, params);
    return rows && rows[0] ? rows[0] : null;
  } catch {
    return null;
  }
}

async function getAdminStatsSnapshot() {
  const pool = getAuthPool();
  let qCols;
  try {
    qCols = await getColumns(pool, "query_logs");
  } catch {
    qCols = new Set();
  }

  const qDbCol = qCols.has("database_name") ? "database_name" : (qCols.has("db_name") ? "db_name" : null);

  // USER STATS
  const totalUsers = await safeScalar(pool, "SELECT COUNT(*) AS v FROM users");
  const activeUsers = await safeScalar(pool, "SELECT COUNT(*) AS v FROM users WHERE is_active = 1");
  const adminCount = await safeScalar(pool, "SELECT COUNT(*) AS v FROM users WHERE role='admin'");
  const analystCount = await safeScalar(pool, "SELECT COUNT(*) AS v FROM users WHERE role='analyst'");
  const viewerCount = await safeScalar(pool, "SELECT COUNT(*) AS v FROM users WHERE role='viewer'");
  const pendingRequests = await safeScalar(
    pool,
    "SELECT COUNT(*) AS v FROM access_requests WHERE LOWER(status)='pending'"
  );

  // DATABASE STATS
  const dbs = listDatabases();
  const totalConnectedDatabases = dbs.length;
  let totalTablesAcrossDatabases = 0;
  for (const db of dbs) {
    try {
      const tables = await getTables(db);
      totalTablesAcrossDatabases += Array.isArray(tables) ? tables.length : 0;
    } catch {
      // ignore offline/invalid db entries
    }
  }

  // QUERY STATS
  const totalQueries = await safeScalar(pool, "SELECT COUNT(*) AS v FROM query_logs");
  const queriesToday = await safeScalar(
    pool,
    "SELECT COUNT(*) AS v FROM query_logs WHERE DATE(created_at) = CURDATE()"
  );

  const mostActiveUserRow = await safeRow(
    pool,
    "SELECT username, COUNT(*) AS cnt FROM query_logs GROUP BY username ORDER BY cnt DESC LIMIT 1"
  );
  const mostActiveUser = mostActiveUserRow ? (mostActiveUserRow.username || null) : null;

  const mostQueriedDbRow = await safeRow(
    pool,
    qDbCol
      ? `SELECT ${qDbCol} AS db, COUNT(*) AS cnt FROM query_logs GROUP BY ${qDbCol} ORDER BY cnt DESC LIMIT 1`
      : "SELECT NULL AS db, 0 AS cnt"
  );
  const mostQueriedDatabase = mostQueriedDbRow ? (mostQueriedDbRow.db || null) : null;

  // SECURITY STATS
  const failedLoginAttempts = await safeScalar(
    pool,
    "SELECT COUNT(*) AS v FROM security_events WHERE event_type='failed_login'"
  );
  const unauthorizedAttempts = await safeScalar(
    pool,
    "SELECT COUNT(*) AS v FROM security_events WHERE event_type='unauthorized'"
  );

  return {
    userStats: { totalUsers, activeUsers, adminCount, analystCount, viewerCount, pendingRequests },
    databaseStats: { totalConnectedDatabases, totalTablesAcrossDatabases },
    queryStats: { totalQueries, queriesToday, mostActiveUser, mostQueriedDatabase },
    securityStats: { failedLoginAttempts, unauthorizedAttempts },
  };
}

async function getRecentQueryActivity({ limit = 20 }) {
  const pool = getAuthPool();
  const safeLimit = Math.max(1, Math.min(100, Number(limit || 20)));
  try {
    const cols = await getColumns(pool, "query_logs");
    const actionCol = cols.has("action") ? "action" : (cols.has("event_type") ? "event_type" : null);
    const dbCol = cols.has("database_name") ? "database_name" : (cols.has("db_name") ? "db_name" : null);
    const execCol = cols.has("execution_time_ms") ? "execution_time_ms" : null;

    const [rows] = await pool.query(
      `
      SELECT
        COALESCE(u.full_name, u.email, q.username) AS user_name,
        ${actionCol ? `q.${actionCol}` : "NULL"} AS action,
        ${dbCol ? `q.${dbCol}` : "NULL"} AS db,
        ${execCol ? `q.${execCol}` : "NULL"} AS execution_time,
        q.created_at AS timestamp
      FROM query_logs q
      LEFT JOIN users u ON u.id = q.user_id
      ORDER BY q.created_at DESC
      LIMIT ${safeLimit}
      `
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

module.exports = {
  getAdminStatsSnapshot,
  getRecentQueryActivity,
};
