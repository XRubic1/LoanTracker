/**
 * Document uploads that skip Supabase. The portal-upload function checks that the upload is allowed and
 * hands the app a short-lived ticket. The app sends the file to the file relay, which builds the portal's
 * request and passes it on. The ticket is encrypted: the app cannot read the portal key inside it.
 *
 * Used by the function, the Worker and the app, so only web-standard APIs belong here.
 */
import {
  INVOICE_IMAGE_PATH,
  INVOICE_INPUT_PATH,
  invoiceImageBody,
  invoiceInputBody,
  PORTAL_JSON_HEADERS,
  portalJson,
} from '../../supabase/functions/_shared/portalPayload.ts';
import { handleRelayRequest, seal, unseal, type RelayEnv } from './fileRelay.ts';

export const TICKET_LIFETIME_MS = 2 * 60 * 1000;
/** The most the portal's invoice upload accepts. */
export const MAX_UPLOAD_BYTES = 16 * 1024 * 1024;
/** How long an upload with no known result keeps another one from starting. */
export const PENDING_HOLD_MS = 5 * 60 * 1000;
export const TICKET_HEADER = 'X-Relay-Ticket';
const TICKET_PURPOSE = 'upload-ticket';
const RECEIPT_PURPOSE = 'upload-receipt';
const PORTAL_TIMEOUT_MS = 60_000;

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export interface UploadTicket {
  /** One upload; the relay's receipt carries it back. */
  id: string;
  /** `invoice` adds to an invoice; `revised` attaches to an unprocessed one. */
  kind: 'invoice' | 'revised';
  origin: string;
  username: string;
  apiKey: string;
  /** The invoice key, or the unprocessed invoice's id. */
  target: number;
  /** Only for `revised`. */
  shipmentNum?: number;
  fileName: string;
  fileType: string;
  fileSize: number;
}

/** The portal's own answer, nothing else. */
export interface PortalReply {
  accepted: boolean;
  status: string;
  message: string;
}

/** What the Worker answers: the reply, and the same reply sealed for the function. */
export type RelayAnswer = PortalReply & { receipt: string };

/** The portal's reply as the relay sealed it, or null when there is none for this upload. */
export async function openReceipt(secret: string, receipt: string, uploadId: string): Promise<PortalReply | null> {
  const r = (await unseal(secret, receipt, RECEIPT_PURPOSE)) as (PortalReply & { id?: string }) | null;
  if (!r || r.id !== uploadId || typeof r.accepted !== 'boolean') return null;
  return { accepted: r.accepted, status: r.status, message: r.message };
}

const isPortalOrigin = (origin: string) => {
  try {
    const url = new URL(origin);
    const host = url.hostname === 'trufunding.net' || url.hostname.endsWith('.trufunding.net');
    return host && url.protocol === 'https:' && !url.port && url.origin === origin;
  } catch {
    return false;
  }
};

export async function createUploadTicket(secret: string, ticket: UploadTicket, now = Date.now()): Promise<string> {
  if (!isPortalOrigin(ticket.origin)) throw new Error('Uploads can only go to the portal.');
  return seal(secret, { ...ticket, expires: now + TICKET_LIFETIME_MS }, TICKET_PURPOSE);
}

export async function openUploadTicket(secret: string, token: string, now = Date.now()): Promise<UploadTicket | null> {
  const t = (await unseal(secret, token, TICKET_PURPOSE)) as (UploadTicket & { expires?: number }) | null;
  if (!t || typeof t.expires !== 'number' || t.expires <= now) return null;
  return (t.kind === 'invoice' || t.kind === 'revised') && isPortalOrigin(t.origin) ? t : null;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * The portal request for a ticket. The file is dropped into a finished body, which is far cheaper than
 * building JSON around it, and safe because base64 holds nothing JSON would escape.
 */
export function portalUploadRequest(ticket: UploadTicket, base64: string): { url: string; body: string } {
  // A new marker each time, so no file or user name can be mistaken for the file's place.
  const marker = `__RELAY_FILE_${crypto.randomUUID()}__`;
  const who = { username: ticket.username, apiKey: ticket.apiKey };
  const file = { name: ticket.fileName, type: ticket.fileType, base64: marker };
  const path = ticket.kind === 'invoice' ? INVOICE_IMAGE_PATH : INVOICE_INPUT_PATH;
  const template = portalJson(
    ticket.kind === 'invoice'
      ? invoiceImageBody(who, ticket.target, file)
      : invoiceInputBody(who, ticket.target, ticket.shipmentNum ?? 0, file, 1, 1)
  );
  const [head, tail] = template.split(marker);
  return { url: `${ticket.origin}${path}`, body: head + base64 + tail };
}

const allowedOrigins = (env: RelayEnv) =>
  (env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/+$/, ''));

