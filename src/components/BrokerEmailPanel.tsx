import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { ARCHIVE_EMAIL, buildEmailDraft, paperworkEmail, paperworkRecipients, splitEmails } from '@/lib/emailDraft';
import { loadLogo, loadSignatureHtml, signatureForEmail } from '@/lib/signature';
import { SignatureEditor } from '@/components/SignatureEditor';
import { logCombinedDownload, lookupBroker, saveBlob, type PortalBroker, type PortalInvoice } from '@/lib/portalUpload';

const inputClass =
  'w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';
/** Many mail servers refuse attachments larger than this. */
const LARGE_ATTACHMENT_BYTES = 20 * 1024 * 1024;

export interface PaperworkPacket {
  blob: Blob;
  fileName: string;
  /** Every file that went in, for the history. */
  sourceNames: string[];
  includesNoa: boolean;
  /** Files that could not be added. */
  skipped: string[];
}

const brokerLine = (b: PortalBroker) =>
  [b.name, b.mc && `MC ${b.mc}`, [b.city, b.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');

/**
 * Email an invoice's paperwork to its broker: looks the address up in the portal's broker search, then
 * saves an Outlook draft with the packet attached. Nothing is sent from here.
 * Give it key={invoice.invoiceKey} so it starts fresh for each invoice.
 */
export function BrokerEmailPanel({
  accountId,
  invoice,
  includeNoa,
  busy,
  onBusy,
  buildPacket,
  onDone,
}: {
  accountId: number;
  invoice: PortalInvoice;
  includeNoa: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  buildPacket: () => Promise<PaperworkPacket>;
  onDone: () => void;
}) {
  const template = paperworkEmail(invoice.invoiceNo, invoice.poId);
  const [looking, setLooking] = useState(true);
  const [broker, setBroker] = useState<PortalBroker | null>(null);
  const [candidates, setCandidates] = useState<PortalBroker[]>([]);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [to, setTo] = useState(() => paperworkRecipients(''));
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const [signature, setSignature] = useState(loadSignatureHtml);
  const [logo, setLogo] = useState(loadLogo);
  const [signatureOpen, setSignatureOpen] = useState(false);
  const hasSignature = useMemo(() => signatureForEmail(signature, logo) !== '', [signature, logo]);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    lookupBroker({ accountId, invoice })
      .then((result) => {
        if (cancelled) return;
        setBroker(result.broker);
        setCandidates(result.candidates);
        // Never overwrite an address typed while the lookup was running.
        setTo((current) =>
          current === paperworkRecipients('') ? paperworkRecipients(result.broker?.email ?? '') : current
        );
      })
      .catch((err) => {
        if (!cancelled) setLookupError(err instanceof Error ? err.message : 'The broker search failed');
      })
      .finally(() => {
        if (!cancelled) setLooking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [accountId, invoice]);

  const { valid, invalid } = splitEmails(to);
  // The archive alone is not enough: a draft needs someone at the broker.
  const hasBrokerEmail = valid.some((address) => address.toLowerCase() !== ARCHIVE_EMAIL);

  const create = async () => {
    setCreating(true);
    onBusy(true);
    setError(null);
    setNote(null);
    try {
      const packet = await buildPacket();
      if (packet.skipped.length) {
        throw new Error(`No draft was made because these files could not be added: ${packet.skipped.join(', ')}.`);
      }
      const eml = buildEmailDraft({
        to: valid,
        subject,
        body,
        signatureHtml: signatureForEmail(signature, logo),
        attachment: { fileName: packet.fileName, bytes: new Uint8Array(await packet.blob.arrayBuffer()) },
      });
      saveBlob(new Blob([eml], { type: 'message/rfc822' }), packet.fileName.replace(/\.pdf$/i, '.eml'));
      const size = packet.blob.size;
      setNote(
        `Draft downloaded with ${packet.fileName}${packet.includesNoa ? ' (NOA included)' : ''}. Open it in Outlook, check it and press Send.` +
          (size > LARGE_ATTACHMENT_BYTES
            ? ` The attachment is ${Math.round(size / (1024 * 1024))} MB, which the broker's mail server may reject.`
            : '')
      );
      await logCombinedDownload({
        accountId,
        invoice,
        fileNames: packet.sourceNames,
        message: `Email draft to ${valid.join(', ')}.`,
      }).catch(() => {});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The draft could not be made');
    } finally {
      setCreating(false);
      onBusy(false);
      onDone();
    }
  };

  return (
    <div className="space-y-3 rounded-lg border border-border p-3">
      <p className="text-xs text-muted">
        {looking
          ? `Looking up ${invoice.debtorName} in the broker search…`
          : broker
            ? `${brokerLine(broker)}${broker.email ? '' : ' · no email on file, type it below'}`
            : lookupError
              ? `Could not look up the broker (${lookupError}). Type the email below.`
              : `No exact broker match for ${invoice.debtorName}. Pick one below or type the email.`}
      </p>
      {candidates.length > 0 && (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {candidates.map((c) => (
            <li key={`${c.debtorKey}:${c.email}`}>
              <button
                type="button"
                onClick={() => setTo(paperworkRecipients(c.email))}
                className="w-full px-3 py-2 text-left text-xs text-ink hover:bg-surface"
              >
                {brokerLine(c)} · {c.email}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <label className={labelClass}>To</label>
        <input value={to} onChange={(e) => setTo(e.target.value)} placeholder="broker@example.com" className={inputClass} />
        {invalid.length > 0 && <p className="mt-1 text-xs text-red">Not an email address: {invalid.join(', ')}</p>}
        {!looking && !hasBrokerEmail && (
          <p className="mt-1 text-xs text-muted">Add the broker's email, separated by “;”.</p>
        )}
      </div>
      <div>
        <label className={labelClass}>Subject</label>
        <input value={subject} onChange={(e) => setSubject(e.target.value)} className={inputClass} />
      </div>
      <div>
        <label className={labelClass}>Message</label>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={7} className={inputClass} />
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <span className={hasSignature ? 'text-green' : 'text-muted'}>
          {hasSignature ? '✓ Signature will be added' : 'No signature yet'}
        </span>
        <button
          type="button"
          onClick={() => setSignatureOpen(true)}
          className="rounded-lg border border-border px-3 py-1 text-xs text-accent hover:border-accent"
        >
          {hasSignature ? 'Edit signature' : 'Add signature'}
        </button>
      </div>
      <Modal
        open={signatureOpen}
        // Changes are saved as they are made, so closing loses nothing.
        onClose={() => setSignatureOpen(false)}
        title="Email signature"
        panelClassName="panel-surface rounded-xl p-5 w-[720px] max-w-[95vw] max-h-[95vh] overflow-y-auto"
      >
        <SignatureEditor initialHtml={signature} logo={logo} onHtml={setSignature} onLogo={setLogo} />
        <div className="mt-3 flex justify-end">
          <button type="button" onClick={() => setSignatureOpen(false)} className="rounded-lg btn-primary px-5 py-2 text-sm">
            Confirm signature
          </button>
        </div>
      </Modal>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy || !hasBrokerEmail || invalid.length > 0}
          onClick={() => void create()}
          className="rounded-lg btn-primary px-4 py-2 text-sm disabled:opacity-60"
        >
          {creating ? 'Preparing draft…' : 'Create Outlook draft'}
        </button>
        <span className="text-xs text-muted">
          Attaches the invoice's documents as one PDF{includeNoa ? ' with the NOA' : ' without the NOA'}.
        </span>
      </div>
      {note && <p className="text-sm text-green">{note}</p>}
      {error && <p className="text-sm text-red">{error}</p>}
    </div>
  );
}
