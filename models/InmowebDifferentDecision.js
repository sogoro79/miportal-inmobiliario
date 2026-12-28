import mongoose from "mongoose";

const objectId = mongoose.Schema.Types.ObjectId;
const hash = /^[a-f0-9]{64}$/;
const schema = new mongoose.Schema({
  usuarioId: { type: objectId, ref: "Usuario", required: true },
  importSourceId: { type: objectId, ref: "ImportSource", required: true },
  externalId: { type: String, required: true, maxlength: 200 },
  propiedadId: { type: objectId, ref: "Propiedad", required: true },
  sourceIdentityHash: { type: String, required: true, match: hash },
  evidenceHash: { type: String, required: true, match: hash },
  reviewedBy: { type: objectId, ref: "Usuario", required: true },
  reviewedAt: { type: Date, required: true }
}, { timestamps: true });

schema.index({ usuarioId: 1, importSourceId: 1, sourceIdentityHash: 1, externalId: 1, propiedadId: 1 }, { unique: true });

export default mongoose.model("InmowebDifferentDecision", schema);
