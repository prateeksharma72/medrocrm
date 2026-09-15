import {
  Body,
  Controller,
  Get,
  Inject,
  HttpCode,
  Param,
  Post,
  UseInterceptors,
} from '@nestjs/common';
import type { SecurityPrincipal } from '../../../../shared-kernel/security/principal.js';
import type { Uuid } from '../../../../shared-kernel/ids/uuidv7.js';
import {
  createTeamRequestSchema,
  deactivateUserRequestSchema,
  inviteUserRequestSchema,
  type MeResponse,
} from '../../dto/auth.dto.js';
import { AccessService } from '../service/access.service.js';
import { FeatureFlagReader } from '../service/feature-flag.reader.js';
import { UserService, type UserRow } from '../service/user.service.js';
import { CurrentUser, RequirePermission } from './guards.js';
import { FieldMaskInterceptor, MaskFieldsOf } from './field-mask.interceptor.js';

/**
 * `/api/v1/users`, `/roles`, `/teams`, `/territories` and `/me` — FR-01.4,
 * FR-01.6, FR-16.1.
 *
 * User administration is Super Admin only (FRD 3.3: "Manage users and roles" is
 * Yes for Super Admin and No for everyone else, Manager included), enforced by
 * `@RequirePermission('user.manage')`.
 *
 * The directory routes — roles, teams, territories — are readable by any
 * authenticated user, because assigning an owner or filtering a list needs
 * them and they contain no confidential data.
 */
@Controller()
@UseInterceptors(FieldMaskInterceptor)
@MaskFieldsOf('app_user')
export class UsersController {
  constructor(
    @Inject(UserService) private readonly users: UserService,
    @Inject(AccessService) private readonly access: AccessService,
    @Inject(FeatureFlagReader) private readonly flags: FeatureFlagReader,
  ) {}

  @Get('users')
  @RequirePermission('user.manage')
  async list(): Promise<UserRow[]> {
    return this.users.list();
  }

  /**
   * The people directory (FR-02.7, FR-05.3): names for owner pickers, avatars
   * and @mentions. Every signed-in user needs it, and it carries no email,
   * login history or status, so it is not behind `user.manage`. Declared
   * before `users/:id` so "directory" is never read as an id.
   */
  @Get('users/directory')
  async directory(): Promise<Array<{ id: string; fullName: string; teamId: string | null; roleKey: string }>> {
    return this.users.directory();
  }

  @Get('users/:id')
  @RequirePermission('user.manage')
  async byId(@Param('id') id: string): Promise<UserRow> {
    return this.users.byId(id);
  }

  /**
   * Invites a user (FR-01.6).
   *
   * The invitation token comes back in the response body exactly once. In a
   * deployed environment the `UserInvited` event drives the email and this
   * field would be dropped; it is returned now because there is no mail
   * adapter yet and an invitation nobody can accept is not a feature.
   */
  @Post('users')
  @RequirePermission('user.manage')
  async invite(
    @Body() body: unknown,
  ): Promise<{ user: UserRow; inviteToken: string }> {
    const input = inviteUserRequestSchema.parse(body);
    return this.users.invite({
      email: input.email,
      fullName: input.fullName,
      roleId: input.roleId as Uuid,
      teamId: (input.teamId ?? null) as Uuid | null,
      territoryIds: (input.territoryIds ?? []) as Uuid[],
      ...(input.timezone ? { timezone: input.timezone } : {}),
    });
  }

  /**
   * Deactivates a user and transfers their records (FR-01.6).
   *
   * POST rather than DELETE, because it is not a delete: the row survives so
   * history stays attributed, and a DELETE would imply otherwise to anyone
   * reading the route list.
   */
  @Post('users/:id/deactivate')
  @HttpCode(200)
  @RequirePermission('user.manage')
  async deactivate(
    @Param('id') id: string,
    @Body() body: unknown,
  ): Promise<{ sessionsRevoked: number }> {
    const input = deactivateUserRequestSchema.parse(body);
    return this.users.deactivate(
      id as Uuid,
      input.transferToUserId as Uuid,
    );
  }

  @Get('roles')
  async roles(): Promise<
    Array<{ id: string; key: string; name: string; isSystem: boolean }>
  > {
    return this.users.listRoles();
  }

  @Get('teams')
  async teams(): Promise<
    Array<{ id: string; name: string; managerId: string | null }>
  > {
    return this.users.listTeams();
  }

  @Post('teams')
  @RequirePermission('user.manage')
  async createTeam(@Body() body: unknown): Promise<{ id: string }> {
    const input = createTeamRequestSchema.parse(body);
    const id = await this.users.createTeam(
      input.name,
      (input.managerId ?? null) as Uuid | null,
    );
    return { id };
  }

  @Get('territories')
  async territories(): Promise<
    Array<{ id: string; name: string; code: string; timezone: string }>
  > {
    return this.users.listTerritories();
  }

  /**
   * `/me` — the capability map that drives conditional rendering.
   *
   * It reports what the caller may do; it does not grant it. Every route named
   * by a capability here is independently guarded, so a client that fabricates
   * a capability gets a 403 from the route rather than access.
   */
  @Get('me')
  async me(@CurrentUser() principal: SecurityPrincipal): Promise<MeResponse> {
    const user = await this.users.byId(principal.userId);
    const featureFlags = await this.flags.forPrincipal(principal);

    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        timezone: user.timezone,
        roleId: user.roleId,
        roleKey: user.roleKey,
        teamId: user.teamId,
        territoryIds: principal.territoryIds,
      },
      capabilities: principal.permissions,
      featureFlags,
    };
  }
}
