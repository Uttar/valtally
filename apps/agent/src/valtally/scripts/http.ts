import {
  importCategoryProjection,
  importPrecisionProjection,
  quotaProjection,
} from './problem-details.ts';
import { transactionApiCommand, transferApiCommand } from './protocol.ts';
import { Readable } from 'node:stream';
import { SourceAnalysis } from './easyfinance.ts';
import { boundedError, readBoundedStream } from './io.ts';
import {
  HelperError,
  JOURNAL_FILTERS,
  MAX_API_RESPONSE_BYTES,
  PROMOTION_TOTAL_MS,
  RAW_IMPORT_RECEIPT_PATTERN,
  RAW_OPENING_RECEIPT_PATTERN,
  RAW_TRANSACTION_RECEIPT_PATTERN,
  RAW_TRANSFER_RECEIPT_PATTERN,
  REQUEST_TIMEOUT_MS,
  SOCKET_TIMEOUT_MS,
  categoryAppearanceBody,
  isObject,
  isUuid,
  type HelperCommand,
  type ListAccountsCommand,
  type ListAssetsCommand,
  type ListCategoriesCommand,
  type ListTagsCommand,
  type ListTransactionsCommand,
  type ListTransfersCommand,
  type OpeningCommandFields,
  type PreviewOpeningCommand,
  type PreviewTransactionCommand,
  type PreviewTransferCommand,
  type SecretBuffer,
  type ServeOptions,
  type StopCommand,
} from './protocol.ts';
import { PreviewReceiptStore } from './receipts.ts';
import { structureRequest } from './structure.ts';

async function readResponseBody(response: Response, deadline?: number): Promise<unknown> {
  if (response.body === null) throw new HelperError('invalid_api_response');
  const body = await readBoundedStream(
    Readable.fromWeb(response.body),
    MAX_API_RESPONSE_BYTES,
    'api_response_too_large',
    'api_response_timeout',
    deadline === undefined ? SOCKET_TIMEOUT_MS : Math.max(1, deadline - Date.now()),
  );
  try {
    return JSON.parse(body.toString('utf8')) as unknown;
  } catch {
    throw new HelperError('invalid_api_response');
  } finally {
    body.fill(0);
  }
}

export function projectProblem(
  status: number,
  body: unknown,
  allowedPointers: readonly string[],
): unknown {
  if (!isObject(body)) return boundedError('api_problem');
  const category = importCategoryProjection(status, body);
  const precision = importPrecisionProjection(status, body);
  const code = body['code'];
  const correlation = body['correlation_id'];
  const fields = Array.isArray(body['errors'])
    ? body['errors']
        .slice(0, 32)
        .map((issue) => (isObject(issue) ? issue['pointer'] : undefined))
        .filter(
          (pointer): pointer is string =>
            typeof pointer === 'string' && allowedPointers.includes(pointer),
        )
    : [];
  return {
    ok: false,
    error: {
      status,
      code: typeof code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(code) ? code : 'api_problem',
      correlation_id: isUuid(correlation) ? correlation : null,
      field_pointers: fields,
      ...(category ? { import_category: category } : {}),
      ...(precision ? { import_precision: precision } : {}),
      ...(code === 'operation_limit_reached'
        ? {
            recovery: 'change_capacity_or_entitlement_then_retry',
            quota: quotaProjection(body['quota']),
          }
        : {}),
    },
  };
}

function apiBase(baseUrl: URL): string {
  return baseUrl.toString().replace(/\/$/, '');
}

