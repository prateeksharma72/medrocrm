/**
 * Public surface of the `identity` module — FR-01, FR-16 (users and roles).
 *
 * Owns: User, Role, Permission, Team, Territory, Session, Invitation,
 *       field-level permissions.
 * Publishes: UserInvited, UserDeactivated (TAD Appendix B).
 * Consumes:  nothing.
 *
 * Other modules may import ONLY from this file. What is exported here is
 * deliberately narrow:
 *
 *   `AccessService` — the authorization checks every module composes: the
 *   record ACL predicate for list queries, the single-record policy check that
 *   stops IDOR, and the field mask. Exported because authorization is not a
 *   thing each module should reinvent, and a second implementation is a second
 *   place for it to be wrong.
 *
 *   `UserService` — cross-module *reads* of users (an owner's name on a lead,
 *   a team's members for an assignment rule).
 *
 * Nothing that writes another module's data is exported, and nothing that
 * mutates identity state is either: a module that wants a user deactivated does
 * not call this — it is the wrong side of that decision. Record transfer on
 * deactivation reaches other modules as the `UserDeactivated` domain event
 * (ADR-03).
 */
export { IdentityModule } from './internal/identity.module.js';
export type { IdentityModuleOptions } from './internal/identity.module.js';

export { AccessService, FieldMask } from './internal/service/access.service.js';
export type { OwnableColumns } from './internal/service/access.service.js';

export { UserService } from './internal/service/user.service.js';
export type { UserRow, InviteUserInput } from './internal/service/user.service.js';

export { SessionService } from './internal/service/session.service.js';
export type { SessionRow } from './internal/service/session.service.js';

/**
 * The HTTP decorators other modules' controllers need to declare their own
 * authorization. Exported because a controller in `lead` must be able to say
 * `@RequirePermission('lead.read')` without importing identity's internals.
 */
export {
  CurrentUser,
  Public,
  RequirePermission,
} from './internal/http/guards.js';
export type { RequestWithUser } from './internal/http/guards.js';

export {
  FieldMaskInterceptor,
  MaskFieldsOf,
} from './internal/http/field-mask.interceptor.js';

export * from './dto/auth.dto.js';