/** The Worker's side of an upload. Never repeats a request: a second one would add the document twice. */
export async function handleRelayUpload(
  request: Request,
  env: RelayEnv,
  fetchPortal: Fetcher = (url, init) => fetch(url, init)
): Promise<Response> {
  const origin = request.headers.get('Origin') ?? '';
  const headers: Record<string, string> = { 'Cache-Control': 'no-store', Vary: 'Origin' };
  // Uploads only ever come from the app, so the origin must be there.
  if (!allowedOrigins(env).includes(origin) || !origin) {
    return new Response('This address is not allowed.', { status: 403, headers });
  }
  headers['Access-Control-Allow-Origin'] = origin;
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, POST',
        'Access-Control-Allow-Headers': `content-type, ${TICKET_HEADER}`,
        'Access-Control-Max-Age': '600',
      },
    });
  }
  const answer = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { ...headers, 'Content-Type': 'application/json' } });

  if (request.method !== 'POST') return answer(405, { error: 'Only uploads are accepted.' });
  const secret = env.FILE_RELAY_SECRET ?? '';
  if (secret.length < 32) return answer(500, { error: 'The relay secret is not set.' });
  const ticket = await openUploadTicket(secret, request.headers.get(TICKET_HEADER) ?? '');
  if (!ticket) return answer(403, { error: 'This upload ticket is not valid or has expired.' });

  const base64 = await request.text();
  const expected = 4 * Math.ceil(ticket.fileSize / 3);
  if (
    ticket.fileSize <= 0 ||
    ticket.fileSize > MAX_UPLOAD_BYTES ||
    base64.length !== expected ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  ) {
    return answer(400, { error: 'The file does not match its upload ticket.' });
  }

  const { url, body } = portalUploadRequest(ticket, base64);
  let status = 0;
  try {
    const response = await fetchPortal(url, {
      method: 'POST',
      headers: PORTAL_JSON_HEADERS,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(PORTAL_TIMEOUT_MS),
    });
    status = response.status;
    if (!response.ok) throw new Error('not ok');
    const data = JSON.parse(await response.text()) as Record<string, unknown>;
    const reply: PortalReply = {
      accepted: String(data.StatusResponse) === '1',
      status: String(data.StatusResponse ?? ''),
      message: String(data.InfoResponse ?? '').slice(0, 300),
    };
    const receipt = await seal(secret, { ...reply, id: ticket.id }, RECEIPT_PURPOSE);
    return answer(200, { ...reply, receipt });
  } catch {
    // The portal may or may not have the file; the function checks its list.
    return answer(502, {
      error: status ? `The portal gave an unexpected response (${status}).` : 'The portal did not answer.',
    });
  }
}

/** Everything the Worker serves: downloads by GET, uploads by POST. */
export const handleRelay = (request: Request, env: RelayEnv): Promise<Response> =>
  request.method === 'GET' ? handleRelayRequest(request, env) : handleRelayUpload(request, env);

/** The app's side: send one file to the relay and return the portal's answer. */
export async function sendToRelay(
  relayUrl: string,
  ticket: string,
  file: Blob,
  fetchRelay: Fetcher = (url, init) => fetch(url, init)
): Promise<RelayAnswer> {
  const body = bytesToBase64(new Uint8Array(await file.arrayBuffer()));
  let response: Response;
  try {
    response = await fetchRelay(relayUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', [TICKET_HEADER]: ticket },
      body,
      referrerPolicy: 'no-referrer',
    });
  } catch {
    throw new Error('The file relay could not be reached.');
  }
  const data = (await response.json().catch(() => null)) as (RelayAnswer & { error?: string }) | null;
  if (!response.ok || !data || typeof data.accepted !== 'boolean') {
    throw new Error(data?.error ?? `The file relay could not send the file (${response.status}).`);
  }
  return data;
}

/**
 * What became of an upload. A document the portal shows is a success whatever else was said. `reply` is
 * the portal's answer from the relay's sealed receipt, never the app's word.
 */
export function judgeUpload(input: { reply: PortalReply | null; appeared: boolean }): 'success' | 'failed' | 'pending' {
  if (input.appeared || input.reply?.accepted) return 'success';
  return input.reply ? 'failed' : 'pending';
}

/**
 * Whether an unfinished upload still blocks another one: it landed (the portal has more files than
 * before it), or it began so recently that it may still be on its way.
 */
export function pendingBlocks(
  row: { message: string | null; created_at: string },
  filesNow: number,
  now = Date.now()
): 'landed' | 'in-progress' | null {
  const before = /\(before (\d+)\)/.exec(row.message ?? '');
  if (before && filesNow > Number(before[1])) return 'landed';
  return now - Date.parse(row.created_at) < PENDING_HOLD_MS ? 'in-progress' : null;
}
