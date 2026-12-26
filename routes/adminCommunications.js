import express from "express";
import { requireAdmin } from "../middleware/auth.js";
import { createUserSecurityRateLimit } from "../utils/security.js";
import { previewGreetingForAdmin, sendGreetingTest } from "../utils/adminCommunications.js";

const router = express.Router();
const testLimit = createUserSecurityRateLimit({ windowMs: 15 * 60 * 1000, max: 3, keyPrefix: "admin-communication-test" });

router.get("/ano-nuevo-2027", requireAdmin, (req, res) => {
  res.set("Cache-Control", "no-store");
  const preview = previewGreetingForAdmin(req.user);
  return preview ? res.json(preview) : res.status(403).json({ error: "No hay una cuenta administradora autorizada." });
});

router.post("/ano-nuevo-2027/prueba", requireAdmin, testLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const { status, ...payload } = await sendGreetingTest({ user: req.user, body: req.body });
    return res.status(status).json(payload);
  } catch {
    return res.status(502).json({ error: "No se pudo confirmar el envío de prueba." });
  }
});
export default router;
