import { randomBytes, randomUUID, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createBankSecretVault } from './secrets.js';
import { normalizeBankCredential } from './credentials.js';

const identity = () => ({
  financialSpaceId: randomUUID(),
  actorId: randomUUID(),
  id: randomUUID(),
  provider: 'enable_banking',
});
describe('bank provider secrets', () => {
  it('survives restart with the same key and rejects row/owner/space/provider substitution', () => {
    const master = randomBytes(32);
    const owner = identity();
    const secret = randomBytes(48).toString('base64url');
    const envelope = createBankSecretVault(master).seal(
      {
        ...owner,
        financialSpaceId: owner.financialSpaceId.toUpperCase(),
        actorId: owner.actorId.toUpperCase(),
        id: owner.id.toUpperCase(),
      },
      secret,
    );
    expect(envelope.includes(secret)).toBe(false);
    const restarted = createBankSecretVault(master);
    expect(restarted.open(owner, envelope) === secret).toBe(true);
    for (const altered of [
      { ...owner, actorId: randomUUID() },
      { ...owner, financialSpaceId: randomUUID() },
      { ...owner, id: randomUUID() },
      { ...owner, provider: 'simplefin' },
    ])
      expect(() => restarted.open(altered, envelope)).toThrow('bank_secret_unavailable');
    expect(() => createBankSecretVault(randomBytes(32)).open(owner, envelope)).toThrow(
      'bank_secret_unavailable',
    );
    const parts = envelope.split('.');
    parts[3] = Buffer.from('synthetic corruption').toString('base64url');
    expect(() => restarted.open(owner, parts.join('.'))).toThrow('bank_secret_unavailable');
    expect(restarted.digest(secret)).not.toBe(
      createBankSecretVault(randomBytes(32)).digest(secret),
    );
  });
  it('uses a fresh authenticated nonce and rejects absent or short master keys', () => {
    const vault = createBankSecretVault(randomBytes(32));
    const owner = identity();
    expect(vault.seal(owner, 'synthetic')).not.toBe(vault.seal(owner, 'synthetic'));
    expect(() => createBankSecretVault(Buffer.alloc(0))).toThrow('bank_secret_unavailable');
  });
  it('accepts RSA private keys but rejects public, weak and non-RSA keys without echoing input', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const input = {
      name: 'Synthetic provider',
      provider: 'enable_banking' as const,
      application_id: randomUUID(),
    };
    const privateKey = rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(normalizeBankCredential({ ...input, private_key: privateKey }) === privateKey).toBe(
      true,
    );
    for (const value of [
      rsa.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      ec.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      'synthetic-invalid-secret',
    ]) {
      expect(() => normalizeBankCredential({ ...input, private_key: value })).toThrow(
        'validation_failed',
      );
    }
  });
});
