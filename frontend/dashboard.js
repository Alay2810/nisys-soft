function getApiOrigin() {
  const origin = window.location && window.location.origin;
  // If we're served from the backend (http/https), always trust the current origin.
  // This prevents a stale/incorrect localStorage apiOrigin from breaking auth.
  if (origin && origin !== "null" && !String(origin).startsWith("file:")) {
    return String(origin).replace(/\/$/, "");
  }

  // Fallback for Live Server / opening HTML directly.
  const saved = localStorage.getItem("apiOrigin");
  if (saved && String(saved).trim()) return String(saved).replace(/\/$/, "");
  return "http://127.0.0.1:4000";
}

const apiOrigin = getApiOrigin();
const apiBase = `${apiOrigin}/api`;

// One-time token handoff support: if redirected to /dashboard?token=... (from a different origin),
// store it under THIS origin and remove it from the URL.
try {
  const params = new URLSearchParams(window.location && window.location.search ? window.location.search : "");
  const urlToken = params.get("token");
  if (urlToken && String(urlToken).trim()) {
    localStorage.setItem("jwt", String(urlToken));
    params.delete("token");
    const newQuery = params.toString();
    const newUrl = `${window.location.pathname}${newQuery ? `?${newQuery}` : ""}${window.location.hash || ""}`;
    window.history.replaceState({}, "", newUrl);
  }
} catch {
  // ignore
}

const token = localStorage.getItem("jwt");

if (!token) {
  window.location.href = `${apiOrigin}/`;
}

function renderDeactivatedScreen() {
  // Requirement: show a blank screen message when the admin deactivates the account.
  document.body.innerHTML = `
    <div style="min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; text-align:center;">
      <div>
        <div style="font-size:18px; font-weight:700;">Admin deactivated your account</div>
      </div>
    </div>
  `;
}

async function fetchWithAuth(url, options) {
  const opts = options ? { ...options } : {};
  const headers = new Headers(opts.headers || {});
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let res;
  try {
    res = await fetch(url, { ...opts, headers });
  } catch (e) {
    // Network-level failure (server down / wrong port / CORS).
    alert(`Cannot reach server at ${apiOrigin}. Start backend: cd backend; node server.js`);
    return null;
  }
  if (res.status === 401) {
    let msg = "";
    try {
      const data = await res.clone().json();
      msg = String(data?.error || "");
    } catch {
      msg = "";
    }

    // If deactivated, show blank screen message instead of redirect.
    if (msg.toLowerCase().includes("inactive")) {
      localStorage.removeItem("jwt");
      renderDeactivatedScreen();
      return null;
    }

    localStorage.removeItem("jwt");
    window.location.href = `${apiOrigin}/`;
    return null;
  }
  return res;
}

