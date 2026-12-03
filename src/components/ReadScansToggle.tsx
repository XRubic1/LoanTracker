/** The "Read scans" choice, shared by every screen that reads invoices. */
import { useState } from 'react';
import { readScansSetting, setReadScansSetting } from '@/lib/ocr';

export function ReadScansToggle({ disabled, className = '' }: { disabled?: boolean; className?: string }) {
  const [on, setOn] = useState(readScansSetting);
  return (
    <label
      className={`flex items-center gap-1.5 text-xs text-muted ${className}`}
      title="Reads scanned pages by text recognition, but only on invoices whose rate con could not be read from the PDF text. Slower: a few seconds per scanned page, up to 4 per invoice."
    >
      <input
        type="checkbox"
        checked={on}
        disabled={disabled}
        onChange={(e) => {
          setOn(e.target.checked);
          setReadScansSetting(e.target.checked);
        }}
      />
      Read scans
    </label>
  );
}