async function callApi(
  secret: SecretBuffer,
  method: 'GET' | 'POST',
  url: string,
  body?: Readonly<Record<string, unknown>>,
  commandId?: string,
  allowedPointers: readonly string[] = [],
  etag?: string,
  promotionDeadline?: number,
): Promise<unknown> {
  const promotionFailure = url.endsWith('/promotion/commit')
    ? 'promotion_indeterminate'
    : 'promotion_preview_unavailable';
  try {
    if (promotionDeadline !== undefined && promotionDeadline <= Date.now())
      throw new HelperError(promotionFailure);
    const authorization = `Bearer ${secret.buffer.toString('utf8', 0, secret.length)}`;
    const headers: Record<string, string> = { accept: 'application/json', authorization };
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (commandId !== undefined) headers['idempotency-key'] = commandId;
    if (etag !== undefined) headers['if-match'] = etag;
    if (promotionDeadline !== undefined)
      headers['x-valtally-promotion-deadline'] = String(promotionDeadline);
    const response = await fetch(url, {
      method,
      redirect: 'error',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(
        promotionDeadline === undefined
          ? REQUEST_TIMEOUT_MS
          : Math.max(1, promotionDeadline - Date.now()),
      ),
    });
    const responseBody = await readResponseBody(response, promotionDeadline);
    if (promotionDeadline !== undefined && Date.now() >= promotionDeadline)
      throw new HelperError(promotionFailure);
    return response.ok
      ? { ok: true, data: responseBody }
      : projectProblem(response.status, responseBody, allowedPointers);
  } catch (error) {
    if (promotionDeadline !== undefined) throw new HelperError(promotionFailure);
    if (error instanceof HelperError) throw error;
    throw new HelperError('api_unavailable');
  }
}

function openingApiCommand(message: OpeningCommandFields): Readonly<Record<string, unknown>> {
  return {
    amount: { asset_id: message.asset_id, quantity: message.quantity },
    effective_date: message.effective_date,
    ...(message.expected_revision_id ? { expected_revision_id: message.expected_revision_id } : {}),
  };
}

function projectOpeningPreview(
  result: unknown,
  message: PreviewOpeningCommand,
  receipts: PreviewReceiptStore,
): unknown {
  if (!isObject(result) || result['ok'] !== true) return result;
  const data = result['data'];
  if (!isObject(data)) throw new HelperError('invalid_api_response');
  const { receipt, ...safeData } = data;
  const commitRequired = data['commit_required'];
  const expiresAt = data['receipt_expires_at'];
  if (commitRequired === false && receipt === null && expiresAt === null) {
    return { ok: true, data: { ...safeData, receipt_handle: null } };
  }
  if (
    commitRequired !== true ||
    typeof receipt !== 'string' ||
    !RAW_OPENING_RECEIPT_PATTERN.test(receipt) ||
    typeof expiresAt !== 'string'
  ) {
    throw new HelperError('invalid_api_response');
  }
  const handle = receipts.store(message, receipt, expiresAt);
  return { ok: true, data: { ...safeData, receipt_handle: handle } };
}

function projectTransactionPreview(
  result: unknown,
  message: PreviewTransactionCommand,
  receipts: PreviewReceiptStore,
): unknown {
  if (!isObject(result) || result['ok'] !== true) return result;
  const data = result['data'];
  if (!isObject(data)) throw new HelperError('invalid_api_response');
  const { receipt, receipt_expires_at: expiresAt, ...safeData } = data;
  if (
    typeof receipt !== 'string' ||
    !RAW_TRANSACTION_RECEIPT_PATTERN.test(receipt) ||
    typeof expiresAt !== 'string'
  ) {
    throw new HelperError('invalid_api_response');
  }
  const handle = receipts.store(message, receipt, expiresAt);
  return { ok: true, data: { ...safeData, receipt_handle: handle } };
}

function projectTransferPreview(
  result: unknown,
  message: PreviewTransferCommand,
  receipts: PreviewReceiptStore,
): unknown {
  if (!isObject(result) || result['ok'] !== true) return result;
  const data = result['data'];
  if (!isObject(data)) throw new HelperError('invalid_api_response');
  const { receipt, receipt_expires_at: expiresAt, ...safeData } = data;
  if (
    typeof receipt !== 'string' ||
    !RAW_TRANSFER_RECEIPT_PATTERN.test(receipt) ||
    typeof expiresAt !== 'string'
  ) {
    throw new HelperError('invalid_api_response');
  }
  const handle = receipts.store(message, receipt, expiresAt);
  return { ok: true, data: { ...safeData, receipt_handle: handle } };
}

function commitRetryIsSafe(result: unknown): boolean {
  if (!isObject(result) || result['ok'] !== false || !isObject(result['error'])) return false;
  const status = result['error']['status'];
  const code = result['error']['code'];
  return code === 'idempotency_in_progress' || (typeof status === 'number' && status >= 500);
}

