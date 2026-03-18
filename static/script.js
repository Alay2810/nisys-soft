const loginModal = document.getElementById("loginModal");
const accessModal = document.getElementById("accessModal");
const statusEl = document.getElementById("status");
const loginStatusEl = document.getElementById("loginStatus");

function openModal(modal) {
  modal.classList.add("active");
  modal.setAttribute("aria-hidden", "false");
}

function closeModal(modal) {
  modal.classList.remove("active");
  modal.setAttribute("aria-hidden", "true");
}

document.getElementById("openLogin").addEventListener("click", () => {
  openModal(loginModal);
});

document.getElementById("openAccess").addEventListener("click", () => {
  openModal(accessModal);
});

document.getElementById("closeLogin").addEventListener("click", () => {
  closeModal(loginModal);
});

document.getElementById("closeAccess").addEventListener("click", () => {
  closeModal(accessModal);
});

loginModal.addEventListener("click", (e) => {
  if (e.target === loginModal) closeModal(loginModal);
});

accessModal.addEventListener("click", (e) => {
  if (e.target === accessModal) closeModal(accessModal);
});

document.getElementById("loginSubmit").addEventListener("click", login);
document.getElementById("accessSubmit").addEventListener("click", requestAccess);

function setStatus(message, isError = false) {
  statusEl.textContent = message;
  statusEl.style.color = isError ? "#b91c1c" : "#0b3d91";
}

function setLoginStatus(message, isError = false) {
  if (!loginStatusEl) return;
  loginStatusEl.textContent = message || "";
  loginStatusEl.classList.toggle("error", !!isError);
}

function getApiOrigin() {
  const origin = window.location && window.location.origin;
  // If we're served from the backend (http/https), always trust the current origin.
  // This prevents a stale/incorrect localStorage apiOrigin from breaking login.
  if (origin && origin !== "null" && !String(origin).startsWith("file:")) {
    return String(origin).replace(/\/$/, "");
  }

  // Fallback for opening HTML directly / Live Server.
  const saved = localStorage.getItem("apiOrigin");
  if (saved && String(saved).trim()) return String(saved).replace(/\/$/, "");
  return "http://127.0.0.1:4000";
}

const apiOrigin = getApiOrigin();

async function login() {
  const submitBtn = document.getElementById("loginSubmit");
  const email = document.getElementById("username").value.trim();
  const password = document.getElementById("password").value.trim();

  if (!email || !password) {
    setLoginStatus("Please enter email and password.", true);
    setStatus("", false);
    return;
  }

  try {
    submitBtn.disabled = true;
    submitBtn.style.opacity = "0.7";
    setLoginStatus("Signing in...");
    setStatus("", false);

    const res = await fetch(`${apiOrigin}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });

    let data = null;
    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      data = await res.json();
    } else {
      const text = await res.text();
      data = { success: false, error: text || `Login failed (HTTP ${res.status})` };
    }

    if (data.success) {
      closeModal(loginModal);
      setLoginStatus("");
      if (data.token) localStorage.setItem("jwt", data.token);
      const redirectPath = data.redirect || "/dashboard";

      // If the login page is hosted on a different origin (e.g., opened via file:// or Live Server),
      // storing JWT in THIS origin's localStorage won't help the real app origin.
      // In that case, pass the token once via query string so /dashboard can store it
      // in the correct origin's localStorage, then it removes the token from the URL.
      const pageOrigin = (window.location && window.location.origin) ? String(window.location.origin) : "";
      const isSameOrigin = pageOrigin && pageOrigin !== "null" && !pageOrigin.startsWith("file:")
        ? pageOrigin.replace(/\/$/, "") === String(apiOrigin).replace(/\/$/, "")
        : false;

      const target = redirectPath.startsWith("http") ? redirectPath : `${apiOrigin}${redirectPath}`;
      if (!isSameOrigin && data.token && !target.includes("token=")) {
        const sep = target.includes("?") ? "&" : "?";
        window.location.href = `${target}${sep}token=${encodeURIComponent(String(data.token))}`;
        return;
      }

      window.location.href = target;
      return;
    }

    const raw = String(data.error || "").trim();
    const msg = /invalid credentials/i.test(raw) ? "Email or password is incorrect." : (raw || "Login failed.");
    setLoginStatus(msg, true);
    setStatus("", false);
  } catch (err) {
    setLoginStatus(`Cannot reach server. Is it running on http://127.0.0.1:4000?`, true);
    setStatus("", false);
  } finally {
    submitBtn.disabled = false;
    submitBtn.style.opacity = "1";
  }
}

async function requestAccess() {
  const full_name = document.getElementById("fullName").value.trim();
  const email = document.getElementById("email").value.trim();
  const phone = document.getElementById("phone").value.trim();
  const company = document.getElementById("company").value.trim();
  const department = document.getElementById("department").value.trim();
  const job_title = document.getElementById("jobTitle").value.trim();
  const requested_role = document.getElementById("requestedRole")?.value || "viewer";
  const reason = document.getElementById("reason").value.trim();

  if (!full_name || !email || !reason) {
    setStatus("Please fill in required fields.", true);
    return;
  }

  let res;
  try {
    res = await fetch(`${apiOrigin}/auth/request-access`, {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        full_name,
        email,
        phone,
        company,
        department,
        job_title,
        requested_role,
        reason
      })
    });
  } catch (err) {
    setStatus(`Cannot reach server. Is it running on ${apiOrigin}?`, true);
    return;
  }

  const data = await res.json().catch(() => ({ success: false, error: `Request failed (HTTP ${res.status})` }));

  if (data.success) {
    closeModal(accessModal);
    setStatus(data.message || "Request submitted. Admin will review.");
    document.getElementById("fullName").value = "";
    document.getElementById("email").value = "";
    document.getElementById("phone").value = "";
    document.getElementById("company").value = "";
    document.getElementById("department").value = "";
    document.getElementById("jobTitle").value = "";
    const roleEl = document.getElementById("requestedRole");
    if (roleEl) roleEl.value = "viewer";
    document.getElementById("reason").value = "";
  } else {
    setStatus(data.error || "Request failed.", true);
  }
}
