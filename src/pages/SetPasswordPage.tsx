import { useState } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { BrandLogo, BrandWordmark } from '@/components/BrandLogo';
import { AuthField } from '@/components/AuthField';
import { ThemeToggle } from '@/components/ThemeToggle';

/** Shown after someone opens a password-reset email link. */
export function SetPasswordPage() {
  const { updatePassword } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 6) {
      setError('Use at least 6 characters.');
      return;
    }
    if (password !== confirm) {
      setError('The two passwords do not match.');
      return;
    }
    setSaving(true);
    const { error: err } = await updatePassword(password);
    if (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center px-4 relative">
      <div className="auth-theme absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div className="auth-box w-full max-w-[380px] px-8 py-9">
        <div className="mb-7 flex flex-col items-center gap-1.5">
          <BrandLogo size="md" />
          <BrandWordmark className="text-[1.5rem]" />
        </div>
        <h1 className="mb-4 text-center text-[14px] font-medium text-ink">New password</h1>
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <div>
            <AuthField
              label="New password"
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          <div>
            <AuthField
              label="Confirm password"
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          {error && (
            <div className="text-sm text-tag-overdue-fg bg-tag-overdue border border-red/20 rounded-lg py-2 px-3">
              {error}
            </div>
          )}
          <button
            type="submit"
            disabled={saving}
            className="auth-submit btn-primary w-full py-2.5 font-medium text-sm disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save password'}
          </button>
        </form>
      </div>
    </div>
  );
}
