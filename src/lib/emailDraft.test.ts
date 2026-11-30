import { describe, expect, it } from 'vitest';
import { buildEmailDraft, paperworkEmail, paperworkRecipients, splitEmails } from '@/lib/emailDraft';

describe('splitEmails', () => {
  it('separates several addresses and reports what is not one', () => {
    expect(splitEmails('a@x.com; b@y.net, a@x.com  nope')).toEqual({
      valid: ['a@x.com', 'b@y.net'],
      invalid: ['nope'],
    });
  });
});

describe('paperworkRecipients', () => {
  it('adds the archive after the broker, once', () => {
    expect(paperworkRecipients('a@x.com, archivetru.cadence@gmail.com')).toBe(
      'a@x.com; archivetru.cadence@gmail.com'
    );
    expect(paperworkRecipients('')).toBe('archivetru.cadence@gmail.com');
  });
});

describe('paperworkEmail', () => {
  it('names the invoice and load', () => {
    const email = paperworkEmail('18384', '125109');
    expect(email.subject).toBe('Inv# 18384 Load# 125109 Paperwork Packet');
    expect(email.body).toBe(
      'Hi,\n\nPlease find attached paperwork for Load# 125109.\n' +
        'Please let us know if everything is in order and the paperwork is received.\n\nThank you!'
    );
  });

  it('leaves the load out when there is none', () => {
    const email = paperworkEmail('18384', ' ');
    expect(email.subject).toBe('Inv# 18384 Paperwork Packet');
    expect(email.body).toContain('for Inv# 18384.');
  });
});

/** The decoded text of the first part with this content type. */
function part(eml: string, type: string): string {
  const encoded = eml.split(`Content-Type: ${type}`)[1].split('\r\n\r\n')[1].split('\r\n--')[0];
  return atob(encoded.replace(/\r\n/g, ''));
}

describe('buildEmailDraft', () => {
  it('puts a formatted signature in an HTML message, with its pictures inside', () => {
    const eml = buildEmailDraft({
      to: ['a@x.com'],
      subject: 'Hi',
      body: 'A <b> & co\nSecond',
      attachment: { fileName: 'a.pdf', bytes: new Uint8Array([1, 2, 3]) },
      signatureHtml: '<p style="color:red">Jane</p><img src="data:image/png;base64,iVBORw0KGgo=" width="180">',
    });
    expect(eml).toContain('Content-Type: multipart/related;');
    expect(eml).toContain('Content-ID: <signature-image-1>');
    expect(eml).toContain('iVBORw0KGgo=');
    const html = part(eml, 'text/html');
    expect(html).toContain('A &lt;b&gt; &amp; co<br>Second');
    expect(html).toContain('<p style="color:red">Jane</p><img src="cid:signature-image-1" width="180">');
    expect(eml).toContain('filename="a.pdf"');
  });

  it('makes an unsent message with the file attached intact', () => {
    const bytes = new Uint8Array(500).map((_, i) => i % 256);
    const eml = buildEmailDraft({
      to: ['a@x.com'],
      subject: 'Hi\r\nBcc: someone@else.com',
      body: 'Line one\nLine two',
      attachment: { fileName: 'Invoice 1.pdf', bytes },
    });
    expect(eml).toContain('To: a@x.com\r\n');
    expect(eml).toContain('X-Unsent: 1\r\n');
    expect(eml).not.toMatch(/^From:/m);
    expect(eml).not.toMatch(/^Bcc:/m);
    expect(eml).toContain('filename="Invoice_1.pdf"');
    const attached = eml.split('filename="Invoice_1.pdf"\r\n\r\n')[1].split('\r\n--')[0];
    expect(attached.split('\r\n').every((line) => line.length <= 76)).toBe(true);
    expect(Uint8Array.from(atob(attached.replace(/\r\n/g, '')), (c) => c.charCodeAt(0))).toEqual(bytes);
  });
});
