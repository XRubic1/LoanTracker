import { useState } from 'react';

/** A filled sign-in field with an icon; password fields get a show/hide button. The label is for screen readers. */
export function AuthField({
  label,
  type,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & { id: string; label: string; type: 'email' | 'password' }) {
  const [shown, setShown] = useState(false);
  const secret = type === 'password';
  return (
    <div className="auth-field">
      <label htmlFor={props.id} className="sr-only">
        {label}
      </label>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {secret ? (
          <path d="M6 11h12a1 1 0 011 1v7a1 1 0 01-1 1H6a1 1 0 01-1-1v-7a1 1 0 011-1zM8 11V8a4 4 0 018 0v3" />
        ) : (
          <path d="M4 6h16a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V7a1 1 0 011-1zM3.5 7.5L12 13l8.5-5.5" />
        )}
      </svg>
      <input
        {...props}
        type={secret && shown ? 'text' : type}
        placeholder={label}
        className={`w-full py-3 pl-11 text-sm text-ink outline-none ${secret ? 'pr-14' : 'pr-3'}`}
      />
      {secret && (
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          aria-label={shown ? 'Hide password' : 'Show password'}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-medium text-muted hover:text-accent"
        >
          {shown ? 'Hide' : 'Show'}
        </button>
      )}
    </div>
  );
}
