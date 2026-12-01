/**
 * Document downloads that skip Supabase. The portal-upload function hands the app a short-lived link,
 * and the file relay (relay/worker.ts, a Cloudflare Worker) fetches the file from the portal and passes
 * it straight to the browser. The portal address is encrypted inside the link, so only the relay and the
 * function (which share a secret) can read or make one.
 *
 * Used by the function, the Worker and the app, so only web-standard APIs belong here.
 */

export const LINK_LIFETIME_MS = 10 * 60 * 1000;
const MIN_SECRET_LENGTH = 32;

export interface RelayEnv {
  /** The same value as the function's FILE_RELAY_SECRET. */
  FILE_RELAY_SECRET?: string;
  /** Comma-separated web addresses the app is served from, such as https://name.github.io */
  ALLOWED_ORIGINS?: string;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

/** The portal's merged PDF of an invoice, on its report host. */
export const REPORT_FILE_URL = 'https://reports.trufunding.net/FilePreview.aspx';

/** Only documents in the portal's own TMP_Images folder, and its merged invoice PDF, may pass through the relay. */
export function portalFileUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const portalHost = url.hostname === 'trufunding.net' || url.hostname.endsWith('.trufunding.net');
  const plain = url.protocol === 'https:' && !url.port && !url.username && !url.password;
  const document = url.pathname.startsWith('/TMP_Images/') || `${url.origin}${url.pathname}` === REPORT_FILE_URL;
  return portalHost && plain && document ? url.href : null;
}

const toToken = (bytes: Uint8Array) => {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromToken = (text: string) =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function linkKey(secret: string): Promise<CryptoKey> {
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new Error(`FILE_RELAY_SECRET must be at least ${MIN_SECRET_LENGTH} characters.`);
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return await crypto.subtle.importKey('raw', digest, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/**
 * Encrypt a value so only a holder of the secret can read or make it. `purpose` is bound into the
 * token, so one made for one use is refused for every other. Download links have none.
 */
export async function seal(secret: string, value: unknown, purpose?: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const params: AesGcmParams = { name: 'AES-GCM', iv };
  if (purpose) params.additionalData = new TextEncoder().encode(purpose);
  const payload = new TextEncoder().encode(JSON.stringify(value));
  const cipher = new Uint8Array(await crypto.subtle.encrypt(params, await linkKey(secret), payload));
  const token = new Uint8Array(iv.length + cipher.length);
  token.set(iv);
  token.set(cipher, iv.length);
  return toToken(token);
}

/** What a token holds, or null when it is forged, altered or made for another purpose. */
export async function unseal(secret: string, token: string, purpose?: string): Promise<unknown> {
  const key = await linkKey(secret);
  try {
    const bytes = fromToken(token);
    const params: AesGcmParams = { name: 'AES-GCM', iv: bytes.slice(0, 12) };
    if (purpose) params.additionalData = new TextEncoder().encode(purpose);
    const plain = await crypto.subtle.decrypt(params, key, bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(plain)) as unknown;
  } catch {
    return null;
  }
}

/** A link to one portal document, good for a few minutes. */
export async function createRelayLink(
  relayUrl: string,
  secret: string,
  fileUrl: string,
  now = Date.now()
): Promise<string> {
  const link = new URL(relayUrl);
  if (link.protocol !== 'https:') throw new Error('FILE_RELAY_URL must be an https address.');
  const target = portalFileUrl(fileUrl);
  if (!target) throw new Error('That file is not a portal document.');
  link.searchParams.set('t', await seal(secret, { u: target, e: now + LINK_LIFETIME_MS }));
  return link.href;
}

/** The document a link points to, or null when the link is forged, altered or expired. */
export async function openRelayToken(secret: string, token: string, now = Date.now()): Promise<string | null> {
  const { u, e } = ((await unseal(secret, token)) ?? {}) as { u?: unknown; e?: unknown };
  return typeof u === 'string' && typeof e === 'number' && e > now ? portalFileUrl(u) : null;
}

/** Everything the Worker does. The file is streamed through, never stored or logged. */
export async function handleRelayRequest(
  request: Request,
  env: RelayEnv,
  fetchFile: Fetcher = (url, init) => fetch(url, init)
): Promise<Response> {
  const origin = request.headers.get('Origin');
  const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/+$/, ''));
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  };
  if (origin && !allowed.includes(origin)) return new Response('This address is not allowed.', { status: 403, headers });
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  const refuse = (status: number, message: string) => new Response(message, { status, headers });

  if (request.method !== 'GET') return refuse(405, 'Only downloads are served.');
  const secret = env.FILE_RELAY_SECRET ?? '';
  if (secret.length < MIN_SECRET_LENGTH) return refuse(500, 'The relay secret is not set.');
  const token = new URL(request.url).searchParams.get('t') ?? '';
  const target = await openRelayToken(secret, token);
  if (!target) return refuse(403, 'This link is not valid or has expired.');

  let file: Response;
  try {
    // A redirect could lead anywhere, so it is not followed.
    file = await fetchFile(target, { redirect: 'manual', headers: { Accept: '*/*' } });
  } catch {
    return refuse(502, 'The portal could not be reached.');
  }
  if (file.status !== 200) return refuse(502, `The portal could not send the file (${file.status}).`);
  return new Response(file.body, {
    status: 200,
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment' },
  });
}

/** The app's side: one document from its relay link. A failure is shown, never retried through Supabase. */
export async function fetchFromRelay(
  url: string,
  fileName: string,
  fetchFile: Fetcher = (u, init) => fetch(u, init)
): Promise<Blob> {
  let response: Response;
  try {
    response = await fetchFile(url, { cache: 'no-store', referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error(`The file relay could not be reached for ${fileName}.`);
  }
  if (!response.ok) throw new Error(`The file relay could not send ${fileName} (${response.status}).`);
  return await response.blob();
}