function decodeJwt(t) {
  try {
    const parts = String(t || "").split(".");
    if (parts.length < 2) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = base64 + "===".slice((base64.length + 3) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const json = (window.TextDecoder ? new TextDecoder().decode(bytes) : binary);
    return JSON.parse(json);
  } catch {
    return null;
  }
}

const jwtPayload = decodeJwt(token);
const userRole = String(jwtPayload?.role || "").toLowerCase();
const isAdmin = userRole === "admin";
const signedInAs = String(jwtPayload?.username || "").trim();

const dbList = document.getElementById("dbList");
const aiOutput = document.getElementById("aiOutput");
const recentQueriesEl = document.getElementById("recentQueries");

const addDbModal = document.getElementById("addDbModal");
const addDbBtn = document.getElementById("addDbBtn");
const adminPanelBtn = document.getElementById("adminPanelBtn");
const closeDbModal = document.getElementById("closeDbModal");
const saveDbBtn = document.getElementById("saveDbBtn");
const refreshBtn = document.getElementById("refreshBtn");
const analyzeBtn = document.getElementById("analyzeBtn");
const dbType = document.getElementById("dbType");
const dbHost = document.getElementById("dbHost");
const dbPort = document.getElementById("dbPort");
const dbName = document.getElementById("dbName");
const dbUser = document.getElementById("dbUser");
const dbPassword = document.getElementById("dbPassword");

// AI NL -> SQL
const nlQuestion = document.getElementById("nlQuestion");
const genSqlBtn = document.getElementById("genSqlBtn");
const sqlPreview = document.getElementById("sqlPreview");
const runSqlBtn = document.getElementById("runSqlBtn");
const exportBtn = document.getElementById("exportBtn");
const queryMessage = document.getElementById("queryMessage");
const queryResults = document.getElementById("queryResults");
const canExport = userRole === "admin" || userRole === "analyst";

// Selected DBs + table modal
const selectedStrip = document.getElementById("selectedStrip");
const tableModal = document.getElementById("tableModal");
const closeTableModal = document.getElementById("closeTableModal");
const tableModalTitle = document.getElementById("tableModalTitle");
const tableModalBody = document.getElementById("tableModalBody");

// Account settings
const accountBtn = document.getElementById("accountBtn");
const accountModal = document.getElementById("accountModal");
const closeAccountModal = document.getElementById("closeAccountModal");
const accountIdentifier = document.getElementById("accountIdentifier");
const oldPasswordInput = document.getElementById("oldPassword");
const newPasswordInput = document.getElementById("newPassword");
const confirmNewPasswordInput = document.getElementById("confirmNewPassword");
const accountMsg = document.getElementById("accountMsg");
const changePasswordBtn = document.getElementById("changePasswordBtn");

let activeDb = null;
let activeTable = null;
const selectedDbs = new Set();
let lastQuestion = "";

function formatTimestamp(ts) {
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleString();
  } catch {
    return "";
  }
}

function renderRecentQueries(items) {
  if (!recentQueriesEl) return;
  const list = Array.isArray(items) ? items : [];
  if (!list.length) {
    recentQueriesEl.classList.add("muted");
    recentQueriesEl.textContent = "No recent queries yet.";
    return;
  }

  recentQueriesEl.classList.remove("muted");
  recentQueriesEl.innerHTML = "";

  for (const q of list) {
    const action = String(q?.action || "run-query");
    const db = String(q?.database || q?.db || q?.database_name || "-");
    const question = String(q?.question || "").trim();
    const sql = String(q?.sql || "").trim();

    const item = document.createElement("div");
    item.className = "recent-query-item";
    if (sql && db && sql !== "null" && db !== "-") {
      item.style.cursor = "pointer";
      item.title = "Click to run this query again";
      item.addEventListener("click", () => {
        runRecentQuery({ question, sql, database: db });
      });
    }

    const title = document.createElement("div");
    title.className = "recent-query-title";
    title.textContent = question || `${action} · ${db}`;

    const meta = document.createElement("div");
    meta.className = "recent-query-meta";

    const onlyDb = document.createElement("span");
    onlyDb.textContent = db;
    meta.appendChild(onlyDb);
    item.appendChild(title);
    item.appendChild(meta);

    recentQueriesEl.appendChild(item);
  }
}

