import { useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { SignatureEditor } from '@/components/SignatureEditor';
import { loadLogo, loadSignatureHtml, signatureForEmail } from '@/lib/signature';

/** The saved signature, and the one-line control that edits it in a popup. */
export function useSignature() {
  const [signature, setSignature] = useState(loadSignatureHtml);
  const [logo, setLogo] = useState(loadLogo);
  const [open, setOpen] = useState(false);
  /** The signature as it goes into an email; empty when there is none. */
  const html = useMemo(() => signatureForEmail(signature, logo), [signature, logo]);

  const row = (
    <>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className={html ? 'text-green' : 'text-muted'}>
          {html ? '✓ Signature will be added' : 'No signature yet'}
        </span>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="rounded-lg border border-border px-3 py-1 text-xs text-accent hover:border-accent"
        >
          {html ? 'Edit signature' : 'Add signature'}
        </button>
      </div>
      <Modal
        open={open}
        // Changes are saved as they are made, so closing loses nothing.
        onClose={() => setOpen(false)}
        title="Email signature"
        panelClassName="panel-surface rounded-xl p-5 w-[720px] max-w-[95vw] max-h-[95vh] overflow-y-auto"
      >
        <SignatureEditor initialHtml={signature} logo={logo} onHtml={setSignature} onLogo={setLogo} />
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={() => setOpen(false)} className="rounded-lg btn-primary px-5 py-2 text-sm">
            Confirm signature
          </button>
        </div>
      </Modal>
    </>
  );

  return { html, row };
}
