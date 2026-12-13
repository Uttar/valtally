import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  HelperError,
  MAX_PREVIEW_RECEIPTS,
  MAX_PREVIEW_RECEIPT_BYTES,
  MAX_PREVIEW_RECEIPT_LIFETIME_MS,
  RAW_IMPORT_RECEIPT_PATTERN,
  RAW_OPENING_RECEIPT_PATTERN,
  RAW_TRANSACTION_RECEIPT_PATTERN,
  RAW_TRANSFER_RECEIPT_PATTERN,
  type CorrectionFields,
  type ImportPromotionFields,
  type OpeningCommandFields,
  type TransactionCommandFields,
  type TransferCommandFields,
} from './protocol.ts';

export async function withWipedBuffer<T>(
  buffer: Buffer,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } finally {
    buffer.fill(0);
  }
}

interface StoredPreviewReceipt {
  readonly receipt: Buffer;
  attempted?: boolean;
  committed?: boolean;
  readonly receiptLength: number;
  readonly binding: Buffer;
  readonly expiresAt: number;
  readonly expirySignal: AbortSignal;
  readonly expiryListener: () => void;
}

type PreviewCommandFields =
  | OpeningCommandFields
  | TransactionCommandFields
  | TransferCommandFields
  | ImportPromotionFields
  | CorrectionFields;

function previewBinding(spaceId: string, command: PreviewCommandFields): Buffer {
  let material: readonly unknown[];
  if ('correction' in command) {
    material = [1, 'correctJournalEntry', spaceId, command.command_id, command.correction];
  } else if ('draft_id' in command) {
    material = [1, 'promoteImport', spaceId, command.command_id, command.draft_id, command.etag];
  } else if ('source_account_id' in command) {
    material = [
      1,
      'createTransfer',
      spaceId,
      command.command_id,
      command.source_account_id,
      command.destination_account_id,
      command.source_asset_id,
      command.source_quantity,
      command.destination_asset_id,
      command.destination_quantity,
      command.effective_date,
      ...(command.fee === undefined
        ? []
        : [
            [
              'fee',
              command.fee === null
                ? null
                : [
                    command.fee.asset_id,
                    command.fee.quantity,
                    command.fee.category_id,
                    command.fee.included_in_source,
                  ],
            ],
          ]),
    ];
  } else if ('category_id' in command) {
    material = [
      1,
      'createTransaction',
      spaceId,
      command.command_id,
      command.direction,
      command.account_id,
      command.category_id,
      command.asset_id,
      command.quantity,
      command.effective_date,
    ];
  } else {
    material = [
      1,
      'createOpening',
      spaceId,
      command.command_id,
      command.account_id,
      command.asset_id,
      command.quantity,
      command.effective_date,
      ...(command.expected_revision_id ? [command.expected_revision_id] : []),
    ];
  }
  if ('source_account_id' in command || 'category_id' in command) {
    material = [
      ...material,
      ...(command.merchant === undefined ? [] : [['merchant', command.merchant]]),
      ...(command.comment === undefined &&
      command.tags === undefined &&
      command.tag_ids === undefined
        ? []
        : [command.comment ?? null, command.tags ?? []]),
      ...(command.tag_ids === undefined ? [] : [command.tag_ids]),
      ...('items' in command && command.items !== undefined
        ? [
            [
              'items',
              command.items.map((i) => [
                i.name,
                i.amount,
                i.category_id ?? null,
                i.quantity ?? null,
                i.unit ?? null,
                i.unit_price ?? null,
                i.discount ?? null,
              ]),
            ],
          ]
        : []),
      ...(command.participant_id === undefined ? [] : [['participant', command.participant_id]]),
      ...(command.custom_fields === undefined
        ? []
        : [
            [...command.custom_fields]
              .sort((a, b) => a.field_id.localeCompare(b.field_id))
              .map((v) => [v.field_id, v.option_id]),
          ]),
    ];
  }
  return createHash('sha256').update(JSON.stringify(material), 'utf8').digest();
}

export class PreviewReceiptStore {
  readonly #spaceId: string;
  readonly #receipts = new Map<string, StoredPreviewReceipt>();

  constructor(spaceId: string) {
    this.#spaceId = spaceId;
  }

