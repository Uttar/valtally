#!/usr/bin/env -S node
import { closeSync, readSync, realpathSync } from 'node:fs';
import { chmod, link, lstat, unlink } from 'node:fs/promises';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { dirname, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SourceAnalysis, SourceError, parseSourceSelection } from './easyfinance.ts';
import { executeApiCommand } from './http.ts';
import { boundedError, oneJson, readBoundedStream, writeResult, type EventInput } from './io.ts';
import { parseMigration, readMigrationProfile } from './migration.ts';
import {
  DEFAULT_IDLE_MS,
  HelperError,
  MAX_OUTPUT_BYTES,
  MAX_PROTOCOL_BYTES,
  MAX_SOCKET_PATH_BYTES,
  MAX_TOKEN_BYTES,
  PROMOTION_TOTAL_MS,
  SOCKET_TIMEOUT_MS,
  decodeBudget,
  decodeCorrection,
  decodeDebt,
  decodeHistory,
  decodeJournalCommand,
  decodeListCommand,
  decodeOpeningCommand,
  decodePersonalSetup,
  decodeProtocol,
  decodeProperty,
  decodeReportCommand,
  decodeSchedule,
  decodeTransactionCommand,
  decodeTransferCommand,
  hasCreateAccountFields,
  hasExactKeys,
  isCategoryDirection,
  isName,
  isObject,
  isReceiptHandle,
  isUuid,
  parseJsonLine,
  validCategoryAppearance,
  validListCursor,
  type ClientRequest,
  type CreateAccountCommand,
  type CreateCategoryCommand,
  type HelperCommand,
  type SecretBuffer,
  type ServeOptions,
} from './protocol.ts';
import { PreviewReceiptStore, withWipedBuffer } from './receipts.ts';

function readSecret(fd: number): SecretBuffer {
  if (!Number.isSafeInteger(fd) || fd < 3) throw new HelperError('invalid_token_fd');
  const buffer = Buffer.alloc(MAX_TOKEN_BYTES + 1);
  let length = 0;
  try {
    while (length <= MAX_TOKEN_BYTES) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
  } catch {
    buffer.fill(0);
    throw new HelperError('token_read_failed');
  }
  if (length === 0 || length > MAX_TOKEN_BYTES) {
    buffer.fill(0);
    throw new HelperError('invalid_token_length');
  }
  return { buffer, length };
}

export function readSecretAndClose(fd: number): SecretBuffer {
  const inheritedDescriptor = Number.isSafeInteger(fd) && fd >= 3;
  let secret: SecretBuffer | undefined;
  let readError: unknown;
  let closeError = false;
  try {
    secret = readSecret(fd);
  } catch (error) {
    readError = error;
  } finally {
    if (inheritedDescriptor) {
      try {
        closeSync(fd);
      } catch {
        secret?.buffer.fill(0);
        closeError = true;
      }
    }
  }
  if (closeError) throw new HelperError('token_fd_close_failed');
  if (readError !== undefined) {
    throw readError instanceof Error ? readError : new HelperError('token_read_failed');
  }
  if (secret === undefined) throw new HelperError('token_read_failed');
  return secret;
}

function parseFlags(
  arguments_: readonly string[],
  allowed: readonly string[],
): Map<string, string> {
  if (arguments_.length % 2 !== 0) throw new HelperError('invalid_arguments');
  const result = new Map<string, string>();
  for (let index = 0; index < arguments_.length; index += 2) {
    const name = arguments_[index] ?? '';
    const value = arguments_[index + 1] ?? '';
    if (
      !name.startsWith('--') ||
      !allowed.includes(name) ||
      value.length === 0 ||
      result.has(name)
    ) {
      throw new HelperError('invalid_arguments');
    }
    result.set(name, value);
  }
  return result;
}

function requiredFlag(flags: ReadonlyMap<string, string>, name: string): string {
  const value = flags.get(name);
  if (value === undefined) throw new HelperError('invalid_arguments');
  return value;
}

function parseSocket(value: string): string {
  if (!isAbsolute(value) || Buffer.byteLength(value) > MAX_SOCKET_PATH_BYTES)
    throw new HelperError('unsafe_socket_path');
  return value;
}

