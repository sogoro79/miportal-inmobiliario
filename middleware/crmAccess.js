// Matches the access rule in public/perfil.html. Publication limits and
// delegated administrator authorization are separate checks.
const PROFESSIONAL_TYPES = new Set(["inmobiliaria", "agente_autonomo", "otro_profesional_inmobiliario"]);
const INTERNAL_PLANS = new Set(["vip", "vip_trial"]);

export function canAccessCrm(user) {
  return Boolean(user && (PROFESSIONAL_TYPES.has(user.tipoProfesional) || INTERNAL_PLANS.has(user.plan)));
}

// Run only after requireAuth, which loads the current user from the database.
export function requireCrmAccess(req, res, next) {
  if (!req.user?.id) return res.status(401).json({ error: "Inicia sesión de nuevo para continuar." });
  if (!canAccessCrm(req.user)) {
    return res.status(403).json({
      code: "CRM_ACCESS_FORBIDDEN",
      error: "La importación CRM está reservada a profesionales inmobiliarios y cuentas VIP autorizadas."
    });
  }
  return next();
}
