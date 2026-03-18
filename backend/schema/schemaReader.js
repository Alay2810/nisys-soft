const { getClient } = require("../db/connectionManager");

async function getTables(dbname) {
  const client = getClient(dbname);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }

  if (client.type === "postgresql") {
    const rows = await client.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name",
      []
    );
    return rows.map((r) => r.table_name);
  }

  const rows = await client.query(
    "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?",
    [dbname]
  );
  return rows.map((r) => r.TABLE_NAME);
}

async function getColumns(dbname) {
  const client = getClient(dbname);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }

  let rows;
  if (client.type === "postgresql") {
    rows = await client.query(
      "\
      SELECT c.table_name, c.column_name,\
             CASE WHEN pk.column_name IS NOT NULL THEN 'PRI' ELSE '' END AS column_key\
      FROM information_schema.columns c\
      LEFT JOIN (\
        SELECT tc.table_name, kcu.column_name\
        FROM information_schema.table_constraints tc\
        JOIN information_schema.key_column_usage kcu\
          ON tc.constraint_name = kcu.constraint_name\
         AND tc.table_schema = kcu.table_schema\
        WHERE tc.constraint_type = 'PRIMARY KEY'\
          AND tc.table_schema = 'public'\
      ) pk\
        ON pk.table_name = c.table_name AND pk.column_name = c.column_name\
      WHERE c.table_schema = 'public'\
      ORDER BY c.table_name, c.ordinal_position\
      ",
      []
    );
  } else {
    rows = await client.query(
      "SELECT TABLE_NAME, COLUMN_NAME, COLUMN_KEY FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ?",
      [dbname]
    );
  }

  const columns = {};
  for (const row of rows) {
    const tableName = row.TABLE_NAME || row.table_name;
    const columnName = row.COLUMN_NAME || row.column_name;
    const columnKey = row.COLUMN_KEY || row.column_key || "";

    if (!columns[tableName]) columns[tableName] = [];
    columns[tableName].push({
      name: columnName,
      key: columnKey,
    });
  }
  return columns;
}

async function getPrimaryKeys(dbname) {
  const client = getClient(dbname);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }

  let rows;
  if (client.type === "postgresql") {
    rows = await client.query(
      "\
      SELECT tc.table_name, kcu.column_name\
      FROM information_schema.table_constraints tc\
      JOIN information_schema.key_column_usage kcu\
        ON tc.constraint_name = kcu.constraint_name\
       AND tc.table_schema = kcu.table_schema\
      WHERE tc.constraint_type = 'PRIMARY KEY'\
        AND tc.table_schema = 'public'\
      ORDER BY tc.table_name, kcu.ordinal_position\
      ",
      []
    );
  } else {
    rows = await client.query(
      "SELECT TABLE_NAME, COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND COLUMN_KEY = 'PRI'",
      [dbname]
    );
  }

  const pks = {};
  for (const row of rows) {
    const tableName = row.TABLE_NAME || row.table_name;
    const columnName = row.COLUMN_NAME || row.column_name;
    if (!pks[tableName]) pks[tableName] = [];
    pks[tableName].push(columnName);
  }
  return pks;
}

async function getForeignKeys(dbname) {
  const client = getClient(dbname);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }

  let rows;
  if (client.type === "postgresql") {
    rows = await client.query(
      "\
      SELECT\
        tc.table_name,\
        kcu.column_name,\
        ccu.table_name AS referenced_table_name,\
        ccu.column_name AS referenced_column_name\
      FROM information_schema.table_constraints tc\
      JOIN information_schema.key_column_usage kcu\
        ON tc.constraint_name = kcu.constraint_name\
       AND tc.table_schema = kcu.table_schema\
      JOIN information_schema.constraint_column_usage ccu\
        ON ccu.constraint_name = tc.constraint_name\
       AND ccu.table_schema = tc.table_schema\
      WHERE tc.constraint_type = 'FOREIGN KEY'\
        AND tc.table_schema = 'public'\
      ",
      []
    );
  } else {
    rows = await client.query(
      `
      SELECT TABLE_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL
      `,
      [dbname]
    );
  }

  return rows.map((r) => {
    const tableName = r.TABLE_NAME || r.table_name;
    const columnName = r.COLUMN_NAME || r.column_name;
    const refTable = r.REFERENCED_TABLE_NAME || r.referenced_table_name;
    const refCol = r.REFERENCED_COLUMN_NAME || r.referenced_column_name;
    return {
      from: `${tableName}.${columnName}`,
      to: `${refTable}.${refCol}`,
      type: "fk",
    };
  });
}

async function getSchemaJSON(dbname) {
  const columns = await getColumns(dbname);
  const schema = { database: dbname, tables: {} };

  for (const [table, cols] of Object.entries(columns)) {
    schema.tables[table] = cols.map((c) => c.name);
  }

  return schema;
}

async function getTableSampleRows(dbname, table, limit = 50) {
  const client = getClient(dbname);
  if (!client) {
    const err = new Error("Database not registered");
    err.status = 404;
    throw err;
  }
  const tables = await getTables(dbname);
  if (!tables.includes(table)) {
    const err = new Error("Table not found");
    err.status = 404;
    throw err;
  }

  if (client.type === "postgresql") {
    const safeTable = table.replace(/"/g, "");
    if (limit === null) {
      return client.query(`SELECT * FROM "${safeTable}"`, []);
    }
    return client.query(`SELECT * FROM "${safeTable}" LIMIT $1`, [limit]);
  }

  const safeTable = table.replace(/`/g, "");
  if (limit === null) {
    return client.query(`SELECT * FROM \`${safeTable}\``, []);
  }

  return client.query(`SELECT * FROM \`${safeTable}\` LIMIT ?`, [limit]);
}

module.exports = {
  getTables,
  getColumns,
  getPrimaryKeys,
  getForeignKeys,
  getSchemaJSON,
  getTableSampleRows,
};
