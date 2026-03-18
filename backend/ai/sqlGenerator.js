// ai/sqlGenerator.js
// Natural language -> SQL (SELECT-only) using Groq, with strict output rules.

const { getSchemaJSON } = require("../schema/schemaReader");
const { detectRelations } = require("../relations/relationsDetector");
const { ensureDatabase, getClient } = require("../db/connectionManager");
const { validateSQL } = require("../services/sqlValidator");

const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || "llama3-70b-8192";
const GROQ_MAX_TOKENS = Number(process.env.GROQ_SQL_MAX_TOKENS || 700);
const GROQ_MAX_PROMPT_CHARS = Number(process.env.GROQ_SQL_MAX_PROMPT_CHARS || 18000);

async function getFetch() {
  if (global.fetch) return global.fetch;
  const mod = await import("node-fetch");
  return mod.default;
}

function truncate(text, maxChars) {
  const s = String(text || "");
  if (!maxChars || s.length <= maxChars) return s;
  return s.slice(0, Math.max(0, maxChars - 120)) + "\n\n[TRUNCATED]";
}

function buildCompactSchema(schemaFull, selectedTables) {
  const maxTables = Number(process.env.SQL_AI_MAX_TABLES || 50);
  const maxCols = Number(process.env.SQL_AI_MAX_COLUMNS_PER_TABLE || 40);

  const allTables = Object.keys(schemaFull.tables || {});
  const chosen = (Array.isArray(selectedTables) && selectedTables.length)
    ? selectedTables.filter((t) => allTables.includes(t))
    : allTables;

  const finalTables = chosen.slice(0, Math.max(1, maxTables));
  const schema = {
    database: schemaFull.database,
    truncated: finalTables.length < chosen.length || chosen.length < allTables.length,
    totalTables: allTables.length,
    tables: {},
  };

  for (const t of finalTables) {
    const cols = Array.isArray(schemaFull.tables?.[t]) ? schemaFull.tables[t] : [];
    schema.tables[t] = cols.slice(0, Math.max(1, maxCols));
  }

  return schema;
}

function buildPrompt({ question, schemasByDb, relationsByDb }) {
  const system = [
    "You are a SQL generator for a read-only enterprise data platform.",
    "You must generate ONLY a single SELECT query.",
    "Never generate DELETE, UPDATE, INSERT, DROP, ALTER, TRUNCATE, CREATE.",
    "Do not include semicolons.",
    "Use the provided schema strictly.",
    "Use joins based on relations when appropriate.",
    "Use table aliases.",
    "Avoid SELECT *; pick explicit columns.",
    "Return ONLY valid JSON with keys: sql, explanation.",
    "The sql value must be a single SELECT statement.",
  ].join(" ");

  const userPayload = {
    question,
    schemasByDb,
    relationsByDb,
    outputFormat: { sql: "SELECT ...", explanation: "short" },
  };

  const user = truncate(
    "Generate SQL for this request.\n\n" + JSON.stringify(userPayload),
    GROQ_MAX_PROMPT_CHARS
  );

  return { system, user };
}

function tryParseJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    // Try to salvage a JSON object from mixed output.
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const slice = text.slice(start, end + 1);
      try {
        return JSON.parse(slice);
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function generateSQL({ question, selectedDatabases, selectedTables }) {
  if (!GROQ_API_KEY) {
    const err = new Error("GROQ_API_KEY not set");
    err.status = 503;
    throw err;
  }

  const q = String(question || "").trim();
  if (!q) {
    const err = new Error("Missing question");
    err.status = 400;
    throw err;
  }

  const dbs = Array.isArray(selectedDatabases) ? selectedDatabases.filter(Boolean) : [];
  if (!dbs.length) {
    const err = new Error("No database selected");
    err.status = 400;
    throw err;
  }

  // Ensure selected DBs exist/are registered.
  for (const db of dbs) {
    ensureDatabase(db);
    // Make sure we can connect (fail fast on bad creds)
    const client = getClient(db);
    if (!client) {
      const err = new Error("Database not registered");
      err.status = 404;
      throw err;
    }
    await client.query("SELECT 1", []);
  }

  const schemasByDb = {};
  const relationsByDb = {};

  for (const db of dbs) {
    const schemaFull = await getSchemaJSON(db);
    schemasByDb[db] = buildCompactSchema(schemaFull, selectedTables);

    const relations = await detectRelations(db);
    relationsByDb[db] = {
      relations: Array.isArray(relations.relations) ? relations.relations.slice(0, 250) : [],
    };
  }

  const { system, user } = buildPrompt({
    question: q,
    schemasByDb,
    relationsByDb,
  });

  const fetchFn = await getFetch();
  const response = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${GROQ_API_KEY}`,
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      temperature: 0.1,
      max_tokens: GROQ_MAX_TOKENS,
    }),
  });

  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    data = null;
  }

  if (!response.ok) {
    const msg = data?.error?.message || raw || "Groq request failed";
    const err = new Error(`Groq API error (${response.status}): ${msg}`);
    err.status = 502;
    throw err;
  }

  const content = data?.choices?.[0]?.message?.content;
  const parsed = tryParseJson(content);
  if (!parsed || !parsed.sql) {
    const err = new Error("AI did not return valid JSON with sql");
    err.status = 502;
    throw err;
  }

  const sql = String(parsed.sql || "").trim();
  const explanation = String(parsed.explanation || "").trim();

  const validation = validateSQL(sql);
  if (!validation.isValid) {
    const err = new Error(`AI generated unsafe SQL: ${validation.error}`);
    err.status = 502;
    throw err;
  }

  // Multi-DB placeholder: execution endpoint runs against a single connection.
  // If multiple DBs were selected, we keep the SQL but add a warning in explanation.
  const finalExplanation = dbs.length > 1
    ? (explanation
      ? `${explanation}\n\nNote: Multiple databases were selected. This platform currently executes queries against one database connection at a time.`
      : "Note: Multiple databases were selected. This platform currently executes queries against one database connection at a time.")
    : explanation;

  return { sql, explanation: finalExplanation };
}

module.exports = { generateSQL };
