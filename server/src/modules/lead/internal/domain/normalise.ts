import { parsePhoneNumberFromString } from 'libphonenumber-js';

/**
 * Normalisation for the dedupe keys (FR-02.4).
 *
 * Dedupe is only as good as the normalisation in front of it: `+91 98765
 * 43210`, `098765 43210` and `9876543210` are one phone number, and
 * `https://www.Acme.com/careers` and `acme.com` are one company. Storing the
 * raw forms and comparing them finds almost nothing.
 *
 * Every function here is total and never throws — unparseable input returns
 * null and the caller decides. A create that failed because a phone number was
 * odd would be worse than one that stored it without a dedupe key.
 */

/**
 * A phone number in E.164, or null if it cannot be parsed.
 *
 * `defaultCountry` matters for the common case of a user typing a local
 * number: `9876543210` is only a valid Indian number if we know to read it as
 * one. It comes from the lead's territory, falling back to India (the FRD's
 * primary market).
 */
export function toE164(
  raw: string | null | undefined,
  defaultCountry: 'IN' | 'AE' | 'US' | 'GB' = 'IN',
): string | null {
  if (!raw?.trim()) return null;

  try {
    const parsed = parsePhoneNumberFromString(raw.trim(), defaultCountry);
    // `isValid` and not merely `isPossible`: a possible-but-invalid number
    // would create a dedupe key that matches nothing and looks like a real one.
    return parsed?.isValid() ? parsed.number : null;
  } catch {
    return null;
  }
}

/**
 * The registrable host of a website or email domain, lower-cased.
 *
 * `www.` is stripped because `www.acme.com` and `acme.com` are the same
 * company; nothing else is, because `careers.acme.com` may genuinely be a
 * different organisation and guessing would merge records that should not be.
 */
export function toCompanyDomain(
  raw: string | null | undefined,
): string | null {
  if (!raw?.trim()) return null;

  let value = raw.trim().toLowerCase();

  // Accept a bare domain, a URL, or an email address.
  if (value.includes('@')) {
    value = value.slice(value.lastIndexOf('@') + 1);
  }

  if (!value.includes('://')) value = `https://${value}`;

  try {
    const host = new URL(value).hostname.toLowerCase();
    const stripped = host.startsWith('www.') ? host.slice(4) : host;

    // A domain with no dot is a hostname, not a company domain — `localhost`
    // and typos like `acme` would otherwise become dedupe keys that collide
    // with each other.
    return stripped.includes('.') ? stripped : null;
  } catch {
    return null;
  }
}

/**
 * Domains that say nothing about which company someone works for.
 *
 * Deduping on these would merge every Gmail user into one lead, which is the
 * single most damaging false positive this feature can produce.
 */
const FREE_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.co.uk',
  'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'aol.com',
  'icloud.com', 'me.com', 'mac.com', 'proton.me', 'protonmail.com',
  'gmx.com', 'mail.com', 'yandex.com', 'zoho.com', 'rediffmail.com',
]);

export function isFreeEmailDomain(domain: string | null): boolean {
  return domain !== null && FREE_EMAIL_DOMAINS.has(domain);
}

/**
 * The company domain implied by an email address, or null for a free provider.
 *
 * This is what makes "company domain" a usable dedupe key when the lead came
 * from a form that only asked for an email.
 */
export function companyDomainFromEmail(
  email: string | null | undefined,
): string | null {
  const domain = toCompanyDomain(email);
  return isFreeEmailDomain(domain) ? null : domain;
}

export function normaliseEmail(raw: string | null | undefined): string | null {
  const value = raw?.trim().toLowerCase();
  if (!value) return null;
  // Shape only. The column is `citext` and the real check is deliverability,
  // which is a bounce, not a regex.
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : null;
}

/**
 * A display name from the parts, for fuzzy matching and for the UI.
 *
 * Returns an empty string rather than null when there is no name, because the
 * trigram comparison needs a string and `similarity(NULL, x)` is NULL.
 */
export function fullNameOf(
  firstName: string | null | undefined,
  lastName: string | null | undefined,
): string {
  return [firstName?.trim(), lastName?.trim()].filter(Boolean).join(' ');
}

/** ISO-3166 alpha-2 for a territory code, for phone parsing. */
export function defaultCountryForTerritory(
  code: string | null | undefined,
): 'IN' | 'AE' | 'US' | 'GB' {
  switch (code) {
    case 'AE':
      return 'AE';
    case 'US':
      return 'US';
    case 'GB':
    case 'UK':
      return 'GB';
    default:
      return 'IN';
  }
}
