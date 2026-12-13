import { describe, expect, it } from 'vitest';

import { hashPassword, verifyPassword } from './passwords.js';

// Synthetic throwaway values. Assertions compare booleans rather than the values
// themselves so that a failure never prints a credential-shaped string.
const PASSWORD = 'synthetic-owner-passphrase-one';
const OTHER_PASSWORD = 'synthetic-owner-passphrase-two';

describe('owner password hashing', () => {
  it('produces an Argon2id digest at the configured parameters', async () => {
    const digest = await hashPassword(PASSWORD);

    expect(digest.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(digest.includes(PASSWORD)).toBe(false);
  });

  it('salts each digest, so one password never produces one stored value', async () => {
    const [first, second] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);

    expect(first === second).toBe(false);
  });

  it('accepts the password its digest was derived from', async () => {
    expect(await verifyPassword(await hashPassword(PASSWORD), PASSWORD)).toBe(true);
  });

  it('rejects a different password', async () => {
    expect(await verifyPassword(await hashPassword(PASSWORD), OTHER_PASSWORD)).toBe(false);
  });

  it('rejects, rather than throws, when the stored digest is unusable', async () => {
    expect(await verifyPassword('not-a-digest', PASSWORD)).toBe(false);
  });
});
