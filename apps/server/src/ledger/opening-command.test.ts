import { randomBytes, randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  formatAtomicQuantity,
  openingPostingQuantities,
  parseCanonicalQuantity,
} from './opening-amount.js';
import {
  createOpeningCommandDigest,
  createOpeningPreviewReceipt,
  createOpeningResourceDigest,
  verifyOpeningPreviewReceipt,
} from '../commands/opening-receipt.js';

describe('opening command primitives', () => {
  it('binds an opening replacement to its expected current revision', () => {
    const command = {
      accountId: randomUUID(),
      assetId: randomUUID(),
      quantity: '10',
      effectiveDate: '2026-08-19',
    };
    const replacement = { ...command, expectedRevisionId: randomUUID() };
    expect(createOpeningCommandDigest(replacement)).not.toBe(createOpeningCommandDigest(command));
    const newer = { ...replacement, expectedRevisionId: randomUUID() };
    expect(createOpeningCommandDigest(newer)).not.toBe(createOpeningCommandDigest(replacement));
  });

  it('converts only canonical signed decimals to exact atomic quantities', () => {
    expect(parseCanonicalQuantity('0', 2)).toEqual({ ok: true, atoms: 0n });
    expect(parseCanonicalQuantity('12', 2)).toEqual({ ok: true, atoms: 1_200n });
    expect(parseCanonicalQuantity('-0.01', 2)).toEqual({ ok: true, atoms: -1n });
    expect(
      parseCanonicalQuantity(
        '999999999999999999999999999999999999999999999999999999999999999999999999999999',
        0,
      ),
    ).toEqual({
      ok: true,
      atoms: BigInt('9'.repeat(78)),
    });

    for (const quantity of [
      '',
      '+1',
      '01',
      '1.',
      '.1',
      '1.0',
      '-0',
      '-0.00',
      '1e2',
      '0.001',
      '1 000',
      '9'.repeat(79),
    ]) {
      const accepted = parseCanonicalQuantity(quantity, 2).ok;
      expect(accepted, `non-canonical quantity case ${JSON.stringify(quantity)} was accepted`).toBe(
        false,
      );
    }

    expect(formatAtomicQuantity(0n, 2)).toBe('0');
    expect(formatAtomicQuantity(1_200n, 2)).toBe('12');
    expect(formatAtomicQuantity(-1n, 2)).toBe('-0.01');
    expect(formatAtomicQuantity(12_340n, 3)).toBe('12.34');
  });

  it.each([
    ['asset', 12_345n, 12_345n, -12_345n],
    ['liability', 12_345n, -12_345n, 12_345n],
    ['liability', -12_345n, 12_345n, -12_345n],
    ['asset', 0n, 0n, 0n],
  ] as const)(
    'maps the %s natural quantity %s to balanced user and equity legs',
    (role, natural, user, equity) => {
      expect(openingPostingQuantities(role, natural)).toEqual({ user, equity });
    },
  );

  it('binds a short-lived receipt to the actor, account, command, resources, and versions', () => {
    const masterKey = randomBytes(32);
    const actorId = randomUUID();
    const financialSpaceId = randomUUID();
    const accountId = randomUUID();
    const assetId = randomUUID();
    const commandDigest = createOpeningCommandDigest({
      accountId,
      assetId,
      quantity: '-12.34',
      effectiveDate: '2026-08-19',
    });
    const resource = {
      accountAccountingRole: 'liability',
      accountAssetPolicy: 'single_asset',
      accountAssetId: assetId,
      assetId,
      assetCode: 'EUR',
      assetKind: 'fiat',
      assetDecimalPlaces: 2,
      assetNetwork: null,
      assetContractAddress: null,
    };
    const resourceDigest = createOpeningResourceDigest(resource);
    const issuedAt = new Date('2026-08-19T10:00:00.000Z');
    const expiresAt = new Date('2026-08-19T10:05:00.000Z');
    const receipt = createOpeningPreviewReceipt(masterKey, {
      actorId,
      financialSpaceId,
      accountId,
      commandDigest,
      resourceDigest,
      accountVersion: 3,
      ledgerVersion: '7',
      expiresAt,
    });
    const expected = {
      actorId,
      financialSpaceId,
      accountId,
      commandDigest,
      resourceDigest,
      accountVersion: 3,
      ledgerVersion: '7',
    };

    const valid = verifyOpeningPreviewReceipt(masterKey, receipt, expected, issuedAt);
    const wrongActor = verifyOpeningPreviewReceipt(
      masterKey,
      receipt,
      { ...expected, actorId: randomUUID() },
      issuedAt,
    );
    const stale = verifyOpeningPreviewReceipt(
      masterKey,
      receipt,
      { ...expected, ledgerVersion: '8' },
      issuedAt,
    );
    const staleResource = verifyOpeningPreviewReceipt(
      masterKey,
      receipt,
      {
        ...expected,
        resourceDigest: createOpeningResourceDigest({ ...resource, assetDecimalPlaces: 3 }),
      },
      issuedAt,
    );
    const expired = verifyOpeningPreviewReceipt(masterKey, receipt, expected, expiresAt);
    const tamperedText = `${receipt.slice(0, -1)}${receipt.endsWith('A') ? 'B' : 'A'}`;
    const tampered = verifyOpeningPreviewReceipt(masterKey, tamperedText, expected, issuedAt);

    expect({ valid, wrongActor, stale, staleResource, expired, tampered }).toEqual({
      valid: { kind: 'valid' },
      wrongActor: { kind: 'invalid' },
      stale: { kind: 'stale' },
      staleResource: { kind: 'stale' },
      expired: { kind: 'expired' },
      tampered: { kind: 'invalid' },
    });
    expect(Object.keys(valid)).toEqual(['kind']);
  });
});
