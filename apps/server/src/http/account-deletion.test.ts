import { afterEach, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import { SHARED_SCHEMAS } from './schemas.js';
import { registerAccountDeletionRoutes } from './account-deletion.js';
import { AccountDeletionFailure, type createAccountDeletion } from '../access/account-deletion.js';
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});
async function fixture(authenticated = true) {
  const app = Fastify({ ajv: { customOptions: { removeAdditional: false } } });
  apps.push(app);
  for (const schema of SHARED_SCHEMAS) app.addSchema(schema);
  await app.register(cookie);
  const erase = vi.fn(() => Promise.resolve({ status: 'deleted' as const }));
  const transfer = vi.fn(() => Promise.resolve({ status: 'transferred' as const }));
  registerAccountDeletionRoutes(
    app,
    {
      availability: () => Promise.resolve({ enabled: true }),
      erase,
      transfer,
    } as unknown as ReturnType<typeof createAccountDeletion>,
    () =>
      authenticated
        ? { userId: 'synthetic-actor', sessionId: 'synthetic-session', csrfTokenHash: 'synthetic' }
        : undefined,
  );
  return { app, erase, transfer };
}
it('requires explicit closed-schema confirmation and passes only the resolved actor to erasure', async () => {
  const { app, erase } = await fixture();
  for (const payload of [
    {},
    { confirmation: 'yes' },
    { confirmation: 'delete-account', actor: 'other' },
  ]) {
    expect((await app.inject({ method: 'DELETE', url: '/auth/account', payload })).statusCode).toBe(
      400,
    );
  }
  expect(erase).not.toHaveBeenCalled();
  const result = await app.inject({
    method: 'DELETE',
    url: '/auth/account',
    payload: { confirmation: 'delete-account' },
  });
  expect(result.statusCode).toBe(200);
  expect(result.json()).toEqual({ status: 'deleted' });
  expect(erase.mock.calls[0]).toHaveLength(1);
  expect(result.headers['set-cookie']).toEqual(
    expect.arrayContaining([
      expect.stringContaining('__Host-valtally_session=;'),
      expect.stringContaining('__Host-valtally_csrf=;'),
    ]),
  );
});
it('refuses anonymous requests before erasure and does not clear sessions on blocked shared ownership', async () => {
  const anonymous = await fixture(false);
  expect(
    (
      await anonymous.app.inject({
        method: 'DELETE',
        url: '/auth/account',
        payload: { confirmation: 'delete-account' },
      })
    ).statusCode,
  ).toBe(401);
  expect(anonymous.erase).not.toHaveBeenCalled();
  const { app, erase } = await fixture();
  erase.mockRejectedValue(new AccountDeletionFailure('account_deletion_transfer_required'));
  const result = await app.inject({
    method: 'DELETE',
    url: '/auth/account',
    payload: { confirmation: 'delete-account' },
  });
  expect(result.statusCode).toBe(409);
  expect(result.headers['set-cookie']).toBeUndefined();
});