function privateSocketPath(socketPath: string): string {
  return join(dirname(socketPath), `.valtally-${String(process.pid)}`);
}

function parseServe(arguments_: readonly string[]): ServeOptions {
  const flags = parseFlags(arguments_, [
    '--base-url',
    '--space-id',
    '--socket',
    '--token-fd',
    '--sources',
    '--source-profile',
  ]);
  if (flags.size < 4 || flags.size > 6) throw new HelperError('invalid_arguments');
  const rawBaseUrl = requiredFlag(flags, '--base-url');
  let baseUrl: URL;
  try {
    baseUrl = new URL(rawBaseUrl);
  } catch {
    throw new HelperError('invalid_base_url');
  }
  if (
    (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') ||
    baseUrl.username !== '' ||
    baseUrl.password !== '' ||
    baseUrl.search !== '' ||
    baseUrl.hash !== ''
  ) {
    throw new HelperError('invalid_base_url');
  }
  const spaceId = requiredFlag(flags, '--space-id');
  if (!isUuid(spaceId)) throw new HelperError('invalid_space_id');
  const tokenFdText = requiredFlag(flags, '--token-fd');
  if (!/^[0-9]+$/.test(tokenFdText)) throw new HelperError('invalid_token_fd');
  const tokenFd = Number(tokenFdText);
  return {
    sources: parseSourceSelection(flags.get('--sources')),
    ...(flags.has('--source-profile')
      ? { sourceProfile: readMigrationProfile(requiredFlag(flags, '--source-profile')) }
      : {}),
    baseUrl,
    spaceId,
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    tokenFd,
  };
}

function currentUid(): number {
  const uid = process.getuid?.();
  if (uid === undefined) throw new HelperError('unsupported_platform');
  return uid;
}

async function assertSafeParent(socketPath: string): Promise<void> {
  let parent;
  try {
    parent = await lstat(dirname(socketPath));
  } catch {
    throw new HelperError('unsafe_socket_parent');
  }
  if (!parent.isDirectory() || parent.uid !== currentUid() || (parent.mode & 0o777) !== 0o700) {
    throw new HelperError('unsafe_socket_parent');
  }
}

async function socketIsLive(socketPath: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const probe = createConnection(socketPath);
    probe.setTimeout(SOCKET_TIMEOUT_MS, () => {
      probe.destroy();
      reject(new HelperError('socket_probe_timeout'));
    });
    probe.once('connect', () => {
      probe.destroy();
      resolve(true);
    });
    probe.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') resolve(false);
      else reject(new HelperError('unsafe_socket_path'));
    });
  });
}

interface SocketIdentity {
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
  readonly isSocket: boolean;
  readonly uid: number;
}

function socketIdentity(socket: {
  readonly dev: number;
  readonly ino: number;
  readonly mode: number;
  readonly isSocket: () => boolean;
  readonly uid: number;
}): SocketIdentity {
  return {
    dev: socket.dev,
    ino: socket.ino,
    mode: socket.mode,
    isSocket: socket.isSocket(),
    uid: socket.uid,
  };
}

function sameSocket(left: SocketIdentity, right: SocketIdentity): boolean {
  return (
    left.dev === right.dev &&
    left.ino === right.ino &&
    left.mode === right.mode &&
    left.isSocket === right.isSocket &&
    left.uid === right.uid
  );
}

