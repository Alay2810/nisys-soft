// middleware/authorizeRoles.js
// RBAC enforcement middleware.
// Security principles:
// - Backend-enforced only (never trust frontend role checks)
// - Deny by default
// - Logs unauthorized attempts for monitoring

const { logSecurityEvent } = require("../services/auditService");

function authorizeRoles(...allowedRoles) {
  const allowed = new Set((allowedRoles || []).map((r) => String(r).toLowerCase()));

  return async (req, res, next) => {
    try {
      // MUST run after verifyToken/jwt middleware.
      const roleRaw = req.user && (req.user.role || req.user?.claims?.role);
      const role = roleRaw ? String(roleRaw).toLowerCase() : null;

      if (!role || !allowed.has(role)) {
        // Best-effort audit logging; should never block the denial response.
        await logSecurityEvent({
          type: "unauthorized",
          userId: req.user?.sub ? Number(req.user.sub) : null,
          username: req.user?.username || null,
          ip: req.ip,
          details: {
            method: req.method,
            path: req.originalUrl,
            requiredRoles: Array.from(allowed),
            role,
          },
        });

        return res.status(403).json({ success: false, error: "Forbidden" });
      }

      return next();
    } catch (err) {
      return next(err);
    }
  };
}

module.exports = { authorizeRoles };
