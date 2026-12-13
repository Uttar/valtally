import type { ImportPrecision, ImportCategoryIssue } from '../ingestion/candidate.js';
import type { OperationQuotaDetails } from '../ledger/operation-quota.js';
import type { FastifyReply } from 'fastify';
/**
 * RFC 9457 Problem Details, restricted to what the public contract promises: a stable
 * machine-readable `code`, JSON Pointer field errors, and a correlation identifier.
 *
 * `type` stays `about:blank` because no documentation URI is published yet and an
 * unresolvable one would be worse than none; `code` is the discriminator clients match
 * on. Nothing derived from an exception, a query, or a submitted value ever reaches a
 * body built here.
 */

export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** Every stable top-level code the current server can emit. Field issue codes are separate. */
export const PROBLEM_CODES = [
  'account_deletion_unavailable',
  'account_deletion_transfer_required',
  'account_deletion_billing_active',
  'crypto_connection_exists',
  'crypto_history_pending',
  'crypto_provider_rejected',
  'crypto_provider_unavailable',
  'crypto_service_unavailable',
  'crypto_provider_invalid_response',
  'crypto_provider_rate_limited',
  'feedback_unavailable',
  'feedback_delivery_failed',
  'feedback_rate_limited',
  'invitation_limit',
  'invitation_unavailable',
  'billing_unavailable',
  'billing_conflict',
  'pro_required',
  'operation_limit_reached',
  'bank_provider_unavailable',
  'bank_provider_rejected',
  'bank_provider_unsupported',
  'bank_authorization_invalid',
  'authentication_failed',
  'authentication_required',
  'bootstrap_closed',
  'credential_confusion',
  'csrf_token_invalid',
  'internal_error',
  'idempotency_conflict',
  'idempotency_in_progress',
  'insufficient_scope',
  'journal_revision_conflict',
  'journal_entry_deleted',
  'login_rate_limited',
  'malformed_request',
  'not_found',
  'origin_not_allowed',
  'opening_exists',
  'payload_too_large',
  'precondition_failed',
  'precondition_required',
  'recent_authentication_required',
  'preview_receipt_expired',
  'preview_receipt_invalid',
  'preview_receipt_stale',
  'setup_authority_invalid',
  'setup_authority_required',
  'space_exists',
  'unsupported_media_type',
  'validation_failed',
] as const;

export type ProblemCode = (typeof PROBLEM_CODES)[number];

const responseCodes = new WeakMap<FastifyReply, ProblemCode>();
export function responseProblemCode(reply: FastifyReply): ProblemCode | undefined {
  return responseCodes.get(reply);
}

export type FieldIssueCode = 'required' | 'invalid' | 'unexpected';

export interface FieldIssue {
  readonly pointer: string;
  readonly code: FieldIssueCode;
}

export interface Problem {
  readonly type: 'about:blank';
  readonly title: string;
  readonly status: number;
  readonly code: string;
  readonly correlation_id: string;
  readonly errors?: readonly FieldIssue[];
  readonly quota?: OperationQuotaDetails;
  readonly import_category?: ImportCategoryIssue;
  readonly import_precision?: ImportPrecision;
}

const TITLES: Readonly<Record<number, string>> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  412: 'Precondition Failed',
  413: 'Content Too Large',
  415: 'Unsupported Media Type',
  422: 'Unprocessable Content',
  428: 'Precondition Required',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

export function problem(
  status: number,
  code: string,
  correlationId: string,
  errors?: readonly FieldIssue[],
): Problem {
  const body: Problem = {
    type: 'about:blank',
    title: TITLES[status] ?? 'Error',
    status,
    code,
    correlation_id: correlationId,
  };
  return errors === undefined || errors.length === 0 ? body : { ...body, errors };
}

/** The shape of one schema-validation failure, as the request validator reports it. */
export interface ValidationFailure {
  readonly instancePath?: string;
  readonly keyword?: string;
  readonly params?: Readonly<Record<string, unknown>>;
  /** Declared so it is visibly present and visibly unused: it quotes the input. */
  readonly message?: string;
}

function stringParameter(failure: ValidationFailure, name: string): string | undefined {
  const value = failure.params?.[name];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Turns validator output into field errors. Only the location and a closed set of
 * codes survive: a validator's message quotes the pattern it applied and sometimes the
 * value that failed it, and neither belongs in a response.
 */
export function fieldIssues(failures: readonly ValidationFailure[] | undefined): FieldIssue[] {
  return (failures ?? []).map((failure) => {
    const path = failure.instancePath ?? '';
    if (failure.keyword === 'required') {
      const missing = stringParameter(failure, 'missingProperty');
      return { pointer: missing === undefined ? path : `${path}/${missing}`, code: 'required' };
    }
    if (failure.keyword === 'additionalProperties') {
      const unexpected = stringParameter(failure, 'additionalProperty');
      return {
        pointer: unexpected === undefined ? path : `${path}/${unexpected}`,
        code: 'unexpected',
      };
    }
    return { pointer: path, code: 'invalid' };
  });
}

export function sendProblem(
  reply: FastifyReply,
  status: number,
  code: ProblemCode,
  errors?: readonly FieldIssue[],
  challenge: 'Session' | 'Bearer' | 'Session, Bearer' = 'Session',
  details: Pick<Problem, 'quota' | 'import_precision' | 'import_category'> = {},
): FastifyReply {
  responseCodes.set(reply, code);
  if (status === 401) {
    reply.header('www-authenticate', challenge);
  }
  return reply
    .status(status)
    .type(PROBLEM_CONTENT_TYPE)
    .send({ ...problem(status, code, reply.request.id, errors), ...details });
}