async function prepareServerSocket(socketPath: string): Promise<void> {
  await assertSafeParent(socketPath);
  let existing;
  try {
    existing = await lstat(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw new HelperError('unsafe_socket_path');
  }
  if (!existing.isSocket() || existing.uid !== currentUid() || (existing.mode & 0o777) !== 0o600) {
    throw new HelperError('unsafe_socket_path');
  }
  if (await socketIsLive(socketPath)) throw new HelperError('socket_in_use');
  let current;
  try {
    current = await lstat(socketPath);
  } catch {
    throw new HelperError('unsafe_socket_path');
  }
  if (!current.isSocket() || !sameSocket(socketIdentity(existing), socketIdentity(current))) {
    throw new HelperError('unsafe_socket_path');
  }
  await unlink(socketPath);
}

async function assertSafeClientSocket(socketPath: string): Promise<void> {
  await assertSafeParent(socketPath);
  let socket;
  try {
    socket = await lstat(socketPath);
  } catch {
    throw new HelperError('socket_unavailable');
  }
  if (!socket.isSocket() || socket.uid !== currentUid() || (socket.mode & 0o777) !== 0o600) {
    throw new HelperError('unsafe_socket_path');
  }
}

async function removeOwnedSocket(
  socketPath: string,
  ownedSocket: SocketIdentity | undefined,
): Promise<void> {
  if (ownedSocket === undefined) return;
  try {
    const socket = await lstat(socketPath);
    if (
      socket.isSocket() &&
      socket.uid === currentUid() &&
      sameSocket(ownedSocket, socketIdentity(socket))
    ) {
      await unlink(socketPath);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function listen(server: Server, socketPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => {
      server.off('error', reject);
      resolve();
    });
  });
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(() => resolve());
  });
}

async function serveHelper(options: ServeOptions): Promise<void> {
  const secret = readSecretAndClose(options.tokenFd);
  const previewReceipts = new PreviewReceiptStore(options.spaceId);
  await withWipedBuffer(secret.buffer, async () => {
    const sources = new SourceAnalysis(
      options.sources,
      options.sourceProfile === undefined
        ? undefined
        : (bytes, handle) => parseMigration(bytes, options.sourceProfile!, handle),
    );
    await prepareServerSocket(options.socketPath);
    let idleSignal: AbortSignal | undefined;
    let idleAbort: (() => void) | undefined;
    let stopping = false;
    let ownedSocket: SocketIdentity | undefined;
    let finish: (() => void) | undefined;
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const sockets = new Set<Socket>();
    const server = createServer({ allowHalfOpen: true });
    const privatePath = privateSocketPath(options.socketPath);

    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      previewReceipts.wipeAll();
      if (idleSignal !== undefined && idleAbort !== undefined) {
        idleSignal.removeEventListener('abort', idleAbort);
      }
      for (const socket of sockets) socket.destroy();
      await close(server);
      await removeOwnedSocket(options.socketPath, ownedSocket);
      finish?.();
    };
    const armIdle = () => {
      if (idleSignal !== undefined && idleAbort !== undefined) {
        idleSignal.removeEventListener('abort', idleAbort);
      }
      idleSignal = AbortSignal.timeout(DEFAULT_IDLE_MS);
      idleAbort = () => void shutdown();
      idleSignal.addEventListener('abort', idleAbort, { once: true });
    };

    server.on('connection', (socket) => {
      const acceptedAt = Date.now();
      sockets.add(socket);
      armIdle();
      const chunks: Buffer[] = [];
      let length = 0;
      let rejected = false;
      socket.setTimeout(SOCKET_TIMEOUT_MS, () => socket.destroy());
      socket.on('data', (chunk: Buffer) => {
        length += chunk.length;
        if (length > MAX_PROTOCOL_BYTES) {
          rejected = true;
          socket.destroy();
          return;
        }
        chunks.push(chunk);
      });
      socket.once('error', () => undefined);
      socket.once('close', () => sockets.delete(socket));
      socket.once('end', () => {
        if (rejected) return;
        const decoded = decodeProtocol(Buffer.concat(chunks, length));
        if (!decoded.ok) {
          socket.end(oneJson(decoded));
          return;
        }
        if (decoded.message.command === 'stop') {
          socket.end(oneJson({ ok: true, data: { stopped: true } }), () => void shutdown());
          return;
        }
        if (
          decoded.message.command === 'preview-import' ||
          decoded.message.command === 'commit-import' ||
          decoded.message.command === 'ack-import-result'
        ) {
          const remaining = Math.max(
            1,
            Math.min(
              acceptedAt + PROMOTION_TOTAL_MS,
              decoded.message.promotion_deadline ?? Number.MAX_SAFE_INTEGER,
            ) - Date.now(),
          );
          socket.setTimeout(0);
          const signal = AbortSignal.timeout(remaining);
          const abort = () => {
            socket.destroy();
          };
          signal.addEventListener('abort', abort, { once: true });
          socket.once('close', () => signal.removeEventListener('abort', abort));
        }
        const message =
          decoded.message.command === 'preview-import' ||
          decoded.message.command === 'commit-import' ||
          decoded.message.command === 'ack-import-result'
            ? {
                ...decoded.message,
                promotion_deadline: Math.min(
                  acceptedAt + PROMOTION_TOTAL_MS,
                  decoded.message.promotion_deadline ?? Number.MAX_SAFE_INTEGER,
                ),
              }
            : decoded.message;
        void executeApiCommand(options, secret, previewReceipts, sources, message)
          .then((result) => socket.end(oneJson(result)))
          .catch((error: unknown) => {
            const code = error instanceof HelperError ? error.code : 'internal_error';
            socket.end(
              oneJson(
                error instanceof SourceError
                  ? { ok: false, error: error.diagnostic }
                  : boundedError(code),
              ),
            );
          });
      });
    });

    const signal = () => void shutdown();
    const wipeAtExit = () => previewReceipts.wipeAll();
    process.once('SIGINT', signal);
    process.once('SIGTERM', signal);
    process.once('exit', wipeAtExit);
    try {
      await listen(server, privatePath);
      await chmod(privatePath, 0o600);
      const bound = await lstat(privatePath);
      if (!bound.isSocket() || bound.uid !== currentUid() || (bound.mode & 0o777) !== 0o600) {
        throw new HelperError('unsafe_socket_path');
      }
      const boundIdentity = socketIdentity(bound);
      await link(privatePath, options.socketPath);
      ownedSocket = boundIdentity;
      await unlink(privatePath);
      const published = await lstat(options.socketPath);
      if (!published.isSocket() || !sameSocket(boundIdentity, socketIdentity(published))) {
        throw new HelperError('unsafe_socket_path');
      }
      armIdle();
      writeResult({ ok: true, state: 'serving' });
      await finished;
    } finally {
      process.off('SIGINT', signal);
      process.off('SIGTERM', signal);
      process.off('exit', wipeAtExit);
      previewReceipts.wipeAll();
      if (!stopping) await shutdown();
    }
  });
}

