import { describe, expect, it } from 'vitest';
import {
  companyDomainFromEmail,
  defaultCountryForTerritory,
  fullNameOf,
  isFreeEmailDomain,
  normaliseEmail,
  toCompanyDomain,
  toE164,
} from './normalise.js';

/**
 * FR-02.4 — the normalisation dedupe depends on.
 *
 * Dedupe is only as good as what it compares. These tests are about the inputs
 * real users actually type, which is where a naive comparison fails.
 */
describe('phone normalisation', () => {
  it('FR-02.4: reads a local Indian number using the default country', () => {
    expect(toE164('9876543210', 'IN')).toBe('+919876543210');
  });

  it('FR-02.4: the same number in four formats normalises identically', () => {
    // The whole point: these are one person, and storing them raw finds
    // nothing.
    const forms = ['+91 98765 43210', '098765 43210', '9876543210', '+919876543210'];
    const normalised = forms.map((form) => toE164(form, 'IN'));
    expect(new Set(normalised).size).toBe(1);
    expect(normalised[0]).toBe('+919876543210');
  });

  it('FR-02.4: reads a UAE number with its own default country', () => {
    expect(toE164('050 123 4567', 'AE')).toBe('+971501234567');
  });

  it('FR-02.4: an explicit country code wins over the default', () => {
    expect(toE164('+971501234567', 'IN')).toBe('+971501234567');
  });

  it('FR-02.4: an unparseable number is null rather than an error', () => {
    // A create must not fail because a phone number was odd — it just gets no
    // dedupe key.
    expect(toE164('not a phone')).toBeNull();
    expect(toE164('12')).toBeNull();
    expect(toE164('')).toBeNull();
    expect(toE164(null)).toBeNull();
  });

  it('FR-02.4: a possible-but-invalid number is rejected', () => {
    // A key that matches nothing but looks real is worse than no key.
    expect(toE164('+91 00000 00000', 'IN')).toBeNull();
  });

  it('maps a territory code to the country used for parsing', () => {
    expect(defaultCountryForTerritory('AE')).toBe('AE');
    expect(defaultCountryForTerritory('US')).toBe('US');
    expect(defaultCountryForTerritory('IN')).toBe('IN');
    // The FRD's primary market is the fallback.
    expect(defaultCountryForTerritory(null)).toBe('IN');
    expect(defaultCountryForTerritory('OTHER')).toBe('IN');
  });
});

describe('company domain normalisation', () => {
  it('FR-02.4: strips scheme, www and path', () => {
    expect(toCompanyDomain('https://www.Acme.com/careers')).toBe('acme.com');
    expect(toCompanyDomain('acme.com')).toBe('acme.com');
    expect(toCompanyDomain('http://acme.com')).toBe('acme.com');
  });

  it('FR-02.4: reads the domain out of an email address', () => {
    expect(toCompanyDomain('priya@acme.com')).toBe('acme.com');
  });

  it('FR-02.4: keeps a subdomain, because it may be a different organisation', () => {
    // Collapsing careers.acme.com to acme.com would merge records that should
    // not be merged. Guessing in that direction is unrecoverable.
    expect(toCompanyDomain('careers.acme.com')).toBe('careers.acme.com');
  });

  it('FR-02.4: a bare hostname with no dot is not a domain', () => {
    expect(toCompanyDomain('localhost')).toBeNull();
    expect(toCompanyDomain('acme')).toBeNull();
  });

  it('FR-02.4: a free email provider is NOT a company domain', () => {
    // The single most damaging false positive available: deduping on gmail.com
    // would merge every Gmail user into one lead.
    expect(isFreeEmailDomain('gmail.com')).toBe(true);
    expect(companyDomainFromEmail('priya@gmail.com')).toBeNull();
    expect(companyDomainFromEmail('priya@outlook.com')).toBeNull();
  });

  it('FR-02.4: a work email does give a company domain', () => {
    expect(companyDomainFromEmail('priya@acme.com')).toBe('acme.com');
  });
});

describe('email normalisation', () => {
  it('lower-cases and trims', () => {
    expect(normaliseEmail('  Priya@Acme.COM ')).toBe('priya@acme.com');
  });

  it('rejects something that is not an address', () => {
    expect(normaliseEmail('priya')).toBeNull();
    expect(normaliseEmail('priya@')).toBeNull();
    expect(normaliseEmail('@acme.com')).toBeNull();
    expect(normaliseEmail('')).toBeNull();
  });
});

describe('full name', () => {
  it('joins the parts it has', () => {
    expect(fullNameOf('Priya', 'Sharma')).toBe('Priya Sharma');
    expect(fullNameOf('Priya', null)).toBe('Priya');
    expect(fullNameOf(null, 'Sharma')).toBe('Sharma');
  });

  it('returns an empty string, not null, when there is no name', () => {
    // The trigram comparison needs a string: similarity(NULL, x) is NULL.
    expect(fullNameOf(null, null)).toBe('');
  });
});
