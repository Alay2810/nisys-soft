// middleware/verifyToken.js
// Compatibility wrapper: existing code uses middleware/jwt.js.
// New routes should import verifyToken for clarity.

module.exports = require("./jwt");
