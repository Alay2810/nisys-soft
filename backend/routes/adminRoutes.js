// routes/adminRoutes.js

const express = require("express");
const router = express.Router();
const { authorizeRoles } = require("../middleware/authorizeRoles");
const { requireScope } = require("../middleware/requireScope");
const { getAdminStats, getRecentActivity, listAccessRequests, listUsers, updateUser, deleteUser } = require("../controllers/adminController");
const { approveAccessRequest, rejectAccessRequest } = require("../controllers/accessRequestController");

// All admin routes are admin-only.
router.use(authorizeRoles("admin"));

router.get("/stats", requireScope("admin:read"), getAdminStats);
router.get("/recent-activity", requireScope("admin:read"), getRecentActivity);
router.get("/access-requests", requireScope("admin:read"), listAccessRequests);

router.get("/users", requireScope("admin:read"), listUsers);
router.patch("/users/:id", requireScope("admin:write"), updateUser);
router.delete("/users/:id", requireScope("admin:write"), deleteUser);

router.post("/approve-request/:id", requireScope("admin:write"), approveAccessRequest);
router.post("/reject-request/:id", requireScope("admin:write"), rejectAccessRequest);

module.exports = router;
