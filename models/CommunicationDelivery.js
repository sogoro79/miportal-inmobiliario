import mongoose from "mongoose";

const schema = new mongoose.Schema({
  _id: { type: String, required: true },
  campaign: { type: String, required: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, required: true },
  nombre: { type: String, default: "" },
  email: { type: String, required: true },
  adminId: { type: mongoose.Schema.Types.ObjectId, required: true },
  status: { type: String, enum: ["reserved", "accepted", "uncertain", "skipped"], required: true },
  consentVersion: String,
  consentDate: Date,
  completedAt: Date
}, { timestamps: true });

export default mongoose.model("CommunicationDelivery", schema);
