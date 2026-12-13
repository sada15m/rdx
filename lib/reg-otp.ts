import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { connection } from 'next/server';
import { GENDERS, SKILL_LEVELS, type Gender, type Lang, type SkillLevel } from './db';
import { LANGS } from './auth';
import { hmac } from './staff-token';

export const REG_OTP_COOKIE = 'reg_otp';
export const REG_OTP_TTL_MS = 10 * 60_000;
export const REG_OTP_COOLDOWN_MS = 30_000;

export type PendingRegistration = {
  first: string;
  last: string;
  phone: string;
  email: string;
  skill: SkillLevel;
  gender: Gender;
  lang: Lang;
  otpHash: string;
  sentAt: number;
  exp: number;
};

const baseCookieOptions = {
  httpOnly: true,
  sameSite: 'lax' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/',
};

export function hashRegOtp(phone: string, otp: string, sentAt: number): string {
  return hmac(`reg-otp:${phone}:${otp}:${sentAt}`);
}

export function verifyRegOtpHash(pending: Pick<PendingRegistration, 'phone' | 'otpHash' | 'sentAt'>, otp: string): boolean {
  const actual = Buffer.from(hashRegOtp(pending.phone, otp, pending.sentAt));
  const expected = Buffer.from(pending.otpHash);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function isValidPending(v: unknown): v is PendingRegistration {
  if (!v || typeof v !== 'object') return false;
  const p = v as Record<string, unknown>;
  return (
    typeof p.first === 'string' && p.first.length > 0 && p.first.length <= 40 &&
    typeof p.last === 'string' && p.last.length > 0 && p.last.length <= 40 &&
    typeof p.phone === 'string' && /^[6-9]\d{9}$/.test(p.phone) &&
    typeof p.email === 'string' && p.email.length > 0 && p.email.length <= 120 &&
    SKILL_LEVELS.includes(p.skill as SkillLevel) &&
    GENDERS.includes(p.gender as Gender) &&
    LANGS.includes(p.lang as Lang) &&
    typeof p.otpHash === 'string' && /^[0-9a-f]{64}$/.test(p.otpHash) &&
    typeof p.sentAt === 'number' && Number.isFinite(p.sentAt) &&
    typeof p.exp === 'number' && Number.isFinite(p.exp)
  );
}

/** Stores pending registration details and hashed OTP in an HMAC-signed httpOnly cookie until verified. */
export async function setPendingRegistration(
  data: Omit<PendingRegistration, 'sentAt' | 'exp'>,
  sentAt = Date.now(),
  exp = sentAt + REG_OTP_TTL_MS,
) {
  const payload: PendingRegistration = { ...data, sentAt, exp };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = hmac(`reg:${body}`);
  const maxAge = Math.max(1, Math.ceil((exp - Date.now()) / 1000));
  (await cookies()).set(REG_OTP_COOKIE, `${body}.${sig}`, { ...baseCookieOptions, maxAge });
}

/** Reads and verifies the pending registration cookie; returns null if missing, tampered, or expired. */
export async function getPendingRegistration(): Promise<(PendingRegistration & { resendWaitSec: number }) | null> {
  const raw = (await cookies()).get(REG_OTP_COOKIE)?.value;
  await connection();
  if (!raw) return null;
  const [body, sig] = raw.split('.');
  if (!body || !sig) return null;
  const expected = hmac(`reg:${body}`);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const now = Date.now();
    if (!isValidPending(parsed) || parsed.exp < now) return null;
    const resendWaitSec = Math.max(0, Math.ceil((parsed.sentAt + REG_OTP_COOLDOWN_MS - now) / 1000));
    return { ...parsed, resendWaitSec };
  } catch {
    return null;
  }
}

export async function clearPendingRegistration() {
  (await cookies()).delete(REG_OTP_COOKIE);
}
