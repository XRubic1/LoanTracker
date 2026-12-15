/**
 * An email draft as an .eml file with an attachment. A web page cannot attach files to a "mailto:" link,
 * but Outlook opens an .eml marked X-Unsent as a new, unsent message the person can check and send.
 */

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

/** Addresses from a free-text field ("a@x.com; b@y.com"), and the pieces that are not addresses. */
export function splitEmails(text: string): { valid: string[]; invalid: string[] } {
  const parts = text
    .split(/[;,\s]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    valid: [...new Set(parts.filter((p) => EMAIL.test(p)))],
    invalid: parts.filter((p) => !EMAIL.test(p)),
  };
}

/** Gets a copy of every paperwork email. */
export const ARCHIVE_EMAIL = 'archivetru.cadence@gmail.com';

/** The "To" text for a broker's address field: the broker's addresses, then the archive, split by ";". */
export function paperworkRecipients(brokerEmails: string): string {
  return [...new Set([...splitEmails(brokerEmails).valid, ARCHIVE_EMAIL])].join('; ');
}

/** Whether anyone besides the archive would get the email. */
export const hasBrokerAddress = (addresses: string[]) => addresses.some((a) => a.toLowerCase() !== ARCHIVE_EMAIL);

/** Subject and text of the paperwork email. The subject is only the load number (the invoice number when it has none). */
export function paperworkEmail(invoiceNo: string, loadNo: string): { subject: string; body: string } {
  const load = loadNo.trim() ? ` Load# ${loadNo.trim()}` : '';
  return {
    subject: load ? load.trim() : `Inv# ${invoiceNo}`,
    body: [
      'Hi,',
      '',
      `Please find attached paperwork for Inv# ${invoiceNo}${load}.`,
      'Please let us know if everything is in order and the paperwork is received.',
      '',
      'Thank you!',
    ].join('\n'),
  };
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Base64 cut into the 76-character lines email requires. */
const lines = (encoded: string) => encoded.replace(/.{76}(?=.)/g, '$&\r\n');
const encodeText = (text: string) => lines(base64(new TextEncoder().encode(text)));

/** A header value; anything beyond plain ASCII is sent encoded. Line breaks can never start a new header. */
function header(value: string): string {
  const line = value.replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(line) ? line : `=?UTF-8?B?${base64(new TextEncoder().encode(line))}?=`;
}

/**
 * The message as HTML with the signature under it. Pictures in the signature travel inside the message
 * and the text points at them, so they show without being downloaded.
 */
function htmlMessage(body: string, signatureHtml: string, boundary: string, rawHtml = false): string[] {
  const pictures: { type: string; data: string }[] = [];
  const signature = signatureHtml.replace(
    /src="data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=]+)"/g,
    (_match, type: string, data: string) => `src="cid:signature-image-${pictures.push({ type, data })}"`
  );
  const html =
    '<html><body style="font-family:Calibri,Arial,sans-serif;font-size:11pt">' +
    `<div>${rawHtml ? body : escapeHtml(body.trimEnd()).replace(/\r?\n/g, '<br>')}</div><br>` +
    `<div>${signature}</div></body></html>`;
  const related = `${boundary}-related`;
  return [
    `Content-Type: multipart/related; boundary="${related}"`,
    '',
    `--${related}`,
    'Content-Type: text/html; charset="utf-8"',
    'Content-Transfer-Encoding: base64',
    '',
    encodeText(html),
    ...pictures.flatMap((picture, index) => {
      const name = `signature-image-${index + 1}.${picture.type.split('/')[1].replace(/[^a-z]/g, '')}`;
      return [
        `--${related}`,
        `Content-Type: ${picture.type}; name="${name}"`,
        'Content-Transfer-Encoding: base64',
        `Content-ID: <signature-image-${index + 1}>`,
        `Content-Disposition: inline; filename="${name}"`,
        '',
        lines(picture.data),
      ];
    }),
    `--${related}--`,
  ];
}

/** An unsent HTML message with no attachment (a table in the body, then the signature), for Outlook to open, check and send. */
export function buildHtmlEmailDraft(input: { to: string[]; subject: string; bodyHtml: string; signatureHtml?: string }): string {
  const boundary = `opsdesk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return [
    `To: ${header(input.to.join(', '))}`,
    `Subject: ${header(input.subject)}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    ...htmlMessage(input.bodyHtml, input.signatureHtml ?? '', boundary, true),
    '',
  ].join('\r\n');
}

export function buildEmailDraft(input: {
  to: string[];
  subject: string;
  body: string;
  attachment: { fileName: string; bytes: Uint8Array };
  /** Cleaned signature HTML (see lib/signature.ts); makes the message HTML. */
  signatureHtml?: string;
}): string {
  const boundary = `opsdesk-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const fileName = input.attachment.fileName.replace(/[^A-Za-z0-9._-]+/g, '_');
  const message = input.signatureHtml?.trim()
    ? htmlMessage(input.body, input.signatureHtml, boundary)
    : [
        'Content-Type: text/plain; charset="utf-8"',
        'Content-Transfer-Encoding: base64',
        '',
        encodeText(input.body.replace(/\r?\n/g, '\r\n')),
      ];
  // No From line: Outlook fills in the person's default account.
  return [
    `To: ${header(input.to.join(', '))}`,
    `Subject: ${header(input.subject)}`,
    'X-Unsent: 1',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    ...message,
    `--${boundary}`,
    `Content-Type: application/pdf; name="${fileName}"`,
    'Content-Transfer-Encoding: base64',
    `Content-Disposition: attachment; filename="${fileName}"`,
    '',
    lines(base64(input.attachment.bytes)),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}
