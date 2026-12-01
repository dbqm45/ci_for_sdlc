import { ApiError } from '../api';

/**
 * Whether saving settings failed because someone else saved first: the server answers 412 when the If-Match ETag no
 * longer matches and 428 when none was sent. Settings then reloads and asks to apply the change again, instead of
 * overwriting the other save.
 */
export const isSettingsConflict = (e: unknown): boolean => e instanceof ApiError && (e.status === 412 || e.status === 428);
