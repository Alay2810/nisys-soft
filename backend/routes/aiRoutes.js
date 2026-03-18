// routes/aiRoutes.js

const express = require("express");
const router = express.Router();
const { validateRequired } = require("../middleware/validate");
const { requireScope } = require("../middleware/requireScope");
const { generateSQL } = require("../ai/sqlGenerator");

// POST /api/ai/generate-sql
// Body: { question: string, selectedDatabases: string[], selectedTables: string[] }
router.post("/generate-sql", requireScope("ai:analyze"), async (req, res, next) => {
  try {
    const missing = validateRequired(req.body, ["question", "selectedDatabases"]);
    if (missing.length) {
      return res.status(400).json({ success: false, error: `Missing: ${missing.join(", ")}` });
    }

    const { question, selectedDatabases, selectedTables } = req.body || {};
    const result = await generateSQL({
      question,
      selectedDatabases,
      selectedTables: Array.isArray(selectedTables) ? selectedTables : [],
    });

    return res.json({ success: true, sql: result.sql, explanation: result.explanation });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
