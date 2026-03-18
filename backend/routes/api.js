const express = require("express");
const router = express.Router();
const { addDatabase, listDatabases, ensureDatabase, normalizeDbType, removeDatabase } = require("../db/connectionManager");
const { getTables, getSchemaJSON, getTableSampleRows } = require("../schema/schemaReader");
const { detectRelations, detectCrossDatabaseRelations } = require("../relations/relationsDetector");
const { analyzeSchemaWithAI } = require("../ai/groqClient");
const { validateRequired } = require("../middleware/validate");
const { authorizeRoles } = require("../middleware/authorizeRoles");
const { requireScope } = require("../middleware/requireScope");

router.get("/databases", requireScope("db:read"), (req, res) => {
  return res.json({ success: true, databases: listDatabases() });
});

router.post("/add-database", authorizeRoles("admin"), requireScope("db:manage"), async (req, res, next) => {
  try {
    const required = ["type", "host", "port", "database", "user"];
    const missing = validateRequired(req.body, required);
    if (missing.length) {
      return res.status(400).json({ success: false, error: `Missing: ${missing.join(", ")}` });
    }

    const type = normalizeDbType(req.body.type);
    const dbName = req.body.database;
    await addDatabase({
      name: dbName,
      type,
      host: req.body.host,
      port: req.body.port,
      database: req.body.database,
      user: req.body.user,
      password: req.body.password,
    });

    res.json({ success: true, message: "Database added" });
  } catch (err) {
    next(err);
  }
});

// DELETE /api/database/:id
// Removes a stored DB credential and closes pooled connections.
router.delete("/database/:id", authorizeRoles("admin"), requireScope("db:manage"), async (req, res, next) => {
  try {
    const id = String(req.params.id || "").trim();
    if (!id) return res.status(400).json({ success: false, error: "Missing database id" });

    const removed = await removeDatabase(id);
    if (!removed) return res.status(404).json({ success: false, error: "Database not found" });
    return res.json({ success: true, message: "Database removed" });
  } catch (err) {
    next(err);
  }
});

router.get("/tables/:dbname", requireScope("schema:read"), async (req, res, next) => {
  try {
    const dbname = req.params.dbname;
    ensureDatabase(dbname);
    const tables = await getTables(dbname);
    res.json({ success: true, tables });
  } catch (err) {
    next(err);
  }
});

router.get("/schema/:dbname", requireScope("schema:read"), async (req, res, next) => {
  try {
    const dbname = req.params.dbname;
    ensureDatabase(dbname);
    const schema = await getSchemaJSON(dbname);
    res.json({ success: true, schema });
  } catch (err) {
    next(err);
  }
});

router.get("/relations/:dbname", requireScope("schema:read"), async (req, res, next) => {
  try {
    const dbname = req.params.dbname;
    ensureDatabase(dbname);
    const relations = await detectRelations(dbname);
    const crossDatabase = await detectCrossDatabaseRelations(dbname);
    res.json({ success: true, relations, crossDatabase });
  } catch (err) {
    next(err);
  }
});

router.get("/tabledata/:dbname/:table", requireScope("schema:read"), async (req, res, next) => {
  try {
    const dbname = req.params.dbname;
    const table = req.params.table;
    ensureDatabase(dbname);
    const limitParam = req.query.limit;
    const limit = limitParam === "all" ? null : Number(limitParam || 50);
    const rows = await getTableSampleRows(dbname, table, limit);
    res.json({ success: true, rows });
  } catch (err) {
    next(err);
  }
});

router.post("/ai/analyze", requireScope("ai:analyze"), async (req, res, next) => {
  try {
    const bodySelected = req.body.selectedDatabases;
    const legacyDb = req.body.dbname;

    const selectedDatabases = Array.isArray(bodySelected)
      ? bodySelected
      : (legacyDb ? [legacyDb] : []);

    if (!selectedDatabases.length) {
      return res.status(400).json({ success: false, error: "Missing: selectedDatabases" });
    }

    const maxDbs = Number(process.env.AI_MAX_DATABASES || 3);
    const picked = selectedDatabases.slice(0, Math.max(1, maxDbs));

    const maxTables = Number(process.env.AI_MAX_TABLES || 40);
    const maxColsPerTable = Number(process.env.AI_MAX_COLUMNS_PER_TABLE || 40);
    const sampleRowsPerTable = Number(process.env.AI_SAMPLE_ROWS_PER_TABLE || 3);
    const maxRelations = Number(process.env.AI_MAX_RELATIONS || 200);

    const databases = [];
    for (const dbname of picked) {
      ensureDatabase(dbname);

      const schemaFull = await getSchemaJSON(dbname);
      const relationsFull = await detectRelations(dbname);
      const allTables = Object.keys(schemaFull.tables || {});
      const selectedTables = allTables.slice(0, Math.max(1, maxTables));

      const schema = {
        database: schemaFull.database,
        truncated: selectedTables.length < allTables.length,
        totalTables: allTables.length,
        tables: {},
      };
      for (const t of selectedTables) {
        const cols = Array.isArray(schemaFull.tables?.[t]) ? schemaFull.tables[t] : [];
        schema.tables[t] = cols.slice(0, Math.max(1, maxColsPerTable));
      }

      const relations = {
        ...relationsFull,
        relations: Array.isArray(relationsFull.relations)
          ? relationsFull.relations.slice(0, Math.max(1, maxRelations))
          : [],
      };

      const samples = {};
      for (const table of selectedTables) {
        samples[table] = await getTableSampleRows(dbname, table, Math.max(1, sampleRowsPerTable));
      }

      databases.push({ database: dbname, schema, relations, samples });
    }

    const analysis = await analyzeSchemaWithAI({ databases });

    res.json({ success: true, analysis });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
