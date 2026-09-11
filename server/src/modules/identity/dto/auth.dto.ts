import { z } from 'zod';

/**
 * Request and response contracts for `/auth` and `/users` (TAD 2.9).
 *
 * Zod, validated on the server and — once `packages/shared` re-exports them —
 * used by the SPA's forms, so a payload has exactly one definition and the two
 * sides cannot drift (CLAUDE.md, frontend rules).
 */

export const loginRequestSchema = z.object({
  email: z.string().email().max(320),
  // Deliberately NOT length-validated here. The policy lives in
  // PasswordService and applies when a password is SET; applying it at login
  // would tell an attacker that a rejected password was too short to be real,
  // and would lock out any user whose password predates a policy change.
  password: z.string().min(1).max(256),
  /** Shown in the device list (FR-01.5), e.g. "Chrome on Windows". */
  deviceLabel: z.string().max(120).optional(),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(1),
});
export type RefreshRequest = z.infer<typeof refreshRequestSchema>;

export const acceptInviteRequestSchema = z.object({
  token: z.string().min(1),
  password: z.string().min(1).max(256),
});
export type AcceptInviteRequest = z.infer<typeof acceptInviteRequestSchema>;

export const inviteUserRequestSchema = z.object({
  email: z.string().email().max(320),
  fullName: z.string().min(1).max(200),
  roleId: z.string().uuid(),
  teamId: z.string().uuid().nullish(),
  territoryIds: z.array(z.string().uuid()).max(20).optional(),
  timezone: z.string().max(64).optional(),
});
export type InviteUserRequest = z.infer<typeof inviteUserRequestSchema>;

/**
 * Deactivation (FR-01.6).
 *
 * `transferToUserId` is required by the schema, not optional-with-a-default.
 * The criterion is that deactivation prompts for a reassignment target, and an
 * optional field is a prompt a client can skip.
 */
export const deactivateUserRequestSchema = z.object({
  transferToUserId: z.string().uuid(),
});
export type DeactivateUserRequest = z.infer<typeof deactivateUserRequestSchema>;

export const createTeamRequestSchema = z.object({
  name: z.string().min(1).max(120),
  managerId: z.string().uuid().nullish(),
});
export type CreateTeamRequest = z.infer<typeof createTeamRequestSchema>;

export interface TokenResponse {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: 'Bearer';
  readonly expiresIn: number;
}

export interface SessionResponse {
  readonly id: string;
  readonly deviceLabel: string | null;
  readonly userAgent: string | null;
  readonly ip: string | null;
  readonly createdAt: string;
  readonly lastSeenAt: string;
  readonly idleExpiresAt: string;
  readonly absoluteExpiresAt: string;
  /** True for the session making this request, so the UI can label it. */
  readonly current: boolean;
}

/**
 * `/me` — the capability map the SPA renders from (CLAUDE.md, frontend rules).
 *
 * The server stays the enforcer; this only decides what to show. Hiding a
 * button is not access control, and every route the map describes is
 * independently guarded.
 */
export interface MeResponse {
  readonly user: {
    readonly id: string;
    readonly email: string;
    readonly fullName: string;
    readonly timezone: string;
    readonly roleId: string;
    readonly roleKey: string;
    readonly teamId: string | null;
    readonly territoryIds: readonly string[];
  };
  /** permission key → the scope it is held at (`own` | `team` | `all`). */
  readonly capabilities: Readonly<Record<string, string>>;
  readonly featureFlags: Readonly<Record<string, boolean>>;
}
