import mongoose from 'mongoose';

const auditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, index: true },
    success: { type: Boolean, default: true },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null, index: true },
    username: { type: String, default: null },
    ip: { type: String, default: '' },
    userAgent: { type: String, default: '', maxlength: 300 },
    meta: { type: mongoose.Schema.Types.Mixed, default: {} },
    createdAt: { type: Date, default: Date.now },
    expiresAt: { type: Date, default: () => new Date(Date.now() + 400 * 24 * 60 * 60 * 1000) },
  },
  { versionKey: false }
);

auditLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.AuditLog || mongoose.model('AuditLog', auditLogSchema);
