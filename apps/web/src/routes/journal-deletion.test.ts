import { beforeEach, expect, it, vi } from 'vitest';
import { ApiProblem } from '../api/http.js';
import { commitJournalCorrection, previewJournalCorrection } from '../api/generated/valtally.js';
import { createJournalDeletion, canDeleteOperation } from './journal-deletion.js';

vi.mock('../api/generated/valtally.js', () => ({
  previewJournalCorrection: vi.fn(),
  commitJournalCorrection: vi.fn(),
}));
const operations = [
  {
    id: 'expense',
    revision_id: 'expense-revision',
    kind: 'expense' as const,
    state: 'posted' as const,
  },
  {
    id: 'transfer',
    revision_id: 'transfer-revision',
    kind: 'transfer' as const,
    state: 'posted' as const,
  },
];
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(previewJournalCorrection).mockResolvedValue({
    status: 200,
    data: { receipt: 'synthetic-receipt' },
    headers: new Headers(),
  } as Awaited<ReturnType<typeof previewJournalCorrection>>);
  vi.mocked(commitJournalCorrection).mockResolvedValue({
    status: 201,
    data: {},
    headers: new Headers(),
  } as Awaited<ReturnType<typeof commitJournalCorrection>>);
});

it('allows posted expenses, income and transfers, excluding opening and deleted entries', () => {
  for (const kind of ['expense', 'income', 'transfer'] as const)
    expect(canDeleteOperation({ kind, state: 'posted' })).toBe(true);
  expect(canDeleteOperation({ kind: 'opening', state: 'posted' })).toBe(false);
  expect(canDeleteOperation({ kind: 'expense', state: 'deleted' })).toBe(false);
});

it('previews and commits exact selected revisions, without rewriting transaction data', async () => {
  const deletion = createJournalDeletion('space', operations);
  expect(commitJournalCorrection).not.toHaveBeenCalled();
  await deletion.run(() => {});
  expect(deletion.done).toBe(2);
  expect(previewJournalCorrection).toHaveBeenNthCalledWith(2, 'space', {
    action: 'delete',
    entry_id: 'transfer',
    expected_revision_id: 'transfer-revision',
  });
  expect(vi.mocked(commitJournalCorrection).mock.calls[1]?.[1]).toEqual({
    command: { action: 'delete', entry_id: 'transfer', expected_revision_id: 'transfer-revision' },
    receipt: 'synthetic-receipt',
  });
});

it('replays an uncertain commit with the same receipt and key, skipping completed deletes', async () => {
  vi.mocked(commitJournalCorrection)
    .mockResolvedValueOnce({ status: 201, data: {}, headers: new Headers() } as Awaited<
      ReturnType<typeof commitJournalCorrection>
    >)
    .mockRejectedValueOnce(new TypeError('synthetic network loss'));
  const deletion = createJournalDeletion('space', operations);
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.done).toBe(1);
  expect(deletion.uncertain).toBe(true);
  const pending = vi.mocked(commitJournalCorrection).mock.calls[1];
  await deletion.run(() => {});
  expect(vi.mocked(commitJournalCorrection).mock.calls[2]).toEqual(pending);
  expect(previewJournalCorrection).toHaveBeenCalledTimes(2);
  expect(deletion.done).toBe(2);
});

it('stops on a stale revision and never silently adopts a newer selection', async () => {
  vi.mocked(previewJournalCorrection).mockRejectedValueOnce(
    new ApiProblem(409, 'journal_revision_conflict', 'synthetic', []),
  );
  const deletion = createJournalDeletion('space', operations);
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.conflict).toBe(true);
  expect(deletion.uncertain).toBe(false);
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(commitJournalCorrection).not.toHaveBeenCalled();
  expect(previewJournalCorrection).toHaveBeenCalledTimes(1);
});

it('re-previews a definitely rejected receipt while keeping the selected revision', async () => {
  vi.mocked(commitJournalCorrection).mockRejectedValueOnce(
    new ApiProblem(409, 'preview_receipt_expired', 'synthetic', []),
  );
  const deletion = createJournalDeletion('space', operations.slice(0, 1));
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.uncertain).toBe(false);
  await deletion.run(() => {});
  expect(vi.mocked(previewJournalCorrection).mock.calls[1]).toEqual(
    vi.mocked(previewJournalCorrection).mock.calls[0],
  );
  expect(vi.mocked(commitJournalCorrection).mock.calls[1]?.[2]).not.toEqual(
    vi.mocked(commitJournalCorrection).mock.calls[0]?.[2],
  );
});

it('does not acknowledge an unexpected successful-looking response', async () => {
  vi.mocked(commitJournalCorrection).mockResolvedValueOnce({
    status: 200,
    data: {},
    headers: new Headers(),
  } as unknown as Awaited<ReturnType<typeof commitJournalCorrection>>);
  const deletion = createJournalDeletion('space', operations);
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.done).toBe(0);
  expect(deletion.uncertain).toBe(true);
});

it.each([
  [401, 'unauthenticated'],
  [403, 'csrf_invalid'],
  [403, 'forbidden'],
  [404, 'not_found'],
])('retains an unknown commit through a pre-replay %s %s rejection', async (status, code) => {
  vi.mocked(commitJournalCorrection)
    .mockRejectedValueOnce(new TypeError('synthetic lost response'))
    .mockRejectedValueOnce(new ApiProblem(status, code, 'synthetic', []));
  const deletion = createJournalDeletion('space', operations);
  await expect(deletion.run(() => {})).rejects.toThrow();
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.uncertain).toBe(true);
  expect(deletion.conflict).toBe(false);
  await deletion.run(() => {});
  const calls = vi.mocked(commitJournalCorrection).mock.calls;
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]).toEqual(calls[0]);
  expect(deletion.done).toBe(2);
});

it('allows dismissal after a first commit is definitely rejected by authorization', async () => {
  vi.mocked(commitJournalCorrection).mockRejectedValueOnce(
    new ApiProblem(403, 'forbidden', 'synthetic', []),
  );
  const deletion = createJournalDeletion('space', operations);
  await expect(deletion.run(() => {})).rejects.toThrow();
  expect(deletion.uncertain).toBe(false);
  expect(deletion.done).toBe(0);
});
