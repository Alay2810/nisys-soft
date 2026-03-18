function getApiOrigin() {
  const origin = window.location && window.location.origin;
  // If we're served from the backend (http/https), always trust the current origin.
  // This prevents a stale/incorrect localStorage apiOrigin from breaking auth.
  if (origin && origin !== "null" && !String(origin).startsWith("file:")) {
    return String(origin).replace(/\/$/, "");
  }

  const saved = localStorage.getItem("apiOrigin");
  if (saved && String(saved).trim()) return String(saved).replace(/\/$/, "");
  return "http://127.0.0.1:4000";
}

const apiOrigin = getApiOrigin();
const apiBase = `${apiOrigin}/api/admin`;

// One-time token handoff support: if navigated to /admin?token=... (from a different origin),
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

const payload = decodeJwt(token);
const role = String(payload?.role || "").toLowerCase();
const isAdmin = role === "admin";

const accessDeniedEl = document.getElementById("accessDenied");
const loadingEl = document.getElementById("loading");
const errorEl = document.getElementById("error");
const errorMsgEl = document.getElementById("errorMsg");
const retryBtn = document.getElementById("retryBtn");
const contentEl = document.getElementById("content");
const statsGrid = document.getElementById("statsGrid");
const requestsBody = document.getElementById("requestsBody");
const usersBody = document.getElementById("usersBody");

document.getElementById("backBtn")?.addEventListener("click", () => {
  window.location.href = `${apiOrigin}/dashboard`;
});

function show(el) {
  if (el) el.style.display = "block";
}
function hide(el) {
  if (el) el.style.display = "none";
}

function setState(state, message) {
  hide(accessDeniedEl);
  hide(loadingEl);
  hide(errorEl);
  hide(contentEl);

  if (state === "denied") show(accessDeniedEl);
  if (state === "loading") show(loadingEl);
  if (state === "error") {
    if (errorMsgEl) errorMsgEl.textContent = message || "Request failed";
    show(errorEl);
  }
  if (state === "content") show(contentEl);
}

function makeStatCard(label, value) {
  const card = document.createElement("div");
  card.className = "stat-card";
  card.innerHTML = `
    <div class="stat-label">${label}</div>
    <div class="stat-value">${value}</div>
  `;
  return card;
}

function formatMs(v) {
  if (v === null || v === undefined || v === "") return "-";
  const n = Number(v);
  if (Number.isNaN(n)) return String(v);
  return `${n.toFixed(1)} ms`;
}

function toWhatsAppNumber(raw) {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, "");
  if (!digits) return null;

  // Some users enter international prefixes like 0091...
  if (digits.startsWith("00") && digits.length > 2) {
    digits = digits.slice(2);
  }

  // Force +91 (India) formatting for WhatsApp link.
  // Accept:
  // - 10 digits: 9313771017
  // - 11 digits with leading 0: 09313771017
  // - 12 digits with country code: 919313771017
  // - With plus/spaces/dashes: +91 93137 71017

  if (digits.length === 11 && digits.startsWith("0")) {
    digits = digits.slice(1);
  }

  // Handle: +91 0XXXXXXXXXX -> 910XXXXXXXXXX
  if (digits.length === 13 && digits.startsWith("91") && digits[2] === "0") {
    digits = `91${digits.slice(3)}`;
  }

  if (digits.length === 10) {
    return `91${digits}`;
  }

  if (digits.length === 12 && digits.startsWith("91")) {
    return digits;
  }

  return null;
}

function buildWhatsAppUrl({ phone, message }) {
  const waNumber = toWhatsAppNumber(phone);
  if (!waNumber) {
    alert("Invalid phone number. Enter 10-digit Indian number or +91xxxxxxxxxx (e.g. 9313771017 or +919313771017)." );
    return null;
  }
  return `https://wa.me/${waNumber}?text=${encodeURIComponent(message)}`;
}

function openWhatsAppChat(url, popupWindow) {
  if (!url) return;
  if (popupWindow && !popupWindow.closed) {
    try {
      popupWindow.location.href = url;
      return;
    } catch {
      // fall back below
    }
  }

  const w = window.open(url, "_blank", "noopener,noreferrer");
  if (!w) {
    // Popup blocked: navigate in same tab as a fallback.
    window.location.href = url;
  }
}

