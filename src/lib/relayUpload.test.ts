import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  uploadInvoiceImage,
  uploadToInvoiceInput,
  type PortalSession,
} from '../../supabase/functions/_shared/truPortal.ts';
import { createRelayLink, openRelayToken } from './fileRelay';
import {
  bytesToBase64,
  createUploadTicket,
  handleRelay,
  handleRelayUpload,
  judgeUpload,
  openReceipt,
  openUploadTicket,
  PENDING_HOLD_MS,
  pendingBlocks,
  sendToRelay,
  TICKET_HEADER,
  TICKET_LIFETIME_MS,
  type RelayAnswer,
  type UploadTicket,
} from './relayUpload';
import pinned from './portalUploadRequests.fixture.json';

const secret = 'test-secret-that-is-at-least-32-characters';
const relay = 'https://relay.example.workers.dev/';
const app = 'https://app.example.github.io';
const env = { FILE_RELAY_SECRET: secret, ALLOWED_ORIGINS: app };
const bytes = new Uint8Array([37, 80, 68, 70, 0, 255, 62, 63, 34, 92]);
const file = new File([bytes], 'POD "signed" \\ __RELAY_FILE__.pdf', { type: 'application/pdf' });

const session: PortalSession = {
  base: 'https://clients.trufunding.net',
  username: 'base64String',
  clientNo: '77',
  token: 'session-token',
  apiKey: 'portal-key',
};

const ticketFor = (extra: Partial<UploadTicket> = {}): UploadTicket => ({
  id: 'upload-1',
  kind: 'invoice',
  origin: session.base,
  username: session.username,
  apiKey: session.apiKey,
  target: 4600,
  fileName: file.name,
  fileType: file.type,
  fileSize: file.size,
  ...extra,
});

const accepted = () => new Response(JSON.stringify({ StatusResponse: '1', InfoResponse: 'Saved', Secret: 'x' }));

function portal(reply: () => Response = accepted) {
  const asked: { url: string; init?: RequestInit }[] = [];
  return {
    asked,
    fetch: async (url: string, init?: RequestInit) => {
      asked.push({ url: String(url), init });
      return reply();
    },
  };
}

const post = (ticket: string, body = bytesToBase64(bytes), origin: string | null = app) =>
  new Request(relay, {
    method: 'POST',
    headers: { [TICKET_HEADER]: ticket, ...(origin ? { Origin: origin } : {}) },
    body,
  });

afterEach(() => vi.unstubAllGlobals());

describe('the portal receives the same request either way', () => {
  it.each([
    ['an invoice document', ticketFor(), () => uploadInvoiceImage(session, 4600, file)],
    [
      'a revised invoice document',
      ticketFor({ kind: 'revised', target: 912, shipmentNum: 1700000000 }),
      () => uploadToInvoiceInput(session, 912, [file]),
    ],
  ])('%s', async (_name, ticket, direct) => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000_000);
    const straight = portal();
    vi.stubGlobal('fetch', straight.fetch);
    await direct();
    const relayed = portal();
    const response = await handleRelayUpload(post(await createUploadTicket(secret, ticket)), env, relayed.fetch);
    vi.restoreAllMocks();

    expect(response.status).toBe(200);
    expect(relayed.asked[0].url).toBe(straight.asked[0].url);
    expect(relayed.asked[0].init?.method).toBe('POST');
    expect(relayed.asked[0].init?.headers).toEqual(straight.asked[0].init?.headers);
    expect(relayed.asked[0].init?.body).toBe(straight.asked[0].init?.body);
  });
});

describe('upload tickets', () => {
  it('cannot be read by the app, expire, and only go to the portal', async () => {
    const ticket = await createUploadTicket(secret, ticketFor(), 1000);
    expect(atob(ticket.replace(/-/g, '+').replace(/_/g, '/'))).not.toContain('portal-key');
    expect(await openUploadTicket(secret, ticket, 1000)).toMatchObject({ target: 4600 });
    expect(await openUploadTicket(secret, ticket, 1000 + TICKET_LIFETIME_MS)).toBeNull();
    await expect(createUploadTicket(secret, ticketFor({ origin: 'https://example.com' }))).rejects.toThrow('portal');
  });

  it('are not interchangeable with download links', async () => {
    const link = await createRelayLink(relay, secret, `${session.base}/TMP_Images/a.pdf`);
    const downloadToken = new URL(link).searchParams.get('t')!;
    expect(await openUploadTicket(secret, downloadToken)).toBeNull();
    expect(await openRelayToken(secret, await createUploadTicket(secret, ticketFor()))).toBeNull();
  });
});