export async function readStandardInput(
  stream: EventInput = process.stdin,
  timeoutMs = SOCKET_TIMEOUT_MS,
): Promise<Buffer> {
  return readBoundedStream(
    stream,
    MAX_PROTOCOL_BYTES,
    'input_too_large',
    'input_timeout',
    timeoutMs,
  );
}

async function requestSocket(
  socketPath: string,
  message: HelperCommand,
  responseDeadline?: number,
): Promise<unknown> {
  const promotion =
    message.command === 'preview-import' ||
    message.command === 'commit-import' ||
    message.command === 'ack-import-result';
  const failureCode = promotion
    ? message.command === 'preview-import'
      ? 'promotion_preview_unavailable'
      : 'promotion_indeterminate'
    : 'socket_timeout';
  const deadline = promotion
    ? Math.min(
        Date.now() + PROMOTION_TOTAL_MS,
        message.promotion_deadline ?? Number.MAX_SAFE_INTEGER,
      )
    : responseDeadline;
  await assertSafeClientSocket(socketPath);
  const serialized = oneJson(message, MAX_PROTOCOL_BYTES);
  if (deadline !== undefined && Date.now() >= deadline) throw new HelperError(failureCode);
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const chunks: Buffer[] = [];
    let length = 0;
    if (deadline === undefined)
      socket.setTimeout(SOCKET_TIMEOUT_MS, () => socket.destroy(new HelperError('socket_timeout')));
    else {
      const signal = AbortSignal.timeout(Math.max(1, deadline - Date.now()));
      const abort = () => {
        socket.destroy(new HelperError(failureCode));
      };
      signal.addEventListener('abort', abort, { once: true });
      socket.once('close', () => signal.removeEventListener('abort', abort));
    }
    socket.once('connect', () => socket.end(serialized));
    socket.on('data', (chunk: Buffer) => {
      length += chunk.length;
      if (length > MAX_OUTPUT_BYTES) socket.destroy(new HelperError('output_too_large'));
      else chunks.push(chunk);
    });
    socket.once('error', (error) =>
      reject(error instanceof HelperError ? error : new HelperError('socket_unavailable')),
    );
    socket.once('end', () => {
      try {
        if (deadline !== undefined && (length === 0 || Date.now() >= deadline))
          throw new HelperError(failureCode);
        const decoded = Buffer.concat(chunks, length);
        const value = parseJsonLine(decoded, MAX_OUTPUT_BYTES);
        if (!isObject(value)) throw new HelperError('invalid_helper_response');
        resolve(value);
      } catch (error) {
        reject(
          new HelperError(
            promotion || (error instanceof HelperError && error.code === failureCode)
              ? failureCode
              : 'invalid_helper_response',
          ),
        );
      }
    });
  });
}

