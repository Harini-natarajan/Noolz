import mongoose from 'mongoose';

/**
 * Database-backed throttle counters (works across serverless instances).
 * `key` is a SHA-256 hash, so raw IPs / identifiers are not stored.
 */
const loginThrottleSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true },
    count: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false }
);

loginThrottleSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.LoginThrottle || mongoose.model('LoginThrottle', loginThrottleSchema);