async function runRecentQuery({ question, sql, database }) {
  if (tableModalTitle) tableModalTitle.textContent = question ? `Recent Query · ${question}` : "Recent Query";
  if (tableModalBody) tableModalBody.textContent = "Running query...";
  openTableModal();

  try {
    const res = await fetchWithAuth(`${apiBase}/run-query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, database, question: question || null }),
    });
    if (!res) return;

    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.success === false) {
      if (tableModalBody) tableModalBody.textContent = (data && data.error) ? data.error : `Failed (HTTP ${res.status})`;
      return;
    }

    renderRowsTable(tableModalBody, data.rows);
    loadRecentQueries();
  } catch (err) {
    if (tableModalBody) tableModalBody.textContent = `Request failed: ${err?.message || err}`;
  }
}

async function loadRecentQueries() {
  if (!recentQueriesEl) return;
  try {
    recentQueriesEl.classList.add("muted");
    recentQueriesEl.textContent = "Loading...";

    const res = await fetchWithAuth(`${apiBase}/recent-queries?limit=12`);
    if (!res) return;
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.success === false) {
      recentQueriesEl.textContent = (data && data.error) ? data.error : `Failed (HTTP ${res.status})`;
      return;
    }

    renderRecentQueries(data.queries);
  } catch (err) {
    recentQueriesEl.classList.add("muted");
    recentQueriesEl.textContent = `Failed to load: ${err?.message || err}`;
  }
}

function getExecutionDatabase() {
  if (activeDb) return activeDb;
  if (selectedDbs && selectedDbs.size === 1) return Array.from(selectedDbs)[0];
  return null;
}

// Role-based UI (UI only; backend always enforces permissions).
if (adminPanelBtn) {
  if (isAdmin) {
    adminPanelBtn.style.display = "block";
    adminPanelBtn.addEventListener("click", () => {
      window.location.href = `${apiOrigin}/admin`;
    });
  } else {
    adminPanelBtn.style.display = "none";
  }
}

if (!isAdmin) {
  // Hide DB management controls for non-admin.
  if (addDbBtn) addDbBtn.style.display = "none";
}
if (exportBtn) {
  exportBtn.disabled = !canExport;
}

function clearAskQueryOutputs() {
  lastQuestion = "";
  if (sqlPreview) sqlPreview.value = "";
  if (queryResults) queryResults.textContent = "Results will appear here.";

  const hasDb = !!getExecutionDatabase() || (selectedDbs && selectedDbs.size > 0);
  if (queryMessage) {
    queryMessage.textContent = hasDb
      ? "Enter a question, then click Generate SQL."
      : "Select a database, enter a question, then click Generate SQL.";
  }

  if (runSqlBtn) runSqlBtn.disabled = true;
  if (exportBtn) exportBtn.disabled = true;
}

function clearAskQueryFields() {
  if (nlQuestion) nlQuestion.value = "";
  clearAskQueryOutputs();
}

// Some browsers restore/autofill previous input values on refresh/back navigation.
// Force-clear to ensure the dashboard opens with an empty question field.
clearAskQueryFields();
setTimeout(clearAskQueryFields, 0);
setTimeout(clearAskQueryFields, 100);
setTimeout(clearAskQueryFields, 500);
window.addEventListener("pageshow", () => {
  clearAskQueryFields();
  setTimeout(clearAskQueryFields, 0);
  setTimeout(clearAskQueryFields, 100);
});

// Requirement: if the user removes/clears the question, also remove the output below.
nlQuestion?.addEventListener("input", () => {
  const q = String(nlQuestion.value || "").trim();
  if (!q) {
    clearAskQueryOutputs();
  }
});

function updateSelectedStrip() {
  if (!selectedStrip) return;
  const selected = selectedDbs.size ? Array.from(selectedDbs).join(", ") : "";
  if (!selected) {
    selectedStrip.textContent = "";
    selectedStrip.classList.add("hidden");
    return;
  }

  selectedStrip.classList.remove("hidden");
  selectedStrip.textContent = `Selected DBs: ${selected}`;
}

function openModal() {
  addDbModal.classList.add("active");
  addDbModal.setAttribute("aria-hidden", "flase");
}

function closeModal() {
  addDbModal.classList.remove("active");
  addDbModal.setAttribute("aria-hidden", "true");
}

addDbBtn.addEventListener("click", openModal);
closeDbModal.addEventListener("click", closeModal);
addDbModal.addEventListener("click", (e) => {
  if (e.target === addDbModal) closeModal();
});

function openTableModal() {
  tableModal?.classList.add("active");
  tableModal?.setAttribute("aria-hidden", "false");
}

function closeTableModalFn() {
  tableModal?.classList.remove("active");
  tableModal?.setAttribute("aria-hidden", "true");
}

closeTableModal?.addEventListener("click", closeTableModalFn);
tableModal?.addEventListener("click", (e) => {
  if (e.target === tableModal) closeTableModalFn();
});

function openAccountModal() {
  accountModal?.classList.add("active");
  accountModal?.setAttribute("aria-hidden", "false");
  if (accountIdentifier) accountIdentifier.textContent = signedInAs || "-";
  if (accountMsg) accountMsg.textContent = "";
}

function closeAccountModalFn() {
  accountModal?.classList.remove("active");
  accountModal?.setAttribute("aria-hidden", "true");
  if (oldPasswordInput) oldPasswordInput.value = "";
  if (newPasswordInput) newPasswordInput.value = "";
  if (confirmNewPasswordInput) confirmNewPasswordInput.value = "";
  if (accountMsg) accountMsg.textContent = "";
}

accountBtn?.addEventListener("click", openAccountModal);
closeAccountModal?.addEventListener("click", closeAccountModalFn);
accountModal?.addEventListener("click", (e) => {
  if (e.target === accountModal) closeAccountModalFn();
});

changePasswordBtn?.addEventListener("click", async () => {
  const oldPassword = String(oldPasswordInput?.value || "");
  const newPassword = String(newPasswordInput?.value || "");
  const confirm = String(confirmNewPasswordInput?.value || "");

  if (accountMsg) accountMsg.textContent = "";
  if (!oldPassword || !newPassword || !confirm) {
    if (accountMsg) accountMsg.textContent = "Please fill all password fields.";
    return;
  }
  if (newPassword.length < 8) {
    if (accountMsg) accountMsg.textContent = "New password must be at least 8 characters.";
    return;
  }
  if (newPassword !== confirm) {
    if (accountMsg) accountMsg.textContent = "New passwords do not match.";
    return;
  }

  try {
    if (changePasswordBtn) {
      changePasswordBtn.disabled = true;
      changePasswordBtn.style.opacity = "0.7";
    }
    if (accountMsg) accountMsg.textContent = "Updating password...";

    const res = await fetchWithAuth("/auth/change-password", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ oldPassword, newPassword }),
    });
    if (!res) return;

    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.success === false) {
      const msg = (data && data.error) ? data.error : `Failed (HTTP ${res.status})`;
      if (accountMsg) accountMsg.textContent = msg;
      return;
    }

    if (accountMsg) accountMsg.textContent = "Password changed successfully.";
    setTimeout(() => {
      closeAccountModalFn();
    }, 500);
  } catch (e) {
    if (accountMsg) accountMsg.textContent = e?.message || String(e);
  } finally {
    if (changePasswordBtn) {
      changePasswordBtn.disabled = false;
      changePasswordBtn.style.opacity = "1";
    }
  }
});

function applyDefaultsForType() {
  const type = (dbType?.value || "mysql").toLowerCase();
  if (!dbHost.value) dbHost.value = "localhost";

  if (type === "postgresql") {
    if (!dbPort.value || dbPort.value === "3306") dbPort.value = "5432";
    if (!dbUser.value || dbUser.value === "root") dbUser.value = "postgres";
  } else {
    if (!dbPort.value || dbPort.value === "5432") dbPort.value = "3306";
  }
}

applyDefaultsForType();
dbType?.addEventListener("change", applyDefaultsForType);

let refreshBusy = false;

async function refreshSchema() {
  if (refreshBusy) return;
  refreshBusy = true;

  const prevText = refreshBtn?.textContent;
  try {
    if (refreshBtn) {
      refreshBtn.disabled = true;
      refreshBtn.style.opacity = "0.7";
      refreshBtn.textContent = "Refreshing...";
    }

    // Show a simple loading state for the DB list too.
    if (dbList) {
      dbList.classList.add("muted");
      dbList.textContent = "Refreshing...";
    }

    // Keep loading visible for at least 3 seconds BEFORE applying the refreshed UI,
    // so Connected Databases refresh matches the button timing.
    await new Promise((r) => setTimeout(r, 3000));

    // If a DB is active, refresh its tables; otherwise refresh the DB list.
    if (activeDb) {
      const container = getDbListItem(activeDb);
      if (container) {
        container.classList.add("muted");
        container.textContent = "Refreshing...";
        await loadTables(activeDb, container);
        container.classList.remove("muted");
      } else {
        await loadDatabases();
      }
    } else {
      await loadDatabases();
    }
  } finally {
    refreshBusy = false;
    if (refreshBtn) {
      refreshBtn.disabled = false;
      refreshBtn.style.opacity = "1";
      refreshBtn.textContent = prevText || "Refresh Schema";
    }

    // Ensure the DB list isn't left muted after a successful refresh.
    dbList?.classList.remove("muted");
  }
}

refreshBtn.addEventListener("click", refreshSchema);

analyzeBtn.addEventListener("click", () => {
  const selected = selectedDbs.size ? Array.from(selectedDbs) : (activeDb ? [activeDb] : []);
  if (selected.length) analyzeWithAI(selected);
});

saveDbBtn.addEventListener("click", async () => {
  applyDefaultsForType();
  const type = (dbType?.value || "mysql").toLowerCase();
  const body = {
    type: dbType?.value || "mysql",
    host: dbHost.value.trim(),
    port: dbPort.value.trim() || (type === "postgresql" ? "5432" : "3306"),
    database: dbName.value.trim(),
    user: dbUser.value.trim(),
    password: dbPassword.value.trim(),
  };

  const res = await fetchWithAuth(`${apiBase}/add-database`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res) return;

  const data = await res.json();
  if (data.success) {
    closeModal();
    await loadDatabases();
  } else {
    alert(data.error || "Failed to add database");
  }
});

async function loadDatabases() {
  const res = await fetchWithAuth(`${apiBase}/databases`);
  if (!res) return;
  const data = await res.json();
  if (!data.success) return;

  dbList.innerHTML = "";
  data.databases.forEach((db) => {
    const item = document.createElement("div");
    item.className = "db-item";
    item.innerHTML = `
      <div class="db-header">
        <input class="db-check" type="checkbox" aria-label="Select database ${db}" />
        <div class="db-name" title="Click to browse tables">${db}</div>
      </div>
      <div class="table-list"></div>
    `;

    const check = item.querySelector(".db-check");
    const name = item.querySelector(".db-name");
    const tableList = item.querySelector(".table-list");

    // Restore checkbox state on re-render
    check.checked = selectedDbs.has(db);

    check.addEventListener("click", (e) => {
      e.stopPropagation();
    });

    check.addEventListener("change", () => {
      if (check.checked) selectedDbs.add(db);
      else selectedDbs.delete(db);
      updateSelectedStrip();
      genSqlBtn.disabled = !(selectedDbs.size || activeDb);

      // Allow analysis without clicking the DB name.
      analyzeBtn.disabled = !(selectedDbs.size || activeDb);
      if (selectedDbs.size) {
        aiOutput.textContent = "Ready to analyze selected database(s). Click Analyze Selected Database.";
      } else if (!activeDb) {
        aiOutput.textContent = "Select a database from the left, then click Analyze.";
      }

      const execDb = getExecutionDatabase();
      const hasSql = String(sqlPreview?.value || "").trim().length > 0;
      runSqlBtn.disabled = !(execDb && hasSql);
      if (exportBtn) exportBtn.disabled = !(canExport && execDb && hasSql);
    });

    name.addEventListener("click", () => {
      activeDb = db;
      analyzeBtn.disabled = !(selectedDbs.size || activeDb);
      aiOutput.textContent = "Ready to analyze. Click Analyze Selected Database.";

      // If nothing is selected yet, auto-select the active DB for AI.
      if (selectedDbs.size === 0) {
        selectedDbs.add(db);
        check.checked = true;
      }

      genSqlBtn.disabled = false;
      runSqlBtn.disabled = !String(sqlPreview.value || "").trim();
      if (exportBtn) exportBtn.disabled = !(canExport && String(sqlPreview.value || "").trim());
      queryMessage.textContent = "Enter a question, then click Generate SQL.";
      updateSelectedStrip();
      loadTables(db, tableList);
    });

    loadTables(db, tableList);

    dbList.appendChild(item);
  });

  updateSelectedStrip();
}

async function loadTables(dbname, container) {
  const res = await fetchWithAuth(`${apiBase}/tables/${dbname}`);
  if (!res) return;
  const data = await res.json();
  if (!data.success) return;

  container.innerHTML = "";
  data.tables.forEach((table) => {
    const t = document.createElement("div");
    t.className = "table-item";
    t.textContent = table;
    t.addEventListener("click", () => {
      activeTable = table;
      loadTableData(dbname, table);
    });
    container.appendChild(t);
  });
}

function getDbListItem(dbname) {
  const items = Array.from(document.querySelectorAll(".db-item"));
  const match = items.find((item) => item.querySelector(".db-name")?.textContent === dbname);
  return match ? match.querySelector(".table-list") : null;
}

function renderRowsTable(containerEl, rows) {
  if (!containerEl) return;
  if (!rows || rows.length === 0) {
    containerEl.textContent = "No rows in this table.";
    return;
  }

  const columns = Object.keys(rows[0]);
  const header = columns.map((c) => `<th>${c}</th>`).join("");
  const body = rows
    .map((row) => {
      const tds = columns.map((c) => `<td>${row[c] ?? ""}</td>`).join("");
      return `<tr>${tds}</tr>`;
    })
    .join("");

  containerEl.innerHTML = `
    <table class="data-table">
      <thead><tr>${header}</tr></thead>
      <tbody>${body}</tbody>
    </table>
  `;
}

function renderQueryResults(columns, rows) {
  if (!rows || rows.length === 0) {
    queryResults.textContent = "No rows returned.";
    return;
  }

  const cols = Array.isArray(columns) && columns.length ? columns : Object.keys(rows[0] || {});
  const header = cols.map((c) => `<th>${c}</th>`).join("");
  const body = rows
    .map((row) => {
      const tds = cols.map((c) => `<td>${row[c] ?? ""}</td>`).join("");
      return `<tr>${tds}</tr>`;
    })
    .join("");

  queryResults.innerHTML = `
    <table class="data-table">
      <thead><tr>${header}</tr></thead>
      <tbody>${body}</tbody>
    </table>
  `;
}

async function analyzeWithAI(selectedDatabases) {
  try {
    const selected = Array.isArray(selectedDatabases)
      ? selectedDatabases
      : (selectedDatabases ? [selectedDatabases] : []);

    if (!selected.length) {
      aiOutput.textContent = "Select a database from the left, then click Analyze.";
      return;
    }

    aiOutput.textContent = `Analyzing ${selected.length} database(s)...`;
    const res = await fetchWithAuth(`${apiBase}/ai/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ selectedDatabases: selected }),
    });
    if (!res) return;
    const data = await res.json();
    aiOutput.textContent = data.analysis || data.error || "No output";
  } catch (err) {
    aiOutput.textContent = `Request failed: ${err.message || err}`;
  }
}

