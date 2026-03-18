const jwt = require("jsonwebtoken");
const { authenticateApiKey } = require("../services/apiKeyService");

module.exports = async (req, res, next) => {
  try {
    const apiKeyHeader = req.headers["x-api-key"];
    const apiKey = Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader;

    if (apiKey) {
      const auth = await authenticateApiKey(apiKey);
      if (!auth) {
        return res.status(401).json({ success: false, error: "Invalid API key" });
      }
      req.user = auth.user;
      req.user.apiKeyId = auth.apiKeyId;
      return next();
    }

    // Fallback to existing Bearer JWT behavior.
    const header = req.headers.authorization || "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : null;
    const secret = process.env.JWT_SECRET;

    if (!secret) {
      return res.status(500).json({ success: false, error: "JWT_SECRET not configured" });
    }
    if (!token) {
      return res.status(401).json({ success: false, error: "Missing token" });
    }

    req.user = jwt.verify(token, secret);
    return next();
  } catch {
    return res.status(401).json({ success: false, error: "Invalid token" });
  }
};