function socketFlag(
  arguments_: readonly string[],
  extra: readonly string[] = [],
): Map<string, string> {
  const flags = parseFlags(arguments_, ['--socket', ...extra]);
  if (!flags.has('--socket')) throw new HelperError('invalid_arguments');
  return flags;
}

function simpleClientMessage(
  command: 'status' | 'stop' | 'get-currency-catalog',
  arguments_: readonly string[],
): ClientRequest {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: { command },
  };
}

function listClientMessage(
  command:
    | 'list-assets'
    | 'list-accounts'
    | 'list-categories'
    | 'list-tags'
    | 'list-transactions'
    | 'list-transfers',
  arguments_: readonly string[],
): ClientRequest {
  const flags = socketFlag(arguments_, [
    ...(command === 'list-accounts'
      ? ['--state', '--search', '--group-name', '--account-group', '--favorite']
      : []),
    ...(['list-categories', 'list-tags'].includes(command) ? ['--state', '--search'] : []),
    ...(command === 'list-categories' ? ['--order', '--direction'] : []),
    '--cursor',
    '--limit',
    ...(command === 'list-transactions' || command === 'list-transfers' ? ['--account-id'] : []),
  ]);
  const state = flags.get('--state');
  if (state !== undefined && state !== 'active' && state !== 'archived')
    throw new HelperError('invalid_arguments');
  const cursor = flags.get('--cursor');
  if (
    cursor !== undefined &&
    !validListCursor(cursor, command === 'list-transactions' || command === 'list-transfers')
  )
    throw new HelperError('invalid_cursor');
  const limitText = flags.get('--limit');
  if (limitText !== undefined && !/^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$/.test(limitText)) {
    throw new HelperError('invalid_limit');
  }
  const accountId = flags.get('--account-id');
  if (accountId !== undefined && !isUuid(accountId)) throw new HelperError('invalid_account_id');
  const decoded = decodeListCommand(
    {
      command,
      ...(state === undefined ? {} : { state }),
      ...(flags.has('--order') ? { order: flags.get('--order') } : {}),
      ...(flags.has('--direction') ? { direction: flags.get('--direction') } : {}),
      ...(flags.has('--search') ? { search: flags.get('--search') } : {}),
      ...(flags.has('--account-group') ? { account_group: flags.get('--account-group') } : {}),
      ...(flags.has('--group-name') ? { group_name: flags.get('--group-name') } : {}),
      ...(flags.has('--favorite')
        ? {
            favorite:
              flags.get('--favorite') === 'true'
                ? true
                : flags.get('--favorite') === 'false'
                  ? false
                  : 'invalid',
          }
        : {}),
      ...(cursor === undefined ? {} : { cursor }),
      ...(limitText === undefined ? {} : { limit: Number(limitText) }),
      ...(accountId === undefined ? {} : { account_id: accountId }),
    },
    command === 'list-transactions' || command === 'list-transfers',
  );
  if (!decoded.ok) throw new HelperError('invalid_arguments');
  return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
}

