import { Inject, Injectable } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-custom';
import type { Request } from 'express';
import { UnauthenticatedError } from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../../../../shared-kernel/tenant/tenant-context.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import { AccessService } from '../service/access.service.js';
import { SessionService } from '../service/session.service.js';
import { TokenService } from '../service/token.service.js';

/**
 * Bearer-token authentication (FR-01.5, TAD 2.11).
 *
 * A custom Passport strategy rather than `passport-jwt`, because verifying the
 * signature is only half the job. Every request also checks the session
 * registry, and that is what makes remote logout take effect "within 60
 * seconds" — with signature-only verification a revoked session would keep
 * working until its JWT expired.
 *
 * Three checks, in cost order — signature, then session, then user:
 *
 *   1. Signature and expiry (no I/O).
 *   2. Session row: revoked? past its idle or absolute deadline?
 *   3. The principal: still active, and with the permissions it holds *now*
 *      rather than the ones it held when the token was signed. A role change
 *      takes effect on the next request, not at token expiry.
 *
 * The database reads run inside a tenant scope opened from the token's own
 * tenant claim, because `TenantContextMiddleware` runs after authentication and
 * the strategy would otherwise be querying with no tenant (ADR-05).
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    @Inject(TokenService) private readonly tokens: TokenService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AccessService) private readonly access: AccessService,
  ) {
    super();
  }

  async validate(request: Request): Promise<SecurityPrincipal> {
    const token = bearerTokenOf(request);
    if (!token) {
      throw new UnauthenticatedError('A bearer token is required.');
    }

    const claims = await this.tokens.verifyAccessToken(token);

    return runInTenantContext(
      {
        tenantId: claims.tid as Uuid,
        userId: claims.sub as Uuid,
        correlationId: claims.sid as Uuid,
        source: `auth ${request.method} ${request.path}`,
      },
      async () => {
        const session = await this.sessions.validate(claims.sid);
        if (!session || session.userId !== claims.sub) {
          throw new UnauthenticatedError('This session is no longer valid.');
        }

        const principal = await this.access.loadPrincipal(
          claims.sub as Uuid,
          claims.sid as Uuid,
        );
        if (!principal) {
          throw new UnauthenticatedError('This account is no longer active.');
        }

        return principal;
      },
    );
  }
}

function bearerTokenOf(request: Request): string | null {
  const header = request.header('authorization');
  if (!header) return null;
  const [scheme, value] = header.split(' ');
  if (!scheme || scheme.toLowerCase() !== 'bearer' || !value) return null;
  return value.trim();
}
