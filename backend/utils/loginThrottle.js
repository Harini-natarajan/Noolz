import LoginThrottle from '../models/LoginThrottle.js';
import { hashToken } from './generateToken.js';

/**
 * Progressive, temporary throttling (never a permanent lockout).
 * After `free` failures the key is locked for base * 2^(n) seconds, capped at `max`.
 * Counters expire on their own after an hour without failures.
 */
const POLICIES = {
  // same IP + same identifier: strict
  ipid: { free: 4, baseSec: 15, maxSec: 15 * 60 },
  // one IP hammering many identifiers
  ip: { free: 15, baseSec: 15, maxSec: 15 * 60 },
  // distributed attack on one identifier: loose + short cap so admins are never locked out for long
  id: { free: 25, baseSec: 10, maxSec: 5 * 60 },
  // password-change attempts by a logged-in admin
  pw: { free: 4, baseSec: 15, maxSec: 15 * 60 },
};

const WINDOW_MS = 60 * 60 * 1000;

export const buildKeys = ({ ip, identifier }) => {
  const id = String(identifier || '').toLowerCase();
  return [
    { type: 'ipid', key: hashToken(`ipid|${ip}|${id}`) },
    { type: 'ip', key: hashToken(`ip|${ip}`) },
    { type: 'id', key: hashToken(`id|${id}`) },
  ];
};

/** @returns {Promise<number>} seconds until the next attempt is allowed (0 = allowed) */
export const getRetryAfterSeconds = async (keys) => {
  const now = new Date();
  const docs = await LoginThrottle.find({
    key: { $in: keys.map((k) => k.key) },
    lockUntil: { $gt: now },
  }).lean();
  if (!docs.length) return 0;
  const latest = Math.max(...docs.map((d) => d.lockUntil.getTime()));
  return Math.max(1, Math.ceil((latest - Date.now()) / 1000));
};

export const recordFailure = async (keys) => {
  const now = Date.now();
  await Promise.all(
    keys.map(async ({ type, key }) => {
      const policy = POLICIES[type];
      const doc = await LoginThrottle.findOneAndUpdate(
        { key },
        {
          $inc: { count: 1 },
          $set: { expiresAt: new Date(now + WINDOW_MS) },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      );
      const over = doc.count - policy.free;
      if (over > 0) {
        const delaySec = Math.min(policy.baseSec * 2 ** (over - 1), policy.maxSec);
        await LoginThrottle.updateOne(
          { key },
          { $set: { lockUntil: new Date(now + delaySec * 1000) } }
        );
      }
    })
  );
};

export const clearFailures = async (keys, types = ['ipid', 'id']) => {
  const toClear = keys.filter((k) => types.includes(k.type)).map((k) => k.key);
  if (toClear.length) await LoginThrottle.deleteMany({ key: { $in: toClear } });
};

export const passwordChangeKeys = (adminId, ip) => [
  { type: 'pw', key: hashToken(`pw|${adminId}`) },
  { type: 'pw', key: hashToken(`pw|${adminId}|${ip}`) },
];
