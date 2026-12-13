import { ImportDraftCard, draftMessages } from './import-draft-card.js';
import { DateInput } from './date-input.js';
import { Link } from 'react-router';
import { OperationDrawer } from './operation-drawer.js';
import { ImportPromotion, type PromotionPhase } from './import-promotion.js';
import { useCallback, useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import {
  appendImportCandidates,
  cancelImportDraft,
  createImportDraft,
  finalizeImportDraft,
  getImportDraft,
  listAccounts,
  listCategories,
  listTags,
  listImportCandidates,
  listImportDrafts,
  listImportProposals,
  reviseImportDecision,
  type Account,
  type Category,
  type ImportCandidate,
  type ImportDecision,
  type ImportDraft,
  type ImportDraftMetadata as ImportMetadata,
  type ImportProposal,
  type Space,
} from '../api/generated/valtally.js';
import { ApiProblem } from '../api/http.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { MoneyField, parseExactMoneyInput, formatExactDecimal } from '../i18n/money.js';
import styles from '../styles/form.module.css';
import { ChoiceField, FormAlert, TextField } from './credential-form.js';

const messages = defineMessages({
  prepareFile: {
    defaultMessage:
      'Prepare: give your statement file to your connected AI agent or local helper, together with the instruction below.',
    description: 'Explain where a source file is supplied for the existing staged import.',
  },
  reviewFile: {
    defaultMessage:
      'Review: return here to check the prepared draft, account mappings, dates and exact amounts.',
    description: 'Import onboarding review step.',
  },
  confirmFile: {
    defaultMessage: 'Confirm: preview the changes and import only after you approve them.',
    description: 'Import onboarding explicit final confirmation.',
  },
  instruction: {
    defaultMessage: 'Import preparation instruction',
    description: 'Label for selectable import helper prompt.',
  },
  copy: {
    defaultMessage: 'Copy import instruction',
    description: 'Copy the nonsecret prompt for the import helper.',
  },
  copied: {
    defaultMessage: 'Instruction copied.',
    description: 'Import instruction clipboard success.',
  },
  copyFailed: {
    defaultMessage: 'Select the instruction and copy it manually.',
    description: 'Clipboard fallback for import preparation.',
  },
  currency: {
    defaultMessage: 'Currency',
    description: 'Imported currency or asset identity mapping label.',
  },
  otherActions: {
    defaultMessage: 'Other draft actions',
    description: 'Optional duplicate and source purge actions.',
  },
  returnDrafts: {
    defaultMessage: 'Back to drafts',
    description: 'Return to active drafts after successful import.',
  },
  listTitle: { defaultMessage: 'Your drafts', description: 'Heading for active staged imports.' },
  overview: {
    defaultMessage: 'Review this import',
    description: 'Heading for the selected draft workspace.',
  },
  sourceStep: {
    defaultMessage: '1. Source transactions',
    description: 'First import review step.',
  },
  mappingStep: {
    defaultMessage: '2. Match your accounts',
    description: 'Second import review step.',
  },
  previewStep: {
    defaultMessage: '3. Preview and import',
    description: 'Final import review step.',
  },
  safe: {
    defaultMessage: 'Nothing is recorded until you confirm the import.',
    description: 'Financial effect boundary for import review.',
  },
  mappingHelp: {
    defaultMessage:
      'For each source label, choose an existing item or propose a new one. Confirmed mappings can be edited before importing.',
    description: 'Explains how import mapping decisions work.',
  },
  sourceHelp: {
    defaultMessage: 'Check the dates, accounts and exact amounts from your source files.',
    description: 'Explains source operation review.',
  },
  previewHelp: {
    defaultMessage:
      'After all mappings are confirmed, review the changes to your accounts. Import only when everything is correct.',
    description: 'Explains the final import review step.',
  },
  deleteTitle: {
    defaultMessage: 'Delete this draft?',
    description: 'Import draft deletion confirmation heading.',
  },
  deleteHelp: {
    defaultMessage:
      'Valtally will delete the draft data and matches. Your original files, imported transactions and balances will stay unchanged.',
    description:
      'Exact draft cancellation effects, without suggesting an undo of financial imports.',
  },
  keep: {
    defaultMessage: 'Keep draft',
    description: 'Dismiss draft deletion without making changes.',
  },
  deleted: {
    defaultMessage: 'Draft deleted.',
    description: 'Successful source purge and active-list removal.',
  },
  deleting: {
    defaultMessage: 'Deleting the draft…',
    description: 'Draft source purge in progress.',
  },
  moreTargets: {
    defaultMessage: 'Load more mapping targets',
    description: 'Extend the available mapping target lists.',
  },
  matchNeeded: {
    defaultMessage: 'Choose a mapping',
    description: 'Unresolved source label status.',
  },
  mappedExisting: {
    defaultMessage: 'Existing item selected',
    description: 'Fallback when an existing mapped target is not in the loaded page.',
  },
  status: {
    defaultMessage:
      '{state, select, uploading {Finish sending the draft data with the helper.} resolving {Check the file data and confirm each match.} ready {All matches confirmed. Review the full preview before importing.} failed {The draft could not be prepared. Valtally keeps the draft data until you delete the draft or it expires.} cancelled {Draft deleted. Its data has been removed from Valtally.} other {Refresh the draft status.}}',
    description: 'Complete import status explanation; no status implies current financial changes.',
  },
  expiry: {
    defaultMessage: 'The draft expires on {date}.',
    description: 'Seven-day logical expiry of a staged source selection.',
  },
  sourceRecord: {
    defaultMessage: '{date}: {account}, {quantity} {currency}',
    description:
      'Exact source facts for one import candidate; the currency label is not yet mapped.',
  },
  destinationRecord: {
    defaultMessage: 'Destination: {account}, {quantity} {currency}',
    description: 'Exact destination-side source facts for a transfer.',
  },
  sourceAmount: {
    defaultMessage: '{quantity} {currency}',
    description: 'Exact source reporting amount with its opaque currency label.',
  },
  retry: {
    defaultMessage: 'Retry the same draft action',
    description:
      'Recover an indeterminate draft mutation by exact replay and authoritative refetch.',
  },
  confirmed: {
    defaultMessage: 'Confirmed decision',
    description: 'Label for an explicitly saved proposal mapping.',
  },
  rateWarning: {
    defaultMessage:
      'The source advisory rate does not reproduce the exact quantities. Amounts are unchanged.',
    description: 'Warning attached to source transaction facts.',
  },
  sourceDetails: {
    defaultMessage: 'Source details',
    description: 'Expand retained source provenance for one candidate.',
  },
  reporting: {
    defaultMessage: 'Source reporting amount',
    description: 'Transaction-local source reporting quantity, not a current price.',
  },
  comment: {
    defaultMessage: 'Source comment',
    description: 'Original imported comment, unchanged.',
  },

  title: {
    defaultMessage: 'Import transactions',
    description: 'Heading for zero-effect import staging.',
  },
  lede: {
    defaultMessage:
      'Prepare a draft with your AI agent or local helper, then review and confirm the import.',
    description: 'Explains the import source and staging boundary.',
  },
  refresh: { defaultMessage: 'Refresh drafts', description: 'Refresh the bounded import list.' },
  empty: {
    defaultMessage: 'No active drafts.',
    description: 'Empty import list.',
  },
  prepare: {
    defaultMessage: 'Prepare an import',
    description: 'Expand instructions for preparing a zero-effect import draft.',
  },
  prepareHelp: {
    defaultMessage:
      'Give your AI agent your files and the instruction below. Review the draft here before confirming.',
    description: 'Import preparation guidance through the existing AI connector.',
  },
  connectAgent: {
    defaultMessage: 'Connect an AI agent',
    description: 'Open existing AI connection setup from import guidance.',
  },
  helperGuide: {
    defaultMessage: 'Local helper instructions',
    description: 'Open the installed runtime skill and its CSV import commands.',
  },
  importInstruction: {
    defaultMessage:
      'Prepare an import draft from my files in Valtally for my review. Do not confirm the import.',
    description:
      'Copyable instruction for the existing import helper with explicit confirmation boundary.',
  },
  progress: {
    defaultMessage:
      '{received} of {total} source records; {resolved} of {proposals} decisions confirmed.',
    description: 'Import staging aggregate progress.',
  },
  ready: {
    defaultMessage: 'All mappings are resolved. Preview the complete import before confirming.',
    description: 'Ready staged plan without a promotion action.',
  },
  unresolved: {
    defaultMessage: 'Check the file data and confirm each match.',
    description: 'Unresolved import mapping instructions.',
  },
  busy: {
    defaultMessage: 'Saving and refreshing the draft…',
    description: 'Status while all import controls are frozen.',
  },
  clone: {
    defaultMessage: 'Duplicate draft',
    description: 'Create a new draft from already staged immutable source pages.',
  },
  cancel: {
    defaultMessage: 'Delete draft',
    description: 'Physically purge a staged source selection.',
  },
  candidates: {
    defaultMessage: 'Source records',
    description: 'Heading for bounded original candidate pages.',
  },
  proposals: {
    defaultMessage: 'Accounts, currencies, categories and tags',
    description: 'Heading for source-derived mapping proposals.',
  },
  next: { defaultMessage: 'Next page', description: 'Fetch the next contiguous import page.' },
  first: { defaultMessage: 'First page', description: 'Return to the first bounded import page.' },
  edit: { defaultMessage: 'Review mapping', description: 'Open the mapping decision form.' },
  source: {
    defaultMessage: 'Source name',
    description: 'Unchanged source label in a mapping comparison.',
  },
  current: {
    defaultMessage: 'Available accounts and categories',
    description: 'Heading for current domain objects used in import comparison.',
  },
  choice: {
    defaultMessage: 'Mapping decision',
    description: 'Choose an explicit new or existing import target.',
  },
  choose: {
    defaultMessage: 'Choose explicitly',
    description: 'Unselected mapping choice; never a confirmed default.',
  },
  new: {
    defaultMessage: 'Propose new',
    description: 'Propose a new target without creating financial structure.',
  },
  existing: {
    defaultMessage: 'Use existing',
    description: 'Map to an existing target after review.',
  },
  target: {
    defaultMessage: 'Existing target',
    description: 'Choose the exact existing object identity.',
  },
  name: {
    defaultMessage: 'Proposed name',
    description: 'Editable target name distinct from immutable source label.',
  },
  role: {
    defaultMessage: 'Account role',
    description: 'Explicit generic account asset or liability choice.',
  },
  asset: {
    defaultMessage: 'Asset',
    description: 'Import asset entity or generic account asset role.',
  },
  liability: { defaultMessage: 'Liability', description: 'Generic account liability role.' },
  account: { defaultMessage: 'Account', description: 'Import account proposal kind.' },
  category: { defaultMessage: 'Category', description: 'Import category proposal kind.' },
  tag: { defaultMessage: 'Tag', description: 'One exact tag; delimiters are not split.' },
  expense: { defaultMessage: 'Expense', description: 'Directional import expense category.' },
  income: { defaultMessage: 'Income', description: 'Directional import income category.' },
  opening: {
    defaultMessage: 'Opening balance',
    description: 'Explicit optional opening assumption for mapped account.',
  },
  none: {
    defaultMessage: 'No opening entry',
    description: 'Explicitly decide not to propose an opening entry.',
  },
  amount: {
    defaultMessage: 'Specify an opening amount',
    description: 'Choose an exact zero or nonzero opening assumption.',
  },
  quantity: {
    defaultMessage: 'Opening amount',
    description: 'Exact localized signed opening amount.',
  },
  date: {
    defaultMessage: 'Opening date (YYYY-MM-DD)',
    description: 'Opening date-only assumption.',
  },
  code: { defaultMessage: 'Asset code', description: 'Canonical proposed asset code.' },
  kind: { defaultMessage: 'Asset kind', description: 'Fiat or crypto asset identity selection.' },
  fiat: { defaultMessage: 'Fiat currency', description: 'Fiat asset kind.' },
  crypto: { defaultMessage: 'Crypto asset', description: 'Crypto asset kind.' },
  precision: { defaultMessage: 'Decimal places', description: 'Exact proposed asset precision.' },
  display: {
    defaultMessage: 'Display precision',
    description: 'Proposed asset display precision.',
  },
  network: { defaultMessage: 'Network', description: 'Exact crypto network coordinate.' },
  contract: {
    defaultMessage: 'Contract address',
    description: 'Exact crypto contract coordinate.',
  },
  warning: {
    defaultMessage:
      'This account has a destination-only currency assumption or conflicting source currencies. Confirm only after reviewing the source records.',
    description: 'Explicit warning before approving inferred account currency.',
  },
  confirm: {
    defaultMessage: 'I reviewed these currency assumptions',
    description: 'Explicit warning acknowledgement.',
  },
  save: { defaultMessage: 'Confirm mapping', description: 'Save one explicit mapping decision.' },
  clear: {
    defaultMessage: 'Clear decision',
    description: 'Invalidate a prior mapping confirmation.',
  },
  invalid: {
    defaultMessage: 'Complete the explicit choices and exact values before confirming.',
    description: 'Local import decision validation failure.',
  },
  changed: {
    defaultMessage:
      'The draft changed. Review the refreshed version before trying again; your edits are preserved.',
    description: 'Stale import draft recovery preserving form edits.',
  },
});

type EditorValue = {
  mode: string;
  target: string;
  name: string;
  role: string;
  opening: string;
  quantity: string;
  date: string;
  code: string;
  kind: string;
  precision: string;
  display: string;
  network: string;
  contract: string;
  confirm: boolean;
};
function initial(proposal: ImportProposal, locale: string): EditorValue {
  const decision = proposal.decision;
  const opening = decision !== null && 'opening' in decision ? decision.opening : null;
  const definition = decision?.kind === 'new_asset' ? decision.definition : null;
  return {
    mode: decision === null ? '' : decision.kind.startsWith('new_') ? 'new' : 'existing',
    target: decision !== null && 'id' in decision ? decision.id : '',
    name: decision !== null && 'name' in decision ? decision.name : proposal.source_name,
    role: decision?.kind === 'new_account' ? decision.role : '',
    opening: opening?.mode ?? '',
    quantity: opening?.mode === 'amount' ? formatExactDecimal(opening.quantity, locale) : '',
    date: opening?.mode === 'amount' ? opening.effective_date : '',
    code: definition?.code ?? '',
    kind: definition?.kind ?? '',
    precision: definition === null ? '' : String(definition.decimalPlaces),
    display: definition === null ? '' : String(definition.displayPrecision),
    network: definition?.network ?? '',
    contract: definition?.contractAddress ?? '',
    confirm: decision?.confirm_warnings ?? false,
  };
}

export function ImportDrafts({
  space,
  onPhaseChange,
  onResetFinance,
  onViewFinances,
  active = true,
}: {
  readonly space: Space;
  readonly active?: boolean;
  readonly onPhaseChange: (phase: PromotionPhase) => void;
  readonly onResetFinance: () => Promise<void>;
  readonly onViewFinances: () => void;
}): ReactNode {
  const [deleteTarget, setDeleteTarget] = useState<ImportMetadata>();
  const [notice, setNotice] = useState(false);
  const instruction = useRef<HTMLTextAreaElement>(null);
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed'>();
  const [tags, setTags] = useState<{ id: string; name: string }[]>([]);
  const [tagCursor, setTagCursor] = useState<string | null>(null);
  const [promotionFrozen, setPromotionFrozen] = useState(false);
  const [promotionComplete, setPromotionComplete] = useState(false);
  const intl = useIntl();
  const f = intl.formatMessage;
  const [loaded, setLoaded] = useState(false);
  const [drafts, setDrafts] = useState<ImportMetadata[]>([]),
    [draft, setDraft] = useState<ImportDraft>();
  const [proposals, setProposals] = useState<ImportProposal[]>([]),
    [candidates, setCandidates] = useState<ImportCandidate[]>([]);
  const [proposalOffset, setProposalOffset] = useState(0),
    [candidateOffset, setCandidateOffset] = useState(0);
  const [proposalNext, setProposalNext] = useState<number | null>(null),
    [candidateNext, setCandidateNext] = useState<number | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]),
    [categories, setCategories] = useState<Category[]>([]);
  const [accountCursor, setAccountCursor] = useState<string | null>(null),
    [categoryCursor, setCategoryCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<ImportProposal>(),
    [edits, setEdits] = useState<Record<string, EditorValue>>({});
  const [recovery, setRecovery] = useState<
    ((signal: AbortSignal, active: () => boolean) => Promise<void>) | null
  >(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(null),
    [invalid, setInvalid] = useState(false);
  const sequence = useRef(0),
    controller = useRef<AbortController | null>(null),
    retry = useRef<{ binding: string; key: string } | undefined>(undefined);
  useEffect(
    () => () => {
      sequence.current++;
      controller.current?.abort();
    },
    [],
  );
  const work = useCallback(
    async (operation: (signal: AbortSignal, active: () => boolean) => Promise<void>) => {
      const generation = ++sequence.current;
      controller.current?.abort();
      const next = new AbortController();
      controller.current = next;
      setBusy(true);
      setError(null);
      const active = () => sequence.current === generation && !next.signal.aborted;
      try {
        await operation(next.signal, active);
      } catch (caught) {
        if (active()) setError(caught);
      } finally {
        if (active()) setBusy(false);
      }
    },
    [],
  );
  const refresh = useCallback(
    () =>
      work(async (signal, active) => {
        const result = await listImportDrafts(space.id, { signal });
        if (result.status === 200 && active()) {
          const activeDrafts = result.data.drafts.filter((item) => item.status !== 'cancelled');
          setDrafts(activeDrafts);
          setDraft((current) =>
            current && activeDrafts.some((item) => item.id === current.id) ? current : undefined,
          );
          setLoaded(true);
        }
      }),
    [space.id, work],
  );
  // A committed promotion may already have purged its draft. On resume,
  // preserve the only exact retry until the result has been recovered.
  const resume = useEffectEvent(() => {
    if (!busy && !promotionFrozen && recovery === null && !promotionComplete) void refresh();
  });
  useEffect(() => {
    if (active) resume();
  }, [active, refresh]);
  useEffect(() => {
    const update = () => {
      if (active && !busy && recovery === null && !promotionFrozen && !promotionComplete)
        void refresh();
    };
    window.addEventListener('focus', update);
    return () => window.removeEventListener('focus', update);
  }, [active, busy, recovery, promotionFrozen, promotionComplete, refresh]);
  const load = async (
    id: string,
    po: number,
    co: number,
    signal: AbortSignal,
    active: () => boolean,
  ) => {
    const details = await getImportDraft(space.id, id, { signal });
    if (details.status !== 200) return;
    const [proposed, source] = await Promise.all([
      listImportProposals(space.id, id, { offset: String(po) }, { signal }),
      listImportCandidates(space.id, id, { offset: String(co) }, { signal }),
    ]);
    if (proposed.status !== 200 || source.status !== 200) return;
    if (details.data.etag !== proposed.data.etag || details.data.etag !== source.data.etag)
      throw new ApiProblem(412, 'precondition_failed', '', []);
    if (active()) {
      setDraft(details.data);
      setDrafts((current) => current.map((item) => (item.id === id ? details.data : item)));
      setProposals(proposed.data.proposals);
      setCandidates(source.data.candidates);
      setProposalOffset(po);
      setCandidateOffset(co);
      setProposalNext(proposed.data.next_offset);
      setCandidateNext(source.data.next_offset);
    }
  };
  const open = (id: string) =>
    work(async (signal, active) => {
      setNotice(false);
      setPromotionComplete(false);
      setSelected(undefined);
      setAccounts([]);
      setCategories([]);
      setTags([]);
      setTagCursor(null);
      await load(id, 0, 0, signal, active);
      if (!active()) return;
      const [currentAccounts, currentCategories, currentTags] = await Promise.all([
        listAccounts(space.id, { limit: '200' }, { signal }),
        listCategories(space.id, { limit: '200' }, { signal }),
        listTags(space.id, { limit: '200' }, { signal }),
      ]);
      if (active()) {
        setSelected(undefined);
        if (currentTags.status === 200) {
          setTags(currentTags.data.tags);
          setTagCursor(currentTags.data.next_cursor);
        }
        if (currentAccounts.status === 200) {
          setAccounts(currentAccounts.data.accounts);
          setAccountCursor(currentAccounts.data.next_cursor);
        }
        if (currentCategories.status === 200) {
          setCategories(currentCategories.data.categories);
          setCategoryCursor(currentCategories.data.next_cursor);
        }
      }
    });
  const keyFor = (binding: string) => {
    if (retry.current?.binding !== binding) retry.current = { binding, key: crypto.randomUUID() };
    return retry.current.key;
  };
  // A 404 may mean that this module was disabled between inventory polls.
  // Only an authorized list of all active drafts can establish absence.
  const confirmedGone = async (id: string, signal: AbortSignal, active: () => boolean) => {
    const result = await listImportDrafts(space.id, { signal });
    if (result.status !== 200 || !active()) return false;
    const remaining = result.data.drafts.filter((item) => item.status !== 'cancelled');
    setDrafts(remaining);
    return !remaining.some((item) => item.id === id);
  };
  const write = (operation: (signal: AbortSignal, active: () => boolean) => Promise<void>) => {
    const recover = async (signal: AbortSignal, active: () => boolean) => {
      try {
        await operation(signal, active);
        if (active()) setRecovery(null);
      } catch (caught) {
        if (
          caught instanceof ApiProblem &&
          caught.status < 500 &&
          caught.status !== 409 &&
          draft !== undefined
        ) {
          if (caught.status === 404) {
            if ((await confirmedGone(draft.id, signal, active)) && active()) {
              retry.current = undefined;
              setDraft(undefined);
              setProposals([]);
              setCandidates([]);
              setSelected(undefined);
              setEdits({});
              setRecovery(null);
            }
          } else if (![401, 403, 408, 429].includes(caught.status)) {
            await load(draft.id, 0, 0, signal, active);
            if (active()) {
              retry.current = undefined;
              setRecovery(null);
            }
          }
        }
        throw caught;
      }
    };
    setRecovery(() => recover);
    void work(recover);
  };
  const mutate = (decision: ImportDecision | null, proposal: ImportProposal) => {
    if (draft === undefined) return;
    const current = draft;
    const binding = JSON.stringify([current.id, current.etag, proposal.id, decision]);
    write(async (signal, active) => {
      await reviseImportDecision(
        space.id,
        current.id,
        { proposal_id: proposal.id, decision },
        { 'idempotency-key': keyFor(binding), 'if-match': current.etag },
        { signal },
      );
      await load(current.id, proposalOffset, candidateOffset, signal, active);
    });
  };
  const clone = () => {
    if (draft === undefined) return;
    const source = draft;
    const key = keyFor(JSON.stringify(['clone', source.id, source.etag]));
    write(async (signal, active) => {
      const created = await createImportDraft(
        space.id,
        { files: source.files },
        { 'idempotency-key': key },
        { signal },
      );
      if (created.status !== 201) return;
      let copy = created.data;
      let offset = 0;
      do {
        const page = await listImportCandidates(
          space.id,
          source.id,
          { offset: String(offset) },
          { signal },
        );
        if (page.status !== 200) return;
        if (page.data.etag !== source.etag)
          throw new ApiProblem(412, 'precondition_failed', '', []);
        const appended = await appendImportCandidates(
          space.id,
          copy.id,
          { offset, candidates: page.data.candidates },
          { 'idempotency-key': `${key}/${String(offset)}`, 'if-match': copy.etag },
          { signal },
        );
        if (appended.status !== 200) return;
        copy = appended.data;
        if (page.data.next_offset === null) break;
        offset = page.data.next_offset;
      } while (offset < source.candidate_count);
      await finalizeImportDraft(
        space.id,
        copy.id,
        {},
        { 'idempotency-key': `${key}/finalize`, 'if-match': copy.etag },
        { signal },
      );
      await load(copy.id, 0, 0, signal, active);
      if (active()) setSelected(undefined);
      const listed = await listImportDrafts(space.id, { signal });
      if (listed.status === 200 && active()) setDrafts(listed.data.drafts);
    });
  };
  const removeDraft = () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    const key = keyFor(JSON.stringify(['cancel', target.id, target.etag]));
    const remove = async (signal: AbortSignal, active: () => boolean) => {
      try {
        await cancelImportDraft(
          space.id,
          target.id,
          {},
          { 'idempotency-key': key, 'if-match': target.etag },
          { signal },
        );
      } catch (caught) {
        if (!(caught instanceof ApiProblem)) throw caught;
        if (caught.status === 412) {
          const current = await getImportDraft(space.id, target.id, { signal });
          if (!active() || current.status !== 200) return;
          if (current.data.status !== 'cancelled') {
            setDeleteTarget(current.data);
            setRecovery(null);
            retry.current = undefined;
            throw caught;
          }
        } else if (caught.status !== 404) {
          if (
            active() &&
            caught.status < 500 &&
            ![401, 403, 408, 409, 429].includes(caught.status)
          ) {
            setRecovery(null);
            retry.current = undefined;
          }
          throw caught;
        }
      }
      if (!(await confirmedGone(target.id, signal, active))) {
        if (active()) throw new ApiProblem(404, 'not_found', '', []);
        return;
      }
      if (!active()) return;
      if (draft?.id === target.id) {
        setDraft(undefined);
        setSelected(undefined);
        setEdits({});
        setProposals([]);
        setCandidates([]);
      }
      setDeleteTarget(undefined);
      setRecovery(null);
      setNotice(true);
      retry.current = undefined;
    };
    setRecovery(() => remove);
    void work(remove);
  };
  const priorLocale = useRef(intl.locale);
  useEffect(() => {
    if (priorLocale.current === intl.locale) return;
    const oldLocale = priorLocale.current;
    priorLocale.current = intl.locale;
    setEdits((current) =>
      Object.fromEntries(
        Object.entries(current).map(([id, item]) => {
          const canonical = parseExactMoneyInput(item.quantity, oldLocale, 30);
          return [
            id,
            canonical === undefined
              ? item
              : { ...item, quantity: formatExactDecimal(canonical, intl.locale) },
          ];
        }),
      ),
    );
  }, [intl.locale]);
  const value =
    selected === undefined ? undefined : (edits[selected.id] ?? initial(selected, intl.locale));
  const change = (field: keyof EditorValue, newValue: string | boolean) => {
    if (selected === undefined || value === undefined) return;
    setEdits({ ...edits, [selected.id]: { ...value, [field]: newValue } });
    setInvalid(false);
  };
  const assets = [
    space.base_asset,
    ...accounts.map((account) => account.asset_policy.asset),
  ].filter((asset, index, all) => all.findIndex((other) => other.id === asset.id) === index);
  const submit = () => {
    if (selected === undefined || value === undefined) return;
    let decision: ImportDecision;
    const confirm_warnings = value.confirm;
    if (
      !['new', 'existing'].includes(value.mode) ||
      (selected.warnings.length > 0 && !confirm_warnings)
    ) {
      setInvalid(true);
      return;
    }
    const existing = value.mode === 'existing';
    if (selected.kind === 'account') {
      const quantity = parseExactMoneyInput(value.quantity, intl.locale, 30);
      if (
        !['none', 'amount'].includes(value.opening) ||
        (value.opening === 'amount' &&
          (quantity === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(value.date))) ||
        (!existing && !['asset', 'liability'].includes(value.role))
      ) {
        setInvalid(true);
        return;
      }
      const opening =
        value.opening === 'none'
          ? { mode: 'none' as const }
          : { mode: 'amount' as const, quantity: quantity!, effective_date: value.date };
      decision = existing
        ? { kind: 'existing_account', id: value.target, opening, confirm_warnings }
        : {
            kind: 'new_account',
            name: value.name,
            role: value.role === 'asset' ? 'asset' : 'liability',
            opening,
            confirm_warnings,
          };
    } else if (selected.kind === 'asset') {
      if (existing) decision = { kind: 'existing_asset', id: value.target, confirm_warnings };
      else {
        if (
          !['fiat', 'crypto'].includes(value.kind) ||
          !/^\d{1,2}$/.test(value.precision) ||
          !/^\d{1,2}$/.test(value.display)
        ) {
          setInvalid(true);
          return;
        }
        decision = {
          kind: 'new_asset',
          definition: {
            code: value.code,
            kind: value.kind === 'fiat' ? 'fiat' : 'crypto',
            decimalPlaces: Number(value.precision),
            displayPrecision: Number(value.display),
            network: value.kind === 'crypto' && value.network !== '' ? value.network : null,
            contractAddress:
              value.kind === 'crypto' && value.contract !== '' ? value.contract : null,
          },
          confirm_warnings,
        };
      }
    } else if (selected.kind === 'category')
      decision = existing
        ? { kind: 'existing_category', id: value.target, confirm_warnings }
        : { kind: 'new_category', name: value.name, confirm_warnings };
    else
      decision = existing
        ? { kind: 'existing_tag', id: value.target, confirm_warnings }
        : { kind: 'new_tag', name: value.name, confirm_warnings };
    if (
      (existing && value.target === '') ||
      (!existing && selected.kind !== 'asset' && value.name.trim() === '')
    ) {
      setInvalid(true);
      return;
    }
    mutate(decision, selected);
  };
  const choices = (pairs: readonly (readonly [string, string])[]) => [
    { value: '', label: f(messages.choose) },
    ...pairs.map(([value, label]) => ({ value, label })),
  ];
  const text = (field: keyof EditorValue, label: typeof messages.name) =>
    value === undefined ? null : (
      <TextField
        name={`import-${field}`}
        label={label}
        required={field !== 'network' && field !== 'contract'}
        value={String(value[field])}
        onChange={(next) => change(field, next)}
      />
    );
  return (
    <section className={styles['importDraft']} aria-labelledby="import-title">
      <h2 id="import-title">{f(messages.title)}</h2>
      <p>{f(messages.lede)}</p>
      <details>
        <summary>{f(messages.prepare)}</summary>
        <p>{f(messages.prepareHelp)}</p>
        <ol>
          <li>{f(messages.prepareFile)}</li>
          <li>{f(messages.reviewFile)}</li>
          <li>{f(messages.confirmFile)}</li>
        </ol>
        <p>
          <Link to="/settings#connections">{f(messages.connectAgent)}</Link>
        </p>
        <p>
          <a href="/agent/SKILL.md" target="_blank" rel="noreferrer">
            {f(messages.helperGuide)}
          </a>
        </p>
        <label>
          {f(messages.instruction)}
          <textarea ref={instruction} readOnly rows={4} value={f(messages.importInstruction)} />
        </label>
        <button
          type="button"
          onClick={() => {
            const failed = () => {
              setCopyStatus('copyFailed');
              instruction.current?.focus();
              instruction.current?.select();
            };
            if (!navigator.clipboard) {
              failed();
              return;
            }
            void navigator.clipboard
              .writeText(f(messages.importInstruction))
              .then(() => setCopyStatus('copied'), failed);
          }}
        >
          {f(messages.copy)}
        </button>
        {copyStatus ? <p role="status">{f(messages[copyStatus])}</p> : null}
      </details>
      {error !== null ? (
        <FormAlert
          message={
            problemCodeOf(error) === 'precondition_failed'
              ? messages.changed
              : problemMessage(problemCodeOf(error))
          }
        />
      ) : null}
      {busy ? <p role="status">{f(messages.busy)}</p> : null}
      {recovery === null ? null : (
        <button type="button" disabled={busy} onClick={() => void work(recovery)}>
          {f(messages.retry)}
        </button>
      )}
      <fieldset hidden={promotionComplete} disabled={busy || recovery !== null || promotionFrozen}>
        <div className={styles['importToolbar']}>
          <h3>{f(messages.listTitle)}</h3>
          <button name="import-refresh" type="button" onClick={() => void refresh()}>
            {f(messages.refresh)}
          </button>
        </div>
        {notice ? (
          <p role="status" className={styles['importNotice']}>
            {f(messages.deleted)}
          </p>
        ) : null}
        {drafts.length === 0 && loaded && error === null && !busy ? (
          <div className={styles['importEmpty']}>
            <p>{f(messages.empty)}</p>
          </div>
        ) : (
          <div className={styles['importList']}>
            {drafts
              .filter((item) => item.status !== 'cancelled')
              .map((item) => (
                <ImportDraftCard
                  key={item.id}
                  draft={item}
                  timezone={space.timezone}
                  selected={draft?.id === item.id}
                  onOpen={() => void open(item.id)}
                  onDelete={() => {
                    setNotice(false);
                    setError(null);
                    setDeleteTarget(item);
                  }}
                />
              ))}
          </div>
        )}
        {draft === undefined ? null : (
          <div className={styles['importReview']}>
            <h3>{f(messages.overview)}</h3>
            <p className={styles['importNotice']}>{f(messages.safe)}</p>
            <ol className={styles['importSteps']} aria-label={f(messages.overview)}>
              <li>{f(messages.sourceStep)}</li>
              <li aria-current={draft.status === 'resolving' ? 'step' : undefined}>
                {f(messages.mappingStep)}
              </li>
              <li aria-current={draft.status === 'ready' ? 'step' : undefined}>
                {f(messages.previewStep)}
              </li>
            </ol>
            <p>
              {f(messages.progress, {
                received: draft.received_count,
                total: draft.candidate_count,
                resolved: draft.resolved_count,
                proposals: draft.proposal_count,
              })}
            </p>
            <p role="status">{f(messages.status, { state: draft.status })}</p>
            <p>
              {f(messages.expiry, {
                date: intl.formatDate(new Date(draft.expires_at), {
                  timeZone: space.timezone,
                  year: 'numeric',
                  month: '2-digit',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                }),
              })}
            </p>
            <details className={styles['importDisclosure']}>
              <summary>{f(messages.otherActions)}</summary>
              <div className={styles['importActions']}>
                <button
                  type="button"
                  disabled={
                    !['resolving', 'ready', 'failed'].includes(draft.status) ||
                    draft.received_count !== draft.candidate_count
                  }
                  name="import-clone"
                  onClick={clone}
                >
                  {f(messages.clone)}
                </button>
                <button
                  type="button"
                  name="import-cancel"
                  className={styles['importDanger']}
                  onClick={() => setDeleteTarget(draft)}
                >
                  {f(messages.cancel)}
                </button>
              </div>
            </details>
            <details className={styles['importDisclosure']}>
              <summary>{f(messages.current)}</summary>

              <ul className={styles['importReferences']}>
                {accounts.map((account) => (
                  <li key={account.id}>
                    <bdi>{account.name}</bdi>
                    <bdi>{account.asset_policy.asset.code}</bdi>
                    <span>
                      {f(
                        account.accounting_role === 'liability'
                          ? messages.liability
                          : messages.asset,
                      )}
                    </span>
                  </li>
                ))}
                {categories.map((category) => (
                  <li key={category.id}>
                    <bdi>{category.name}</bdi>
                    <span>
                      {f(category.direction === 'expense' ? messages.expense : messages.income)}
                    </span>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                disabled={accountCursor === null && categoryCursor === null && tagCursor === null}
                onClick={() =>
                  void work(async (signal, active) => {
                    if (tagCursor !== null) {
                      const page = await listTags(
                        space.id,
                        { limit: '200', cursor: tagCursor },
                        { signal },
                      );
                      if (page.status === 200 && active()) {
                        setTags((items) => [...items, ...page.data.tags]);
                        setTagCursor(page.data.next_cursor);
                      }
                    }
                    if (accountCursor !== null) {
                      const page = await listAccounts(
                        space.id,
                        { limit: '200', cursor: accountCursor },
                        { signal },
                      );
                      if (page.status === 200 && active()) {
                        setAccounts((items) => [...items, ...page.data.accounts]);
                        setAccountCursor(page.data.next_cursor);
                      }
                    }
                    if (categoryCursor !== null) {
                      const page = await listCategories(
                        space.id,
                        { limit: '200', cursor: categoryCursor },
                        { signal },
                      );
                      if (page.status === 200 && active()) {
                        setCategories((items) => [...items, ...page.data.categories]);
                        setCategoryCursor(page.data.next_cursor);
                      }
                    }
                  })
                }
              >
                {f(messages.moreTargets)}
              </button>
            </details>
            <details className={styles['importDisclosure']}>
              <summary>{f(messages.sourceStep)}</summary>
              <p>{f(messages.sourceHelp)}</p>
              <ol className={styles['importSources']} start={candidateOffset + 1}>
                {candidates.map((candidate) => (
                  <li key={`${candidate.file_handle}/${String(candidate.record)}`}>
                    <bdi>
                      {f(messages.sourceRecord, {
                        date: intl.formatDate(new Date(`${candidate.effective_date}T00:00:00Z`), {
                          timeZone: 'UTC',
                          year: 'numeric',
                          month: '2-digit',
                          day: '2-digit',
                        }),
                        account: candidate.source_account,
                        quantity: formatExactDecimal(candidate.source_quantity, intl.locale),
                        currency: candidate.source_currency,
                      })}
                    </bdi>
                    {candidate.destination === null ? null : (
                      <p>
                        <bdi>
                          {f(messages.destinationRecord, {
                            account: candidate.destination.account,
                            quantity: formatExactDecimal(
                              candidate.destination.quantity,
                              intl.locale,
                            ),
                            currency: candidate.destination.currency,
                          })}
                        </bdi>
                      </p>
                    )}
                    {candidate.warnings.length > 0 ? <p>{f(messages.rateWarning)}</p> : null}
                    <details>
                      <summary>{f(messages.sourceDetails)}</summary>
                      <dl>
                        <dt>{f(messages.tag)}</dt>
                        <dd>
                          <bdi>{candidate.tag ?? ''}</bdi>
                        </dd>
                        <dt>{f(messages.category)}</dt>
                        <dd>
                          <bdi>
                            {candidate.category?.name ?? candidate.provenance.transfer_category}
                          </bdi>
                        </dd>
                        <dt>{f(messages.reporting)}</dt>
                        <dd>
                          <bdi>
                            {f(messages.sourceAmount, {
                              quantity: formatExactDecimal(
                                candidate.provenance.reporting_quantity,
                                intl.locale,
                              ),
                              currency: candidate.provenance.reporting_currency,
                            })}
                          </bdi>
                        </dd>
                        <dt>{f(messages.comment)}</dt>
                        <dd>
                          <bdi>{candidate.comment}</bdi>
                        </dd>
                      </dl>
                    </details>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                name="import-candidates-first"
                disabled={candidateOffset === 0}
                onClick={() =>
                  void work((signal, active) => load(draft.id, proposalOffset, 0, signal, active))
                }
              >
                {f(messages.first)}
              </button>
              <button
                type="button"
                name="import-candidates-next"
                disabled={candidateNext === null}
                onClick={() =>
                  void work((signal, active) =>
                    load(draft.id, proposalOffset, candidateNext ?? 0, signal, active),
                  )
                }
              >
                {f(messages.next)}
              </button>
            </details>
            <h3>{f(messages.mappingStep)}</h3>
            <p>{f(messages.mappingHelp)}</p>
            <h4>{f(messages.proposals)}</h4>
            <ul className={styles['importMappings']}>
              {proposals.map((proposal) => {
                const decision = proposal.decision;
                const target =
                  decision === null
                    ? null
                    : 'id' in decision
                      ? (accounts.find((item) => item.id === decision.id)?.name ??
                        categories.find((item) => item.id === decision.id)?.name ??
                        tags.find((item) => item.id === decision.id)?.name ??
                        assets.find((item) => item.id === decision.id)?.code ??
                        f(messages.mappedExisting))
                      : 'name' in decision
                        ? decision.name
                        : decision.definition.code;
                return (
                  <li key={proposal.id} data-resolved={decision !== null}>
                    <div>
                      <strong>
                        <bdi>{proposal.source_name}</bdi>
                      </strong>
                      <p className={styles['importMeta']}>
                        <span>
                          {f(
                            proposal.kind === 'asset' ? messages.currency : messages[proposal.kind],
                          )}
                        </span>
                        {proposal.source_currency === null ? null : (
                          <bdi>{proposal.source_currency}</bdi>
                        )}
                        {proposal.direction === null ? null : (
                          <span>{f(messages[proposal.direction])}</span>
                        )}
                      </p>
                    </div>
                    <p>
                      <span>
                        {f(decision === null ? messages.matchNeeded : messages.confirmed)}
                      </span>
                      {target === null ? null : <bdi>{target}</bdi>}
                    </p>
                    <button
                      name="import-edit"
                      value={proposal.id}
                      type="button"
                      onClick={() => {
                        setSelected(proposal);
                        setInvalid(false);
                      }}
                    >
                      {f(messages.edit)}
                    </button>
                  </li>
                );
              })}
            </ul>
            <button
              type="button"
              name="import-proposals-first"
              disabled={proposalOffset === 0}
              onClick={() =>
                void work((signal, active) => load(draft.id, 0, candidateOffset, signal, active))
              }
            >
              {f(messages.first)}
            </button>
            <button
              type="button"
              name="import-proposals-next"
              disabled={proposalNext === null}
              onClick={() =>
                void work((signal, active) =>
                  load(draft.id, proposalNext ?? 0, candidateOffset, signal, active),
                )
              }
            >
              {f(messages.next)}
            </button>
            {selected === undefined ||
            value === undefined ||
            !['ready', 'resolving'].includes(draft.status) ? null : (
              <form
                className={styles['form']}
                onSubmit={(event) => {
                  event.preventDefault();
                  submit();
                }}
              >
                <h4>{f(messages.source)}</h4>
                <bdi>{selected.source_name}</bdi>
                {invalid ? <FormAlert message={messages.invalid} /> : null}
                <ChoiceField
                  name="import-mode"
                  label={messages.choice}
                  value={value.mode}
                  options={choices([
                    ['new', f(messages.new)],
                    ['existing', f(messages.existing)],
                  ])}
                  onChange={(next) => change('mode', next)}
                />
                {value.mode === 'existing' ? (
                  <ChoiceField
                    name="import-target"
                    label={messages.target}
                    value={value.target}
                    options={choices(
                      selected.kind === 'asset'
                        ? assets.map((asset) => [asset.id, asset.code])
                        : selected.kind === 'account'
                          ? accounts.map((account) => [account.id, account.name])
                          : selected.kind === 'tag'
                            ? tags.map((tag) => [tag.id, tag.name])
                            : categories
                                .filter((category) => category.direction === selected.direction)
                                .map((category) => [category.id, category.name]),
                    )}
                    onChange={(next) => change('target', next)}
                  />
                ) : null}
                {value.mode === 'new' && selected.kind !== 'asset'
                  ? text('name', messages.name)
                  : null}
                {value.mode === 'new' && selected.kind === 'asset' ? (
                  <>
                    {text('code', messages.code)}
                    <ChoiceField
                      name="import-kind"
                      label={messages.kind}
                      value={value.kind}
                      options={choices([
                        ['fiat', f(messages.fiat)],
                        ['crypto', f(messages.crypto)],
                      ])}
                      onChange={(next) => change('kind', next)}
                    />
                    {text('precision', messages.precision)}
                    {text('display', messages.display)}
                    {value.kind === 'crypto' ? (
                      <>
                        {text('network', messages.network)}
                        {text('contract', messages.contract)}
                      </>
                    ) : null}
                  </>
                ) : null}
                {selected.kind === 'account' ? (
                  <>
                    {value.mode === 'new' ? (
                      <ChoiceField
                        name="import-role"
                        label={messages.role}
                        value={value.role}
                        options={choices([
                          ['asset', f(messages.asset)],
                          ['liability', f(messages.liability)],
                        ])}
                        onChange={(next) => change('role', next)}
                      />
                    ) : null}
                    <ChoiceField
                      name="import-opening"
                      label={messages.opening}
                      value={value.opening}
                      options={choices([
                        ['none', f(messages.none)],
                        ['amount', f(messages.amount)],
                      ])}
                      onChange={(next) => change('opening', next)}
                    />
                    {value.opening === 'amount' ? (
                      <>
                        <MoneyField
                          name="import-quantity"
                          label={f(messages.quantity)}
                          value={value.quantity}
                          decimalPlaces={30}
                          onChange={(next) => change('quantity', next)}
                        />
                        <DateInput
                          name="import-date"
                          label={f(messages.date)}
                          type="date"
                          required
                          value={value.date}
                          onChange={(event) => change('date', event.target.value)}
                        />
                      </>
                    ) : null}
                  </>
                ) : null}
                {selected.warnings.length > 0 ? (
                  <>
                    <p>{f(messages.warning)}</p>
                    <label>
                      <input
                        type="checkbox"
                        checked={value.confirm}
                        onChange={(event) => change('confirm', event.target.checked)}
                      />
                      {f(messages.confirm)}
                    </label>
                  </>
                ) : null}
                <button name="import-confirm" type="submit">
                  {f(messages.save)}
                </button>
                <button type="button" onClick={() => mutate(null, selected)}>
                  {f(messages.clear)}
                </button>
              </form>
            )}
          </div>
        )}
      </fieldset>
      {draft === undefined || draft.status === 'cancelled' ? null : (
        <div className={styles['importFinal']}>
          <h3>{f(messages.previewStep)}</h3>
          <p>{f(messages.previewHelp)}</p>
          <fieldset disabled={busy || recovery !== null}>
            <ImportPromotion
              onResetFinance={onResetFinance}
              onViewFinances={onViewFinances}
              key={draft.id}
              spaceId={space.id}
              draft={draft}
              onPhaseChange={(phase) => {
                setPromotionFrozen(phase !== 'idle');
                onPhaseChange(phase);
              }}
              onSuccess={() => {
                setPromotionComplete(true);
                setDrafts((items) => items.filter((item) => item.id !== draft.id));
                setCandidates([]);
                setProposals([]);
              }}
            />
          </fieldset>
        </div>
      )}
      {promotionComplete ? (
        <button
          type="button"
          onClick={() => {
            setDraft(undefined);
            setPromotionComplete(false);
            void refresh();
          }}
        >
          {f(messages.returnDrafts)}
        </button>
      ) : null}
      {active && deleteTarget ? (
        <OperationDrawer
          title={f(messages.deleteTitle)}
          centered
          compact
          canClose={!busy && recovery === null}
          onClose={() => {
            setDeleteTarget(undefined);
            setError(null);
          }}
          footer={
            <>
              <button
                type="button"
                disabled={busy || recovery !== null}
                onClick={() => setDeleteTarget(undefined)}
              >
                {f(messages.keep)}
              </button>
              <button
                name="import-delete-confirm"
                className={styles['importDanger']}
                type="button"
                disabled={busy}
                onClick={() => (recovery ? void work(recovery) : removeDraft())}
              >
                {f(recovery && error ? messages.retry : draftMessages.remove)}
              </button>
            </>
          }
        >
          <h3>{f(draftMessages.title, { count: deleteTarget.candidate_count })}</h3>
          <p>{f(messages.deleteHelp)}</p>
          {busy ? <p role="status">{f(messages.deleting)}</p> : null}
          {error ? <FormAlert message={problemMessage(problemCodeOf(error))} /> : null}
        </OperationDrawer>
      ) : null}
    </section>
  );
}
