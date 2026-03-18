require("dotenv").config();
const bcrypt = require("bcryptjs");
const { getAuthPool } = require("../db/authDb");

async function main() {
  const identifier = process.argv[2];
  const password = process.argv[3];
  const role = (process.argv[4] || "admin").toLowerCase();
  const fullName = process.argv[5];

  if (!identifier || !password) {
    console.log("Usage: node backend/auth/createUser.js <email-or-username> <password> [admin|analyst|viewer] [full_name]");
    process.exit(1);
  }

  const allowed = new Set(["admin", "analyst", "viewer"]);
  if (!allowed.has(role)) {
    console.log("Invalid role. Use: admin | analyst | viewer");
    process.exit(1);
  }

  const hash = await bcrypt.hash(String(password), 12);
  const pool = getAuthPool();

  const [cols] = await pool.query("SHOW COLUMNS FROM `users`");
  const colSet = new Set((cols || []).map((c) => c.Field));

  if (colSet.has("email") && colSet.has("full_name")) {
    await pool.query(
      "INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES (?, ?, ?, ?, 1)",
      [String(fullName || identifier), String(identifier), hash, role]
    );
    console.log(`Created user '${identifier}' with role '${role}'.`);
    process.exit(0);
  }

  // Legacy schema fallback.
  await pool.query(
    "INSERT INTO users (username, password_hash, role, is_active) VALUES (?, ?, ?, 1)",
    [String(identifier), hash, role]
  );

  console.log(`Created user '${identifier}' with role '${role}'.`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
