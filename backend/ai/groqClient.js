const GROQ_API_KEY = process.env.GROQ_API_KEY;
const GROQ_MODEL = process.env.GROQ_MODEL || "llama3-70b-8192";
const GROQ_MAX_TOKENS = Number(process.env.GROQ_MAX_TOKENS || 900);
const GROQ_MAX_PROMPT_CHARS = Number(process.env.GROQ_MAX_PROMPT_CHARS || 22000);

async function getFetch() {
  if (global.fetch) return global.fetch;
  const mod = await import("node-fetch");
  return mod.default;
}

function buildSinglePrompt({ database, schema, relations, samples }) {
  const maxTables = Number(process.env.AI_MAX_TABLES || 40);
  const maxColsPerTable = Number(process.env.AI_MAX_COLUMNS_PER_TABLE || 40);
  const sampleRowsPerTable = Number(process.env.AI_SAMPLE_ROWS_PER_TABLE || 3);

  const tableNames = Object.keys(schema?.tables || {});
  const totalTables = Number(schema?.totalTables || tableNames.length);
  const isTruncated = Boolean(schema?.truncated);

  const lines = [];
  lines.push("You are a data analyst.");
  lines.push("");
  lines.push(`Database: ${database}`);
  lines.push("");
  lines.push(`Tables: showing ${tableNames.length} of ${totalTables}${isTruncated ? " (truncated)" : ""}`);
  lines.push(`Columns per table: up to ${maxColsPerTable}`);
  lines.push(`Sample rows per table: up to ${sampleRowsPerTable}`);
  lines.push("");
  lines.push("Schema summary:");

  for (const t of tableNames.slice(0, Math.max(1, maxTables))) {
    const cols = Array.isArray(schema.tables[t]) ? schema.tables[t] : [];
    const shown = cols.slice(0, Math.max(1, maxColsPerTable));
    const suffix = cols.length > shown.length ? ` …(+${cols.length - shown.length} more)` : "";
    lines.push(`- ${t}: ${shown.join(", ")}${suffix}`);
  }

  const rels = Array.isArray(relations?.relations) ? relations.relations : [];
  lines.push("");
  lines.push(`Relations: showing ${rels.length}`);
  for (const r of rels.slice(0, 200)) {
    const from = r.from || "";
    const to = r.to || "";
    const type = r.type || "";
    const confidence = r.confidence ? ` (${r.confidence})` : "";
    lines.push(`- ${from} -> ${to} [${type}]${confidence}`);
  }

  lines.push("");
  lines.push("Sample rows (trimmed):");
  for (const t of tableNames.slice(0, Math.max(1, maxTables))) {
    const rows = Array.isArray(samples?.[t]) ? samples[t] : [];
    if (!rows.length) continue;
    lines.push(`${t}:`);
    for (const row of rows.slice(0, Math.max(1, sampleRowsPerTable))) {
      lines.push(`- ${compactRow(row)}`);
    }
  }

  lines.push("");
  lines.push("Tasks:");
  lines.push("- Summarize each table (purpose + key columns)");
  lines.push("- Describe relationships between tables");
  lines.push("- Highlight any inferred relations");
  lines.push("");
  lines.push("Constraints:");
  lines.push("- Do NOT include SQL queries or code examples");
  lines.push("- Provide concise bullet points only");

  return truncate(lines.join("\n"), GROQ_MAX_PROMPT_CHARS);
}

