const { getTables, getColumns, getPrimaryKeys, getForeignKeys } = require("../schema/schemaReader");
const { listDatabases } = require("../db/connectionManager");

function normalizeName(name) {
  if (name.endsWith("s")) return name.slice(0, -1);
  return name;
}

function guessRelation(column, tables) {
  if (!column.endsWith("_id")) return null;
  const base = normalizeName(column.replace(/_id$/, ""));
  for (const table of tables) {
    const t = normalizeName(table);
    if (t === base) return table;
  }
  return null;
}

async function detectRelations(dbname) {
  const tables = await getTables(dbname);
  const columns = await getColumns(dbname);
  const pks = await getPrimaryKeys(dbname);
  const fkRelations = await getForeignKeys(dbname);

  const relations = [...fkRelations];

  for (const table of tables) {
    const cols = columns[table] || [];
    for (const col of cols) {
      const targetTable = guessRelation(col.name, tables);
      if (!targetTable) continue;
      const targetPk = (pks[targetTable] || ["id"])[0];
      const from = `${table}.${col.name}`;
      const to = `${targetTable}.${targetPk}`;
      if (!relations.find((r) => r.from === from && r.to === to)) {
        relations.push({ from, to, type: "heuristic", confidence: "medium" });
      }
    }
  }

  return { relations };
}

async function detectCrossDatabaseRelations(dbname) {
  const databases = listDatabases().filter((d) => d !== dbname);
  const sourceTables = await getTables(dbname);
  const sourceColumns = await getColumns(dbname);
  const suggestions = [];

  for (const otherDb of databases) {
    const otherTables = await getTables(otherDb);
    for (const table of sourceTables) {
      const cols = sourceColumns[table] || [];
      for (const col of cols) {
        const targetTable = guessRelation(col.name, otherTables);
        if (!targetTable) continue;
        suggestions.push({
          from: `${dbname}.${table}.${col.name}`,
          to: `${otherDb}.${targetTable}.id`,
          type: "suggested",
        });
      }
    }
  }

  return { relations: suggestions };
}

module.exports = {
  detectRelations,
  detectCrossDatabaseRelations,
};
