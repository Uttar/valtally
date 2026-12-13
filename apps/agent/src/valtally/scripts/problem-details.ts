/** Bounded machine-only quota data; payment identifiers never leave the server. */
export function quotaProjection(input: unknown) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const value = input as Record<string, unknown>;
  if (
    typeof value['financial_space_id'] !== 'string' ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value['financial_space_id']) ||
    typeof value['usage'] !== 'string' ||
    !/^[0-9]{1,20}$/.test(value['usage']) ||
    typeof value['operation_limit'] !== 'string' ||
    !/^[0-9]{1,20}$/.test(value['operation_limit']) ||
    !['unlimited', 'trial', 'free', 'pro'].includes(String(value['state'])) ||
    typeof value['trial_ends_at'] !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T/.test(value['trial_ends_at']) ||
    value['trial_ends_at'].length > 32
  )
    return null;
  return {
    financial_space_id: value['financial_space_id'],
    usage: value['usage'],
    operation_limit: value['operation_limit'],
    state: value['state'],
    trial_ends_at: value['trial_ends_at'],
  };
}

/** Standalone runner and HTTP helper share the same bounded error projection. */
export function importPrecisionProjection(status: unknown, body: Record<string, unknown>) {
  const input = body['import_precision'];
  if (
    status !== 422 ||
    body['code'] !== 'validation_failed' ||
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input)
  )
    return undefined;
  const { file_handle, record, field, allowed_precision, actual_precision } = input as Record<
    string,
    unknown
  >;
  if (
    typeof file_handle !== 'string' ||
    !/^f(?:[1-9]|1[0-6])$/.test(file_handle) ||
    typeof record !== 'number' ||
    !Number.isInteger(record) ||
    record < 1 ||
    record > 100000 ||
    (field !== 'source_quantity' &&
      field !== 'destination.quantity' &&
      field !== 'provenance.reporting_quantity') ||
    typeof allowed_precision !== 'number' ||
    !Number.isInteger(allowed_precision) ||
    allowed_precision < 0 ||
    typeof actual_precision !== 'number' ||
    !Number.isInteger(actual_precision) ||
    actual_precision > 108 ||
    actual_precision <= allowed_precision
  )
    return undefined;
  return { file_handle, record, field, allowed_precision, actual_precision };
}

export function importCategoryProjection(status: unknown, body: Record<string, unknown>) {
  const reason = body['import_category'];
  return status === 422 &&
    body['code'] === 'validation_failed' &&
    (reason === 'category_not_found' || reason === 'category_direction_mismatch')
    ? reason
    : undefined;
}