function buildMultiPrompt({ databases }) {
  const maxTables = Number(process.env.AI_MAX_TABLES || 40);
  const maxColsPerTable = Number(process.env.AI_MAX_COLUMNS_PER_TABLE || 40);
  const sampleRowsPerTable = Number(process.env.AI_SAMPLE_ROWS_PER_TABLE || 3);

  const dbs = Array.isArray(databases) ? databases : [];
  const lines = [];
  lines.push("You are a data analyst.");
  lines.push("");
  lines.push(`Databases selected: ${dbs.length}`);
  lines.push(`Tables per database: up to ${maxTables}`);
  lines.push(`Columns per table: up to ${maxColsPerTable}`);
  lines.push(`Sample rows per table: up to ${sampleRowsPerTable}`);

  for (const db of dbs) {
    const database = db?.database || "";
    const schema = db?.schema || {};
    const relations = db?.relations || {};
    const samples = db?.samples || {};

    const tableNames = Object.keys(schema?.tables || {});
    const totalTables = Number(schema?.totalTables || tableNames.length);
    const isTruncated = Boolean(schema?.truncated);

    lines.push("");
    lines.push("---");
    lines.push(`Database: ${database}`);
    lines.push(`Tables: showing ${tableNames.length} of ${totalTables}${isTruncated ? " (truncated)" : ""}`);
    lines.push("Schema summary:");
    for (const t of tableNames.slice(0, Math.max(1, maxTables))) {
      const cols = Array.isArray(schema.tables?.[t]) ? schema.tables[t] : [];
      const shown = cols.slice(0, Math.max(1, maxColsPerTable));
      const suffix = cols.length > shown.length ? ` …(+${cols.length - shown.length} more)` : "";
      lines.push(`- ${t}: ${shown.join(", ")}${suffix}`);
    }

    const rels = Array.isArray(relations?.relations) ? relations.relations : [];
    lines.push("");
    lines.push(`Relations: showing ${rels.length}`);
    for (const r of rels.slice(0, 200)) {
      const from = r.from || "";
      const to = r.to || "";
      const type = r.type || "";
      const confidence = r.confidence ? ` (${r.confidence})` : "";
      lines.push(`- ${from} -> ${to} [${type}]${confidence}`);
    }

    lines.push("");
    lines.push("Sample rows (trimmed):");
    for (const t of tableNames.slice(0, Math.max(1, maxTables))) {
      const rows = Array.isArray(samples?.[t]) ? samples[t] : [];
      if (!rows.length) continue;
      lines.push(`${t}:`);
      for (const row of rows.slice(0, Math.max(1, sampleRowsPerTable))) {
        lines.push(`- ${compactRow(row)}`);
      }
    }
  }

  lines.push("");
  lines.push("Tasks:");
  lines.push("- For each database: summarize tables (purpose + key columns) and relationships");
  lines.push("- Compare databases: identify likely join keys across databases by name/value patterns (note: cross-database foreign keys may not exist)");
  lines.push("- List any shared entities (e.g., user/customer/product/order) and where they live");
  lines.push("");
  lines.push("Constraints:");
  lines.push("- Do NOT include SQL queries or code examples");
  lines.push("- Provide concise bullet points only");

  return truncate(lines.join("\n"), GROQ_MAX_PROMPT_CHARS);
}

function truncate(text, maxChars) {
  const s = String(text || "");
  if (!maxChars || s.length <= maxChars) return s;
  return s.slice(0, Math.max(0, maxChars - 120)) + "\n\n[TRUNCATED: input exceeded size limits]";
}

function compactRow(row) {
  const maxKeys = Number(process.env.AI_MAX_ROW_KEYS || 25);
  const maxValChars = Number(process.env.AI_MAX_VALUE_CHARS || 120);
  if (!row || typeof row !== "object") return String(row);

  const keys = Object.keys(row).slice(0, Math.max(1, maxKeys));
  const out = {};
  for (const k of keys) {
    let v = row[k];
    if (v === null || v === undefined) {
      out[k] = v;
      continue;
    }
    if (typeof v === "object") {
      const json = JSON.stringify(v);
      out[k] = json.length > maxValChars ? json.slice(0, maxValChars) + "…" : json;
      continue;
    }
    const s = String(v);
    out[k] = s.length > maxValChars ? s.slice(0, maxValChars) + "…" : s;
  }
  const json = JSON.stringify(out);
  return json.length > 2000 ? json.slice(0, 2000) + "…" : json;
}

async function analyzeSchemaWithAI(input) {
  if (!GROQ_API_KEY) {
    return "GROQ_API_KEY not set. Add it to your .env to enable AI analysis.";
  }

  const fetchFn = await getFetch();
  const prompt = Array.isArray(input?.databases)
    ? buildMultiPrompt({ databases: input.databases })
    : buildSinglePrompt({
        database: input?.database,
        schema: input?.schema,
        relations: input?.relations,
        samples: input?.samples,
      });

  async function callGroq(promptText, maxTokens) {
    const response = await fetchFn("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          { role: "system", content: "You are a helpful data intelligence assistant." },
          { role: "user", content: promptText },
        ],
        temperature: 0.2,
        max_tokens: maxTokens,
      }),
    });

    const raw = await response.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }

    return { response, raw, data };
  }

  const first = await callGroq(prompt, GROQ_MAX_TOKENS);
  if (!first.response.ok) {
    const errMsg = first.data?.error?.message || first.raw || "Groq request failed";

    // Auto-retry once when Groq complains about context length.
    if (
      first.response.status === 400 &&
      /reduce the length|context length|too large|tokens/i.test(String(errMsg))
    ) {
      const retryPrompt = truncate(prompt, Math.min(10000, GROQ_MAX_PROMPT_CHARS));
      const retryTokens = Math.min(600, GROQ_MAX_TOKENS);
      const second = await callGroq(retryPrompt, retryTokens);
      if (!second.response.ok) {
        const err2 = second.data?.error?.message || second.raw || "Groq request failed";
        return `Groq API error (${second.response.status}): ${err2}`;
      }

      const content2 = second.data?.choices?.[0]?.message?.content;
      if (content2) return content2;
      if (second.raw) return `Empty response. Raw: ${second.raw}`;
      return "Empty response from Groq";
    }

    return `Groq API error (${first.response.status}): ${errMsg}`;
  }

  const content = first.data?.choices?.[0]?.message?.content;
  if (content) return content;
  if (first.raw) return `Empty response. Raw: ${first.raw}`;
  return "Empty response from Groq";
}

module.exports = {
  analyzeSchemaWithAI,
};