async function generateSQL() {
  if (!activeDb && selectedDbs.size === 0) return;
  const question = (nlQuestion.value || "").trim();
  if (!question) {
    queryMessage.textContent = "Please enter a question.";
    return;
  }

  lastQuestion = question;

  const selected = selectedDbs.size ? Array.from(selectedDbs) : (activeDb ? [activeDb] : []);

  genSqlBtn.disabled = true;
  runSqlBtn.disabled = true;
  queryMessage.textContent = "Generating SQL...";
  queryResults.textContent = "Results will appear here.";

  try {
    const res = await fetchWithAuth(`${apiBase}/ai/generate-sql`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        question,
        selectedDatabases: selected,
        selectedTables: activeTable ? [activeTable] : [],
      }),
    });
    if (!res) return;

    const data = await res.json();
    if (!data.success) {
      queryMessage.textContent = data.error || "Failed to generate SQL";
      return;
    }

    sqlPreview.value = data.sql || "";
    queryMessage.textContent = data.explanation || "SQL generated. Review and click Run Query.";
    runSqlBtn.disabled = !(getExecutionDatabase() && String(sqlPreview.value || "").trim());
    if (exportBtn) exportBtn.disabled = !(canExport && getExecutionDatabase() && String(sqlPreview.value || "").trim());
  } catch (err) {
    queryMessage.textContent = `Request failed: ${err.message || err}`;
  } finally {
    genSqlBtn.disabled = false;
  }
}

