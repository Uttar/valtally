import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { IntegrationValues } from '../../integration-settings.js';

/** Purpose-separated authenticated encryption bound to the integration and revision. */
export function createIntegrationVault(masterKey: Buffer) {
  if (masterKey.length < 32) throw new Error('integration_secret_unavailable');
  const key = Buffer.from(hkdfSync('sha256', masterKey, '', 'valtally/server-integrations/v1', 32));
  const aad = (id: string, version: number) => Buffer.from(JSON.stringify([id, version]));
  return {
    seal(id: string, version: number, values: IntegrationValues) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      cipher.setAAD(aad(id, version));
      const body = Buffer.concat([cipher.update(JSON.stringify(values), 'utf8'), cipher.final()]);
      return [
        'v1',
        nonce.toString('base64url'),
        cipher.getAuthTag().toString('base64url'),
        body.toString('base64url'),
      ].join('.');
    },
    open(id: string, version: number, envelope: string): IntegrationValues {
      try {
        const [format, nonce, tag, body, extra] = envelope.split('.');
        if (
          format !== 'v1' ||
          !nonce ||
          !tag ||
          !body ||
          extra !== undefined ||
          envelope.length > 65536
        )
          throw new Error();
        const decode = (part: string) => {
          const bytes = Buffer.from(part, 'base64url');
          if (bytes.toString('base64url') !== part) throw new Error();
          return bytes;
        };
        const iv = decode(nonce),
          auth = decode(tag);
        if (iv.length !== 12 || auth.length !== 16) throw new Error();
        const cipher = createDecipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(aad(id, version));
        cipher.setAuthTag(auth);
        const values: unknown = JSON.parse(
          Buffer.concat([cipher.update(decode(body)), cipher.final()]).toString('utf8'),
        );
        if (
          !values ||
          typeof values !== 'object' ||
          Array.isArray(values) ||
          Object.values(values).some((v) => typeof v !== 'string')
        )
          throw new Error();
        return values as IntegrationValues;
      } catch {
        throw new Error('integration_secret_unavailable');
      }
    },
  };
}
