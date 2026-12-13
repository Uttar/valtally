import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import {
  correctionDigest,
  signCorrectionReceipt,
  verifyCorrectionReceipt,
} from './correction-receipt.js';
import type { JournalCorrectionCommand } from '../ledger/corrections.js';
it('binds revision, action, complete money and exact omitted-versus-replaced metadata without confusing FX legs', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const command: JournalCorrectionCommand = {
    entryId: id,
    expectedRevisionId: id,
    action: 'edit',
    transfer: {
      sourceAccountId: id,
      destinationAccountId: id,
      sourceAmount: { assetId: id, quantity: '1.23' },
      destinationAmount: { assetId: id, quantity: '4.56' },
      effectiveDate: '2020-01-01',
      tags: [' exact, name '],
    },
  };
  const digest = correctionDigest(command);
  // Preserve replay identities persisted before optional fields were introduced.
  expect(digest).toBe('3d665bb093fafc59c68cda1533d49e23abd41b1f322074f397677448cd30891f');
  for (const changed of [
    { entryId: id, expectedRevisionId: id, action: 'delete' as const },
    { ...command, expectedRevisionId: '20000000-0000-4000-8000-000000000002' },
    {
      ...command,
      transfer: { ...command.transfer!, destinationAmount: { assetId: id, quantity: '4.57' } },
    },
    { ...command, transfer: { ...command.transfer!, tags: ['exact, name'] } },
    { ...command, transfer: { ...command.transfer!, tagIds: [id] } },
    { ...command, transfer: { ...command.transfer!, customFields: [] } },
    { ...command, transfer: { ...command.transfer!, participantId: null } },
    { ...command, transfer: { ...command.transfer!, participantId: id } },
  ])
    expect(correctionDigest(changed)).not.toBe(digest);
  const key = randomBytes(32);
  const now = new Date('2020-01-01T00:00:00.000Z');
  const binding = {
    actorId: id,
    financialSpaceId: id,
    commandDigest: digest,
    resourceDigest: '1'.repeat(64),
    ledgerVersion: '123',
  };
  try {
    const receipt = signCorrectionReceipt(key, binding, new Date(now.getTime() + 60000));
    expect(verifyCorrectionReceipt(key, receipt, binding, now)).toBe('valid');
    expect(
      verifyCorrectionReceipt(key, receipt, { ...binding, commandDigest: '2'.repeat(64) }, now),
    ).toBe('invalid');
    expect(verifyCorrectionReceipt(key, receipt, { ...binding, ledgerVersion: '124' }, now)).toBe(
      'stale',
    );
    expect(verifyCorrectionReceipt(key, receipt, binding, new Date(now.getTime() + 60001))).toBe(
      'expired',
    );
  } finally {
    key.fill(0);
  }
});

it('distinguishes omitted metadata preservation from explicit clearing alongside another metadata edit', () => {
  const id = '10000000-0000-4000-8000-000000000001';
  const financial = {
    effectiveDate: '2020-01-01',
    comment: 'Synthetic updated comment',
  };
  const commands: JournalCorrectionCommand[] = [
    {
      entryId: id,
      expectedRevisionId: id,
      action: 'edit',
      transaction: {
        ...financial,
        direction: 'expense',
        accountId: id,
        categoryId: id,
        amount: { assetId: id, quantity: '1.23' },
      },
    },
    {
      entryId: id,
      expectedRevisionId: id,
      action: 'edit',
      transfer: {
        ...financial,
        sourceAccountId: id,
        destinationAccountId: id,
        sourceAmount: { assetId: id, quantity: '1.23' },
        destinationAmount: { assetId: id, quantity: '1.23' },
      },
    },
  ];
  for (const command of commands) {
    const cleared = command.transaction
      ? { ...command, transaction: { ...command.transaction, tags: [] } }
      : { ...command, transfer: { ...command.transfer!, tags: [] } };
    expect(correctionDigest(cleared)).not.toBe(correctionDigest(command));
  }
});
