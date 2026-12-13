/**
 * The subset of the specification's versioned limits profile that this slice applies.
 * Later slices extend this module rather than restating a value beside its use, so the
 * machine-readable profile the release publishes has one source to be generated from.
 */
export const LIMITS = {
  /** Five failures per fifteen minutes per account and per address, then a cooldown. */
  loginFailures: {
    limit: 5,
    windowSeconds: 15 * 60,
    cooldownBaseSeconds: 60,
    cooldownMaxSeconds: 60 * 60,
  },
  /**
   * Maximum page size for a list. The default page is the maximum until a collection
   * exists that is large enough for a smaller default to mean anything.
   */
  list: { maximumPageSize: 200 },
  /**
   * Maximum time one command waits for the same idempotency tuple. A caller that sees
   * the bounded conflict retries the unchanged command after the advertised delay.
   */
  idempotencyWaitMilliseconds: 1_000,
  /** 1 MiB request body. */
  requestBodyBytes: 1024 * 1024,
  /** 24 hour idle expiry and 30 day absolute expiry. */
  session: {
    idleSeconds: 24 * 60 * 60,
    absoluteSeconds: 30 * 24 * 60 * 60,
    recentPasswordSeconds: 15 * 60,
  },
} as const;

/**
 * How long a subject stays locked after `failureCount` failures in one window. The
 * cooldown doubles per failure beyond the limit and is capped, so a sustained attack
 * cannot push a legitimate owner's lock out to an unbounded duration.
 */
export function loginCooldownSeconds(failureCount: number): number {
  const { limit, cooldownBaseSeconds, cooldownMaxSeconds } = LIMITS.loginFailures;
  const excess = failureCount - limit;
  if (excess <= 0) {
    return 0;
  }
  const doublings = Math.min(excess - 1, 32);
  return Math.min(cooldownBaseSeconds * 2 ** doublings, cooldownMaxSeconds);
}