async function fetchJson(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (e) {
    throw new Error(`Cannot reach server at ${apiOrigin}. Start backend: cd backend; node server.js`);
  }
  if (res.status === 401) {
    localStorage.removeItem("jwt");
    window.location.href = `${apiOrigin}/`;
    return;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    const msg = (data && data.error) ? data.error : `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function patchJson(url, body) {
  let res;
  try {
    res = await fetch(url, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body || {}),
    });
  } catch (e) {
    throw new Error(`Cannot reach server at ${apiOrigin}. Start backend: cd backend; node server.js`);
  }
  if (res.status === 401) {
    localStorage.removeItem("jwt");
    window.location.href = `${apiOrigin}/`;
    return;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    const msg = (data && data.error) ? data.error : `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function deleteJson(url) {
  let res;
  try {
    res = await fetch(url, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (e) {
    throw new Error(`Cannot reach server at ${apiOrigin}. Start backend: cd backend; node server.js`);
  }
  if (res.status === 401) {
    localStorage.removeItem("jwt");
    window.location.href = `${apiOrigin}/`;
    return;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    const msg = (data && data.error) ? data.error : `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function postJson(url, body) {
  let res;
  try {
    res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body || {}),
    });
  } catch (e) {
    throw new Error(`Cannot reach server at ${apiOrigin}. Start backend: cd backend; node server.js`);
  }
  if (res.status === 401) {
    localStorage.removeItem("jwt");
    window.location.href = `${apiOrigin}/`;
    return;
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !data || data.success === false) {
    const msg = (data && data.error) ? data.error : `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function loadDashboard() {
  if (!isAdmin) {
    setState("denied");
    return;
  }

  setState("loading");
  try {
    const statsRes = await fetchJson(`${apiBase}/stats`);
    const requestsRes = await fetchJson(`${apiBase}/access-requests?status=pending&limit=50`);
    const usersRes = await fetchJson(`${apiBase}/users?status=all&limit=200`);

    const s = statsRes.stats || {};
    const userStats = s.userStats || {};
    const dbStats = s.databaseStats || {};
    const queryStats = s.queryStats || {};
    const secStats = s.securityStats || {};

    statsGrid.innerHTML = "";
    statsGrid.appendChild(makeStatCard("Total Users", userStats.totalUsers ?? 0));
    statsGrid.appendChild(makeStatCard("Active Users", userStats.activeUsers ?? 0));
    statsGrid.appendChild(makeStatCard("Pending Requests", userStats.pendingRequests ?? 0));
    statsGrid.appendChild(makeStatCard("Total Databases", dbStats.totalConnectedDatabases ?? 0));
    // Intentionally not shown in UI: Total Queries, Failed Logins

    const users = Array.isArray(usersRes.users) ? usersRes.users : [];
    if (usersBody) {
      usersBody.innerHTML = "";
      for (const u of users) {
        const tr = document.createElement("tr");

        const roleSelect = document.createElement("select");
        roleSelect.innerHTML = `
          <option value="admin">admin</option>
          <option value="analyst">analyst</option>
          <option value="viewer">viewer</option>
        `;
        const currentRole = String(u.role || "viewer").toLowerCase();
        roleSelect.value = (currentRole === "admin" || currentRole === "analyst" || currentRole === "viewer") ? currentRole : "viewer";
        roleSelect.style.padding = "8px";
        roleSelect.style.borderRadius = "8px";
        roleSelect.style.border = "1px solid var(--panel-border)";

        const saveBtn = document.createElement("button");
        saveBtn.className = "btn primary";
        saveBtn.textContent = "Save";
        saveBtn.style.marginBottom = "0";
        saveBtn.addEventListener("click", async () => {
          try {
            saveBtn.disabled = true;
            await patchJson(`${apiBase}/users/${u.id}`, { role: roleSelect.value });
            alert("Role updated.");
            loadDashboard();
          } catch (e) {
            alert(e?.message || String(e));
          } finally {
            saveBtn.disabled = false;
          }
        });

        const toggleBtn = document.createElement("button");
        toggleBtn.className = u.is_active ? "btn secondary" : "btn primary";
        toggleBtn.textContent = u.is_active ? "Deactivate" : "Activate";
        toggleBtn.style.marginBottom = "0";
        toggleBtn.addEventListener("click", async () => {
          if (u.is_active && !confirm("Deactivate this user? They will be logged out and cannot access dashboard.")) return;
          try {
            toggleBtn.disabled = true;
            await patchJson(`${apiBase}/users/${u.id}`, { is_active: u.is_active ? 0 : 1 });
            alert(u.is_active ? "User deactivated." : "User activated.");
            loadDashboard();
          } catch (e) {
            alert(e?.message || String(e));
          } finally {
            toggleBtn.disabled = false;
          }
        });

        const removeBtn = document.createElement("button");
        removeBtn.className = "btn secondary";
        removeBtn.textContent = "Remove";
        removeBtn.style.marginBottom = "0";
        removeBtn.addEventListener("click", async () => {
          if (!confirm("Remove this user permanently? This cannot be undone.")) return;
          try {
            removeBtn.disabled = true;
            await deleteJson(`${apiBase}/users/${u.id}`);
            tr.remove();
            alert("User removed.");
          } catch (e) {
            alert(e?.message || String(e));
          } finally {
            removeBtn.disabled = false;
          }
        });

        const actionTd = document.createElement("td");
        actionTd.style.display = "flex";
        actionTd.style.gap = "8px";
        actionTd.appendChild(saveBtn);
        actionTd.appendChild(toggleBtn);
        actionTd.appendChild(removeBtn);

        const name = u.full_name || "-";
        const email = u.email || u.username || "-";
        const status = u.is_active ? "Active" : "Inactive";

        const nameTd = document.createElement("td");
        nameTd.textContent = name;

        const emailTd = document.createElement("td");
        emailTd.textContent = email;

        const roleTd = document.createElement("td");
        roleTd.appendChild(roleSelect);

        const statusTd = document.createElement("td");
        statusTd.textContent = status;

        tr.appendChild(nameTd);
        tr.appendChild(emailTd);
        tr.appendChild(roleTd);
        tr.appendChild(statusTd);
        tr.appendChild(actionTd);
        usersBody.appendChild(tr);
      }
    }

    const requests = Array.isArray(requestsRes.requests) ? requestsRes.requests : [];
    requestsBody.innerHTML = "";
    for (const r of requests) {
      const tr = document.createElement("tr");

      const approveBtn = document.createElement("button");
      approveBtn.className = "btn primary";
      approveBtn.textContent = "Approve";
      approveBtn.addEventListener("click", async () => {
        const custom = prompt("Set a temporary password (min 8 chars). This will be sent to user on WhatsApp:") || "";
        const tempPassword = custom.trim();
        if (!tempPassword) {
          alert("Password is required.");
          return;
        }
        if (tempPassword.length < 8) {
          alert("Password must be at least 8 characters.");
          return;
        }

        const loginUrl = `${window.location.origin}/`;
        const msg =
`Your login credentials for Nisys Soft:\n\nUser ID: ${r.email}\nPassword: ${tempPassword}\nRole: ${r.requested_role}\nLogin: ${loginUrl}`;

        const waUrl = buildWhatsAppUrl({ phone: r.phone, message: msg });
        if (!waUrl) return;

        // Open a blank tab synchronously to avoid popup blockers
        // (opening after await is commonly blocked).
        const waPopup = window.open("about:blank", "_blank", "noopener,noreferrer");
        const body = { tempPassword };
        try {
          await postJson(`${apiBase}/approve-request/${r.id}`, body);

          openWhatsAppChat(waUrl, waPopup);
          alert("Approved. WhatsApp opened — click Send in WhatsApp.");
          loadDashboard();
        } catch (e) {
          try {
            if (waPopup && !waPopup.closed) waPopup.close();
          } catch {
            // ignore
          }
          alert(e?.message || String(e));
        }
      });

      const rejectBtn = document.createElement("button");
      rejectBtn.className = "btn secondary";
      rejectBtn.textContent = "Reject";
      rejectBtn.addEventListener("click", async () => {
        if (!confirm("Reject this access request?")) return;
        try {
          await postJson(`${apiBase}/reject-request/${r.id}`);
          alert("Rejected.");
          loadDashboard();
        } catch (e) {
          alert(e?.message || String(e));
        }
      });

      const actionTd = document.createElement("td");
      actionTd.style.display = "flex";
      actionTd.style.gap = "8px";
      actionTd.appendChild(approveBtn);
      actionTd.appendChild(rejectBtn);

      tr.innerHTML = `
        <td>${r.full_name || "-"}</td>
        <td>${r.email || "-"}</td>
        <td>${r.phone || "-"}</td>
        <td>${r.company || "-"}</td>
        <td>${r.department || "-"}</td>
        <td>${r.job_title || "-"}</td>
        <td>${r.requested_role || "-"}</td>
        <td title="${(r.reason || "").replace(/\"/g, "&quot;")}">${(r.reason || "-").slice(0, 40)}${(r.reason && r.reason.length > 40) ? "…" : ""}</td>
        <td>${r.created_at ? new Date(r.created_at).toLocaleString() : "-"}</td>
      `;
      tr.appendChild(actionTd);
      requestsBody.appendChild(tr);
    }

    setState("content");
  } catch (err) {
    if (err && err.status === 403) {
      setState("denied");
      return;
    }
    setState("error", err?.message || "Failed to load admin dashboard");
  }
}

retryBtn?.addEventListener("click", loadDashboard);

loadDashboard();
