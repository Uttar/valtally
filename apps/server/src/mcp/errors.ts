import { Value } from '@sinclair/typebox/value';
import {
  ImportPrecisionSchema,
  type ImportPrecision,
  ImportCategorySchema,
  type ImportCategoryIssue,
} from '../ingestion/candidate.js';
import type { OperationQuotaDetails } from '../ledger/operation-quota.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { FieldIssue } from '../http/problem.js';

export type McpDiagnostics = {
  status?: number;
  quota?: OperationQuotaDetails;
  import_category?: ImportCategoryIssue;
  import_precision?: ImportPrecision;
  correlation_id?: string;
  errors?: FieldIssue[];
};

function recovery(code: string) {
  if (['authentication_required', 'insufficient_scope'].includes(code)) return 'reauthorize';
  if (code === 'operation_limit_reached') return 'change_capacity_or_entitlement_then_retry';
  if (code === 'precondition_failed') return 'reread_and_reconcile';
  if (['preview_receipt_expired', 'preview_receipt_stale', 'preview_changed'].includes(code))
    return 'refresh_preview';
  if (['idempotency_in_progress', 'operation_failed', 'internal_error'].includes(code))
    return 'check_result_or_retry_same_request';
  if (['invalid_tool_arguments', 'validation_failed', 'malformed_request'].includes(code))
    return 'correct_input';
  return 'inspect_and_resolve';
}

/** Only declared field names and array indices may leave the validator boundary. */
export function safeDiagnostics(
  value: unknown,
  schema: unknown,
  operation?: string,
): Omit<McpDiagnostics, 'status'> {
  const names = new Set<string>();
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    const object = node as Record<string, unknown>;
    if (object['properties'] && typeof object['properties'] === 'object')
      Object.keys(object['properties']).forEach((key) => names.add(key));
    Object.values(object).forEach(visit);
  }
  visit(schema);
  if (!value || typeof value !== 'object') return {};
  const problem = value as Record<string, unknown>;
  const category = problem['import_category'];
  const discloseCategory =
    problem['code'] === 'validation_failed' &&
    problem['status'] === 422 &&
    (operation === 'createImportSession' ||
      operation === 'reviseImportDecision' ||
      operation === 'reviseImportDecisions') &&
    Value.Check(ImportCategorySchema, category);
  const precision = problem['import_precision'];
  const disclose =
    problem['code'] === 'validation_failed' &&
    problem['status'] === 422 &&
    (operation === 'appendImportCandidates' ||
      operation === 'finalizeImportDraft' ||
      operation === 'reviseImportDecision' ||
      operation === 'reviseImportDecisions') &&
    Value.Check(ImportPrecisionSchema, precision) &&
    precision.actual_precision > precision.allowed_precision;
  const correlation = problem['correlation_id'];
  const errors = Array.isArray(problem['errors'])
    ? problem['errors'].slice(0, 20).flatMap((issue: unknown): FieldIssue[] => {
        if (!issue || typeof issue !== 'object') return [];
        const { pointer, code } = issue as Record<string, unknown>;
        if (
          typeof pointer !== 'string' ||
          pointer.length > 512 ||
          !['required', 'invalid', 'unexpected'].includes(String(code)) ||
          (pointer !== '' && !pointer.startsWith('/')) ||
          pointer
            .split('/')
            .slice(1)
            .some((part) => !names.has(part) && !/^(0|[1-9]\d{0,5})$/.test(part))
        )
          return [];
        return [{ pointer, code: code as FieldIssue['code'] }];
      })
    : [];
  return {
    ...(typeof correlation === 'string' &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(correlation)
      ? { correlation_id: correlation }
      : {}),
    ...(discloseCategory ? { import_category: category } : {}),
    ...(disclose ? { import_precision: precision } : {}),
    ...(errors.length ? { errors } : {}),
  };
}

export function mcpError(code: string, diagnostics: McpDiagnostics = {}): CallToolResult {
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify({ ok: false, code, ...diagnostics, recovery: recovery(code) }),
      },
    ],
  };
}