function listUrl(
  root: string,
  spacePath: string,
  collection: 'assets' | 'accounts' | 'categories' | 'tags' | 'transactions' | 'transfers',
  message:
    | ListAssetsCommand
    | ListAccountsCommand
    | ListCategoriesCommand
    | ListTagsCommand
    | ListTransactionsCommand
    | ListTransfersCommand,
): string {
  const parameters = new URLSearchParams();
  if (message.command === 'list-accounts') {
    for (const field of ['state', 'search', 'group_name', 'account_group', 'favorite'] as const) {
      const value = message[field];
      if (value !== undefined) parameters.set(field, String(value));
    }
  }
  if (message.command === 'list-categories' || message.command === 'list-tags') {
    if (message.state) parameters.set('state', message.state);
    if (message.search) parameters.set('search', message.search);
  }
  if (message.command === 'list-categories' && message.order)
    parameters.set('order', message.order);
  if (message.command === 'list-categories' && message.direction)
    parameters.set('direction', message.direction);
  if (message.cursor !== undefined) parameters.set('cursor', message.cursor);
  if (message.limit !== undefined) parameters.set('limit', String(message.limit));
  if (
    (message.command === 'list-transactions' || message.command === 'list-transfers') &&
    message.account_id !== undefined
  ) {
    parameters.set('account_id', message.account_id);
  }
  const suffix = parameters.size === 0 ? '' : `?${parameters.toString()}`;
  return `${root}${spacePath}/${collection}${suffix}`;
}

