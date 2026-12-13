import crypto from 'node:crypto';

// Server-only client for APITxT OTP delivery API (POST https://apitxt.com/api/sendOTP).
// APITxT is delivery-only: OTP generation, hashing, expiry, and verification are handled on our server.

const SEND_OTP_URL = 'https://apitxt.com/api/sendOTP';
const TIMEOUT_MS = 10_000;
const CHANNELS = ['sms', 'whatsapp', 'voice'] as const;
type Channel = (typeof CHANNELS)[number];

export type SendOtpResult = { ok: true } | { ok: false; reason: 'not_configured' | 'failed' };

type ApiTxtConfig = { authKey: string; channel: Channel; otpLength: number };
type ApiTxtJson = { status?: string; success?: boolean; type?: string; message?: string };

function getConfig(): ApiTxtConfig | null {
  const authKey = process.env.APITXT_AUTH_KEY?.trim();
  if (!authKey) return null;
  const rawChannel = process.env.APITXT_CHANNEL?.trim().toLowerCase() as Channel | undefined;
  const channel: Channel = rawChannel && CHANNELS.includes(rawChannel) ? rawChannel : 'sms';
  const rawLen = Number(process.env.APITXT_OTP_LENGTH?.trim() || 6);
  const otpLength = Number.isInteger(rawLen) && rawLen >= 4 && rawLen <= 8 ? rawLen : 6;
  return { authKey, channel, otpLength };
}

export const TEST_OTP = '123456';

export function isApiTxtConfigured(): boolean {
  return getConfig() !== null;
}

/**
 * Local-only debug OTP fallback. Strictly disabled in production (`NODE_ENV === 'production'`)
 * and in Vercel preview/production deployments, even if `OTP_DEBUG=1` is set.
 */
export function isOtpDebugMode(): boolean {
  if (process.env.NODE_ENV === 'production') return false;
  if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'development') return false;
  return process.env.OTP_DEBUG === '1';
}

/** Generates a cryptographically random numeric OTP of the configured length (default 6 digits). */
export function generateOtp(): string {
  const len = getConfig()?.otpLength ?? 6;
  return crypto.randomInt(0, 10 ** len).toString().padStart(len, '0');
}

/** Formats a 10-digit Indian mobile number with country code (without '+'). */
function toApiTxtMobile(phone: string): string {
  return `91${phone}`;
}

async function readJson(res: Response): Promise<ApiTxtJson> {
  try {
    return (await res.json()) as ApiTxtJson;
  } catch {
    return {};
  }
}

/** Dispatches a server-generated OTP via APITxT. */
export async function sendApiTxtOtp(phone: string, otp: string): Promise<SendOtpResult> {
  const cfg = getConfig();
  if (!cfg) {
    console.error('[apitxt] Missing APITXT_AUTH_KEY');
    return { ok: false, reason: 'not_configured' };
  }

  const body = new URLSearchParams({
    authkey: cfg.authKey,
    mobile: toApiTxtMobile(phone),
    otp,
    channel: cfg.channel,
  });

  try {
    const res = await fetch(SEND_OTP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    const data = await readJson(res);
    const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
    if (res.ok && (status === 'success' || data.success === true || data.type === 'success')) {
      return { ok: true };
    }
    console.error('[apitxt] sendOTP failed:', res.status, data.message ?? data.status ?? 'unknown error');
    return { ok: false, reason: 'failed' };
  } catch (err) {
    console.error('[apitxt] sendOTP error:', err instanceof Error ? err.message : 'unknown error');
    return { ok: false, reason: 'failed' };
  }
}
