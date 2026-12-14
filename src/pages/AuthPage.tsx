import { useState, useCallback } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { hasPendingInvite } from '@/lib/supabase-db';
import { BrandLogo, BrandWordmark } from '@/components/BrandLogo';
import { AuthField } from '@/components/AuthField';
import { ThemeToggle } from '@/components/ThemeToggle';

type Mode = 'login' | 'register';

export function AuthPage() {
  const { signIn, signUp } = useAuth();
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [registerAllowed, setRegisterAllowed] = useState<boolean | null>(null);

  const checkInvite = useCallback(async (value: string) => {
    const trimmed = value.trim();
    if (!trimmed || !trimmed.includes('@')) {
      setRegisterAllowed(null);
      return;
    }
    const ok = await hasPendingInvite(trimmed);
    setRegisterAllowed(ok);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    if (!email.trim() || !password) {
      setError('Email and password are required.');
      return;
    }
    setLoading(true);
    try {
      if (mode === 'login') {
        const { error: err } = await signIn(email.trim(), password);
        if (err) setError(err.message);
      } else {
        const invited = await hasPendingInvite(email.trim());
        if (!invited) {
          setError(
            'Sign-up is invite-only. Use an invited email.'
          );
          return;
        }
        const { error: err } = await signUp(email.trim(), password);
        if (err) setError(err.message);
        else setSuccess('Check your email to confirm your account, then sign in.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen w-full flex items-center justify-center px-4 relative">
      <div className="auth-theme absolute top-4 right-4">
        <ThemeToggle />
      </div>
      <div
        key={mode}
        className="auth-box w-full max-w-[380px] px-8 py-9"
      >
        <div className="mb-7 flex flex-col items-center gap-1.5">
          <BrandLogo size="md" />
          <BrandWordmark className="text-[1.5rem]" />
        </div>
        <form onSubmit={handleSubmit} className="space-y-3">
          <div>
            <AuthField
              label="Email"
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (mode === 'register') void checkInvite(e.target.value);
              }}
              onBlur={() => mode === 'register' && void checkInvite(email)}
            />
            {mode === 'register' && registerAllowed === false && (
              <p className="text-[11px] text-accent mt-1">
                No pending invite for this email.
              </p>
            )}
          </div>
          <div>
            <AuthField
              label="Password"
              id="auth-password"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </div>
          {error && (
            <div className="text-sm text-tag-overdue-fg bg-tag-overdue border border-red/20 rounded-lg py-2 px-3">
              {error}
            </div>
          )}
          {success && (
            <div className="text-sm text-green bg-green/10 border border-green/20 rounded-lg py-2 px-3">
              {success}
            </div>
          )}
          <button
            type="submit"
            disabled={loading || (mode === 'register' && registerAllowed === false)}
            className="auth-submit btn-primary w-full py-2.5 font-medium text-sm disabled:opacity-50"
          >
            {loading ? 'Please wait…' : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>
        <div className="mt-5 text-center">
        <button
          type="button"
          onClick={() => {
            setMode(mode === 'login' ? 'register' : 'login');
            setError(null);
            setSuccess(null);
            if (mode === 'login') void checkInvite(email);
          }}
          className="text-[12px] font-medium text-muted hover:text-accent hover:underline"
        >
          {mode === 'login' ? 'Create account' : 'Back to sign in'}
        </button>
        </div>
      </div>
    </div>
  );
}
