import { useEffect, useState } from 'react';
import { fetchNoaFile, listNoaDocuments, saveBlob, type PortalAccount, type PortalNoa } from '@/lib/portalUpload';

const selectClass =
  'rounded-lg border border-border bg-surface px-3 py-2 text-sm text-ink outline-none focus:border-accent disabled:opacity-60';
const labelClass = 'mb-1 block text-[10px] font-medium uppercase tracking-widest text-label';

const noaLabel = (doc: PortalNoa) =>
  doc.date ? `${doc.description} (${new Date(doc.date).toLocaleDateString('en-US')})` : doc.description;

/** Download a client's Notice of Assignment from the portal as its own file; the newest is preselected. */
export function NoaDownloadPanel({ accounts }: { accounts: PortalAccount[] }) {
  const [accountId, setAccountId] = useState<number | ''>('');
  /** null while looking up. */
  const [documents, setDocuments] = useState<PortalNoa[] | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Look up only after a client is picked, so opening the page does not sign in to the portal.
  useEffect(() => {
    setDocuments(null);
    setChosen(null);
    setError(null);
    if (accountId === '') return;
    let cancelled = false;
    listNoaDocuments(accountId)
      .then(({ documents: list }) => {
        if (cancelled) return;
        setDocuments(list);
        setChosen(list[0]?.doc_key ?? null);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Could not look up the NOA');
      });
    return () => {
      cancelled = true;
    };
  }, [accountId]);

  const download = async () => {
    if (accountId === '' || chosen == null) return;
    setDownloading(true);
    setError(null);
    try {
      const noa = await fetchNoaFile(accountId, chosen);
      const client = (accounts.find((a) => a.id === accountId)?.label ?? '')
        .replace(/[^A-Za-z0-9]+/g, '_')
        .replace(/^_|_$/g, '');
      saveBlob(noa.blob, client ? noa.fileName.replace('.', `_${client}.`) : noa.fileName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed');
    } finally {
      setDownloading(false);
    }
  };

  if (accounts.length === 0) {
    return <div className="px-4 py-8 text-center text-[12px] text-muted">No client has a portal login yet. Set one up on the Clients tab.</div>;
  }

  return (
    <div className="space-y-2 px-4 py-4">
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={labelClass}>Client</label>
          <select
            value={accountId}
            disabled={downloading}
            onChange={(e) => setAccountId(e.target.value ? Number(e.target.value) : '')}
            className={selectClass}
          >
            <option value="">Pick a client</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        {documents && documents.length > 1 && (
          <div>
            <label className={labelClass}>NOA</label>
            <select
              value={chosen ?? ''}
              disabled={downloading}
              onChange={(e) => setChosen(Number(e.target.value))}
              className={selectClass}
            >
              {documents.map((doc) => (
                <option key={doc.doc_key} value={doc.doc_key}>
                  {noaLabel(doc)}
                </option>
              ))}
            </select>
          </div>
        )}
        <button
          type="button"
          disabled={downloading || chosen == null}
          onClick={() => void download()}
          className="rounded-lg btn-primary px-5 py-2 text-sm disabled:opacity-60"
        >
          {downloading ? 'Downloading…' : 'Download NOA'}
        </button>
      </div>
      {accountId !== '' && !documents && !error && <p className="text-xs text-muted">Looking for the NOA…</p>}
      {documents?.length === 0 && <p className="text-xs text-muted">No NOA found for this client.</p>}
      {documents?.length === 1 && <p className="text-xs text-muted">{noaLabel(documents[0])}</p>}
      {error && <p className="text-sm text-red">{error}</p>}
    </div>
  );
}
