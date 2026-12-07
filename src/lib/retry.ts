/** Automatic attempts per channel before a target is marked failed. */
export const MAX_ATTEMPTS = 3;

/** Status checks while a platform processes media (roughly 30 minutes at 20s). */
export const MAX_POLLS = 90;

/** Delay before the next automatic attempt, given how many have been made. */
export function backoffSeconds(attemptsMade: number): number {
  if (attemptsMade <= 1) return 2 * 60;
  if (attemptsMade === 2) return 10 * 60;
  return 30 * 60;
}
