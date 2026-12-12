import { useCallback, useEffect, useState } from 'react';
import { KeyRound, Laptop, LogOut, ShieldCheck } from 'lucide-react';
import api from '../../services/api';
import { useAuth } from '../../context/AuthContext';
import { useToast } from '../../context/ToastContext';

const fmt = (d) => (d ? new Date(d).toLocaleString() : '—');
const ACTION_LABELS = {
  LOGIN_SUCCESS: 'Signed in',
  LOGIN_FAILED: 'Failed sign-in',
  LOGOUT: 'Signed out',
  PASSWORD_CHANGED: 'Password changed',
  PASSWORD_CHANGE_FAILED: 'Password change failed',
  SESSION_REVOKED: 'Session revoked',
  SESSIONS_REVOKED_OTHERS: 'Other sessions revoked',
  REFRESH_TOKEN_REUSE: 'Token reuse detected',
};

export default function AdminSecurity() {
  const toast = useToast();
  const { applySession } = useAuth();
  const [sessions, setSessions] = useState([]);
  const [audit, setAudit] = useState([]);
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const [s, a] = await Promise.all([api.auth.getSessions(), api.auth.getAuditLog()]);
      setSessions(s.sessions || []);
      setAudit(a.entries || []);
    } catch (err) {
      toast(err.message || 'Could not load security data.', 'error');
    }
  }, [toast]);

  useEffect(() => {
    load();
  }, [load]);

  const submit = async (e) => {
    e.preventDefault();
    if (form.newPassword !== form.confirm) return toast('New passwords do not match.', 'error');
    setSaving(true);
    try {
      const res = await api.auth.changePassword(form.currentPassword, form.newPassword);
      applySession(res.accessToken, res.admin);
      setForm({ currentPassword: '', newPassword: '', confirm: '' });
      toast(res.message || 'Password changed.');
      load();
    } catch (err) {
      toast(err.message || 'Could not change password.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (id) => {
    try {
      await api.auth.revokeSession(id);
      toast('Session revoked.', 'info');
      load();
    } catch (err) {
      toast(err.message || 'Could not revoke session.', 'error');
    }
  };

  const revokeOthers = async () => {
    try {
      const res = await api.auth.revokeOtherSessions();
      toast(`${res.revoked} other session(s) signed out.`, 'info');
      load();
    } catch (err) {
      toast(err.message || 'Could not revoke sessions.', 'error');
    }
  };

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <section className="card p-6">
        <h2 className="flex items-center gap-2 text-2xl font-semibold">
          <KeyRound size={20} /> Change password
        </h2>
        <p className="mt-1 text-sm text-ink-soft">
          At least 12 characters with uppercase, lowercase and a number. Changing your password signs out every other device.
        </p>
        <form onSubmit={submit} className="mt-5 grid gap-5 sm:grid-cols-2" autoComplete="off">
          <div className="sm:col-span-2">
            <label className="label" htmlFor="cp">Current password</label>
            <input id="cp" type="password" autoComplete="current-password" className="input" value={form.currentPassword} onChange={set('currentPassword')} required />
          </div>
          <div>
            <label className="label" htmlFor="np">New password</label>
            <input id="np" type="password" autoComplete="new-password" className="input" value={form.newPassword} onChange={set('newPassword')} required minLength={12} />
          </div>
          <div>
            <label className="label" htmlFor="cf">Confirm new password</label>
            <input id="cf" type="password" autoComplete="new-password" className="input" value={form.confirm} onChange={set('confirm')} required minLength={12} />
          </div>
          <div className="sm:col-span-2">
            <button type="submit" disabled={saving} className="btn-primary disabled:opacity-60">
              <ShieldCheck size={16} /> {saving ? 'Updating…' : 'Update password'}
            </button>
          </div>
        </form>
      </section>

      <section className="card p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-2xl font-semibold">
            <Laptop size={20} /> Active sessions
          </h2>
          {sessions.length > 1 && (
            <button type="button" onClick={revokeOthers} className="btn-outline btn-sm">
              <LogOut size={14} /> Sign out other devices
            </button>
          )}
        </div>
        <ul className="mt-4 divide-y divide-ink/10">
          {sessions.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {s.userAgent || 'Unknown device'} {s.current && <span className="ml-2 rounded-full bg-burgundy px-2 py-0.5 text-xs text-cream">This device</span>}
                </p>
                <p className="text-xs text-ink-soft">IP {s.ip || '—'} · signed in {fmt(s.createdAt)} · last active {fmt(s.lastUsedAt)}</p>
              </div>
              {!s.current && (
                <button type="button" onClick={() => revoke(s.id)} className="btn-outline btn-sm text-burgundy">Revoke</button>
              )}
            </li>
          ))}
          {!sessions.length && <li className="py-3 text-sm text-ink-soft">No active sessions.</li>}
        </ul>
      </section>

      <section className="card p-6">
        <h2 className="text-2xl font-semibold">Recent security activity</h2>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase tracking-wide text-ink-soft">
              <tr><th className="py-2 pr-4">When</th><th className="pr-4">Event</th><th className="pr-4">User</th><th>IP</th></tr>
            </thead>
            <tbody className="divide-y divide-ink/10">
              {audit.map((a, i) => (
                <tr key={`${a.createdAt}-${i}`} className={a.success ? '' : 'text-red-700'}>
                  <td className="py-2 pr-4 whitespace-nowrap">{fmt(a.createdAt)}</td>
                  <td className="pr-4">{ACTION_LABELS[a.action] || a.action.replace(/_/g, ' ').toLowerCase()}</td>
                  <td className="pr-4">{a.username || '—'}</td>
                  <td>{a.ip || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
