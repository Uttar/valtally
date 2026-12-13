import type {
  ListSchedules200SchedulesItem,
  ListSchedules200TransferSchedulesItem,
  SetScheduleBody,
} from '../../api/generated/valtally.js';

export type EditableSchedule =
  ListSchedules200SchedulesItem | ListSchedules200TransferSchedulesItem;
export type ScheduleReplacementBody = SetScheduleBody;

/** Schedule amounts are command inputs already; unlike journal legs they include no extra fee debit. */
export function scheduleEditSeed(
  schedule: EditableSchedule,
  tagNames: ReadonlyMap<string, string>,
  feeCategoryName?: string,
) {
  if (schedule.archived || !schedule.next_date) return undefined;
  const tx = schedule.transaction;
  const transfer = 'source_amount' in tx;
  return {
    id: schedule.id,
    version: schedule.version,
    frequency: schedule.frequency,
    postingMode: schedule.mode,
    endDate: schedule.end_date ?? '',
    date: schedule.next_date,
    mode: transfer ? ('transfer' as const) : tx.direction,
    sourceAccountId: transfer ? tx.source_account_id : tx.account_id,
    destinationAccountId: transfer ? tx.destination_account_id : '',
    sourceQuantity: transfer ? tx.source_amount.quantity : tx.amount.quantity,
    destinationQuantity: transfer ? tx.destination_amount.quantity : '',
    category: transfer
      ? undefined
      : {
          id: tx.category_id,
          name: schedule.category_name,
          direction: tx.direction,
        },
    fee: transfer && tx.fee ? { ...tx.fee } : undefined,
    feeCategoryName,
    items: !transfer ? (tx.items?.map((item) => ({ ...item })) ?? []) : [],
    tags: [...(tx.tags ?? [])],
    selectedTags: (tx.tag_ids ?? []).map((id) => {
      const name = tagNames.get(id);
      if (name === undefined) throw new Error('schedule tag unavailable');
      return { id, name };
    }),
    merchant: tx.merchant ?? '',
    comment: tx.comment ?? '',
    participantId: tx.participant_id ?? null,
    customFields: tx.custom_fields?.map((field) => ({ ...field })) ?? [],
  };
}
export type ScheduleEditSeed = NonNullable<ReturnType<typeof scheduleEditSeed>>;

export function scheduleReplacementBody(
  source: Pick<EditableSchedule, 'id' | 'version'>,
  body: SetScheduleBody,
): ScheduleReplacementBody {
  return {
    ...body,
    expected_version: 0,
    archived: false,
    replaces_schedule_id: source.id,
    expected_replaced_version: source.version,
  };
}
