import { encodeRawMessage } from './gmail-mime.mjs';

const SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

async function refreshAccessToken(ctx) {
  const clientId = ctx.env.GMAIL_REPORT_CLIENT_ID;
  const clientSecret = ctx.env.GMAIL_REPORT_CLIENT_SECRET;
  const refreshToken = ctx.env.GMAIL_REPORT_REFRESH_TOKEN;
  if (!clientId || !clientSecret || !refreshToken) {
    throw new Error('OAuth credentials are missing from the data root .env file.');
  }
  const response = await ctx.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });
  if (!response.ok) throw new Error(`Google OAuth token refresh failed (${response.status}).`);
  const data = await response.json();
  if (!data.access_token) throw new Error('Google OAuth token refresh returned no access token.');
  if (typeof data.scope === 'string') {
    const granted = data.scope.split(/\s+/).filter(Boolean);
    if (granted.length !== 1 || granted[0] !== SEND_SCOPE) {
      throw new Error('The refreshed grant is not limited to the Gmail send-only scope.');
    }
  }
  return data.access_token;
}

/** Create the report notifier with its allowed sender supplied by its wrapper. */
export function createGmailReportPlugin({ allowedAddress } = {}) {
  const allowed = String(allowedAddress ?? '').trim().toLowerCase();
  if (!allowed || !allowed.includes('@')) throw new Error('A valid configured sender address is required.');

  return {
    async notify(payload, ctx) {
      const body = typeof payload?.message === 'string' ? payload.message.trim() : '';
      if (!/^Career-Ops Daily Job Search Report(?:\b|\s|:)/.test(body)) {
        throw new Error('Refusing to send: only a Career-Ops Daily Job Search Report is allowed.');
      }
      const from = String(ctx.settings?.from || '').trim();
      const to = String(ctx.settings?.to || '').trim();
      if (!from || !to || !from.includes('@') || !to.includes('@')) {
        throw new Error('Set valid from and to addresses in config/plugins.yml.');
      }
      if (from.toLowerCase() !== allowed || to.toLowerCase() !== allowed) {
        throw new Error('This sender is restricted to its configured address as both sender and recipient.');
      }
      const date = new Date().toISOString().slice(0, 10);
      const raw = encodeRawMessage({
        from,
        to,
        subject: `Career-Ops Daily Job Search Report — ${date}`,
        body,
        attachments: payload?.attachments,
      });
      if (ctx.dryRun) {
        return { sent: false, attachmentCount: payload?.attachments?.length ?? 0, encodedBytes: Buffer.byteLength(raw) };
      }

      const accessToken = await refreshAccessToken(ctx);
      const response = await ctx.fetch(SEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw }),
      });
      if (!response.ok) throw new Error(`Gmail API send failed (${response.status}).`);
      return { sent: true };
    },
  };
}
