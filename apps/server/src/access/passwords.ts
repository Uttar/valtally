import { hash, verify, type Options } from '@node-rs/argon2';

/**
 * `Algorithm.Argon2id`. The library declares that enum as an ambient `const enum`,
 * which cannot be referenced under `verbatimModuleSyntax`, so the value is named here
 * rather than left to the library default.
 */
const ARGON2ID = 2 as NonNullable<Options['algorithm']>;

/**
 * Argon2id at the OWASP low-memory profile: 19 MiB, two passes, one lane. The
 * parameters are encoded into every digest, so raising them later leaves existing
 * digests verifiable and only new ones stronger.
 */
const PARAMETERS: Options = {
  algorithm: ARGON2ID,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
};

export async function hashPassword(password: string): Promise<string> {
  return hash(password, PARAMETERS);
}

/**
 * A stored digest that cannot be parsed is a rejection, not an exception: the caller
 * is an authentication path, and an unusable stored value must fail closed rather
 * than surface a library error carrying the candidate password.
 */
export async function verifyPassword(digest: string, password: string): Promise<boolean> {
  try {
    return await verify(digest, password, PARAMETERS);
  } catch {
    return false;
  }
}
