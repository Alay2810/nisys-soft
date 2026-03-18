const mysql = require("mysql2/promise");

let pool;

function getAuthPool() {
  if (pool) return pool;

  const host = process.env.AUTH_DB_HOST || "localhost";
  const port = Number(process.env.AUTH_DB_PORT || 3306);
  const database = process.env.AUTH_DB_NAME || "loan_platform";
  const user = process.env.AUTH_DB_USER || "root";
  const password = process.env.AUTH_DB_PASSWORD || "";

  pool = mysql.createPool({
    host,
    port,
    database,
    user,
    password,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    multipleStatements: false,
  });

  return pool;
}

module.exports = { getAuthPool };
