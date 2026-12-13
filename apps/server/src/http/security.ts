/**
 * The request-level security decisions that are pure functions of what arrived.
 */

const LOOPBACK = new Set(['::1', '::ffff:127.0.0.1']);

/**
 * Whether the client reached this process over the loopback interface, which is the
 * only condition under which bootstrap proceeds without the setup secret. The address
 * comes from the connecting socket unless a trusted proxy is configured, so a
 * forwarded header cannot claim it.
 */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  return LOOPBACK.has(address) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(address);
}

/**
 * Same-origin validation for state-changing requests. Comparing `Origin` against the
 * request's own host needs no configured allowlist, because the shell is served from
 * this origin and a browser sets both headers itself. An absent `Origin` is a
 * rejection: every browser in the supported matrix sends one on a state-changing
 * request, so its absence is not a case to accommodate.
 */
export function originMatchesHost(origin: unknown, host: string | undefined): boolean {
  if (typeof origin !== 'string' || host === undefined || host === '') {
    return false;
  }
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set([
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
]);
