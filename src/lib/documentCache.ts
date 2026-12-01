/**
 * Keeps downloaded invoice documents in memory, so the same file is not pulled through Supabase twice
 * (every download costs egress). The invoice's document list, which is small, is asked for again each
 * time, so a newly added document is always picked up. Reloading the page empties the cache.
 */

export interface DocumentRef {
  accountId: number;
  invoice: { invoiceKey: number; invoiceNo: string };
}

export interface ListedDocument {
  image_key: number;
  file_name: string;
  /** Short-lived file relay link, present when the relay is set up. */
  url?: string;
  /** The portal's merged PDF, listed alone when it cannot send the separate files. */
  merged?: boolean;
  /** On the merged PDF: changes when the invoice's documents do. */
  version?: string;
  /** Why this file cannot be fetched at all. */
  problem?: string;
}

export interface InvoiceDocument extends ListedDocument {
  /** Null for a document that was not asked for. */
  blob: Blob | null;
}

export interface DocumentSource {
  list(ref: DocumentRef): Promise<ListedDocument[]>;
  /** `wanted` comes from the list just asked for. Answers in the same order. */
  download(ref: DocumentRef, wanted: ListedDocument[]): Promise<{ fileName: string; blob: Blob }[]>;
}

export interface DocumentQuery {
  /** Which documents are needed. Left out means all of them. */
  want?: (document: ListedDocument) => boolean;
  /** Skip asking for the list when the wanted documents are already here (redrawing something just read). */
  reuse?: boolean;
}

interface Entry {
  list: ListedDocument[];
  blobs: Map<number, { fileName: string; blob: Blob }>;
}

const sizeOf = (entry: Entry) => [...entry.blobs.values()].reduce((total, file) => total + file.blob.size, 0);

const matches = (expected: ListedDocument[], received: { fileName: string }[]) =>
  expected.length === received.length && expected.every((doc, i) => doc.file_name === received[i].fileName);

export function createDocumentCache(source: DocumentSource, maxBytes: number) {
  /** Oldest use first. */
  const entries = new Map<string, Entry>();
  /** The last request per invoice, so two requests for it never download side by side. */
  const queue = new Map<string, Promise<unknown>>();

  const keep = (key: string, entry: Entry) => {
    entries.delete(key);
    entries.set(key, entry);
    let total = [...entries.values()].reduce((sum, e) => sum + sizeOf(e), 0);
    for (const [oldKey, old] of entries) {
      if (total <= maxBytes) break;
      if (oldKey === key) continue;
      entries.delete(oldKey);
      total -= sizeOf(old);
    }
  };

  const store = (entry: Entry, docs: ListedDocument[], files: { fileName: string; blob: Blob }[]) =>
    docs.forEach((doc, i) => entry.blobs.set(doc.image_key, files[i]));

  /** Take over a fresh list, dropping files that are gone, renamed or made again. */
  const refresh = (entry: Entry, list: ListedDocument[]) => {
    const fresh = new Map(list.map((doc) => [doc.image_key, doc]));
    const before = new Map(entry.list.map((doc) => [doc.image_key, doc.version]));
    for (const [imageKey, file] of entry.blobs) {
      const doc = fresh.get(imageKey);
      if (doc?.file_name !== file.fileName || doc.version !== before.get(imageKey)) entry.blobs.delete(imageKey);
    }
    entry.list = list;
  };

  const answer = (entry: Entry, want: (document: ListedDocument) => boolean): InvoiceDocument[] =>
    entry.list.map((doc) => ({ ...doc, blob: want(doc) ? (entry.blobs.get(doc.image_key)?.blob ?? null) : null }));

  const load = async (key: string, ref: DocumentRef, query: DocumentQuery): Promise<InvoiceDocument[]> => {
    const want = query.want ?? (() => true);
    const known = entries.get(key);

    if (query.reuse && known) {
      const needed = known.list.filter(want);
      if (needed.length > 0 && needed.every((doc) => known.blobs.has(doc.image_key))) {
        keep(key, known);
        return answer(known, want);
      }
    }

    // The list comes first: it says which files are new and carries the relay links.
    const entry: Entry = known ?? { list: [], blobs: new Map() };
    refresh(entry, await source.list(ref));

    const missing = entry.list.filter((doc) => want(doc) && !entry.blobs.has(doc.image_key));
    if (missing.length > 0) {
      const files = await source.download(ref, missing);
      if (!matches(missing, files)) throw new Error('The invoice documents changed while downloading. Try again.');
      store(entry, missing, files);
    }
    keep(key, entry);
    return answer(entry, want);
  };

  return {
    get(ref: DocumentRef, query: DocumentQuery = {}): Promise<InvoiceDocument[]> {
      const key = `${ref.accountId}:${ref.invoice.invoiceKey}`;
      const next = (queue.get(key) ?? Promise.resolve()).catch(() => {}).then(() => load(key, ref, query));
      queue.set(key, next);
      void next
        .catch(() => {})
        .then(() => {
          if (queue.get(key) === next) queue.delete(key);
        });
      return next;
    },
  };
}
