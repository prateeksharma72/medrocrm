import { randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { SignJWT, jwtVerify, type JWTPayload } from 'jose';
import { UnauthenticatedError } from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';

/**
 * Access and refresh tokens (FR-01.5).
 *
 * The split is what makes revocation both possible and cheap:
 *
 *   access token  — a short-lived JWT (10 minutes), verified by signature.
 *   refresh token — a 256-bit random string, stored only as a SHA-256 hash,
 *                   exchanged for a new pair and rotated every time.
 *
 * Ten minutes is the deliberate compromise. Every access token is also checked
 * against the session registry so a remote logout takes effect immediately
 * (FR-01.5 requires within 60 seconds), but keeping the lifetime short means
 * that even if the registry check were ever bypassed, the exposure is bounded.
 *
 * The refresh token is opaque rather than a JWT because it must be revocable by
 * value: a JWT refresh token would be verifiable offline, and reuse detection
 * needs a stored value to compare against.
 */

export interface AccessTokenClaims extends JWTPayload {
  /** Subject: the user id. */
  sub: string;
  tid: string;
  /** The session this token belongs to, so it can be revoked. */
  sid: string;
  rid: string;
  rkey: string;
}

export interface TokenPair {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresIn: number;
}

@Injectable()
export class TokenService {
  /** Short, because the session check is the real revocation mechanism. */
  static readonly ACCESS_TTL_SECONDS = 10 * 60;
  /** FR-01.5: 8 hours idle. */
  static readonly IDLE_TTL_SECONDS = 8 * 60 * 60;
  /** FR-01.5: 24 hours absolute, never extended. */
  static readonly ABSOLUTE_TTL_SECONDS = 24 * 60 * 60;

  private readonly key: Uint8Array;
  private static readonly ISSUER = 'medro-crm';
  private static readonly AUDIENCE = 'medro-crm-api';

  constructor(secret: string) {
    if (secret.length < 32) {
      // A short HMAC key is brute-forceable offline from a single captured
      // token, which would let anyone mint an access token for any user.
      throw new Error('JWT_SECRET must be at least 32 characters.');
    }
    this.key = new TextEncoder().encode(secret);
  }

  async signAccessToken(claims: {
    userId: Uuid;
    tenantId: Uuid;
    sessionId: Uuid;
    roleId: Uuid;
    roleKey: string;
  }): Promise<string> {
    return new SignJWT({
      tid: claims.tenantId,
      sid: claims.sessionId,
      rid: claims.roleId,
      rkey: claims.roleKey,
    })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setIssuer(TokenService.ISSUER)
      .setAudience(TokenService.AUDIENCE)
      .setIssuedAt()
      .setExpirationTime(`${TokenService.ACCESS_TTL_SECONDS}s`)
      .sign(this.key);
  }

  /**
   * Verifies signature, issuer, audience and expiry.
   *
   * Anything wrong is one error with one message. Distinguishing "expired" from
   * "bad signature" in the response tells an attacker which of the two things
   * they got right.
   */
  async verifyAccessToken(token: string): Promise<AccessTokenClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        issuer: TokenService.ISSUER,
        audience: TokenService.AUDIENCE,
        algorithms: ['HS256'],
      });

      if (
        typeof payload.sub !== 'string' ||
        typeof payload.tid !== 'string' ||
        typeof payload.sid !== 'string' ||
        typeof payload.rid !== 'string' ||
        typeof payload.rkey !== 'string'
      ) {
        throw new Error('missing claims');
      }

      return payload as AccessTokenClaims;
    } catch {
      throw new UnauthenticatedError('The access token is not valid.');
    }
  }

  /**
   * A refresh token: 32 random bytes, base64url.
   *
   * Not a UUID — a UUIDv7 leaks its creation time and has only 74 bits of
   * randomness. This is a bearer credential, so it gets full entropy.
   */
  newRefreshToken(): string {
    return randomBytes(32).toString('base64url');
  }
}