  #wipe(handle: string, stored: StoredPreviewReceipt): void {
    stored.expirySignal.removeEventListener('abort', stored.expiryListener);
    stored.receipt.fill(0);
    stored.binding.fill(0);
    this.#receipts.delete(handle);
  }

  #purgeExpired(now: number, retainedHandle?: string): void {
    for (const [handle, stored] of this.#receipts) {
      if (handle !== retainedHandle && !stored.attempted && stored.expiresAt <= now)
        this.#wipe(handle, stored);
    }
  }

  store(command: PreviewCommandFields, rawReceipt: string, expiresAtText: string): string {
    const now = Date.now();
    this.#purgeExpired(now);
    const expiresAt = Date.parse(expiresAtText);
    const receiptMatchesOperation =
      'correction' in command
        ? /^vlt_correction_preview_1\.[A-Za-z0-9_-]{1,768}\.[A-Za-z0-9_-]{43}$/.test(rawReceipt)
        : 'draft_id' in command
          ? RAW_IMPORT_RECEIPT_PATTERN.test(rawReceipt)
          : 'source_account_id' in command
            ? RAW_TRANSFER_RECEIPT_PATTERN.test(rawReceipt)
            : 'category_id' in command
              ? RAW_TRANSACTION_RECEIPT_PATTERN.test(rawReceipt)
              : RAW_OPENING_RECEIPT_PATTERN.test(rawReceipt);
    if (
      !Number.isFinite(expiresAt) ||
      expiresAt <= now ||
      expiresAt - now > MAX_PREVIEW_RECEIPT_LIFETIME_MS ||
      Buffer.byteLength(rawReceipt, 'utf8') > MAX_PREVIEW_RECEIPT_BYTES ||
      !receiptMatchesOperation
    ) {
      throw new HelperError('invalid_api_response');
    }
    const binding = previewBinding(this.#spaceId, command);
    // A new page revalidates this same import command. Keep only its latest
    // unused receipt; attempted handles remain available for exact recovery.
    if ('draft_id' in command) {
      for (const [oldHandle, stored] of this.#receipts) {
        if (!stored.attempted && timingSafeEqual(binding, stored.binding))
          this.#wipe(oldHandle, stored);
      }
    }
    if (this.#receipts.size >= MAX_PREVIEW_RECEIPTS) {
      binding.fill(0);
      throw new HelperError('receipt_capacity');
    }
    let handle = randomBytes(32).toString('base64url');
    while (this.#receipts.has(handle)) handle = randomBytes(32).toString('base64url');
    const receipt = Buffer.from(rawReceipt, 'utf8');
    const expirySignal = AbortSignal.timeout(expiresAt - now);
    const expiryListener = (): void => {
      const stored = this.#receipts.get(handle);
      if (stored !== undefined && !stored.attempted) this.#wipe(handle, stored);
    };
    expirySignal.addEventListener('abort', expiryListener, { once: true });
    this.#receipts.set(handle, {
      receipt,
      receiptLength: receipt.length,
      binding,
      expiresAt,
      expirySignal,
      expiryListener,
    });
    return handle;
  }

  resolve(handle: string, command: PreviewCommandFields): StoredPreviewReceipt {
    const stored = this.#receipts.get(handle);
    if (stored === undefined) throw new HelperError('receipt_handle_unknown');
    const now = Date.now();
    if (stored.expiresAt <= now && !stored.attempted) {
      this.#wipe(handle, stored);
      throw new HelperError('receipt_handle_expired');
    }
    this.#purgeExpired(now, handle);
    const binding = previewBinding(this.#spaceId, command);
    let matches: boolean;
    try {
      matches = timingSafeEqual(binding, stored.binding);
    } finally {
      binding.fill(0);
    }
    if (!matches) throw new HelperError('receipt_binding_changed');
    return stored;
  }

  cancel(handle: string): void {
    const stored = this.#receipts.get(handle);
    if (stored === undefined) throw new HelperError('receipt_handle_unknown');
    if (stored.expiresAt <= Date.now()) {
      this.#wipe(handle, stored);
      throw new HelperError('receipt_handle_expired');
    }
    this.#wipe(handle, stored);
  }

  acknowledge(handle: string, command: PreviewCommandFields): void {
    const stored = this.resolve(handle, command);
    if (!stored.committed) throw new HelperError('receipt_result_unavailable');
    this.#wipe(handle, stored);
  }

  discard(handle: string): void {
    const stored = this.#receipts.get(handle);
    if (stored !== undefined) this.#wipe(handle, stored);
  }

  wipeAll(): void {
    for (const [handle, stored] of this.#receipts) this.#wipe(handle, stored);
  }
}