export async function executeApiCommand(
  options: ServeOptions,
  secret: SecretBuffer,
  receipts: PreviewReceiptStore,
  sources: SourceAnalysis,
  message: Exclude<HelperCommand, StopCommand>,
): Promise<unknown> {
  const root = apiBase(options.baseUrl);
  const spacePath = `/api/v1/spaces/${options.spaceId}`;
  if (message.command === 'list-imports')
    return callApi(secret, 'GET', `${root}${spacePath}/imports`);
  if (message.command === 'create-import')
    return callApi(
      secret,
      'POST',
      `${root}${spacePath}/imports`,
      { files: sources.manifest() },
      message.command_id,
      ['/files'],
    );
  if ('draft_id' in message) {
    if (message.command === 'ack-import-result') {
      receipts.acknowledge(message.receipt_handle, message);
      return { ok: true };
    }
    const path = `${root}${spacePath}/imports/${message.draft_id}`;
    if (message.command === 'preview-import' || message.command === 'commit-import') {
      const deadline = Math.min(
        Date.now() + PROMOTION_TOTAL_MS,
        message.promotion_deadline ?? Number.MAX_SAFE_INTEGER,
      );
      if (message.command === 'preview-import') {
        const result = await callApi(
          secret,
          'POST',
          `${path}/promotion/preview`,
          { offset: message.offset },
          message.command_id,
          [],
          message.etag,
          deadline,
        );
        if (!isObject(result) || result['ok'] !== true) return result;
        const data = result['data'];
        if (!isObject(data)) throw new HelperError('invalid_api_response');
        const { receipt, receipt_expires_at: expiry, ...safe } = data;
        if (
          typeof receipt !== 'string' ||
          !RAW_IMPORT_RECEIPT_PATTERN.test(receipt) ||
          typeof expiry !== 'string'
        )
          throw new HelperError('invalid_api_response');
        return {
          ok: true,
          data: {
            ...safe,
            receipt_handle: receipts.store(message, receipt, expiry),
            receipt_expires_at: expiry,
          },
        };
      }
      const stored = receipts.resolve(message.receipt_handle, message);
      stored.attempted = true;
      const result = await callApi(
        secret,
        'POST',
        `${path}/promotion/commit`,
        { receipt: stored.receipt.toString('utf8', 0, stored.receiptLength) },
        message.command_id,
        [],
        message.etag,
        deadline,
      );
      if (isObject(result) && result['ok'] === true) {
        // The mutation is already consumed. Keep only the bound receipt until the
        // CLI acknowledges receiving the local result. Retries always call the
        // public API again, rechecking current authority; no financial result is cached.
        stored.committed = true;
      } else if (!stored.committed && !commitRetryIsSafe(result)) {
        receipts.discard(message.receipt_handle);
      }
      return result;
    }

    if (message.command === 'get-import') return callApi(secret, 'GET', path);
    if (message.command === 'import-candidates' || message.command === 'import-proposals')
      return callApi(
        secret,
        'GET',
        `${path}/${message.command === 'import-candidates' ? 'candidates' : 'proposals'}?offset=${String(message.offset)}`,
      );
    if (message.command === 'append-import')
      return callApi(
        secret,
        'POST',
        `${path}/candidates`,
        { offset: message.offset, candidates: sources.importPage(message.offset) },
        message.command_id,
        ['/offset', '/candidates'],
        message.etag,
      );
    if (message.command === 'revise-import')
      return callApi(
        secret,
        'POST',
        `${path}/decisions`,
        { proposal_id: message.proposal_id, decision: message.decision },
        message.command_id,
        [],
        message.etag,
      );
    if (
      message.command === 'finalize-import' ||
      message.command === 'cancel-import' ||
      message.command === 'fail-import'
    )
      return callApi(
        secret,
        'POST',
        `${path}/${message.command.split('-')[0]}`,
        {},
        message.command_id,
        [],
        message.etag,
      );
  }
  switch (message.command) {
    case 'get-property-owners':
      return callApi(
        secret,
        'GET',
        root + spacePath + '/property-objects/' + message.object_id + '/owners',
      );
    case 'set-property-owners':
      return callApi(
        secret,
        'POST',
        root + spacePath + '/property-objects/' + message.object_id + '/owners',
        message.body,
        message.command_id,
        ['/expected_version', '/person_ids'],
      );
    case 'list-property-objects':
      return callApi(secret, 'GET', root + spacePath + '/property-objects');
    case 'list-property-valuations': {
      const query = new URLSearchParams();
      if (message.cursor) query.set('cursor', message.cursor);
      if (message.limit) query.set('limit', String(message.limit));
      return callApi(
        secret,
        'GET',
        root +
          spacePath +
          '/property-objects/' +
          message.object_id +
          '/valuations?' +
          query.toString(),
      );
    }
    case 'create-property-object':
    case 'set-property-valuation': {
      const path = root + spacePath + '/property-objects/' + message.object_id;
      return callApi(
        secret,
        'POST',
        message.command === 'set-property-valuation' ? path + '/valuations' : path,
        message.body,
        message.command_id,
        [
          '/name',
          '/category',
          '/icon',
          '/asset_id',
          '/quantity',
          '/effective_date',
          '/expected_version',
        ],
      );
    }
    case 'create-wallet-account':
    case 'list-service-providers':
    case 'get-custom-service-provider':
    case 'set-custom-service-provider':
    case 'list-services':
    case 'list-wallets':
    case 'list-wallet-references':
    case 'get-service':
    case 'get-wallet':
    case 'get-wallet-reference':
    case 'set-service':
    case 'set-wallet':
    case 'set-wallet-reference':
    case 'get-household':
    case 'get-account-owners':
    case 'get-wallet-owners':
    case 'set-person':
    case 'set-transaction-field':
    case 'set-account-owners':
    case 'set-wallet-owners':
    case 'set-account-wallet': {
      const request = structureRequest(message);
      return callApi(
        secret,
        request.method,
        `${root}${spacePath}${request.path}`,
        request.body,
        request.key,
        [
          '/expected_version',
          '/wallet_id',
          '/name',
          '/kind',
          '/provider',
          '/service_id',
          '/network',
          '/address',
          '/last_four',
          '/archived',
        ],
      );
    }
    case 'source-analysis':
    case 'source-candidates':
      return sources.page(message);
    case 'status':
      return callApi(secret, 'GET', `${root}${spacePath}`);
    case 'get-currency-catalog':
      return callApi(secret, 'GET', `${root}${spacePath}/currency-catalog`);
    case 'list-assets':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'assets', message),
        undefined,
        undefined,
        ['/cursor', '/limit'],
      );
    case 'list-entry-choices': {
      const parameters = new URLSearchParams();
      for (const key of ['kind', 'search', 'cursor', 'limit'] as const)
        if (message[key] !== undefined) parameters.set(key, String(message[key]));
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/entry-choices?${parameters.toString()}`,
        undefined,
        undefined,
        ['/kind', '/search', '/cursor', '/limit'],
      );
    }
    case 'record-price-observation':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/price-observations/${message.observation_id}`,
        {
          base_asset_id: message.base_asset_id,
          quote_asset_id: message.quote_asset_id,
          rate: message.rate,
          observed_at: message.observed_at,
          source: message.source,
          priority: message.priority,
        },
        message.command_id,
        ['/base_asset_id', '/quote_asset_id', '/rate', '/observed_at', '/source', '/priority'],
      );
    case 'list-price-observations': {
      const parameters = new URLSearchParams({
        base_asset_id: message.base_asset_id,
        quote_asset_id: message.quote_asset_id,
      });
      if (message.cursor) parameters.set('cursor', message.cursor);
      if (message.limit !== undefined) parameters.set('limit', String(message.limit));
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/price-observations?${parameters.toString()}`,
      );
    }
    case 'get-historical-rate-policy':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/assets/${message.asset_id}/historical-rate-policy`,
      );
    case 'set-historical-rate-policy':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/assets/${message.asset_id}/historical-rate-policy`,
        { expected_version: message.expected_version, max_age_seconds: message.max_age_seconds },
        message.command_id,
        ['/expected_version', '/max_age_seconds'],
      );
    case 'calculate-historical-valuation':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/historical-valuation`,
        {
          target_asset_id: message.target_asset_id,
          at: message.at,
          effective_date: message.effective_date,
          timezone: message.timezone,
          positions: message.positions,
        },
        undefined,
        ['/target_asset_id', '/at', '/effective_date', '/timezone', '/positions'],
      );
    case 'set-asset-rate':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/assets/${message.asset_id}/rate`,
        {
          expected_version: message.expected_version,
          source: message.source,
          quote_asset_id: message.quote_asset_id,
          rate: message.rate,
        },
        message.command_id,
        ['/expected_version', '/source', '/quote_asset_id', '/rate'],
      );
    case 'set-asset-presentation':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/assets/${message.asset_id}/presentation`,
        {
          expected_version: message.expected_version,
          display_name: message.display_name,
          short_designation: message.short_designation,
        },
        message.command_id,
        ['/expected_version', '/display_name', '/short_designation'],
      );
    case 'delete-debt':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/plugins/debts/${message.debt_id}/delete`,
        {
          expected_version: message.expected_version,
          expected_ledger_version: message.expected_ledger_version,
        },
        message.command_id,
        ['/expected_version', '/expected_ledger_version'],
      );
    case 'list-debts':
      return callApi(secret, 'GET', `${root}${spacePath}/plugins/debts`, undefined, undefined, []);
    case 'create-funded-debt':
    case 'set-debt':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/plugins/debts/${message.debt_id}${message.command === 'create-funded-debt' ? '/funded' : ''}`,
        {
          expected_version: message.expected_version,
          direction: message.direction,
          counterparty: message.counterparty,
          due_date: message.due_date,
          note: message.note,
          account_id: message.account_id,
          asset_id: message.asset_id,
          ...(message.command === 'create-funded-debt' ? { funding: message.funding } : {}),
        },
        message.command_id,
        [
          '/expected_version',
          '/direction',
          '/counterparty',
          '/due_date',
          '/note',
          '/account_id',
          '/asset_id',
          ...(message.command === 'create-funded-debt'
            ? ['/funding/money_account_id', '/funding/quantity', '/funding/effective_date']
            : []),
        ],
      );
    case 'list-schedules':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/plugins/calendar?month=${encodeURIComponent(message.month)}${message.cursor ? `&cursor=${encodeURIComponent(message.cursor)}` : ''}${message.active_only === undefined ? '' : `&active_only=${message.active_only}`}${message.view ? `&view=${message.view}` : ''}`,
        undefined,
        undefined,
        ['/month', '/cursor', '/active_only', '/view'],
      );
    case 'set-schedule': {
      const body = {
        expected_version: message.expected_version,
        replaces_schedule_id: message.replaces_schedule_id,
        expected_replaced_version: message.expected_replaced_version,
        mode: message.mode,
        archived: message.archived,
        transaction: message.transaction,
        frequency: message.frequency,
        end_date: message.end_date,
      };
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/plugins/calendar/${message.schedule_id}`,
        body,
        message.command_id,
        [
          '/expected_version',
          '/replaces_schedule_id',
          '/expected_replaced_version',
          '/transaction',
          '/frequency',
          '/end_date',
          '/mode',
          '/archived',
        ],
      );
    }
    case 'resolve-schedule':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/plugins/calendar/${message.schedule_id}/occurrences/${message.date}`,
        { action: message.action, expected_version: message.expected_version },
        message.command_id,
        ['/action', '/expected_version'],
      );
    case 'list-budgets':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/plugins/budgets?month=${encodeURIComponent(message.month)}`,
        undefined,
        undefined,
        ['/month'],
      );
    case 'get-budget-activity': {
      const query = new URLSearchParams();
      if (message.cursor) query.set('cursor', message.cursor);
      if (message.ledger_version) query.set('ledger_version', message.ledger_version);
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/plugins/budgets/${message.budget_id}/activity?${query.toString()}`,
        undefined,
        undefined,
        ['/cursor', '/ledger_version'],
      );
    }
    case 'set-budget':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/plugins/budgets/${message.budget_id}`,
        {
          month: message.month,
          category_id: message.category_id,
          asset_id: message.asset_id,
          expected_version: message.expected_version,
          limit: message.limit,
          archived: message.archived,
        },
        message.command_id,
        ['/month', '/category_id', '/asset_id', '/expected_version', '/limit', '/archived'],
      );
    case 'get-category':
    case 'get-tag':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/${message.command === 'get-category' ? 'categories' : 'tags'}/${message.resource_id}`,
        undefined,
        undefined,
        [],
      );
    case 'set-category':
    case 'set-tag':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/${message.command === 'set-category' ? 'categories' : 'tags'}/${message.resource_id}/configuration`,
        {
          expected_version: message.expected_version,
          ...(message.name === undefined ? {} : { name: message.name }),
          archived: message.archived,
          ...(message.command === 'set-category' ? categoryAppearanceBody(message) : {}),
          ...(message.command === 'set-category' && message.parent_id !== undefined
            ? { parent_id: message.parent_id }
            : {}),
        },
        message.command_id,
        ['/expected_version', '/name', '/archived', '/parent_id', '/icon', '/color', '/sort_order'],
      );
    case 'get-account-editability':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/accounts/${message.account_id}/editability`,
        undefined,
        undefined,
        [],
      );
    case 'delete-unused-account':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts/${message.account_id}/delete`,
        { expected_version: message.expected_version },
        message.command_id,
        ['/expected_version'],
      );
    case 'set-account-organization':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts/${message.account_id}/organization`,
        {
          expected_version: message.expected_version,
          name: message.name,
          group_name: message.group_name,
          ...(message.comment === undefined ? {} : { comment: message.comment }),
          ...(message.account_group === undefined ? {} : { account_group: message.account_group }),
          ...(message.service_id === undefined ? {} : { service_id: message.service_id }),
          ...(message.wallet_id === undefined ? {} : { wallet_id: message.wallet_id }),
          ...(message.asset_id === undefined ? {} : { asset_id: message.asset_id }),
          ...(message.asset === undefined ? {} : { asset: message.asset }),
          favorite: message.favorite,
        },
        message.command_id,
        [
          '/expected_version',
          '/name',
          '/group_name',
          '/account_group',
          '/favorite',
          '/comment',
          '/service_id',
          '/wallet_id',
          '/asset_id',
          '/asset',
        ],
      );
    case 'set-account-archived':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts/${message.account_id}/archive`,
        { expected_version: message.expected_version, archived: message.archived },
        message.command_id,
        ['/expected_version', '/archived'],
      );
    case 'list-accounts':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'accounts', message),
        undefined,
        undefined,
        ['/cursor', '/limit'],
      );
    case 'list-categories':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'categories', message),
        undefined,
        undefined,
        ['/cursor', '/limit'],
      );
    case 'list-tags':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'tags', message),
        undefined,
        undefined,
        ['/cursor', '/limit'],
      );
    case 'get-report-analysis':
    case 'get-report-tag-expenses':
    case 'get-report-operations':
    case 'get-account-group-summary':
    case 'get-valuation':
    case 'get-period-report':
    case 'export-journal': {
      const parameters = new URLSearchParams();
      for (const [name, value] of Object.entries(message))
        if (name !== 'command') parameters.set(name, String(value));
      const path =
        message.command === 'get-account-group-summary'
          ? 'account-group-summary'
          : message.command === 'get-report-analysis'
            ? 'report-analysis'
            : message.command === 'get-report-tag-expenses'
              ? 'report-tag-expenses'
              : message.command === 'get-report-operations'
                ? 'report-operations'
                : message.command === 'get-valuation'
                  ? 'valuation'
                  : message.command === 'get-period-report'
                    ? 'reports'
                    : 'journal/export';
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/${path}?${parameters.toString()}`,
        undefined,
        undefined,
        [...parameters.keys()].map((name) => `/${name}`),
      );
    }
    case 'list-journal': {
      const parameters = new URLSearchParams();
      for (const name of JOURNAL_FILTERS)
        if (message[name] !== undefined) parameters.set(name, String(message[name]));
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/journal?${parameters.toString()}`,
        undefined,
        undefined,
        JOURNAL_FILTERS.map((name) => `/${name}`),
      );
    }
    case 'list-transactions':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'transactions', message),
        undefined,
        undefined,
        ['/cursor', '/limit', '/account_id'],
      );
    case 'list-transfers':
      return callApi(
        secret,
        'GET',
        listUrl(root, spacePath, 'transfers', message),
        undefined,
        undefined,
        ['/cursor', '/limit', '/account_id'],
      );
    case 'get-overview': {
      const parameters = new URLSearchParams();
      if (message.limit !== undefined) parameters.set('activity_limit', String(message.limit));
      const suffix = parameters.size === 0 ? '' : `?${parameters.toString()}`;
      return callApi(secret, 'GET', `${root}${spacePath}/overview${suffix}`, undefined, undefined, [
        '/activity_limit',
      ]);
    }
    case 'get-account':
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/accounts/${message.account_id}`,
        undefined,
        undefined,
        [],
      );
    case 'get-account-balance':
      return callApi(secret, 'GET', `${root}${spacePath}/accounts/${message.account_id}/balance`);
    case 'create-account':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts`,
        {
          name: message.name,
          ...(message.service_id === undefined ? {} : { service_id: message.service_id }),
          account_type: message.account_type,
          ...(message.account_group === undefined ? {} : { account_group: message.account_group }),
          accounting_role: message.accounting_role,
          asset_policy: { kind: 'single_asset', asset: { id: message.asset_id } },
        },
        message.command_id,
        [
          '/name',
          '/service_id',
          '/account_group',
          '/account_type',
          '/accounting_role',
          '/asset_policy/asset/id',
        ],
      );
    case 'create-category':
      return callApi(
        secret,
        'POST',
        `${root}${spacePath}/categories`,
        {
          name: message.name,
          direction: message.direction,
          ...categoryAppearanceBody(message),
          ...(message.parent_id === undefined ? {} : { parent_id: message.parent_id }),
        },
        message.command_id,
        ['/name', '/direction', '/parent_id', '/icon', '/color', '/sort_order'],
      );
    case 'preview-opening': {
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts/${message.account_id}/opening/preview`,
        openingApiCommand(message),
        undefined,
        ['/amount/asset_id', '/amount/quantity', '/effective_date'],
      );
      return projectOpeningPreview(result, message, receipts);
    }
    case 'ack-correction-result':
    case 'ack-opening-result':
    case 'ack-transaction-result':
    case 'ack-transfer-result':
      receipts.acknowledge(message.receipt_handle, message);
      return { ok: true };
    case 'commit-opening': {
      const stored = receipts.resolve(message.receipt_handle, message);
      stored.attempted = true;
      // A thrown transport failure skips the discard below because the server may have
      // committed; the exact retry can then discover the durable idempotent result.
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/accounts/${message.account_id}/opening/commit`,
        {
          command: openingApiCommand(message),
          receipt: stored.receipt.toString('utf8', 0, stored.receiptLength),
        },
        message.command_id,
        ['/command/amount/asset_id', '/command/amount/quantity', '/command/effective_date'],
      );
      if (isObject(result) && result['ok'] === true) stored.committed = true;
      else if (!stored.committed && !commitRetryIsSafe(result))
        receipts.discard(message.receipt_handle);
      return result;
    }
    case 'list-history': {
      const query = new URLSearchParams();
      if (message.limit !== undefined) query.set('limit', String(message.limit));
      if (message.cursor !== undefined) query.set('cursor', String(message.cursor));
      return callApi(
        secret,
        'GET',
        `${root}${spacePath}/journal/${message.entry_id}/history?${query.toString()}`,
        undefined,
        undefined,
        [],
      );
    }
    case 'preview-correction': {
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/journal/corrections/preview`,
        message.correction,
        undefined,
        [],
      );
      if (!isObject(result) || result['ok'] !== true) return result;
      const data = result['data'];
      if (!isObject(data)) throw new HelperError('invalid_api_response');
      const { receipt, receipt_expires_at, ...safe } = data;
      if (typeof receipt !== 'string' || typeof receipt_expires_at !== 'string')
        throw new HelperError('invalid_api_response');
      return {
        ok: true,
        data: { ...safe, receipt_handle: receipts.store(message, receipt, receipt_expires_at) },
      };
    }
    case 'commit-correction': {
      const stored = receipts.resolve(message.receipt_handle, message);
      stored.attempted = true;
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/journal/corrections/commit`,
        {
          command: message.correction,
          receipt: stored.receipt.toString('utf8', 0, stored.receiptLength),
        },
        message.command_id,
        [],
      );
      if (isObject(result) && result['ok'] === true) stored.committed = true;
      else if (!stored.committed && !commitRetryIsSafe(result))
        receipts.discard(message.receipt_handle);
      return result;
    }
    case 'preview-transaction': {
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/${message.items?.length ? 'itemized-transactions' : 'transactions'}/preview`,
        transactionApiCommand(message),
        undefined,
        [
          '/items',
          '/direction',
          '/account_id',
          '/category_id',
          '/amount/asset_id',
          '/amount/quantity',
          '/effective_date',
        ],
      );
      return projectTransactionPreview(result, message, receipts);
    }
    case 'commit-transaction': {
      const stored = receipts.resolve(message.receipt_handle, message);
      stored.attempted = true;
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/${message.items?.length ? 'itemized-transactions' : 'transactions'}/commit`,
        {
          command: transactionApiCommand(message),
          receipt: stored.receipt.toString('utf8', 0, stored.receiptLength),
        },
        message.command_id,
        [
          '/command/items',
          '/command/direction',
          '/command/account_id',
          '/command/category_id',
          '/command/amount/asset_id',
          '/command/amount/quantity',
          '/command/effective_date',
        ],
      );
      if (isObject(result) && result['ok'] === true) stored.committed = true;
      else if (!stored.committed && !commitRetryIsSafe(result))
        receipts.discard(message.receipt_handle);
      return result;
    }
    case 'preview-transfer': {
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/${message.fee ? 'fee-transfers' : 'transfers'}/preview`,
        transferApiCommand(message),
        undefined,
        [
          '/source_account_id',
          '/destination_account_id',
          '/source_amount/asset_id',
          '/source_amount/quantity',
          '/fee',
          '/fee/asset_id',
          '/fee/quantity',
          '/fee/category_id',
          '/destination_amount/asset_id',
          '/destination_amount/quantity',
          '/effective_date',
        ],
      );
      return projectTransferPreview(result, message, receipts);
    }
    case 'commit-transfer': {
      const stored = receipts.resolve(message.receipt_handle, message);
      stored.attempted = true;
      const result = await callApi(
        secret,
        'POST',
        `${root}${spacePath}/${message.fee ? 'fee-transfers' : 'transfers'}/commit`,
        {
          command: transferApiCommand(message),
          receipt: stored.receipt.toString('utf8', 0, stored.receiptLength),
        },
        message.command_id,
        [
          '/command/source_account_id',
          '/command/destination_account_id',
          '/command/source_amount/asset_id',
          '/command/source_amount/quantity',
          '/command/fee',
          '/command/fee/asset_id',
          '/command/fee/quantity',
          '/command/fee/category_id',
          '/command/destination_amount/asset_id',
          '/command/destination_amount/quantity',
          '/command/effective_date',
        ],
      );
      if (isObject(result) && result['ok'] === true) stored.committed = true;
      else if (!stored.committed && !commitRetryIsSafe(result))
        receipts.discard(message.receipt_handle);
      return result;
    }
    case 'cancel-preview':
      receipts.cancel(message.receipt_handle);
      return { ok: true, data: { cancelled: true } };
  }
  throw new HelperError('invalid_protocol');
}
