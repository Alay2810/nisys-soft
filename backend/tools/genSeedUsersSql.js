const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");

const users = [
  {
    full_name: "nisys software 12ten",
    email: "nisys software 12ten",
    password: "logintodash12ten",
    role: "admin",
    is_active: 1,
  },
  {
    full_name: "Ayesha Analyst",
    email: "analyst@company.com",
    password: "Analyst@123",
    role: "analyst",
    is_active: 1,
  },
  {
    full_name: "Vikram Viewer",
    email: "viewer1@company.com",
    password: "Viewer@123",
    role: "viewer",
    is_active: 1,
  },
  {
    full_name: "Sara Viewer",
    email: "viewer2@company.com",
    password: "Viewer2@123",
    role: "viewer",
    is_active: 1,
  },
];

function esc(s) {
  return String(s).replace(/\\/g, "\\\\").replace(/'/g, "''");
}

function main() {
  let sql = "";
  sql += "-- Seed users (bcrypt hashes)\n";
  sql += "-- NOTE: Run this in your AUTH_DB_NAME database (default: loan_platform)\n\n";
  sql += "INSERT INTO users (full_name, email, password_hash, role, is_active) VALUES\n";
  sql += users
    .map((u) => {
      const hash = bcrypt.hashSync(String(u.password), 12);
      return `  ('${esc(u.full_name)}','${esc(u.email)}','${hash}','${esc(u.role)}',${u.is_active ? 1 : 0})`;
    })
    .join(",\n");
  sql += "\nON DUPLICATE KEY UPDATE\n";
  sql += "  full_name=VALUES(full_name),\n";
  sql += "  password_hash=VALUES(password_hash),\n";
  sql += "  role=VALUES(role),\n";
  sql += "  is_active=VALUES(is_active);\n";

  const outPath = path.join(__dirname, "..", "..", "seed_users.sql");
  fs.writeFileSync(outPath, sql, "utf8");
  // eslint-disable-next-line no-console
  console.log(`Wrote ${outPath}`);
}

main();
