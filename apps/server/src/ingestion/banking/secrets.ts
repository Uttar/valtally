import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';

export interface SecretIdentity {
  readonly financialSpaceId: string;
  readonly actorId: string;
  readonly id: string;
  readonly provider: string;
}
export class BankSecretUnavailable extends Error {
  constructor() {
    super('bank_secret_unavailable');
  }
}
/** Separate encryption and request-digest keys; ciphertext cannot move between owners or rows. */
export function createBankSecretVault(masterKey: Buffer, domain: 'banking' | 'crypto' = 'banking') {
  if (masterKey.length < 32) throw new BankSecretUnavailable();
  const key = Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.alloc(0), `valtally/${domain}/encryption/v1`, 32),
  );
  const digestKey = Buffer.from(
    hkdfSync('sha256', masterKey, Buffer.alloc(0), `valtally/${domain}/request/v1`, 32),
  );
  const aad = (identity: SecretIdentity) =>
    Buffer.from(
      JSON.stringify([
        1,
        identity.financialSpaceId.toLowerCase(),
        identity.actorId.toLowerCase(),
        identity.id.toLowerCase(),
        identity.provider,
      ]),
    );
  return {
    digest(value: string) {
      return createHmac('sha256', digestKey).update(value).digest('hex');
    },
    seal(identity: SecretIdentity, value: string): string {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(identity));
      const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return [
        'v1',
        nonce.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        body.toString('base64url'),
      ].join('.');
    },
    open(identity: SecretIdentity, envelope: string): string {
      try {
        const parts = envelope.split('.');
        if (parts.length !== 4 || parts[0] !== 'v1' || envelope.length > 40000) throw new Error();
        const decode = (value: string) => {
          if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error();
          const bytes = Buffer.from(value, 'base64url');
          if (bytes.toString('base64url') !== value) throw new Error();
          return bytes;
        };
        const nonce = decode(parts[1] ?? '');
        const tag = decode(parts[2] ?? '');
        if (nonce.length !== 12 || tag.length !== 16) throw new Error();
        const decipher = createDecipheriv('aes-256-gcm', key, nonce);
        decipher.setAAD(aad(identity));
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(decode(parts[3] ?? '')), decipher.final()]).toString(
          'utf8',
        );
      } catch {
        throw new BankSecretUnavailable();
      }
    },
  };
}
