require("dotenv").config();

const bcrypt = require("bcryptjs");
const { getAuthPool } = require("../db/authDb");

async function main() {
  const email = process.argv[2];
  const newPassword = process.argv[3];

  if (!email || !newPassword) {
    // eslint-disable-next-line no-console
    console.log("Usage: node backend/tools/resetUserPassword.js <email> <newPassword>");
    process.exit(1);
  }

  const pool = getAuthPool();
  const hash = await bcrypt.hash(String(newPassword), 12);

  const [result] = await pool.query(
    "UPDATE users SET password_hash=?, is_active=1 WHERE email=?",
    [hash, String(email)]
  );

  if (!result || result.affectedRows === 0) {
    // eslint-disable-next-line no-console
    console.log("No user found with that email.");
    process.exit(2);
  }

  // eslint-disable-next-line no-console
  console.log("Password updated successfully for:", email);
  process.exit(0);
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("Failed to update password:", err && err.message ? err.message : err);
  process.exit(1);
});
