/**
 * Upload tab backend. Saves client-portal logins (password encrypted with the PORTAL_CRED_KEY secret)
 * and uploads files to a TruFunding batch.
 *
 * JSON body:  { action: 'list' | 'save' | 'delete', ... }
 * Form body:  action=upload, accountId, batchId ('new' or an existing BatchUploadId), process ('true'|'false'), files[]
 */
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.0';
import { findFamily, nextRevisionNumber, revisionSuffix, stripRevision } from '../../../src/lib/revisedInvoices.ts';
import { createRelayLink, seal, unseal } from '../../../src/lib/fileRelay.ts';
import { isCheckableBatch } from '../../../src/lib/batchStatus.ts';
import { atMost } from '../../../src/lib/inBatches.ts';
import type { StoredBroker } from '../_shared/debtorRecord.ts';
import { MERGED_NOTE } from '../../../src/lib/portalDocuments.ts';
import {
  createUploadTicket,
  judgeUpload,
  MAX_UPLOAD_BYTES,
  openReceipt,
  pendingBlocks,
  type UploadTicket,
} from '../../../src/lib/relayUpload.ts';
import {
  base64,
  clientDetails,
  completeBroker,
  debtorAddress,
  createBatch,
  createRevisedInvoice,
  createSchedule,
  deleteInvoiceInput,
  listInvoiceInputFiles,
  listPendingInvoiceInputs,
  reachableInvoiceFiles,
  uploadToInvoiceInput,
  MAX_INVOICE_IMAGE_BYTES as MAX_REVISED_FILE_BYTES,
  fetchInvoiceFile,
  findBatch,
  listBatchInvoices,
  listBatches,
  listInvoiceFiles,
  listNoaDocuments,
  MAX_INVOICE_IMAGE_BYTES,
  normalizePortalUrl,
  portalLogin,
  processBatch,
  listBatchesOn,
  listCarrierBrokers,
  searchBrokers,
  searchInvoices,
  uploadInvoiceImage,
  uploadToBatch,
} from '../_shared/truPortal.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

/**
 * With the file relay set up, the app gets a link to each document, so the file itself never passes
 * through Supabase. Without it, nothing is added and the app downloads through this function.
 */
async function relayLink(fileUrl: string): Promise<{ url?: string }> {
  const relay = Deno.env.get('FILE_RELAY_URL') ?? '';
  const secret = Deno.env.get('FILE_RELAY_SECRET') ?? '';
  if (!relay && !secret) return {};
  return { url: await createRelayLink(relay, secret, fileUrl) };
}

/** Uploads have their own switch, so they can go back through this function while downloads stay on the relay. */
function uploadRelay(): { url: string; secret: string } | null {
  const url = Deno.env.get('FILE_RELAY_URL') ?? '';
  const secret = Deno.env.get('FILE_RELAY_SECRET') ?? '';
  const on = (Deno.env.get('FILE_RELAY_UPLOADS') ?? '').trim().toLowerCase() === 'on';
  return on && secret && url.startsWith('https://') ? { url, secret } : null;
}

const JOB_PURPOSE = 'upload-job';
const UNCONFIRMED = 'The upload could not be confirmed. Check the invoice in the portal before trying again.';

/** What `upload_finish` needs to know about an upload sent through the relay. Travels sealed with the app. */
interface UploadJob {
  rowId: number;
  /** Also in the ticket, and returned in the relay's receipt. */
  uploadId: string;
  kind: UploadTicket['kind'];
  accountId: number;
  userId: string;
  /** The invoice key, or the unprocessed invoice's id. */
  target: number;
  invoiceNo: string;
  fileName: string;
  fileSize: number;
  /** Documents the portal showed before the upload: image keys, or file names for a revised invoice. */
  before: (number | string)[];
}

/** The chosen file's name, type and size as the app reports them, or null when unusable. */
function uploadFileDetails(body: Record<string, unknown>) {
  const fileName = String(body.fileName ?? '').trim().slice(0, 200);
  const fileType = String(body.fileType ?? '').slice(0, 100);
  const fileSize = Number(body.fileSize);
  const usable = fileName && Number.isInteger(fileSize) && fileSize > 0 && fileSize <= MAX_UPLOAD_BYTES;
  return usable ? { fileName, fileType, fileSize } : null;
}

// --- password encryption (AES-GCM) ---

async function cryptoKey(): Promise<CryptoKey> {
  const secret = Deno.env.get('PORTAL_CRED_KEY');
  if (!secret || secret.length < 16) {
    throw new Error('PORTAL_CRED_KEY is not set. Add it as a Supabase function secret (16+ characters).');
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

const toB64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromB64 = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

async function encrypt(plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await cryptoKey(), new TextEncoder().encode(plain))
  );
  return `${toB64(iv)}.${toB64(cipher)}`;
}

async function decrypt(stored: string): Promise<string> {
  const [iv, cipher] = stored.split('.');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(iv) },
    await cryptoKey(),
    fromB64(cipher)
  );
  return new TextDecoder().decode(plain);
}

// --- request context ---

interface Caller {
  userId: string;
  email: string;
  /** The team owner whose accounts this person works with. */
  ownerId: string;
  /** Every team under the super admin. Anyone can use their logins to upload. */
  sharedOwnerIds: string[];
  isOwner: boolean;
  /** Super admins may change any login. */
  isPlatformAdmin: boolean;
}

/** Every team the super admin has set up. They all share client logins for uploading. */
async function allTeamOwnerIds(admin: ReturnType<typeof createClient>, ownerId: string): Promise<string[]> {
  const { data } = await admin.from('companies').select('owner_id').not('owner_id', 'is', null);
  const ids = new Set<string>([ownerId]);
  for (const row of (data as { owner_id: string | null }[] | null) ?? []) {
    if (row.owner_id) ids.add(row.owner_id);
  }
  return [...ids];
}

async function resolveCaller(
  req: Request,
  admin: ReturnType<typeof createClient>
): Promise<Caller | null> {
  const jwt = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!jwt) return null;
  const { data } = await admin.auth.getUser(jwt);
  if (!data.user) return null;
  const { data: membership } = await admin
    .from('team_members')
    .select('owner_id')
    .eq('member_id', data.user.id)
    .limit(1)
    .maybeSingle();
  const ownerId = (membership?.owner_id as string | undefined) ?? data.user.id;
  const email = (data.user.email ?? '').trim().toLowerCase();
  const { data: isAdmin } = email
    ? await admin.from('platform_admins').select('email').eq('email', email).maybeSingle()
    : { data: null };
  return {
    userId: data.user.id,
    email: data.user.email ?? '',
    ownerId,
    sharedOwnerIds: await allTeamOwnerIds(admin, ownerId),
    isOwner: ownerId === data.user.id,
    isPlatformAdmin: Boolean(isAdmin),
  };
}

