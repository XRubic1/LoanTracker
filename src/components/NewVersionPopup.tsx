import { useState } from 'react';
import { Modal } from '@/components/Modal';
import { setUiV2 } from '@/lib/uiV2';

const key = (userId: string) => `loan-tracker-new-version-seen:${userId}`;

function seen(userId: string): boolean {
  try {
    return localStorage.getItem(key(userId)) === '1';
  } catch {
    return true;
  }
}

/** Shown once per person (in this browser) after sign-in, while they are still on the classic look. */
export function NewVersionPopup({ userId }: { userId: string }) {
  const [open, setOpen] = useState(() => !seen(userId));

  const close = () => {
    try {
      localStorage.setItem(key(userId), '1');
    } catch {
      /* ignore */
    }
    setOpen(false);
  };

  return (
    <Modal open={open} onClose={close} title="There's a new version">
      <p className="text-[13px] text-muted2">
        You can switch to it any time with the <strong className="font-semibold text-ink">New look (beta)</strong> button
        in the side menu. To go back, use <strong className="font-semibold text-ink">Classic look</strong> at the top.
      </p>
      <div className="mt-5 flex justify-end gap-2">
        <button
          type="button"
          onClick={close}
          className="py-1.5 px-3.5 rounded-lg border border-border text-muted2 text-xs font-medium hover:border-accent hover:text-accent"
        >
          Got it
        </button>
        <button
          type="button"
          onClick={() => {
            close();
            setUiV2(true);
          }}
          className="btn-primary py-1.5 px-3.5 rounded-lg text-xs font-medium"
        >
          Try it now
        </button>
      </div>
    </Modal>
  );
}