function overviewClientMessage(arguments_: readonly string[]): ClientRequest {
  const flags = socketFlag(arguments_, ['--limit']);
  const limitText = flags.get('--limit');
  if (limitText !== undefined && !/^([1-9]|[1-9][0-9]|1[0-9]{2}|200)$/.test(limitText)) {
    throw new HelperError('invalid_limit');
  }
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: {
      command: 'get-overview',
      ...(limitText === undefined ? {} : { limit: Number(limitText) }),
    },
  };
}

function getClientMessage(
  command: 'get-account' | 'get-account-balance',
  arguments_: readonly string[],
): ClientRequest {
  const flags = socketFlag(arguments_, ['--account-id']);
  if (flags.size !== 2) throw new HelperError('invalid_arguments');
  const accountId = requiredFlag(flags, '--account-id');
  if (!isUuid(accountId)) throw new HelperError('invalid_account_id');
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: { command, account_id: accountId },
  };
}

async function createClientMessage(arguments_: readonly string[]): Promise<ClientRequest> {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
  const keys = ['command_id', 'name', 'account_type', 'accounting_role', 'asset_id'];
  if (!isObject(value) || !hasCreateAccountFields(value, keys)) {
    throw new HelperError('invalid_create_input');
  }
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: { command: 'create-account', ...value } as CreateAccountCommand,
  };
}

async function createCategoryClientMessage(arguments_: readonly string[]): Promise<ClientRequest> {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
  if (
    !isObject(value) ||
    !hasExactKeys(
      value,
      ['command_id', 'name', 'direction'],
      ['parent_id', 'icon', 'color', 'sort_order'],
    ) ||
    !validCategoryAppearance(value) ||
    !(
      value['parent_id'] === undefined ||
      value['parent_id'] === null ||
      isUuid(value['parent_id'])
    ) ||
    !isUuid(value['command_id']) ||
    !isName(value['name']) ||
    !isCategoryDirection(value['direction'])
  ) {
    throw new HelperError('invalid_create_category_input');
  }
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: { command: 'create-category', ...value } as CreateCategoryCommand,
  };
}

async function openingClientMessage(
  command: 'preview-opening' | 'commit-opening',
  arguments_: readonly string[],
): Promise<ClientRequest> {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
  if (!isObject(value) || Object.hasOwn(value, 'command')) {
    throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  }
  const decoded = decodeOpeningCommand({ ...value, command }, command === 'commit-opening');
  if (!decoded.ok) throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: decoded.message,
  };
}

async function transactionClientMessage(
  command: 'preview-transaction' | 'commit-transaction',
  arguments_: readonly string[],
): Promise<ClientRequest> {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
  if (!isObject(value) || Object.hasOwn(value, 'command')) {
    throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  }
  const decoded = decodeTransactionCommand({ ...value, command }, command === 'commit-transaction');
  if (!decoded.ok) throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: decoded.message,
  };
}

async function transferClientMessage(
  command: 'preview-transfer' | 'commit-transfer',
  arguments_: readonly string[],
): Promise<ClientRequest> {
  const flags = socketFlag(arguments_);
  if (flags.size !== 1) throw new HelperError('invalid_arguments');
  const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
  if (!isObject(value) || Object.hasOwn(value, 'command')) {
    throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  }
  const decoded = decodeTransferCommand({ ...value, command }, command === 'commit-transfer');
  if (!decoded.ok) throw new HelperError(`invalid_${command.replace('-', '_')}_input`);
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: decoded.message,
  };
}

function cancelPreviewClientMessage(arguments_: readonly string[]): ClientRequest {
  const flags = socketFlag(arguments_, ['--receipt-handle']);
  if (flags.size !== 2) throw new HelperError('invalid_arguments');
  const receiptHandle = requiredFlag(flags, '--receipt-handle');
  if (!isReceiptHandle(receiptHandle)) throw new HelperError('invalid_receipt_handle');
  return {
    socketPath: parseSocket(requiredFlag(flags, '--socket')),
    message: { command: 'cancel-preview', receipt_handle: receiptHandle },
  };
}