describe('handleRelayUpload', () => {
  it('returns only the portal status and message', async () => {
    const p = portal();
    const response = await handleRelayUpload(post(await createUploadTicket(secret, ticketFor())), env, p.fetch);
    const { receipt, ...reply } = (await response.json()) as RelayAnswer;
    expect(reply).toEqual({ accepted: true, status: '1', message: 'Saved' });
    expect(await openReceipt(secret, receipt, 'upload-1')).toEqual(reply);
    // Not for another upload, not altered, and not something the app can make itself.
    expect(await openReceipt(secret, receipt, 'upload-2')).toBeNull();
    expect(await openReceipt(secret, `${receipt.slice(0, -2)}AA`, 'upload-1')).toBeNull();
    expect(await openReceipt(secret, JSON.stringify(reply), 'upload-1')).toBeNull();
    expect(await openReceipt(secret, await createUploadTicket(secret, ticketFor()), 'upload-1')).toBeNull();
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(app);
    expect(p.asked).toHaveLength(1);
  });

  it('answers the browser preflight without calling the portal', async () => {
    const p = portal();
    const request = new Request(relay, { method: 'OPTIONS', headers: { Origin: app } });
    const response = await handleRelayUpload(request, env, p.fetch);
    expect(response.status).toBe(204);
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain(TICKET_HEADER);
    expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
    expect(p.asked).toHaveLength(0);
  });

  it('sends nothing to the portal for a bad request', async () => {
    const p = portal();
    const good = await createUploadTicket(secret, ticketFor());
    const old = await createUploadTicket(secret, ticketFor(), Date.now() - TICKET_LIFETIME_MS - 1);
    const sameLength = bytesToBase64(bytes).replace(/^./, '"');
    const requests: [Request, number][] = [
      [post(good, bytesToBase64(bytes), null), 403],
      [post(good, bytesToBase64(bytes), 'https://other.example.com'), 403],
      [post('forged'), 403],
      [post(old), 403],
      [post(good, bytesToBase64(new Uint8Array(40))), 400],
      [post(good, sameLength), 400],
      [new Request(relay, { method: 'PUT', headers: { Origin: app } }), 405],
    ];
    for (const [request, status] of requests) {
      expect((await handleRelayUpload(request, env, p.fetch)).status).toBe(status);
    }
    expect(p.asked).toHaveLength(0);
  });

  it('tries the portal once and reports an unclear answer as an error', async () => {
    const ticket = await createUploadTicket(secret, ticketFor());
    for (const reply of [() => new Response('<html>', { status: 200 }), () => new Response('', { status: 500 })]) {
      const p = portal(reply);
      expect((await handleRelayUpload(post(ticket), env, p.fetch)).status).toBe(502);
      expect(p.asked).toHaveLength(1);
    }
  });

  it('still serves downloads by GET', async () => {
    expect((await handleRelay(new Request(relay, { headers: { Origin: app } }), env)).status).toBe(403);
  });
});

describe('sendToRelay', () => {
  it('works end to end with the relay, sending the file once', async () => {
    const p = portal();
    let sends = 0;
    const reply = await sendToRelay(relay, await createUploadTicket(secret, ticketFor()), file, (url, init) => {
      sends += 1;
      const request = new Request(url, init);
      request.headers.set('Origin', app);
      return handleRelayUpload(request, env, p.fetch);
    });
    expect(reply.accepted).toBe(true);
    expect(sends).toBe(1);
    expect(p.asked).toHaveLength(1);
  });

  it('passes on why it failed', async () => {
    await expect(
      sendToRelay(relay, 't', file, async () => new Response('{"error":"expired"}', { status: 403 }))
    ).rejects.toThrow('expired');
  });
});

describe('what became of an upload', () => {
  const reply = (ok: boolean) => ({ accepted: ok, status: ok ? '1' : '2', message: '' });

  it('trusts the portal list over a missing or negative reply', () => {
    expect(judgeUpload({ reply: null, appeared: true })).toBe('success');
    expect(judgeUpload({ reply: reply(false), appeared: true })).toBe('success');
    expect(judgeUpload({ reply: reply(true), appeared: false })).toBe('success');
    expect(judgeUpload({ reply: reply(false), appeared: false })).toBe('failed');
    expect(judgeUpload({ reply: null, appeared: false })).toBe('pending');
  });

  it('blocks another upload while one may have landed', () => {
    const now = Date.parse('2026-01-01T12:00:00Z');
    const row = (ageMs: number) => ({
      message: 'Upload started (ref 1) (before 3)',
      created_at: new Date(now - ageMs).toISOString(),
    });
    expect(pendingBlocks(row(PENDING_HOLD_MS * 10), 4, now)).toBe('landed');
    expect(pendingBlocks(row(1000), 3, now)).toBe('in-progress');
    expect(pendingBlocks(row(PENDING_HOLD_MS + 1), 3, now)).toBeNull();
  });
});

describe('uploads without the relay', () => {
  // Captured from the code that was live before the request builders were shared with the relay.
  const who: PortalSession = { ...session, username: 'user "a"' };
  const doc = new File([new Uint8Array([37, 80, 68, 70, 0, 255])], 'POD "1".pdf', { type: 'application/pdf' });

  it.each([
    ['invoice', pinned.invoice, () => uploadInvoiceImage(who, 4600, doc)],
    ['revised invoice', pinned.revised, () => uploadToInvoiceInput(who, 912, [doc])],
  ])('send the portal exactly what they did before (%s)', async (_name, expected, send) => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000_000);
    const p = portal();
    vi.stubGlobal('fetch', p.fetch);
    await send();
    vi.restoreAllMocks();
    expect(p.asked[0].url).toBe(expected.url);
    expect(p.asked[0].init?.headers).toEqual(expected.headers);
    expect(p.asked[0].init?.body).toBe(expected.body);
  });
});