async function runQuery() {
  const execDb = getExecutionDatabase();
  if (!execDb) {
    queryMessage.textContent = selectedDbs.size > 1 ? "Select exactly one database to run this query." : "Select a database first.";
    return;
  }
  const sql = (sqlPreview.value || "").trim();
  if (!sql) {
    queryMessage.textContent = "SQL is empty.";
    return;
  }

  const question = String(lastQuestion || (nlQuestion?.value || "")).trim();

  runSqlBtn.disabled = true;
  genSqlBtn.disabled = true;
  queryMessage.textContent = "Running query (read-only, max 500 rows)...";

  try {
    const res = await fetchWithAuth(`${apiBase}/run-query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, database: execDb, question: question || null }),
    });
    if (!res) return;

    const data = await res.json();
    if (!data.success) {
      queryMessage.textContent = data.error || "Query failed";
      return;
    }

    queryMessage.textContent = `Returned ${data.rowCount} rows in ${Math.round(data.executionTimeMs)} ms (limited to 500).`;
    renderQueryResults(data.columns, data.rows);
    loadRecentQueries();
  } catch (err) {
    queryMessage.textContent = `Request failed: ${err.message || err}`;
  } finally {
    genSqlBtn.disabled = false;
    const execDb = getExecutionDatabase();
    const hasSql = String(sqlPreview?.value || "").trim().length > 0;
    runSqlBtn.disabled = !(execDb && hasSql);
    if (exportBtn) exportBtn.disabled = !(canExport && execDb && hasSql);
  }
}

async function exportCsv() {
  if (!canExport) {
    queryMessage.textContent = "Export is not allowed for your role.";
    return;
  }

  const sql = (sqlPreview.value || "").trim();
  if (!sql) {
    queryMessage.textContent = "SQL is empty.";
    return;
  }
  const execDb = getExecutionDatabase();
    const question = String(lastQuestion || (nlQuestion?.value || "")).trim();
  if (!execDb) {
    queryMessage.textContent = selectedDbs.size > 1 ? "Select exactly one database to export." : "Select a database first.";
    return;
  }

  exportBtn.disabled = true;
  queryMessage.textContent = "Exporting CSV...";

  try {
    const res = await fetchWithAuth(`${apiBase}/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ sql, database: execDb, question: question || null }),
    });
    if (!res) return;

    if (!res.ok) {
      const data = await res.json().catch(() => null);
      queryMessage.textContent = (data && data.error) ? data.error : `Export failed (HTTP ${res.status})`;
      return;
    }

    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `export-${execDb}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    queryMessage.textContent = "Export started.";
    loadRecentQueries();
  } catch (err) {
    queryMessage.textContent = `Export failed: ${err.message || err}`;
  } finally {
    exportBtn.disabled = !(canExport && getExecutionDatabase() && String(sqlPreview.value || "").trim());
  }
}

genSqlBtn.addEventListener("click", generateSQL);
runSqlBtn.addEventListener("click", runQuery);
exportBtn?.addEventListener("click", exportCsv);

sqlPreview.addEventListener("input", () => {
  const execDb = getExecutionDatabase();
  runSqlBtn.disabled = !execDb || !String(sqlPreview.value || "").trim();
  if (exportBtn) exportBtn.disabled = !(canExport && execDb && String(sqlPreview.value || "").trim());
});

async function loadTableData(dbname, table) {
  if (tableModalTitle) tableModalTitle.textContent = `${dbname} · ${table}`;
  if (tableModalBody) tableModalBody.textContent = "Loading table data...";
  openTableModal();

  // Avoid loading an unbounded number of rows in the popup.
  const res = await fetchWithAuth(`${apiBase}/tabledata/${dbname}/${table}?limit=200`);
  if (!res) return;
  const data = await res.json();
  if (!data.success) {
    if (tableModalBody) tableModalBody.textContent = data.error || "Failed to load table";
    return;
  }

  renderRowsTable(tableModalBody, data.rows);
}

loadDatabases();
loadRecentQueries();