async function clientMessage(
  command: string,
  arguments_: readonly string[],
): Promise<ClientRequest> {
  if (
    [
      'list-imports',
      'create-import',
      'preview-import',
      'commit-import',
      'get-import',
      'import-candidates',
      'import-proposals',
      'append-import',
      'finalize-import',
      'cancel-import',
      'fail-import',
      'revise-import',
    ].includes(command)
  ) {
    const flags = socketFlag(arguments_);
    if (flags.size !== 1) throw new HelperError('invalid_arguments');
    const value =
      command === 'list-imports'
        ? {}
        : parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
    if (
      !isObject(value) ||
      Object.hasOwn(value, 'command') ||
      Object.hasOwn(value, 'promotion_deadline')
    )
      throw new HelperError('invalid_import_input');
    const decoded = decodeProtocol(Buffer.from(`${JSON.stringify({ command, ...value })}\n`));
    if (!decoded.ok) throw new HelperError('invalid_import_input');
    return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
  }
  switch (command) {
    case 'source-analysis':
    case 'source-candidates': {
      const flags = socketFlag(arguments_, ['--file-handle', '--offset', '--limit']);
      const value = {
        command,
        offset: Number(flags.get('--offset') ?? '0'),
        limit: Number(flags.get('--limit') ?? '200'),
        ...(flags.has('--file-handle') ? { file_handle: flags.get('--file-handle') } : {}),
      };
      const decoded = decodeProtocol(Buffer.from(`${JSON.stringify(value)}\n`));
      if (!decoded.ok) throw new HelperError('invalid_protocol');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'list-property-objects':
    case 'list-property-valuations':
    case 'create-property-object':
    case 'get-property-owners':
    case 'set-property-owners':
    case 'set-property-valuation': {
      const flags = socketFlag(arguments_);
      const body = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(body) || Object.hasOwn(body, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded = decodeProperty({ ...body, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'get-currency-catalog':
    case 'status':
    case 'stop':
      return simpleClientMessage(command, arguments_);
    case 'list-assets':
    case 'list-accounts':
    case 'list-categories':
    case 'list-tags':
    case 'list-transactions':
    case 'list-transfers':
      return listClientMessage(command, arguments_);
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
    case 'set-account-wallet':
    case 'record-price-observation':
    case 'list-price-observations':
    case 'get-historical-rate-policy':
    case 'set-historical-rate-policy':
    case 'calculate-historical-valuation':
    case 'set-asset-rate':
    case 'set-asset-presentation':
    case 'set-account-archived':
    case 'get-account-editability':
    case 'delete-unused-account':
    case 'set-account-organization':
    case 'set-category':
    case 'set-tag':
    case 'get-category':
    case 'get-tag':
    case 'list-entry-choices': {
      const flags = socketFlag(arguments_);
      const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(value) || Object.hasOwn(value, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded = decodePersonalSetup({ ...value, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'delete-debt':
    case 'list-debts':
    case 'create-funded-debt':
    case 'set-debt': {
      const flags = socketFlag(arguments_);
      const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(value) || Object.hasOwn(value, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded = decodeDebt({ ...value, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'list-schedules':
    case 'set-schedule':
    case 'resolve-schedule': {
      const flags = socketFlag(arguments_);
      const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(value) || Object.hasOwn(value, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded = decodeSchedule({ ...value, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'list-budgets':
    case 'get-budget-activity':
    case 'set-budget': {
      const flags = socketFlag(arguments_);
      const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(value) || Object.hasOwn(value, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded = decodeBudget({ ...value, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'preview-correction':
    case 'commit-correction':
    case 'list-history':
    case 'get-report-analysis':
    case 'get-report-tag-expenses':
    case 'get-report-operations':
    case 'get-account-group-summary':
    case 'get-valuation':
    case 'get-period-report':
    case 'export-journal':
    case 'list-journal': {
      const flags = socketFlag(arguments_);
      const value = parseJsonLine(await readStandardInput(), MAX_PROTOCOL_BYTES);
      if (!isObject(value) || Object.hasOwn(value, 'command'))
        throw new HelperError('invalid_arguments');
      const decoded =
        command === 'get-report-analysis' ||
        command === 'get-report-tag-expenses' ||
        command === 'get-report-operations' ||
        command === 'get-valuation' ||
        command === 'get-account-group-summary' ||
        command === 'get-period-report' ||
        command === 'export-journal'
          ? decodeReportCommand({ ...value, command })
          : command === 'list-journal'
            ? decodeJournalCommand({ ...value, command })
            : command === 'list-history'
              ? decodeHistory({ ...value, command })
              : decodeCorrection({ ...value, command });
      if (!decoded.ok) throw new HelperError('invalid_arguments');
      return { socketPath: parseSocket(requiredFlag(flags, '--socket')), message: decoded.message };
    }
    case 'get-overview':
      return overviewClientMessage(arguments_);
    case 'get-account':
    case 'get-account-balance':
      return getClientMessage(command, arguments_);
    case 'create-account':
      return createClientMessage(arguments_);
    case 'create-category':
      return createCategoryClientMessage(arguments_);
    case 'preview-opening':
    case 'commit-opening':
      return openingClientMessage(command, arguments_);
    case 'preview-transaction':
    case 'commit-transaction':
      return transactionClientMessage(command, arguments_);
    case 'preview-transfer':
    case 'commit-transfer':
      return transferClientMessage(command, arguments_);
    case 'cancel-preview':
      return cancelPreviewClientMessage(arguments_);
    default:
      throw new HelperError('unknown_command');
  }
}

export async function runHelperCli(
  arguments_: readonly string[] = process.argv.slice(2),
): Promise<number> {
  try {
    if (arguments_.length === 1 && (arguments_[0] === '--help' || arguments_[0] === '-h')) {
      writeResult({ ok: true, command: 'help' }, 512);
      return 0;
    }
    const command = arguments_[0];
    if (command === undefined) throw new HelperError('missing_command');
    if (command === 'serve') {
      await serveHelper(parseServe(arguments_.slice(1)));
      return 0;
    }
    const startedAt = Date.now();
    const request = await clientMessage(command, arguments_.slice(1));
    const message =
      request.message.command === 'preview-import' || request.message.command === 'commit-import'
        ? { ...request.message, promotion_deadline: startedAt + PROMOTION_TOTAL_MS }
        : request.message;
    const responseDeadline =
      message.command === 'commit-opening' ||
      message.command === 'commit-transaction' ||
      message.command === 'commit-transfer' ||
      message.command === 'commit-correction'
        ? startedAt + SOCKET_TIMEOUT_MS
        : undefined;
    const result = await requestSocket(request.socketPath, message, responseDeadline);
    if (
      isObject(result) &&
      result['ok'] === true &&
      (message.command === 'commit-import' ||
        message.command === 'commit-opening' ||
        message.command === 'commit-transaction' ||
        message.command === 'commit-transfer' ||
        message.command === 'commit-correction')
    ) {
      // Receipt state is consumed only after this client has received and parsed
      // the local response. If the acknowledgement is lost, exact authenticated
      // replay remains possible; a known successful result stays truthful.
      const acknowledgement: HelperCommand =
        'correction' in message
          ? { ...message, command: 'ack-correction-result' }
          : 'draft_id' in message
            ? { ...message, command: 'ack-import-result' }
            : 'source_account_id' in message
              ? { ...message, command: 'ack-transfer-result' }
              : 'category_id' in message
                ? { ...message, command: 'ack-transaction-result' }
                : { ...message, command: 'ack-opening-result' };
      // Include input/serialization and commit delivery in the ordinary budget;
      // acknowledgement cannot buy another five seconds before printing success.
      await requestSocket(request.socketPath, acknowledgement, responseDeadline).catch(
        () => undefined,
      );
    }
    writeResult(result);
    return isObject(result) && result['ok'] === true ? 0 : 1;
  } catch (error) {
    const code = error instanceof HelperError ? error.code : 'internal_error';
    writeResult(
      error instanceof SourceError ? { ok: false, error: error.diagnostic } : boundedError(code),
      512,
    );
    return 1;
  }
}

const directExecution =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;

if (directExecution) process.exitCode = await runHelperCli();
export { projectProblem } from './http.ts';
export { decodeProtocol } from './protocol.ts';
export { PreviewReceiptStore, withWipedBuffer } from './receipts.ts';
