import { ApiError, createApiClient } from '@medro/api-client';
import { authFetch } from './transport';

/**
 * The app's API client: the generated, typed client over the auth transport.
 * Paths, parameters and bodies are checked against openapi.json at compile time.
 */
export const api = createApiClient({ baseUrl: '', fetch: authFetch });
export { ApiError };

/** A human message for any error, with the request reference when there is one. */
export function describeError(error: unknown): { title: string; detail?: string; requestId?: string; fieldErrors?: Record<string, string> } {
  if (error instanceof ApiError) {
    const fieldErrors = error.problem.errors?.length
      ? Object.fromEntries(error.problem.errors.map((e) => [e.field, e.detail ?? e.code]))
      : undefined;
    return {
      title: error.problem.title,
      ...(error.problem.detail ? { detail: error.problem.detail } : {}),
      ...(error.problem.traceId ? { requestId: error.problem.traceId } : {}),
      ...(fieldErrors ? { fieldErrors } : {}),
    };
  }
  if (error instanceof Error) return { title: 'Something went wrong', detail: error.message };
  return { title: 'Something went wrong' };
}
