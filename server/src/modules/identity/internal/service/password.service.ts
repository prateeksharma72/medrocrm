import { createHash } from 'node:crypto';
import { hash, verify } from '@node-rs/argon2';
import { Inject, Injectable } from '@nestjs/common';
import { ValidationError, type FieldError } from '../../../../shared-kernel/errors/problem.js';

/**
 * Password hashing and policy (FR-01.1, TAD 2.11).
 *
 * Argon2id, not bcrypt: bcrypt caps at 72 bytes and is cheap to attack on a
 * GPU, while Argon2id is memory-hard and is what the TAD specifies. Parameters
 * follow the OWASP recommendation (19 MiB, 2 iterations, 1 lane) — enough to
 * make offline cracking expensive without making a login noticeably slow.
 */

/**
 * The breach-list check, behind an interface so it is mockable (FR-01.1).
 *
 * The production implementation talks to a k-anonymity API: it sends the first
 * five characters of the SHA-1 and matches the remainder locally, so the
 * password never leaves this process even as a full hash. That is a network
 * call, and a test must not depend on it — hence the seam.
 */
export const BREACH_CHECKER = Symbol('BREACH_CHECKER');

export interface BreachChecker {
  /** True when the password appears in a known breach corpus. */
  isBreached(password: string): Promise<boolean>;
}

/**
 * The local default: a small deny-list of the passwords that dominate every
 * breach corpus, plus anything trivially derived from the product name.
 *
 * Deliberately not "no check at all" when the network is unavailable. A
 * fail-open breach check is worse than an honest small one, because it reports
 * a guarantee it is not providing.
 */
@Injectable()
export class LocalBreachChecker implements BreachChecker {
  private static readonly COMMON = new Set([
    'password', 'password1', 'password123', 'passw0rd', '123456', '12345678',
    '123456789', '1234567890', 'qwerty', 'qwertyuiop', 'letmein', 'welcome',
    'admin', 'administrator', 'iloveyou', 'monkey', 'dragon', 'sunshine',
    'princess', 'football', 'baseball', 'abc123', 'abcd1234', 'trustno1',
    'medro', 'medroworks', 'medrocrm', 'changeme', 'secret', 'default',
  ]);

  isBreached(password: string): Promise<boolean> {
    const normalised = password.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (LocalBreachChecker.COMMON.has(normalised)) return Promise.resolve(true);

    // `Password123!` normalises to `password123`, which is the point: the
    // decorations users add to a breached password do not make it unbreached.
    for (const common of LocalBreachChecker.COMMON) {
      if (common.length >= 6 && normalised.startsWith(common)) {
        return Promise.resolve(true);
      }
    }
    return Promise.resolve(false);
  }
}

/** FRD FR-01.1: minimum 12 characters. */
export const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 256;

@Injectable()
export class PasswordService {
  constructor(
    @Inject(BREACH_CHECKER) private readonly breachChecker: BreachChecker,
  ) {}

  /**
   * Enforces the policy and returns an Argon2id hash.
   *
   * Every reason a password is rejected comes back at once as field errors, so
   * the SPA shows all of them inline rather than making the user discover them
   * one submit at a time ("weak password rejected with inline reason").
   */
  async hashForStorage(password: string): Promise<string> {
    await this.assertAcceptable(password);
    return this.hash(password);
  }

  async assertAcceptable(password: string): Promise<void> {
    const errors: FieldError[] = [];

    if (password.length < MIN_PASSWORD_LENGTH) {
      errors.push({
        field: 'password',
        code: 'password_too_short',
        detail: `Use at least ${MIN_PASSWORD_LENGTH} characters.`,
      });
    }

    if (password.length > MAX_PASSWORD_LENGTH) {
      // Not a strength rule — a bound on how much work an unauthenticated
      // caller can make the Argon2 hasher do (NFR-04).
      errors.push({
        field: 'password',
        code: 'password_too_long',
        detail: `Use at most ${MAX_PASSWORD_LENGTH} characters.`,
      });
    }

    if (/^\s|\s$/.test(password)) {
      errors.push({
        field: 'password',
        code: 'password_padded',
        detail: 'Leading and trailing spaces are not allowed.',
      });
    }

    // Only run the breach check on a password that could otherwise be accepted:
    // it may be a network call, and a 4-character password does not need one.
    if (errors.length === 0 && (await this.breachChecker.isBreached(password))) {
      errors.push({
        field: 'password',
        code: 'password_breached',
        detail:
          'This password appears in a known data breach. Choose a different one.',
      });
    }

    if (errors.length > 0) throw new ValidationError(errors);
  }

  hash(password: string): Promise<string> {
    return hash(password, {
      // 2 is Argon2id in @node-rs/argon2's Algorithm enum. Written as the
      // literal because the enum is an ambient const enum, which
      // verbatimModuleSyntax cannot import — and Argon2id is not a choice we
      // would vary anyway (TAD 2.11).
      algorithm: 2,
      memoryCost: 19_456,
      timeCost: 2,
      parallelism: 1,
    });
  }

  /**
   * Verifies a password.
   *
   * Never throws on a malformed stored hash — a corrupt row must read as "wrong
   * password", not as a 500 that tells an attacker the account is special.
   */
  async verify(storedHash: string | null, password: string): Promise<boolean> {
    if (!storedHash) return false;
    try {
      return await verify(storedHash, password);
    } catch {
      return false;
    }
  }

  /**
   * A dummy verification, run when the email does not exist.
   *
   * Without it, a missing account answers in about a millisecond and a real one
   * takes the ~50 ms Argon2 costs, which is a reliable account-enumeration
   * oracle regardless of how carefully the response body is worded.
   */
  async burnTime(password: string): Promise<void> {
    await this.verify(PasswordService.DUMMY_HASH, password);
  }

  /**
   * A fixed Argon2id hash of a value nobody can log in with. Precomputed so a
   * failed login does not also pay for a hash.
   */
  private static readonly DUMMY_HASH =
    '$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$Iqf1n7QeVn0X0J0jHLZBqLb0h6iVDR0d3QO1YQ8ZDPI';
}

/** SHA-256, for tokens. Not for passwords — see the class comment. */
export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
