require("dotenv").config();
const path = require("path");
const express = require("express");
const cors = require("cors");
const apiRoutes = require("./routes/api");
const aiRoutes = require("./routes/aiRoutes");
const queryRoutes = require("./routes/queryRoutes");
const adminRoutes = require("./routes/adminRoutes");
const authAny = require("./middleware/authAny");
const { ensureActiveUser } = require("./middleware/ensureActiveUser");
const authRoutes = require("./auth/routes");
const { ensureAuthSchema } = require("./auth/ensureAuthSchema");

const app = express();
const PORT = process.env.PORT || 4000;
const HOST = process.env.HOST; // optional; when unset, listen on all interfaces

app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.use(express.static(path.join(__dirname, "../frontend")));
app.use("/static", express.static(path.join(__dirname, "../static")));

// Landing/Login (default)
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "../template/index.html"));
});

app.get("/login", (req, res) => {
  res.sendFile(path.join(__dirname, "../template/index.html"));
});

// Auth API
app.use("/auth", authRoutes);

app.get("/page", (req, res) => {
  return res.redirect("/dashboard");
});

app.get("/dashboard", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/dashboard.html"));
});

app.get("/admin", (req, res) => {
  res.sendFile(path.join(__dirname, "../frontend/admin.html"));
});

// Admin API (must be before generic /api routers to avoid double JWT verification)
app.use("/api/admin", authAny, ensureActiveUser(), adminRoutes);

app.use("/api", authAny, ensureActiveUser(), apiRoutes);
app.use("/api/ai", authAny, ensureActiveUser(), aiRoutes);
app.use("/api", authAny, ensureActiveUser(), queryRoutes);

app.use((err, req, res, next) => {
  console.error(err);
  const status = Number(err && err.status) || 500;
  const message = (err && err.message) || "Server error";
  res.status(status).json({ success: false, error: message });
});

async function start() {
  await ensureAuthSchema();
  if (HOST) {
    app.listen(PORT, HOST, () => {
      console.log(`Server running on http://${HOST}:${PORT}`);
    });
    return;
  }

  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
