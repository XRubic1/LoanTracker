/** Text that copies itself on one click and says "Copied" for a moment. */
import { useState, type ReactNode } from 'react';

export function CopyText({ value, className = '', children }: { value: string; className?: string; children?: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const copy = (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };
  return (
    <span role="button" tabIndex={0} title={`Click to copy ${value}`} onClick={copy} onKeyDown={(e) => { if (e.key === 'Enter') copy(e); }} className={`cursor-copy rounded hover:bg-accent/10 hover:text-accent ${className}`}>
      {copied ? <span className="text-green">Copied</span> : (children ?? value)}
    </span>
  );
}
