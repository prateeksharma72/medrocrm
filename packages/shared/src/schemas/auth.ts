import { z } from 'zod';

/**
 * Authentication request contracts (FR-01.1, FR-01.5, FR-01.6).
 *
 * One definition, two consumers: the server validates with these and the SPA's
 * forms validate with the same objects (CLAUDE.md), so a field the API rejects
 * is a field the form already marked.
 */
export const loginRequestSchema = z.object({
  email: z.string().email().max(320),
  // Not length-validated at login: the policy applies when a password is SET.
  // Applying it here would tell an attacker a rejected password was too short
  // to be real, and would lock out users whose password predates a policy change.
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

/** FR-01.1's policy as the form states it; the server's PasswordService is the enforcer (breach list included). */
export const PASSWORD_MIN_LENGTH = 12;

export const setPasswordFormSchema = z
  .object({
    password: z.string().min(PASSWORD_MIN_LENGTH, { message: `At least ${PASSWORD_MIN_LENGTH} characters.` }).max(256),
    confirm: z.string(),
  })
  .refine((value) => value.password === value.confirm, { message: 'Passwords do not match.', path: ['confirm'] });
export type SetPasswordForm = z.infer<typeof setPasswordFormSchema>;
