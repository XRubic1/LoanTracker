import { describe, expect, it } from 'vitest';
import {
  createRelayLink,
  fetchFromRelay,
  handleRelayRequest,
  LINK_LIFETIME_MS,
  openRelayToken,
  portalFileUrl,
} from './fileRelay';

const secret = 'test-secret-that-is-at-least-32-characters';
const relay = 'https://relay.example.workers.dev/';
const file = 'https://clients.trufunding.net/TMP_Images/rate%20con%253A1.pdf';
const app = 'https://app.example.github.io';
const env = { FILE_RELAY_SECRET: secret, ALLOWED_ORIGINS: `${app}/, http://localhost:5173` };

const tokenOf = (link: string) => new URL(link).searchParams.get('t')!;
const get = (link: string, origin: string | null = app, method = 'GET') =>
  new Request(link, { method, headers: origin ? { Origin: origin } : {} });

/** A portal that records what it was asked for. */
function portal(reply: () => Response = () => new Response('%PDF-bytes')) {
  const asked: { url: string; init?: RequestInit }[] = [];
  return {
    asked,
    fetch: async (url: string, init?: RequestInit) => {
      asked.push({ url, init });
      return reply();
    },
  };
}

describe('portalFileUrl', () => {
  it('accepts only https documents in the portal TMP_Images folder', () => {
    expect(portalFileUrl(file)).toBe(file);
    for (const bad of [
      'http://clients.trufunding.net/TMP_Images/a.pdf',
      'https://clients.trufunding.net/api/UserLogin',
      'https://clients.trufunding.net/TMP_Images/../api/UserLogin',
      'https://clients.trufunding.net/TMP_Images/%2e%2e/api/UserLogin',
      'https://trufunding.net.example.com/TMP_Images/a.pdf',
      'https://eviltrufunding.net/TMP_Images/a.pdf',
      'https://clients.trufunding.net:8443/TMP_Images/a.pdf',
      'https://user:pass@clients.trufunding.net/TMP_Images/a.pdf',
      'not a url',
    ]) {
      expect(portalFileUrl(bad), bad).toBeNull();
    }
  });

  it('accepts the merged invoice PDF on the report host, and nothing else there', () => {
    const merged = 'https://reports.trufunding.net/FilePreview.aspx?file=1&user=u&token=t';
    expect(portalFileUrl(merged)).toBe(merged);
    for (const bad of [
      'http://reports.trufunding.net/FilePreview.aspx?file=1',
      'https://reports.trufunding.net/BatchDetailsReport.aspx?file=1',
      'https://reports.trufunding.net/FilePreview.aspx/../web.config',
      'https://reports.trufunding.net/other/FilePreview.aspx',
      'https://clients.trufunding.net/FilePreview.aspx?file=1',
      'https://reports.trufunding.net.example.com/FilePreview.aspx',
    ]) {
      expect(portalFileUrl(bad), bad).toBeNull();
    }
  });
});

describe('relay links', () => {
  it('hides the portal address and gives it back to the holder of the secret', async () => {
    const link = await createRelayLink(relay, secret, file);
    expect(link).not.toContain('trufunding');
    expect(await openRelayToken(secret, tokenOf(link))).toBe(file);
  });

  it('refuses an expired, altered or foreign link', async () => {
    const token = tokenOf(await createRelayLink(relay, secret, file, 1000));
    expect(await openRelayToken(secret, token, 1000 + LINK_LIFETIME_MS)).toBeNull();
    const altered = token.slice(0, 20) + (token[20] === 'A' ? 'B' : 'A') + token.slice(21);
    expect(await openRelayToken(secret, altered, 1000)).toBeNull();
    expect(await openRelayToken(`${secret}-other`, token, 1000)).toBeNull();
    expect(await openRelayToken(secret, '', 1000)).toBeNull();
  });

  it('will not make a link with a weak secret, a plain relay or an outside file', async () => {
    await expect(createRelayLink(relay, 'short', file)).rejects.toThrow('at least 32');
    await expect(createRelayLink('http://relay.example.com', secret, file)).rejects.toThrow('https');
    await expect(createRelayLink(relay, secret, 'https://example.com/a.pdf')).rejects.toThrow('portal document');
  });
});

describe('handleRelayRequest', () => {
  it('streams the portal file to an allowed app', async () => {
    const p = portal();
    const response = await handleRelayRequest(get(await createRelayLink(relay, secret, file)), env, p.fetch);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('%PDF-bytes');
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe(app);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(p.asked).toHaveLength(1);
    expect(p.asked[0].url).toBe(file);
    expect(p.asked[0].init?.redirect).toBe('manual');
  });

  it('asks the portal for nothing when the request is not allowed', async () => {
    const p = portal();
    const link = await createRelayLink(relay, secret, file);
    const expired = await createRelayLink(relay, secret, file, Date.now() - LINK_LIFETIME_MS - 1);
    expect((await handleRelayRequest(get(link, 'https://other.example.com'), env, p.fetch)).status).toBe(403);
    expect((await handleRelayRequest(get(relay), env, p.fetch)).status).toBe(403);
    expect((await handleRelayRequest(get(expired), env, p.fetch)).status).toBe(403);
    expect((await handleRelayRequest(get(link, app, 'POST'), env, p.fetch)).status).toBe(405);
    expect((await handleRelayRequest(get(link), { ALLOWED_ORIGINS: app }, p.fetch)).status).toBe(500);
    expect(p.asked).toHaveLength(0);
  });

  it('reports a redirect or a portal failure instead of passing it on', async () => {
    const link = await createRelayLink(relay, secret, file);
    const redirect = portal(() => new Response(null, { status: 302, headers: { Location: 'https://example.com' } }));
    const response = await handleRelayRequest(get(link), env, redirect.fetch);
    expect(response.status).toBe(502);
    expect(response.headers.get('Location')).toBeNull();
    const down = async () => {
      throw new Error('offline');
    };
    expect((await handleRelayRequest(get(link), env, down)).status).toBe(502);
  });
});

describe('fetchFromRelay', () => {
  it('returns the file, or says which one failed', async () => {
    const blob = await fetchFromRelay(relay, 'pod.pdf', async () => new Response('abc'));
    expect(await blob.text()).toBe('abc');
    await expect(fetchFromRelay(relay, 'pod.pdf', async () => new Response('no', { status: 502 }))).rejects.toThrow(
      'pod.pdf (502)'
    );
    await expect(
      fetchFromRelay(relay, 'pod.pdf', async () => {
        throw new TypeError('blocked');
      })
    ).rejects.toThrow('could not be reached for pod.pdf');
  });
});
