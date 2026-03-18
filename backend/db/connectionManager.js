const mysql = require("mysql2/promise");
const { Pool: PgPool } = require("pg");
const { saveCredential, getCredential, listCredentialNames, deleteCredential } = require("./credentialStore");

const pools = new Map();

function normalizeDbType(type) {
  const t = String(type || "mysql").trim().toLowerCase();
  if (t === "mysql") return "mysql";
  if (t === "postgres" || t === "postgresql" || t === "pg") return "postgresql";
  return "mysql";
}

function createPoolForCredential(cred) {
  const type = normalizeDbType(cred.type);
  if (type === "postgresql") {
    const pool = new PgPool({
      host: cred.host,
      port: Number(cred.port || 5432),
      database: cred.database,
      user: cred.user,
      password: cred.password,
      max: 10,
    });
    return { type, pool };
  }

  const pool = mysql.createPool({
    host: cred.host,
    port: Number(cred.port || 3306),
    database: cred.database,
    user: cred.user,
    password: cred.password,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    multipleStatements: false,
  });
  return { type, pool };
}

function wrapClient(type, pool) {
  if (type === "postgresql") {
    return {
      type,
      raw: pool,
      async query(sql, params) {
        const result = await pool.query(sql, params);
        return result.rows;
      },
    };
  }

  return {
    type,
    raw: pool,
    async query(sql, params) {
      const [rows] = await pool.query(sql, params);
      return rows;
    },
  };
}

async function addDatabase({ name, type, host, port, database, user, password }) {
  const dbType = normalizeDbType(type);
  const config = { type: dbType, host, port, database, user, password };
  saveCredential(name, config);

  const { type: createdType, pool } = createPoolForCredential(config);
  const client = wrapClient(createdType, pool);
  await client.query("SELECT 1");
  pools.set(name, client);
}

function ensureDatabase(name) {
  if (!pools.has(name)) {
    const cred = getCredential(name);
    if (!cred) {
      const err = new Error("Database not registered");
      err.status = 404;
      throw err;
    }
  }
}

function getClient(name) {
  if (pools.has(name)) return pools.get(name);
  const cred = getCredential(name);
  if (!cred) return null;

  const { type, pool } = createPoolForCredential({
    ...cred,
    type: normalizeDbType(cred.type),
  });
  const client = wrapClient(type, pool);
  pools.set(name, client);
  return client;
}

function listDatabases() {
  return Array.from(new Set([...pools.keys(), ...listCredentialNames()]));
}

async function removeDatabase(name) {
  const key = String(name || "").trim();
  if (!key) return false;

  // Close pooled connections if present.
  if (pools.has(key)) {
    const client = pools.get(key);
    pools.delete(key);
    try {
      if (client?.type === "postgresql") {
        await client.raw.end();
      } else {
        await client.raw.end();
      }
    } catch {
      // ignore
    }
  }

  // Remove persisted credentials.
  const deleted = deleteCredential(key);
  return deleted;
}

module.exports = {
  addDatabase,
  getClient,
  listDatabases,
  ensureDatabase,
  normalizeDbType,
  removeDatabase,
};
