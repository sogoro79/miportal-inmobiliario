import express from "express";
import { requireAdmin } from "../middleware/auth.js";
import { createUserSecurityRateLimit } from "../utils/security.js";
import { previewGreetingForAdmin, sendGreetingTest } from "../utils/adminCommunications.js";
import Usuario from "../models/Usuario.js";
import CommunicationDelivery from "../models/CommunicationDelivery.js";
import { campaignOverview, sendCampaignBatch, CAMPAIGN_ID, MAX_CAMPAIGN_BATCH } from "../utils/communicationCampaign.js";
import { buildNewYear2027Greeting } from "../utils/newYear2027Greeting.js";
import { enviarCorreoContacto } from "../utils/email.js";
import { validateBody, objectId, z } from "../utils/validation.js";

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
const batchLimit = createUserSecurityRateLimit({ windowMs: 15 * 60 * 1000, max: 5, keyPrefix: "admin-communication-campaign" });
const selectionSchema = z.object({
  confirm: z.literal(true),
  ids: z.array(objectId).min(1).max(MAX_CAMPAIGN_BATCH).refine(ids=>new Set(ids.map(id=>id.toLowerCase())).size===ids.length)
}).strict();
const userFields = "nombre email role activo verificado comunicacionesEstado comunicacionesFecha comunicacionesVersion comunicacionesOrigen";

router.get("/ano-nuevo-2027/destinatarios", requireAdmin, async (req,res) => {
  res.set("Cache-Control", "no-store");
  try {
    const [users,history] = await Promise.all([
      Usuario.find({role:{$ne:"admin"}}, userFields).sort({nombre:1}).lean(),
      CommunicationDelivery.find({campaign:CAMPAIGN_ID}).sort({createdAt:-1}).lean()
    ]);
    return res.json({...campaignOverview(users,history),maxBatch:MAX_CAMPAIGN_BATCH});
  } catch {
    return res.status(500).json({error:"No se pudo consultar la campaña."});
  }
});

router.post("/ano-nuevo-2027/enviar", requireAdmin, batchLimit, validateBody(selectionSchema), async (req,res) => {
  res.set("Cache-Control", "no-store");
  try {
    // Refuse to reserve or send if unsubscribe signing is unavailable.
    if (!process.env.JWT_SECRET || !process.env.RESEND_API_KEY) return res.status(503).json({error:"El envío no está configurado."});
    const results = await sendCampaignBatch({
      ids:req.body.ids, adminId:req.user.id,
      findUser:id=>Usuario.findById(id,userFields).lean(),
      reserve:async entry=>{
        try { await CommunicationDelivery.create(entry); return true; }
        catch(error) { if(error?.code===11000)return false; throw error; }
      },
      finish:(id,status)=>CommunicationDelivery.updateOne({_id:id,status:"reserved"},{$set:{status,completedAt:new Date()}}),
      send:(user,link,key)=>{
        const {subject,content,options}=buildNewYear2027Greeting(user.nombre,link);
        return enviarCorreoContacto(user.email,subject,content,{...options,idempotencyKey:"hc24-"+key});
      }
    });
    return res.json({results});
  } catch {
    return res.status(502).json({error:"No se pudo terminar el lote. Consulta el historial antes de seleccionar otros destinatarios."});
  }
});
export default router;
