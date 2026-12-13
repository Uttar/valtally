import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';

import {
  PAT_CREDENTIAL_LENGTH,
  PAT_CREDENTIAL_PATTERN,
  PAT_PUBLIC_PREFIX_LENGTH,
  PAT_PUBLIC_PREFIX_PATTERN,
} from '../access/personal-access-token.js';
import { UI_LOCALES } from '../locales.js';
import {
  IssuedPersonalAccessTokenSchema,
  LocaleSchema,
  PersonalAccessTokenSchema,
  AccountAssetSchema,
  OverviewSchema,
} from './schemas.js';

it('validates and serializes complete overview aggregates across the 200-position page boundary', async () => {
  const server = Fastify();
  server.addSchema(AccountAssetSchema);
  server.post(
    '/overview-contract',
    {
      schema: { body: OverviewSchema, response: { 200: OverviewSchema } },
    },
    (request) => Promise.resolve(request.body),
  );
  const asset = {
    id: '30000000-0000-4000-8000-000000000000',
    code: 'EUR',
    kind: 'fiat',
    decimal_places: 2,
    display_precision: 2,
    network: null,
    contract_address: null,
  };
  try {
    for (const count of [200, 201]) {
      const positions = Array.from({ length: count }, (_, index) => ({
        asset: {
          ...asset,
          id: `40000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          code: `T${String(index).padStart(3, '0')}`,
          kind: 'crypto',
        },
        quantity: '1',
      }));
      const response = await server.inject({
        method: 'POST',
        url: '/overview-contract',
        payload: {
          ledger_version: '1',
          reporting_asset: asset,
          positions,
          known_subtotal: { asset, quantity: '0' },
          unvalued_positions: positions,
          valuation_complete: false,
          recent_activity: [],
        },
      });
      expect(response.statusCode).toBe(200);
      const body = response.json<{ positions: unknown[]; unvalued_positions: unknown[] }>();
      expect(body.positions).toEqual(positions);
      expect(body.unvalued_positions).toEqual(positions);
    }
  } finally {
    await server.close();
  }
});

/**
 * The locale set is stated twice — once as the domain list every service reads, and once
 * as the runtime schema the public contract is emitted from. They are one fact, so a
 * locale added to either without the other has to fail here rather than at a caller.
 */
describe('the locale the contract accepts', () => {
  it('enumerates exactly the locales this release ships', () => {
    expect(LocaleSchema.anyOf.map((member) => member.const)).toEqual([...UI_LOCALES]);
  });
});

describe('the personal access token wire contract', () => {
  it('uses the Access owner lexical patterns and exact lengths', () => {
    const prefix = PersonalAccessTokenSchema.properties.prefix as {
      pattern?: string;
      minLength?: number;
      maxLength?: number;
    };
    const token = IssuedPersonalAccessTokenSchema.properties.token as {
      pattern?: string;
      minLength?: number;
      maxLength?: number;
    };

    expect(prefix).toMatchObject({
      pattern: PAT_PUBLIC_PREFIX_PATTERN,
      minLength: PAT_PUBLIC_PREFIX_LENGTH,
      maxLength: PAT_PUBLIC_PREFIX_LENGTH,
    });
    expect(token).toMatchObject({
      pattern: PAT_CREDENTIAL_PATTERN,
      minLength: PAT_CREDENTIAL_LENGTH,
      maxLength: PAT_CREDENTIAL_LENGTH,
    });
  });
});

it('serializes asset display labels without changing the accounting identity', async () => {
  const server = Fastify();
  server.addSchema(AccountAssetSchema);
  const value = {
    id: '30000000-0000-4000-8000-000000000001',
    code: 'VTU000001',
    kind: 'crypto',
    decimal_places: 8,
    display_precision: 8,
    network: null,
    contract_address: null,
    display_name: 'Travel unit',
    short_designation: 'TRV',
    presentation_version: 2,
  };
  server.get(
    '/presentation',
    { schema: { response: { 200: { $ref: 'AccountAsset#' } } } },
    () => value,
  );
  try {
    expect((await server.inject('/presentation')).json()).toEqual(value);
  } finally {
    await server.close();
  }
});
