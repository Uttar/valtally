import {
  commitJournalCorrection,
  previewJournalCorrection,
  type ListJournal200OperationsItem,
  type PreviewJournalCorrectionBody,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';

type SelectedOperation = Pick<
  ListJournal200OperationsItem,
  'id' | 'revision_id' | 'kind' | 'state'
>;

export function canDeleteOperation(operation: Pick<SelectedOperation, 'kind' | 'state'>) {
  return operation.state === 'posted' && operation.kind !== 'opening';
}

/** Keep the selected revisions and each uncertain attempt for the lifetime of the dialog. */
export function createJournalDeletion(spaceId: string, operations: readonly SelectedOperation[]) {
  if (!operations.length || operations.some((operation) => !canDeleteOperation(operation)))
    throw new Error('unsupported_deletion');
  const commands: PreviewJournalCorrectionBody[] = operations.map((operation) => ({
    action: 'delete',
    entry_id: operation.id,
    expected_revision_id: operation.revision_id,
  }));
  let done = 0;
  let conflict = false;
  let pending:
    | { command: PreviewJournalCorrectionBody; receipt: string; key: string; uncertain: boolean }
    | undefined;
  return {
    get done() {
      return done;
    },
    get uncertain() {
      return !!pending?.uncertain;
    },
    get conflict() {
      return conflict;
    },
    async run(onProgress: (done: number) => void) {
      if (conflict) throw new Error('selection_conflict');
      try {
        while (done < commands.length) {
          if (!pending) {
            const command = commands[done]!;
            const preview = await previewJournalCorrection(spaceId, command);
            if (preview.status !== 200) throw new Error('deletion_preview_unavailable');
            pending = {
              command,
              receipt: preview.data.receipt,
              key: crypto.randomUUID(),
              uncertain: false,
            };
          }
          const result = await commitJournalCorrection(
            spaceId,
            { command: pending.command, receipt: pending.receipt },
            { 'idempotency-key': pending.key },
          );
          if (result.status !== 201) throw new Error('deletion_outcome_unavailable');
          pending = undefined;
          done += 1;
          onProgress(done);
        }
      } catch (failure) {
        if (failure instanceof ApiProblem) {
          // Authorization and space lookup precede idempotency replay. Such a rejection
          // on a retry cannot establish the earlier unknown request's outcome.
          const preReplayRejection = [401, 403, 404].includes(failure.status);
          if (pending?.uncertain && preReplayRejection) throw failure;
          conflict = ['journal_revision_conflict', 'journal_entry_deleted', 'not_found'].includes(
            failure.code,
          );
          // Only known rejections prove that the commit did not happen. Transport/server
          // failures retain the exact receipt and key, including after a partial result.
          if (
            preReplayRejection ||
            conflict ||
            [
              'validation_failed',
              'preview_receipt_invalid',
              'preview_receipt_expired',
              'preview_receipt_stale',
              'forbidden',
              'unauthenticated',
              'csrf_invalid',
            ].includes(failure.code)
          )
            pending = undefined;
        }
        if (pending) pending.uncertain = true;
        throw failure;
      }
    },
  };
}
