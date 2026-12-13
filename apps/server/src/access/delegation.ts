import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyRequest } from 'fastify';
import type { Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type { AiPrincipal } from './ai-connections.js';

interface Delegation {
  readonly trx: Transaction<DatabaseSchema>;
  readonly principal: AiPrincipal;
  readonly operationId: string;
  readonly method: string;
  readonly url: string;
  request?: FastifyRequest;
  active: boolean;
}
const storage = new AsyncLocalStorage<Delegation>();
export function hasActiveDelegation(): boolean {
  return storage.getStore()?.active === true;
}

/** Internal capability, never reconstructed from HTTP headers or a browser session. */
export async function withDelegation<T>(
  input: Omit<Delegation, 'active' | 'request'>,
  run: () => Promise<T>,
): Promise<T> {
  if (storage.getStore()) throw new Error('nested_delegation');
  const context: Delegation = { ...input, active: true };
  return storage.run(context, async () => {
    try {
      return await run();
    } finally {
      context.active = false;
    }
  });
}

export function bindDelegation(request: FastifyRequest): boolean {
  const context = storage.getStore();
  if (!context) return false;
  if (
    !context.active ||
    context.request ||
    request.method !== context.method ||
    request.url !== context.url ||
    (request.routeOptions.schema as { operationId?: string } | undefined)?.operationId !==
      context.operationId ||
    request.headers.authorization ||
    request.headers.cookie
  )
    throw new Error('invalid_delegation');
  context.request = request;
  return true;
}

export function delegation(request?: FastifyRequest) {
  const context = storage.getStore();
  if (!context) return undefined;
  if (!context.active || !context.request || (request && context.request !== request))
    throw new Error('invalid_delegation');
  return context;
}

export function delegatedActor(request: FastifyRequest): string | undefined {
  return delegation(request)?.principal.actorId;
}