type AccountRow = {
  id: number;
  owner_id: string;
  label: string;
  portal_url: string;
  username: string;
  password_enc: string;
  client_id: number | null;
};

/** Only the team that saved a login (or a super admin) can change it. Everyone else can only upload with it. */
const canEditAccount = (caller: Caller, a: AccountRow) =>
  caller.isPlatformAdmin || (caller.isOwner && a.owner_id === caller.ownerId);

const publicAccount = (a: AccountRow, caller: Caller) => ({
  id: a.id,
  can_edit: canEditAccount(caller, a),
  client_id: a.client_id,
  label: a.label,
  portal_url: a.portal_url,
  username: a.username,
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    let caller = await resolveCaller(req, admin);
    if (!caller) return json({ error: 'Sign in to use uploads.' }, 401);

    const isForm = (req.headers.get('content-type') ?? '').includes('multipart/form-data');
    const form = isForm ? await req.formData() : null;
    const body = (form ? {} : await req.json().catch(() => ({}))) as Record<string, unknown>;
    // A platform admin can set up or change logins on behalf of a team: { asOwner: <team owner id> }. Ignored for anyone else.
    if (caller.isPlatformAdmin && typeof body.asOwner === 'string' && body.asOwner) {
      caller = { ...caller, ownerId: body.asOwner, sharedOwnerIds: await allTeamOwnerIds(admin, body.asOwner), isOwner: true };
    }
    const action = String(form ? form.get('action') : body.action ?? '');

    if (action === 'list') {
      const [{ data: accounts }, { data: log }] = await Promise.all([
        admin.from('portal_upload_accounts').select('*').in('owner_id', caller.sharedOwnerIds).order('label'),
        admin
          .from('portal_upload_log')
          .select('id, account_label, batch_no, file_names, processed, status, message, uploaded_by, created_at')
          .in('owner_id', caller.sharedOwnerIds)
          .order('created_at', { ascending: false })
          .limit(50),
      ]);
      // Which team each login's client belongs to, so a list can be narrowed to one team.
      const rows = (accounts ?? []) as AccountRow[];
      const [{ data: clients }, { data: companies }] = await Promise.all([
        admin.from('clients').select('id, owner_id').in('id', rows.map((a) => a.client_id).filter((id) => id != null)),
        admin.from('companies').select('owner_id, name').not('owner_id', 'is', null),
      ]);
      const clientOwner = new Map((clients ?? []).map((c) => [Number(c.id), String(c.owner_id)]));
      const teamName = new Map((companies ?? []).map((c) => [String(c.owner_id), String(c.name)]));
      return json({
        accounts: rows.map((a) => {
          const teamId = clientOwner.get(Number(a.client_id)) ?? a.owner_id;
          return { ...publicAccount(a, caller), team_id: teamId, team: teamName.get(teamId) ?? '' };
        }),
        log: log ?? [],
        canManage: caller.isOwner || caller.isPlatformAdmin,
      });
    }

    if (action === 'save' || action === 'delete') {
      if (!caller.isOwner && !caller.isPlatformAdmin) {
        return json({ error: 'Only the account owner can change saved logins.' }, 403);
      }
    }

    if (action === 'save') {
      const label = String(body.label ?? '').trim();
      const username = String(body.username ?? '').trim();
      const password = String(body.password ?? '');
      const portalUrl = normalizePortalUrl(String(body.portal_url ?? 'https://clients.trufunding.net'));
      const clientId = body.client_id != null ? Number(body.client_id) : null;
      let id = body.id != null ? Number(body.id) : null;
      if (id == null && clientId != null) {
        // One login per client: saving again updates the existing one.
        const { data: existingForClient } = await admin
          .from('portal_upload_accounts')
          .select('id')
          .in('owner_id', caller.sharedOwnerIds)
          .eq('client_id', clientId)
          .maybeSingle();
        if (existingForClient) id = existingForClient.id as number;
      }
      if (id == null && clientId != null) {
        // A login saved before logins were tied to clients: take it over instead of adding a second one.
        const { data: unlinked } = await admin
          .from('portal_upload_accounts')
          .select('id')
          .in('owner_id', caller.sharedOwnerIds)
          .is('client_id', null)
          .ilike('label', label)
          .limit(1)
          .maybeSingle();
        if (unlinked) id = unlinked.id as number;
      }
      if (id != null) {
        const { data: target } = await admin
          .from('portal_upload_accounts')
          .select('*')
          .eq('id', id)
          .in('owner_id', caller.sharedOwnerIds)
          .maybeSingle();
        if (!target) return json({ error: 'Login not found.' }, 404);
        if (!canEditAccount(caller, target as AccountRow)) {
          return json({ error: 'This login was saved by another team. Only that team can change it.' }, 403);
        }
      }
      if (!label || !username) return json({ error: 'Enter a client name and username.' }, 400);
      if (!portalUrl) return json({ error: 'The portal address must be an https trufunding.net address.' }, 400);
      if (id == null && !password) return json({ error: 'Enter the password.' }, 400);

      // One portal login belongs to one client: the same username would file one carrier's invoices under two.
      // Checked for new logins and changed usernames only, across every team.
      const { data: current } = id != null ? await admin.from('portal_upload_accounts').select('username').eq('id', id).maybeSingle() : { data: null };
      if (String(current?.username ?? '').toLowerCase() !== username.toLowerCase()) {
        const { data: taken, error: takenError } = await admin
          .from('portal_upload_accounts')
          .select('id, label')
          .ilike('username', username.replace(/[\\%_]/g, '\\$&'))
          .eq('portal_url', portalUrl)
          .neq('id', id ?? 0)
          .limit(1)
          .maybeSingle();
        if (takenError) return json({ error: takenError.message }, 400);
        if (taken) return json({ error: `This portal login is already set up for ${taken.label}. Each client needs its own.` }, 409);
      }

      // Make sure the credentials work before saving them.
      let checkPassword = password;
      if (id != null && !password) {
        const { data: existing } = await admin
          .from('portal_upload_accounts')
          .select('password_enc')
          .eq('id', id)
          .in('owner_id', caller.sharedOwnerIds)
          .maybeSingle();
        if (!existing) return json({ error: 'Login not found.' }, 404);
        checkPassword = await decrypt(existing.password_enc as string);
      }
      try {
        await portalLogin(portalUrl, username, checkPassword);
      } catch (err) {
        return json({ error: err instanceof Error ? err.message : 'Portal login failed.' }, 400);
      }

      const row: Record<string, unknown> = { label, username, portal_url: portalUrl };
      if (clientId != null) row.client_id = clientId;
      if (password) row.password_enc = await encrypt(password);
      const query =
        id != null
          ? admin.from('portal_upload_accounts').update(row).eq('id', id).in('owner_id', caller.sharedOwnerIds)
          : admin.from('portal_upload_accounts').insert({ ...row, owner_id: caller.ownerId });
      const { data, error } = await query.select('*').single();
      if (error) return json({ error: error.message }, 400);
      return json({ account: publicAccount(data as AccountRow, caller) });
    }

    if (action === 'delete') {
      const { data: target } = await admin
        .from('portal_upload_accounts')
        .select('*')
        .eq('id', Number(body.id))
        .in('owner_id', caller.sharedOwnerIds)
        .maybeSingle();
      if (!target) return json({ error: 'Login not found.' }, 404);
      if (!canEditAccount(caller, target as AccountRow)) {
        return json({ error: 'This login was saved by another team. Only that team can remove it.' }, 403);
      }
      const { error } = await admin
        .from('portal_upload_accounts')
        .delete()
        .eq('id', Number(body.id))
        .in('owner_id', caller.sharedOwnerIds);
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    if (
      action === 'batches' ||
      action === 'noa_list' ||
      action === 'noa_file' ||
      action === 'broker_lookup' ||
      action === 'upload' ||
      action === 'invoice_search' ||
      action === 'carrier_brokers' ||
      action === 'invoice_upload' ||
      action === 'invoice_files' ||
      action === 'invoice_header' ||
      action === 'invoice_download' ||
      action === 'invoice_download_log' ||
      action === 'invoice_package' ||
      action === 'revised_create' ||
      action === 'revised_list' ||
      action === 'revised_remove' ||
      action === 'revised_process' ||
      action === 'revised_upload' ||
      action === 'batch_find' ||
      action === 'day_batches' ||
      action === 'batch_invoice_package' ||
      action === 'batch_download_log' ||
      action === 'invoice_upload_prepare' ||
      action === 'revised_upload_prepare' ||
      action === 'upload_finish'
    ) {
      const accountId = Number(form ? form.get('accountId') : body.accountId);
      const { data: account } = await admin
        .from('portal_upload_accounts')
        .select('*')
        .eq('id', accountId)
        .in('owner_id', caller.sharedOwnerIds)
        .maybeSingle();
      if (!account) return json({ error: 'Login not found.' }, 404);
      const acct = account as AccountRow;
      const base = normalizePortalUrl(acct.portal_url);
      if (!base) return json({ error: 'This saved login has an invalid portal address.' }, 400);

      const session = await portalLogin(base, acct.username, await decrypt(acct.password_enc)).catch((err) => {
        throw new Error(err instanceof Error ? err.message : 'Portal login failed.');
      });

      if (action === 'batches') {
        const batches = await listBatches(session);
        return json({
          batches: batches.map((b) => ({ id: b.BatchUploadId, batch_no: b.BatchNo, note: b.Note ?? '' })),
        });
      }

      if (action === 'noa_list') {
        const documents = await listNoaDocuments(session);
        return json({
          documents: await Promise.all(
            documents.map(async (d) => ({
              doc_key: d.docKey,
              description: d.description,
              date: d.droppedAt ? new Date(d.droppedAt).toISOString() : null,
              extension: (new URL(d.url).pathname.split('.').pop() ?? 'pdf').toLowerCase(),
              ...(await relayLink(d.url)),
            }))
          ),
        });
      }

      if (action === 'noa_file') {
        // Listed again so the address comes from the portal, never from the browser.
        const doc = (await listNoaDocuments(session)).find((d) => d.docKey === Number(body.docKey));
        if (!doc) return json({ error: 'That NOA is no longer in the portal.' }, 404);
        const bytes = await fetchInvoiceFile({ imageKey: doc.docKey, fileName: doc.fileName, url: doc.url });
        const extension = (new URL(doc.url).pathname.split('.').pop() ?? 'pdf').toLowerCase();
        // An expired session can answer with a web page; make sure a PDF really is a PDF.
        if (extension === 'pdf' && String.fromCharCode(...bytes.subarray(0, 4)) !== '%PDF') {
          return json({ error: 'The portal did not send the NOA file.' }, 502);
        }
        return json({ extension, data: base64(bytes) });
      }

      if (action === 'broker_lookup') {
        const invoiceKey = Number(body.invoiceKey);
        const invoiceNo = String(body.invoiceNo ?? '').trim();
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);
        // The customer is taken from the invoice in the portal, not from the browser.
        const found = (await searchInvoices(session, { invoice: invoiceNo })).find((i) => i.invoiceKey === invoiceKey);
        if (!found) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);

        const brokers = await searchBrokers(session, found.debtorName);
        // Matched on the customer's key only, so a similarly named broker is never picked by itself.
        const match = found.debtorKey ? brokers.find((b) => b.debtorKey === found.debtorKey) : undefined;
        // The full record is read once per run, by the first carrier that meets the broker, and kept. The carriers
        // after it reuse it and, when asked (`withAging`), only read their own aging.
        let broker: Awaited<ReturnType<typeof completeBroker>>['broker'] | null = null;
        if (match) {
          const { data: kept } = await admin.from('broker_factorsoft').select('*').eq('debtor_key', match.debtorKey).maybeSingle();
          const stored: StoredBroker | null = kept
            ? {
                debtorKey: Number(kept.debtor_key),
                emails: (kept.emails as string[] | null) ?? [],
                creditLimit: Number(kept.credit_limit ?? 0),
                warning: String(kept.warning ?? ''),
                notes: String(kept.notes ?? ''),
                fetchedAt: String(kept.fetched_at),
              }
            : null;
          // `fresh`: the caller wants FactorSoft's record as it is now, not the kept copy.
          const done = await completeBroker(session, match, { stored: body.fresh === true ? null : stored, withAging: body.withAging === true });
          broker = done.broker;
          if (done.fresh) {
            // A failed save only means the next carrier reads the record again.
            await admin.from('broker_factorsoft').upsert({
              debtor_key: done.fresh.debtorKey || match.debtorKey,
              broker_name: match.name,
              mc: match.mc.replace(/\D/g, ''),
              city: match.city,
              state: match.state,
              emails: done.fresh.emails,
              credit_limit: done.fresh.creditLimit,
              warning: done.fresh.warning,
              notes: done.fresh.notes,
              fetched_at: done.fresh.fetchedAt,
            });
          }
        }
        return json({
          customer: found.debtorName,
          broker,
          candidates: match ? [] : brokers.filter((b) => b.email).slice(0, 10),
        });
      }

      // The carrier name and the broker's address, for the generated invoice PDF.
      if (action === 'invoice_header') {
        const invoiceKey = Number(body.invoiceKey);
        const invoiceNo = String(body.invoiceNo ?? '').trim();
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);
        const found = (await searchInvoices(session, { invoice: invoiceNo })).find((i) => i.invoiceKey === invoiceKey);
        if (!found) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);
        const [client, debtor] = await Promise.all([
          clientDetails(session),
          found.debtorKey ? debtorAddress(session, found.debtorKey).catch(() => null) : Promise.resolve(null),
        ]);
        return json({
          carrierName: client.name,
          debtorName: debtor?.name || found.debtorName,
          debtorAddress: debtor ? [debtor.addr1, debtor.addr2].filter((x) => x.replace(/[\s,]/g, '')).join(', ') : '',
        });
      }

      // The brokers this client billed in the last year, for the historical check's list.
      if (action === 'carrier_brokers') return json({ brokers: await listCarrierBrokers(session) });

      if (action === 'invoice_search') {
        const invoice = String(body.invoice ?? '').trim();
        const debtorName = String(body.debtorName ?? '').trim();
        const poId = String(body.poId ?? '').trim();
        if (!invoice && !debtorName && !poId) {
          return json({ error: 'Enter an invoice number, a customer name or a PO number.' }, 400);
        }
        return json({
          invoices: await searchInvoices(session, { invoice, debtorName, poId, lastYear: body.lastYear === true }),
        });
      }

      // ---- uploads through the file relay ----
      /** The history row is written before the file is sent, so an upload that is never reported still shows. */
      const startUpload = async (batchNo: string, fileName: string, message: string): Promise<number> => {
        const { data, error } = await admin
          .from('portal_upload_log')
          .insert({
            owner_id: caller.ownerId,
            account_id: acct.id,
            account_label: acct.label,
            batch_no: batchNo,
            file_names: [fileName],
            processed: false,
            status: 'pending',
            message,
            uploaded_by: caller.email,
          })
          .select('id')
          .single();
        if (error) throw new Error(`The upload could not be recorded, so it was not started (${error.message}).`);
        return data.id as number;
      };

      if (action === 'upload_finish') {
        const secret = Deno.env.get('FILE_RELAY_SECRET') ?? '';
        const job = (await unseal(secret, String(body.job ?? ''), JOB_PURPOSE)) as UploadJob | null;
        if (!job || job.accountId !== acct.id || job.userId !== caller.userId) {
          return json({ error: 'That upload is not known.' }, 400);
        }
        const invoice = job.kind === 'invoice';
        const done = invoice
          ? `Uploaded 1 file to invoice ${job.invoiceNo}.`
          : `Uploaded 1 document to invoice #${job.invoiceNo}.`;
        const { data: row } = await admin
          .from('portal_upload_log')
          .select('status, message')
          .eq('id', job.rowId)
          .maybeSingle();
        if (!row) return json({ error: UNCONFIRMED }, 502);
        // Asked again after it was settled: answer as before.
        if (row.status === 'success') return json({ invoice_no: job.invoiceNo, message: done });
        if (row.status === 'failed') return json({ error: row.message }, 502);

        // Only the relay can make this, so the app cannot claim the portal said something it did not.
        const reply = await openReceipt(secret, String(body.receipt ?? ''), job.uploadId);

        // The portal's own list says whether the document arrived.
        let after: (number | string)[];
        let added: (number | string)[];
        try {
          after = invoice
            ? (await listInvoiceFiles(session, job.target, true)).map((f) => f.imageKey)
            : await listInvoiceInputFiles(session, job.target, true);
          added = invoice ? after.filter((key) => !job.before.includes(key)) : after.slice(job.before.length);
        } catch {
          return json({ error: UNCONFIRMED }, 502);
        }

        const outcome = judgeUpload({ reply, appeared: added.length > 0 });
        const problem = String(body.problem ?? '').slice(0, 200);
        const text =
          outcome === 'success'
            ? done
            : outcome === 'failed'
              ? reply?.message || `The portal rejected ${job.fileName}.`
              : `${problem ? `${problem} ` : ''}${UNCONFIRMED}`;
        // The markers are what block a repeat upload to the invoice.
        const markers = !invoice || outcome === 'failed'
          ? ''
          : outcome === 'success'
            ? ` (ref ${job.target})`
            : ` (ref ${job.target}) (before ${job.before.length})`;
        await admin
          .from('portal_upload_log')
          .update({ status: outcome, message: `${text}${markers}` })
          .eq('id', job.rowId)
          .eq('status', 'pending');
        if (outcome !== 'success') return json({ error: text }, 502);
        return json({
          invoice_no: job.invoiceNo,
          message: text,
          debug: {
            requestId: job.rowId,
            through: 'file relay',
            sent: [
              { name: job.fileName, bytes: job.fileSize, portalStatus: reply?.status ?? '', portalInfo: reply?.message ?? '' },
            ],
            portalBeforeCount: job.before.length,
            portalAfterCount: after.length,
            portalAdded: added,
          },
        });
      }

      // ---- revised invoices ----
      type RevisedRow = {
        id: number;
        owner_id: string;
        account_id: number;
        invoice_input_id: number;
        original_invoice_no: string;
        new_invoice_no: string;
        po_no: string;
        broker: string;
        amount: number;
        status: string;
        created_by: string | null;
        created_at: string;
      };
      const logRevised = (label: string, names: string[], message: string, status = 'success') =>
        admin.from('portal_upload_log').insert({
          owner_id: caller.ownerId,
          account_id: acct.id,
          account_label: acct.label,
          batch_no: `Revised · ${label}`,
          file_names: names,
          processed: false,
          status,
          message,
          uploaded_by: caller.email,
        });
      const openRevised = async (): Promise<RevisedRow[]> => {
        const { data } = await admin
          .from('portal_revised_invoices')
          .select('*')
          .eq('account_id', acct.id)
          .in('owner_id', caller.sharedOwnerIds)
          .eq('status', 'created')
          .order('created_at', { ascending: false });
        return (data ?? []) as RevisedRow[];
      };
      const money = (n: number) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

      if (action === 'revised_list') {
        const rows = await openRevised();
        const waiting = new Set((await listPendingInvoiceInputs(session)).map((p) => p.invoiceInputId));
        const attached = new Map<number, string[]>();
        await Promise.all(
          rows
            .filter((r) => waiting.has(Number(r.invoice_input_id)))
            .map(async (r) => attached.set(r.id, await listInvoiceInputFiles(session, Number(r.invoice_input_id))))
        );
        return json({
          revised: rows.map((r) => ({
            files: attached.get(r.id) ?? [],
            id: r.id,
            original_invoice_no: r.original_invoice_no,
            new_invoice_no: r.new_invoice_no,
            po_no: r.po_no,
            broker: r.broker,
            amount: Number(r.amount),
            created_by: r.created_by,
            created_at: r.created_at,
            // False when the invoice was processed or removed in the portal itself.
            in_portal: waiting.has(Number(r.invoice_input_id)),
          })),
        });
      }

      if (action === 'revised_create') {
        const invoiceKey = Number(body.invoiceKey);
        const invoiceNo = String(body.invoiceNo ?? '').trim();
        const amount = Math.round(Number(body.amount) * 100) / 100;
        const description = String(body.description ?? '').trim().slice(0, 200);
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);
        if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
          return json({ error: 'Enter the difference amount, greater than 0.' }, 400);
        }
        // The invoice may be the original or one of its revisions; either way the family is the same.
        const results = await searchInvoices(session, { invoice: stripRevision(invoiceNo) || invoiceNo });
        const picked = results.find((i) => i.invoiceKey === invoiceKey);
        if (!picked) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);
        const { base, members, original } = findFamily(results, picked);
        const source = original ?? picked;
        const basePo = (source.poId || picked.poId).replace(/R\d*$/i, '');
        if (!basePo) return json({ error: `Invoice ${base} has no PO number, so a revised one cannot be made.` }, 400);

        const suffix = revisionSuffix(nextRevisionNumber(members));
        const newInvoiceNo = `${base}${suffix}`;
        const newPoNo = `${basePo}${suffix}`;

        const already = (await openRevised()).find((r) => r.original_invoice_no === base);
        if (already) {
          return json({ error: `A revised invoice for #${base} (#${already.new_invoice_no}) is already waiting. Process or remove it first.` }, 409);
        }
        const waitingInPortal = (await listPendingInvoiceInputs(session)).find((p) => p.invoiceNo === newInvoiceNo);
        if (waitingInPortal) {
          return json({ error: `The portal already has an unprocessed invoice #${newInvoiceNo}.` }, 409);
        }

        const created = await createRevisedInvoice(session, source, amount, description, newInvoiceNo, newPoNo);
        const { data: saved, error: saveError } = await admin
          .from('portal_revised_invoices')
          .insert({
            owner_id: caller.ownerId,
            account_id: acct.id,
            account_label: acct.label,
            invoice_input_id: created.invoiceInputId,
            original_invoice_key: source.invoiceKey,
            original_invoice_no: base,
            new_invoice_no: created.newInvoiceNo,
            po_no: created.poNo,
            broker: created.broker,
            amount,
            created_by: caller.email,
          })
          .select('id')
          .single();
        if (saveError) {
          return json({
            error: `Invoice #${created.newInvoiceNo} was created in the portal but could not be recorded here (${saveError.message}). Check the schedule page in the portal.`,
          }, 500);
        }
        await logRevised(
          `Invoice ${created.newInvoiceNo}`,
          [created.newInvoiceNo],
          `Created for ${money(amount)} from invoice #${base}, ${created.broker}, PO ${created.poNo}.`
        );
        return json({
          revised: {
            id: saved.id,
            original_invoice_no: base,
            new_invoice_no: created.newInvoiceNo,
            po_no: created.poNo,
            broker: created.broker,
            amount,
          },
        });
      }

      if (action === 'revised_upload_prepare') {
        const relay = uploadRelay();
        if (!relay) return json({ relay: false });
        const row = (await openRevised()).find((r) => r.id === Number(body.id));
        if (!row) return json({ error: 'That revised invoice is no longer waiting.' }, 404);
        const inputId = Number(row.invoice_input_id);
        const stillWaiting = (await listPendingInvoiceInputs(session)).some((p) => p.invoiceInputId === inputId);
        if (!stillWaiting) return json({ error: "That invoice is no longer on the portal's schedule list." }, 409);
        const file = uploadFileDetails(body);
        if (!file) return json({ error: 'Choose one file of 16 MB or less.' }, 400);

        // No ticket unless the list can be read: it is how the upload is confirmed.
        const before = await listInvoiceInputFiles(session, inputId, true);
        const uploadId = crypto.randomUUID();
        const ticket = await createUploadTicket(relay.secret, {
          id: uploadId,
          kind: 'revised',
          origin: session.base,
          username: session.username,
          apiKey: session.apiKey,
          target: inputId,
          shipmentNum: Math.floor(Date.now() / 1000),
          ...file,
        });
        const rowId = await startUpload(
          `Revised · Documents ${row.new_invoice_no}`,
          file.fileName,
          'Upload started, not confirmed yet.'
        );
        const job: UploadJob = {
          rowId,
          uploadId,
          kind: 'revised',
          accountId: acct.id,
          userId: caller.userId,
          target: inputId,
          invoiceNo: row.new_invoice_no,
          fileName: file.fileName,
          fileSize: file.fileSize,
          before,
        };
        return json({ relay: true, url: relay.url, ticket, job: await seal(relay.secret, job, JOB_PURPOSE) });
      }

      if (action === 'revised_upload') {
        const row = (await openRevised()).find((r) => r.id === Number(form?.get('id')));
        if (!row) return json({ error: 'That revised invoice is no longer waiting.' }, 404);
        const stillWaiting = (await listPendingInvoiceInputs(session)).some(
          (p) => p.invoiceInputId === Number(row.invoice_input_id)
        );
        if (!stillWaiting) return json({ error: "That invoice is no longer on the portal's schedule list." }, 409);

        const docs = (form?.getAll('files') ?? []).filter((f): f is File => f instanceof File);
        if (docs.length === 0) return json({ error: 'Choose at least one file.' }, 400);
        const tooBig = docs.find((f) => f.size > MAX_INVOICE_IMAGE_BYTES);
        if (tooBig) return json({ error: `${tooBig.name} is larger than 16 MB.` }, 400);

        try {
          await uploadToInvoiceInput(session, Number(row.invoice_input_id), docs);
          await logRevised(
            `Documents ${row.new_invoice_no}`,
            docs.map((f) => f.name),
            `Uploaded ${docs.length} document${docs.length === 1 ? '' : 's'} to invoice #${row.new_invoice_no}.`
          );
          return json({ uploaded: docs.length });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Upload failed.';
          await logRevised(`Documents ${row.new_invoice_no}`, docs.map((f) => f.name), message, 'failed');
          return json({ error: message }, 502);
        }
      }

      if (action === 'revised_remove') {
        const row = (await openRevised()).find((r) => r.id === Number(body.id));
        if (!row) return json({ error: 'That revised invoice is no longer waiting.' }, 404);
        const waiting = (await listPendingInvoiceInputs(session)).some((p) => p.invoiceInputId === Number(row.invoice_input_id));
        if (waiting) await deleteInvoiceInput(session, Number(row.invoice_input_id));
        await admin
          .from('portal_revised_invoices')
          .update({ status: 'removed', finished_by: caller.email, finished_at: new Date().toISOString() })
          .eq('id', row.id);
        await logRevised(`Removed ${row.new_invoice_no}`, [row.new_invoice_no], `Removed before processing (${money(Number(row.amount))}).`);
        return json({ ok: true });
      }

      if (action === 'revised_process') {
        const ids = (Array.isArray(body.ids) ? (body.ids as unknown[]).map(Number) : []).filter(Number.isFinite).slice(0, 100);
        if (ids.length === 0) return json({ error: 'Choose at least one invoice to process.' }, 400);
        const rows = (await openRevised()).filter((r) => ids.includes(r.id));
        if (rows.length !== new Set(ids).size) {
          return json({ error: 'Some of the chosen invoices are no longer waiting. Refresh the list and try again.' }, 409);
        }
        const waiting = new Set((await listPendingInvoiceInputs(session)).map((p) => p.invoiceInputId));
        const gone = rows.filter((r) => !waiting.has(Number(r.invoice_input_id)));
        if (gone.length) {
          return json({
            error: `These are no longer on the portal's schedule list: ${gone.map((r) => '#' + r.new_invoice_no).join(', ')}. Remove them from the list and try again.`,
          }, 409);
        }

        const total = rows.reduce((n, r) => n + Number(r.amount), 0);
        const names = rows.map((r) => r.new_invoice_no);
        try {
          const portalMessage = await createSchedule(session, rows.map((r) => Number(r.invoice_input_id)));
          await admin
            .from('portal_revised_invoices')
            .update({ status: 'processed', finished_by: caller.email, finished_at: new Date().toISOString() })
            .in('id', rows.map((r) => r.id));
          await logRevised(
            `Processed ${rows.length} invoice${rows.length === 1 ? '' : 's'}`,
            names,
            `Processed ${rows.length} revised invoice${rows.length === 1 ? '' : 's'}, ${money(total)}. ${portalMessage}`
          );
          return json({ processed: rows.length, total, message: portalMessage });
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Processing failed.';
          await logRevised(`Process failed`, names, message, 'failed');
          return json({ error: message }, 502);
        }
      }

      // The day's purchased batches. Invoices are listed for PROCESSED batches and for ones still on their way that have an amount (see batchStatus.ts).
      if (action === 'day_batches') {
        const day = String(body.date ?? '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ error: 'Choose a date.' }, 400);
        const batches = await listBatchesOn(session, day);
        // Batches the app already checked: their invoices are not listed again.
        const skip = new Set(Array.isArray(body.skip) ? (body.skip as unknown[]).map(Number) : []);
        const out = await atMost(3, batches, async (b) => {
          const readable = isCheckableBatch({ status: b.status, check_amount: b.checkAmount });
          const invoices = readable && !skip.has(b.batchNo) ? await listBatchInvoices(session, b.transKey) : [];
          return {
            trans_key: b.transKey,
            batch_no: b.batchNo,
            post_date: b.postDate,
            check_amount: b.checkAmount,
            status: b.status,
            invoice_count: b.invoiceCount,
            invoices: invoices.map((i) => ({ invoice_key: i.invoiceKey, invoice_no: i.invoiceNo, customer: i.customer, amount: i.amount, po: i.po })),
          };
        });
        return json({ batches: out });
      }

      if (action === 'batch_find') {
        const batchNo = Number(String(body.batchNo ?? '').replace(/\D/g, ''));
        if (!batchNo) return json({ error: 'Enter a batch number.' }, 400);
        const batch = await findBatch(session, batchNo);
        if (!batch) return json({ error: `Batch ${batchNo} was not found for ${acct.label}.` }, 404);
        const invoices = await listBatchInvoices(session, batch.transKey);
        return json({
          batch: {
            trans_key: batch.transKey,
            batch_no: batch.batchNo,
            post_date: batch.postDate,
            check_amount: batch.checkAmount,
            status: batch.status,
          },
          invoices: invoices.map((i) => ({
            invoice_key: i.invoiceKey,
            invoice_no: i.invoiceNo,
            customer: i.customer,
            amount: i.amount,
          })),
        });
      }

      if (action === 'batch_invoice_package') {
        const transKey = Number(body.transKey);
        const invoiceKey = Number(body.invoiceKey);
        if (!transKey || !invoiceKey) return json({ error: 'Find the batch first.' }, 400);
        // The invoice must be part of that batch, and the batch part of this login's account.
        const inBatch = (await listBatchInvoices(session, transKey)).find((i) => i.invoiceKey === invoiceKey);
        if (!inBatch) return json({ error: 'That invoice is not in this batch.' }, 404);

        const available = await reachableInvoiceFiles(session, invoiceKey, inBatch.invoiceNo);
        const out: { file_name: string; data: string }[] = [];
        let total = 0;
        for (let i = 0; i < available.length; i += 4) {
          const group = available.slice(i, i + 4);
          const bytes = await Promise.all(group.map((f) => fetchInvoiceFile(f)));
          bytes.forEach((b, k) => {
            total += b.length;
            out.push({ file_name: group[k].fileName, data: base64(b) });
          });
          if (total > 28 * 1024 * 1024) {
            return json({ error: `Invoice ${inBatch.invoiceNo} has more than 28 MB of documents.` }, 413);
          }
        }
        const merged = available.some((f) => f.merged);
        return json({ invoice_no: inBatch.invoiceNo, customer: inBatch.customer, files: out, merged });
      }

      if (action === 'batch_download_log') {
        const batchNo = Number(body.batchNo);
        const message = String(body.message ?? '').slice(0, 300);
        await admin.from('portal_upload_log').insert({
          owner_id: caller.ownerId,
          account_id: acct.id,
          account_label: acct.label,
          batch_no: `Download · Batch ${batchNo}`,
          file_names: [`Batch_${batchNo}.zip`],
          processed: false,
          status: 'success',
          message,
          uploaded_by: caller.email,
        });
        return json({ ok: true });
      }

      if (
        action === 'invoice_files' ||
        action === 'invoice_download' ||
        action === 'invoice_download_log' ||
        action === 'invoice_package'
      ) {
        const invoiceKey = Number(body.invoiceKey);
        const invoiceNo = String(body.invoiceNo ?? '').trim();
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);

        // The invoice must really belong to this login.
        const found = (await searchInvoices(session, { invoice: invoiceNo })).find((i) => i.invoiceKey === invoiceKey);
        if (!found) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);

        const logDownload = (fileNames: string[], message: string) =>
          admin.from('portal_upload_log').insert({
            owner_id: caller.ownerId,
            account_id: acct.id,
            account_label: acct.label,
            batch_no: `Download · Invoice ${found.invoiceNo}`,
            file_names: fileNames,
            processed: false,
            status: 'success',
            message,
            uploaded_by: caller.email,
          });

        // One history line for a combined PDF, written once after all its documents were fetched.
        if (action === 'invoice_download_log') {
          const names = Array.isArray(body.fileNames) ? (body.fileNames as unknown[]).map(String).slice(0, 100) : [];
          await logDownload(
            names,
            String(body.message ?? '').slice(0, 300) ||
              `Combined ${names.length} document${names.length === 1 ? '' : 's'} into one PDF.`
          );
          return json({ ok: true });
        }

        // When the portal cannot send a file, this is its merged PDF instead.
        const available = await reachableInvoiceFiles(session, invoiceKey, found.invoiceNo);
        const merged = available.some((f) => f.merged);

        // Every requested document in one round trip: one login, one lookup, files fetched side by side.
        if (action === 'invoice_package') {
          const wanted = Array.isArray(body.imageKeys) ? (body.imageKeys as unknown[]).map(Number) : null;
          const chosen = wanted ? available.filter((f) => wanted.includes(f.imageKey)) : available;
          const out: { file_name: string; data: string }[] = [];
          let total = 0;
          for (let i = 0; i < chosen.length; i += 4) {
            const group = chosen.slice(i, i + 4);
            const bytes = await Promise.all(group.map((f) => fetchInvoiceFile(f)));
            bytes.forEach((b, k) => {
              total += b.length;
              out.push({ file_name: group[k].fileName, data: base64(b) });
            });
            if (total > 28 * 1024 * 1024) {
              return json({ error: `Invoice ${found.invoiceNo} has more than 28 MB of documents. Download them one at a time.` }, 413);
            }
          }
          if (body.log === true && out.length) {
            await logDownload(
              out.map((f) => f.file_name),
              merged ? MERGED_NOTE : out.length === 1 ? 'Downloaded.' : `Downloaded ${out.length} documents.`
            );
          }
          return json({ files: out });
        }

        if (action === 'invoice_files') {
          return json({
            files: await Promise.all(
              available.map(async (f) => ({
                image_key: f.imageKey,
                file_name: f.fileName,
                merged: f.merged,
                version: f.version,
                problem: f.problem,
                ...(f.problem ? {} : await relayLink(f.url)),
              }))
            ),
          });
        }

        const wanted = available.find((f) => f.imageKey === Number(body.imageKey));
        if (!wanted) return json({ error: 'That document is no longer on the invoice.' }, 404);
        const bytes = await fetchInvoiceFile(wanted);
        // Pieces of a combined PDF are logged once as a whole, not one by one.
        if (body.skipLog !== true) await logDownload([wanted.fileName], wanted.merged ? MERGED_NOTE : 'Downloaded.');
        return new Response(bytes, {
          headers: { ...cors, 'Content-Type': 'application/octet-stream' },
        });
      }

      // A relay upload that is not confirmed yet holds further uploads to the same invoice for a few
      // minutes, so a file cannot be sent twice while it is still on its way. Finished uploads block nothing.
      const uploadUnderway = async (invoiceKey: number, invoiceNo: string): Promise<boolean> => {
        const { data } = await admin
          .from('portal_upload_log')
          .select('message, created_at')
          .eq('account_id', acct.id)
          .eq('status', 'pending')
          .eq('batch_no', `Invoice ${invoiceNo}`)
          .order('created_at', { ascending: false })
          .limit(50);
        const open = ((data ?? []) as { message: string | null; created_at: string }[]).filter((row) =>
          String(row.message ?? '').includes(`(ref ${invoiceKey})`)
        );
        if (open.length === 0) return false;
        const filesNow = (await listInvoiceFiles(session, invoiceKey, true)).length;
        return open.some((row) => pendingBlocks(row, filesNow) === 'in-progress');
      };
      const underwayMessage = (invoiceNo: string) =>
        `An upload to invoice ${invoiceNo} was started a few minutes ago and is not confirmed. Check the invoice, and wait 5 minutes before trying again.`;

      if (action === 'invoice_upload_prepare') {
        const relay = uploadRelay();
        if (!relay) return json({ relay: false });
        const invoiceKey = Number(body.invoiceKey);
        const invoiceNo = String(body.invoiceNo ?? '').trim();
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);
        const file = uploadFileDetails(body);
        if (!file) return json({ error: 'Choose one file of 16 MB or less.' }, 400);

        // The invoice must really belong to this login: look it up again before allowing an upload.
        const found = (await searchInvoices(session, { invoice: invoiceNo })).find((i) => i.invoiceKey === invoiceKey);
        if (!found) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);
        if (await uploadUnderway(invoiceKey, found.invoiceNo)) {
          return json({ error: underwayMessage(found.invoiceNo) }, 409);
        }

        // No ticket unless the list can be read: it is how the upload is confirmed.
        const before = (await listInvoiceFiles(session, invoiceKey, true)).map((f) => f.imageKey);
        const uploadId = crypto.randomUUID();
        const ticket = await createUploadTicket(relay.secret, {
          id: uploadId,
          kind: 'invoice',
          origin: session.base,
          username: session.username,
          apiKey: session.apiKey,
          target: invoiceKey,
          ...file,
        });
        const rowId = await startUpload(
          `Invoice ${found.invoiceNo}`,
          file.fileName,
          `Upload started, not confirmed yet. (ref ${invoiceKey}) (before ${before.length})`
        );
        const job: UploadJob = {
          rowId,
          uploadId,
          kind: 'invoice',
          accountId: acct.id,
          userId: caller.userId,
          target: invoiceKey,
          invoiceNo: found.invoiceNo,
          fileName: file.fileName,
          fileSize: file.fileSize,
          before,
        };
        return json({ relay: true, url: relay.url, ticket, job: await seal(relay.secret, job, JOB_PURPOSE) });
      }

      if (action === 'invoice_upload') {
        const invoiceKey = Number(form?.get('invoiceKey'));
        const invoiceNo = String(form?.get('invoiceNo') ?? '').trim();
        const imageFiles = (form?.getAll('files') ?? []).filter((f): f is File => f instanceof File);
        if (!invoiceKey || !invoiceNo) return json({ error: 'Find the invoice first.' }, 400);
        if (imageFiles.length === 0) return json({ error: 'Choose at least one file.' }, 400);
        const tooLarge = imageFiles.find((f) => f.size > MAX_INVOICE_IMAGE_BYTES);
        if (tooLarge) return json({ error: `${tooLarge.name} is larger than 16 MB.` }, 400);

        // The invoice must really belong to this login: look it up again before uploading.
        const found = (await searchInvoices(session, { invoice: invoiceNo })).find((i) => i.invoiceKey === invoiceKey);
        if (!found) return json({ error: `Invoice ${invoiceNo} was not found for ${acct.label}.` }, 404);

        if (await uploadUnderway(invoiceKey, found.invoiceNo)) {
          return json({ error: underwayMessage(found.invoiceNo) }, 409);
        }

        const names = imageFiles.map((f) => f.name);
        const record = (status: string, message: string) =>
          admin.from('portal_upload_log').insert({
            owner_id: caller.ownerId,
            account_id: acct.id,
            account_label: acct.label,
            batch_no: `Invoice ${found.invoiceNo}`,
            file_names: names,
            processed: false,
            status,
            message,
            uploaded_by: caller.email,
          });
        const uploaded: string[] = [];
        // Debug trail: what arrived, what the portal already had, what each call returned, what it has now.
        const debug: Record<string, unknown> = {
          requestId: crypto.randomUUID(),
          receivedAt: new Date().toISOString(),
          received: imageFiles.map((f) => ({ name: f.name, bytes: f.size, type: f.type })),
          sent: [] as unknown[],
        };
        const listNames = async () => {
          try {
            return (await listInvoiceFiles(session, invoiceKey)).map((f) => ({ imageKey: f.imageKey, name: f.fileName }));
          } catch (e) {
            return `could not list: ${e instanceof Error ? e.message : String(e)}`;
          }
        };
        const beforeList = await listNames();
        debug.portalBeforeCount = Array.isArray(beforeList) ? beforeList.length : beforeList;
        try {
          for (const file of imageFiles) {
            const started = Date.now();
            const reply = await uploadInvoiceImage(session, invoiceKey, file);
            (debug.sent as unknown[]).push({
              name: file.name,
              bytes: file.size,
              ms: Date.now() - started,
              portalStatus: String(reply.StatusResponse ?? ''),
              portalInfo: String(reply.InfoResponse ?? ''),
            });
            console.log('invoice_upload', debug.requestId, file.name, file.size, JSON.stringify(reply).slice(0, 300));
            uploaded.push(file.name);
          }
          const afterList = await listNames();
          debug.portalAfterCount = Array.isArray(afterList) ? afterList.length : afterList;
          // Only what this upload added, so the debug stays short.
          if (Array.isArray(beforeList) && Array.isArray(afterList)) {
            const known = new Set(beforeList.map((e) => e.imageKey));
            debug.portalAdded = afterList.filter((e) => !known.has(e.imageKey));
          }
          const message = `Uploaded ${uploaded.length} file${uploaded.length === 1 ? '' : 's'} to invoice ${found.invoiceNo}.`;
          await record('success', `${message} (ref ${invoiceKey})`);
          return json({ invoice_no: found.invoiceNo, message, debug });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Upload failed.';
          const message = uploaded.length ? `${reason} (${uploaded.join(', ')} went through.)` : reason;
          await record('failed', message);
          return json({ error: message }, 502);
        }
      }

      const files = (form?.getAll('files') ?? []).filter((f): f is File => f instanceof File);
      if (files.length === 0) return json({ error: 'Choose at least one file.' }, 400);
      const tooBig = files.find((f) => f.size > MAX_FILE_BYTES);
      if (tooBig) return json({ error: `${tooBig.name} is larger than 25 MB.` }, 400);

      const batchChoice = String(form?.get('batchId') ?? 'new');
      const shouldProcess = String(form?.get('process') ?? 'false') === 'true';
      const hasExcel = files.some((f) => /\.xlsx?$/i.test(f.name));
      if (shouldProcess && !hasExcel) {
        return json({ error: 'The portal needs at least one Excel file (.xls or .xlsx) to process a batch.' }, 400);
      }

      const log = async (status: string, batchNo: string | null, processed: boolean, message: string) => {
        await admin.from('portal_upload_log').insert({
          owner_id: caller.ownerId,
          account_id: acct.id,
          account_label: acct.label,
          batch_no: batchNo,
          file_names: files.map((f) => f.name),
          processed,
          status,
          message,
          uploaded_by: caller.email,
        });
      };

      let batch;
      try {
        batch =
          batchChoice === 'new'
            ? await createBatch(session)
            : (await listBatches(session)).find((b) => String(b.BatchUploadId) === batchChoice);
        if (!batch) throw new Error('That batch is no longer open in the portal.');

        for (const file of files) await uploadToBatch(session, batch, file);

        let message = `Uploaded ${files.length} file${files.length === 1 ? '' : 's'}.`;
        if (shouldProcess) message += ` ${await processBatch(session, batch)}`;
        await log('success', batch.BatchNo, shouldProcess, message);
        return json({ batch_no: batch.BatchNo, processed: shouldProcess, message });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upload failed.';
        await log('failed', batch?.BatchNo ?? null, false, message);
        return json({ error: message, batch_no: batch?.BatchNo ?? null }, 502);
      }
    }

    return json({ error: 'Unknown action.' }, 400);
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : 'Something went wrong.' }, 500);
  }
});
