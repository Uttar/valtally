import { generateKeyPairSync, randomUUID, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createEnableBankingProvider,
  enableBankingJwt,
  exactBankAmount,
  trustedAuthorizationUrl,
} from './enable-banking.js';
import { bankRedirectUrl } from './connections.js';
const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
const credentials = {
  applicationId: randomUUID(),
  privateKey: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
};
const bank = { name: 'Synthetic Bank', country: 'FI' };
const uid = randomUUID();
const account = {
  uid,
  identification_hash: 'synthetic-account-identity',
  name: 'Synthetic account',
  currency: 'EUR',
};
const session = {
  session_id: randomUUID(),
  accounts: [account],
  access: { valid_until: '2030-01-01T00:00:00Z' },
  aspsp: bank,
  psu_type: 'personal',
};
function provider(payload: unknown) {
  return createEnableBankingProvider(() =>
    Promise.resolve(
      new Response(JSON.stringify(payload), { headers: { 'content-type': 'application/json' } }),
    ),
  );
}
describe('Enable Banking boundary', () => {
  it('signs short-lived RS256 JWTs with the application ID and official audience', () => {
    const jwt = enableBankingJwt(credentials, 1800000000000);
    const parts = jwt.split('.');
    expect(JSON.parse(Buffer.from(parts[0]!, 'base64url').toString())).toEqual({
      typ: 'JWT',
      alg: 'RS256',
      kid: credentials.applicationId,
    });
    expect(JSON.parse(Buffer.from(parts[1]!, 'base64url').toString())).toEqual({
      iss: 'enablebanking.com',
      aud: 'api.enablebanking.com',
      iat: 1800000000,
      exp: 1800000300,
    });
    expect(
      verify(
        'RSA-SHA256',
        Buffer.from(parts.slice(0, 2).join('.')),
        pair.publicKey,
        Buffer.from(parts[2]!, 'base64url'),
      ),
    ).toBe(true);
  });
  it('preserves large exact amounts and rejects numeric JSON amounts and implicit rounding', () => {
    expect(exactBankAmount('9007199254740993.0100')).toEqual({
      amount: '9007199254740993.01',
      atoms: '90071992547409930100',
      scale: 4,
    });
    expect(exactBankAmount('-000.00')).toEqual({ amount: '0', atoms: '0', scale: 2 });
    expect(exactBankAmount('-1.23')).toEqual({ amount: '-1.23', atoms: '-123', scale: 2 });
    for (const bad of [1.23, '1e3', '0.' + '1'.repeat(31), '9'.repeat(79), 'NaN'])
      expect(() => exactBankAmount(bad)).toThrow('bank_provider_unsupported');
  });
  it('retains unavailable accounts alongside usable accounts after one-time code exchange', async () => {
    const response = await provider({
      ...session,
      accounts: [
        account,
        { name: 'Closed account', currency: 'EUR', identification_hash: 'synthetic-closed' },
      ],
    }).session(credentials, 'synthetic-code', bank);
    expect(response.accounts).toHaveLength(2);
    expect(response.accounts[0]?.available).toBe(true);
    expect(response.accounts[1]?.available).toBe(false);
    expect(response.accounts[1]?.sourceId.startsWith('unavailable:')).toBe(true);
  });
  it('accepts expected balances and rejects a wrong bank session without raw payload errors', async () => {
    const balances = await provider({
      balances: [{ balance_type: 'XPCD', balance_amount: { currency: 'EUR', amount: '42.01' } }],
    }).balances(credentials, uid);
    expect(balances[0]?.amount).toBe('42.01');
    expect(balances[0]?.type).toBe('XPCD');
    await expect(
      provider({ ...session, aspsp: { ...bank, name: 'Another' } }).session(
        credentials,
        'synthetic-code',
        bank,
      ),
    ).rejects.toThrow('bank_provider_unsupported');
  });
  it('uses only the fixed API origin and refuses network redirects', async () => {
    let checked = false;
    const transport = createEnableBankingProvider(async (url, options) => {
      checked =
        (url instanceof Request ? url.url : url.toString()) ===
          'https://api.enablebanking.com/aspsps?country=FI' && options?.redirect === 'error';
      return Promise.resolve(new Response(JSON.stringify({ aspsps: [] })));
    });
    expect(await transport.banks(credentials, 'FI')).toEqual([]);
    expect(checked).toBe(true);
    for (const url of [
      'https://evil.invalid/ais/start',
      'https://auth.enablebanking.com@evil.invalid/ais/start',
      'http://auth.enablebanking.com/ais/start',
      'https://auth.enablebanking.com:444/ais/start',
    ])
      expect(() => trustedAuthorizationUrl(url)).toThrow('bank_provider_unsupported');
    expect(
      trustedAuthorizationUrl('https://auth.enablebanking.com/ais/start?sessionid=synthetic'),
    ).toContain('/ais/start');
    expect(bankRedirectUrl('http://127.0.0.1:55123')).toBe(
      'http://127.0.0.1:55123/bank-connections/callback',
    );
    expect(() => bankRedirectUrl('http://external.invalid')).toThrow('validation_failed');
  });
  it('bounds response size and never propagates upstream error contents', async () => {
    await expect(
      createEnableBankingProvider(() =>
        Promise.resolve(new Response('synthetic-secret', { status: 403 })),
      ).banks(credentials, 'FI'),
    ).rejects.toThrow('bank_provider_rejected');
    await expect(
      createEnableBankingProvider(() =>
        Promise.resolve(new Response('x'.repeat(4 * 1024 * 1024 + 1))),
      ).banks(credentials, 'FI'),
    ).rejects.toThrow('bank_provider_unsupported');
  });
  it('bounds error bodies and admits only exact provider error enums into diagnostics', async () => {
    for (const [body, expected] of [
      [
        JSON.stringify({ error: 'WRONG_REQUEST_PARAMETERS', message: 'synthetic-secret' }),
        'WRONG_REQUEST_PARAMETERS',
      ],
      [JSON.stringify({ error: 'WRONG_REQUEST_PARAMETERS synthetic-secret' }), 'unrecognized'],
      ['synthetic-secret', 'unreadable'],
      [JSON.stringify({ error: 'ACCESS_DENIED', detail: 'x'.repeat(16384) }), 'unreadable'],
    ]) {
      const call = createEnableBankingProvider(() =>
        Promise.resolve(new Response(body, { status: 422 })),
      ).banks(credentials, 'FI');
      await expect(call).rejects.toMatchObject({
        code: 'bank_provider_rejected',
        diagnostic: {
          operation: 'institutions',
          httpStatus: 422,
          reason: 'http_error',
          providerError: expected,
        },
      });
    }
  });
  it('distinguishes transport failures and rejected authorization URLs from upstream HTTP rejection', async () => {
    await expect(
      createEnableBankingProvider(async () => {
        return Promise.reject(new Error('synthetic-secret'));
      }).banks(credentials, 'FI'),
    ).rejects.toMatchObject({
      diagnostic: { operation: 'institutions', httpStatus: null, reason: 'transport' },
    });
    await expect(
      provider({ url: 'https://evil.invalid/secret' }).authorize(
        credentials,
        { ...bank, maximumConsentSeconds: 3600 },
        'synthetic',
        'https://local.invalid/callback',
      ),
    ).rejects.toMatchObject({
      diagnostic: { operation: 'authorization', httpStatus: 200, reason: 'authorization_url_host' },
    });
  });
});
