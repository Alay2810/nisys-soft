function normalize(list) {
  if (!Array.isArray(list)) return [];
  return list
    .map((s) => String(s || "").trim().toLowerCase())
    .filter(Boolean);
}

function hasScope(req, scope) {
  const s = String(scope || "").trim().toLowerCase();
  if (!s) return true;

  // Only enforce scopes for API-key auth.
  if (req.user?.authType !== "apiKey") return true;

  const scopes = normalize(req.user?.scopes);
  return scopes.includes(s);
}

function requireScope(scope) {
  return (req, res, next) => {
    if (hasScope(req, scope)) return next();
    return res.status(403).json({ success: false, error: `Missing scope: ${scope}` });
  };
}

module.exports = { requireScope };
