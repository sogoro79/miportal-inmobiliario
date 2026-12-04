import mongoose from "mongoose";

const schema = new mongoose.Schema({
  usuarioId: { type: mongoose.Schema.Types.ObjectId, ref: "Usuario", required: true },
  importSourceId: { type: mongoose.Schema.Types.ObjectId, ref: "ImportSource", required: true },
  externalId: { type: String, required: true, maxlength: 200 },
  propiedadId: { type: mongoose.Schema.Types.ObjectId, ref: "Propiedad", required: true },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: "Usuario", required: true },
  reviewedAt: { type: Date, required: true },
  sourceIdentityHash: { type: String, required: true, match: /^[a-f0-9]{64}$/ },
  active: { type: Boolean, default: true }
}, { timestamps: true });

schema.index({ usuarioId: 1, importSourceId: 1, externalId: 1 }, { unique: true });

export default mongoose.model("InmowebDuplicateDecision", schema);
