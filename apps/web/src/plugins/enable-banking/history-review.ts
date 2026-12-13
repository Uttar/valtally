import type { ListBankHistory200ItemsItem } from '../../api/generated/valtally.js';

export type { ReviewChoice as HistoryChoice } from '../integrations/review-choice.js';
export { patchSelectedReview as patchSelectedHistory } from '../integrations/review-choice.js';

export function pendingHistoryRuns(runs: readonly ListBankHistory200ItemsItem[]) {
  return runs.filter((run) => run.state !== 'ready' || run.pending_count !== '0');
}
