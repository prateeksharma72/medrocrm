import {
  Body,
  Controller,
  Inject,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { NotFoundError } from '../../../../shared-kernel/errors/problem.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import { runInTenantContext } from '../../../../shared-kernel/tenant/tenant-context.js';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import {
  acceptInviteRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  type SessionResponse,
  type TokenResponse,
} from '../../dto/auth.dto.js';
import { AuthService } from '../service/auth.service.js';
import { SessionService } from '../service/session.service.js';
import { UserService } from '../service/user.service.js';
import { CurrentUser, Public } from './guards.js';
import { TenantResolver } from './tenant-resolver.js';

/**
 * `/api/v1/auth` — FR-01.1 and FR-01.5.
 *
 * `login`, `refresh` and `accept-invite` are `@Public`: they are how a caller
 * obtains a token in the first place, so requiring one would be circular. They
 * are also the only unauthenticated write paths in the system, which is why
 * each is rate-limited by the lockout counter or by a single-use token.
 *
 * Because they run before authentication there is no tenant scope yet, so each
 * opens one explicitly through `TenantResolver`. Everything else inherits the
 * scope the middleware opened from the verified token.
 */
@Controller('auth')
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(UserService) private readonly users: UserService,
    @Inject(TenantResolver) private readonly tenants: TenantResolver,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(200)
  async login(
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<TokenResponse> {
    const input = loginRequestSchema.parse(body);
    const tenantId = this.tenants.resolve(request);

    const pair = await runInTenantContext(
      {
        tenantId,
        // No user yet — that is what this request is establishing.
        userId: null,
        correlationId: this.tenants.correlationId(request),
        source: 'POST /auth/login',
      },
      () =>
        this.auth.login(tenantId, {
          email: input.email,
          password: input.password,
          userAgent: request.header('user-agent') ?? null,
          ip: request.ip ?? null,
          deviceLabel: input.deviceLabel ?? null,
        }),
    );

    return { ...pair, tokenType: 'Bearer' };
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  async refresh(
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<TokenResponse> {
    const input = refreshRequestSchema.parse(body);
    const tenantId = this.tenants.resolve(request);

    const pair = await runInTenantContext(
      {
        tenantId,
        userId: null,
        correlationId: this.tenants.correlationId(request),
        source: 'POST /auth/refresh',
      },
      () => this.auth.refresh(input.refreshToken),
    );

    return { ...pair, tokenType: 'Bearer' };
  }

  @Public()
  @Post('accept-invite')
  @HttpCode(204)
  async acceptInvite(
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<void> {
    const input = acceptInviteRequestSchema.parse(body);
    const tenantId = this.tenants.resolve(request);

    await runInTenantContext(
      {
        tenantId,
        userId: null,
        correlationId: this.tenants.correlationId(request),
        source: 'POST /auth/accept-invite',
      },
      () => this.users.acceptInvitation(input.token, input.password),
    );
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentUser() principal: SecurityPrincipal): Promise<void> {
    await this.auth.logout(principal.sessionId, principal.userId);
  }

  /** The device list (FR-01.5). */
  @Get('sessions')
  async listSessions(
    @CurrentUser() principal: SecurityPrincipal,
  ): Promise<SessionResponse[]> {
    const sessions = await this.sessions.listActive(principal.userId);
    return sessions.map((session) => ({
      id: session.id,
      deviceLabel: session.deviceLabel,
      userAgent: session.userAgent,
      ip: session.ip,
      createdAt: session.createdAt.toISOString(),
      lastSeenAt: session.lastSeenAt.toISOString(),
      idleExpiresAt: session.idleExpiresAt.toISOString(),
      absoluteExpiresAt: session.absoluteExpiresAt.toISOString(),
      current: session.id === principal.sessionId,
    }));
  }

  /**
   * Remote logout (FR-01.5).
   *
   * Scoped to the caller's own sessions. A user may end their own session on
   * another device; ending someone else's is an administrative action and is
   * not this route — which is why `revoke` matches on user id and a miss is a
   * 404 rather than a 403 (a 403 would confirm the session id exists).
   */
  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(
    @Param('id') id: string,
    @CurrentUser() principal: SecurityPrincipal,
  ): Promise<void> {
    const revoked = await this.sessions.revoke(
      id,
      principal.userId,
      'remote',
    );
    if (!revoked) throw new NotFoundError('Session', id);
  }
}

export type { Uuid };
