import { randomUUID } from 'node:crypto';

function wrapBase64(value) {
  return String(value).replace(/.{1,76}/g, '$&\r\n').trimEnd();
}

function checkedAttachments(attachments) {
  if (attachments == null) return [];
  if (!Array.isArray(attachments)) throw new Error('Attachments must be a list.');
  let totalBytes = 0;
  return attachments.map((attachment) => {
    const filename = typeof attachment?.filename === 'string' ? attachment.filename.trim() : '';
    const contentBase64 = typeof attachment?.contentBase64 === 'string' ? attachment.contentBase64 : '';
    if (!filename || /[\r\n"/\\]/.test(filename) || filename === '.' || filename === '..') {
      throw new Error('Attachment filename is invalid.');
    }
    if (attachment?.contentType !== 'application/pdf' || !filename.toLowerCase().endsWith('.pdf')) {
      throw new Error('Only PDF attachments are allowed.');
    }
    if (!contentBase64 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
      throw new Error(`Attachment ${filename} has invalid base64 content.`);
    }
    const bytes = Buffer.from(contentBase64, 'base64');
    if (bytes.length === 0 || bytes.length > 18 * 1024 * 1024 || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new Error(`Attachment ${filename} is not a valid-sized PDF payload.`);
    }
    totalBytes += bytes.length;
    if (totalBytes > 18 * 1024 * 1024) throw new Error('Combined PDF attachments exceed the 18 MiB limit.');
    return { filename, contentBase64 };
  });
}

/** Build Gmail's base64url-encoded RFC 2822 multipart MIME request body. */
export function encodeRawMessage({ from, to, subject, body, attachments = [] }) {
  for (const [name, value] of [['from', from], ['to', to], ['subject', subject]]) {
    if (typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error(`Message ${name} header is invalid.`);
  }
  const normalizedBody = String(body).replace(/\r?\n/g, '\r\n');
  const checked = checkedAttachments(attachments);
  if (checked.length === 0) {
    const message = [
      `From: Career-Ops Job Alerts <${from}>`,
      `To: ${to}`,
      `Subject: ${subject}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(Buffer.from(normalizedBody, 'utf8').toString('base64')),
    ].join('\r\n');
    return Buffer.from(message, 'utf8').toString('base64url');
  }
  const boundary = `career-ops-${randomUUID()}`;
  const parts = [
    `From: Career-Ops Job Alerts <${from}>`,
    `To: ${to}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    wrapBase64(Buffer.from(normalizedBody, 'utf8').toString('base64')),
  ];
  for (const attachment of checked) {
    parts.push(
      `--${boundary}`,
      'Content-Type: application/pdf',
      `Content-Disposition: attachment; filename="${attachment.filename}"`,
      'Content-Transfer-Encoding: base64',
      '',
      wrapBase64(attachment.contentBase64),
    );
  }
  parts.push(`--${boundary}--`, '');
  return Buffer.from(parts.join('\r\n'), 'utf8').toString('base64url');
}
