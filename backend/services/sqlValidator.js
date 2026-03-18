// services/sqlValidator.js
// Strict, defensive SQL validation for read-only execution.
// This validator is intentionally conservative.

function normalize(sql) {
  return String(sql || "").replace(/\u0000/g, "").trim();
}

function containsDisallowedKeyword(sql) {
  // Block destructive DDL/DML and other risky statements.
  const blocked = [
    "delete",
    "update",
    "insert",
    "drop",
    "truncate",
    "alter",
    "create",
    "replace",
    "merge",
    "grant",
    "revoke",
    "commit",
    "rollback",
    "savepoint",
    "set",
    "use",
    "call",
    "exec",
    "execute",
    "prepare",
    "deallocate",
    "copy", // postgres
    "load_file", // mysql
    "outfile", // mysql SELECT ... INTO OUTFILE
  ];

  // Word-boundary match to reduce false positives.
  const re = new RegExp(`\\b(${blocked.join("|")})\\b`, "i");
  return re.test(sql);
}

function isSelectLike(sql) {
  // Allow "SELECT ..." or "WITH ... SELECT ..." (CTE), but still block disallowed keywords.
  const s = sql.trimStart();
  return /^select\b/i.test(s) || /^with\b/i.test(s);
}

function hasMultipleStatements(sql) {
  // Disallow semicolons anywhere to prevent stacked statements.
  return /;/.test(sql);
}

function hasComments(sql) {
  // Disallow comments to avoid hiding stacked statements.
  return /--|\/\*/.test(sql);
}

function hasSelectInto(sql) {
  // Postgres: SELECT ... INTO new_table
  return /\bselect\b[\s\S]*\binto\b/i.test(sql);
}

function hasForUpdate(sql) {
  // Avoid locks / write-intent.
  return /\bfor\s+update\b/i.test(sql) || /\block\s+in\s+share\s+mode\b/i.test(sql);
}

function validateSQL(inputSql, opts = {}) {
  const maxLength = Number(opts.maxLength || process.env.SQL_MAX_LENGTH || 5000);
  const sql = normalize(inputSql);

  if (!sql) {
    return { isValid: false, error: "SQL is empty" };
  }

  if (sql.length > maxLength) {
    return { isValid: false, error: `SQL too long (max ${maxLength} chars)` };
  }

  if (hasMultipleStatements(sql)) {
    return { isValid: false, error: "Multiple statements are not allowed" };
  }

  if (hasComments(sql)) {
    return { isValid: false, error: "SQL comments are not allowed" };
  }

  if (!isSelectLike(sql)) {
    return { isValid: false, error: "Only SELECT queries are allowed" };
  }

  if (containsDisallowedKeyword(sql)) {
    return { isValid: false, error: "Query contains disallowed keywords" };
  }

  if (hasSelectInto(sql)) {
    return { isValid: false, error: "SELECT INTO is not allowed" };
  }

  if (hasForUpdate(sql)) {
    return { isValid: false, error: "FOR UPDATE / locking queries are not allowed" };
  }

  return { isValid: true };
}

module.exports = { validateSQL };
