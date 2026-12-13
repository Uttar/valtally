/** Private, untrusted extraction output. Never a Ledger command or an audit/log payload. */
export interface ReceiptTextBlock {
  readonly text: string;
  readonly confidence: number;
  readonly polygon?: readonly (readonly [number, number])[];
}
export interface ReceiptOcrDraft {
  readonly provider: string;
  readonly blocks: readonly ReceiptTextBlock[];
  readonly fields: {
    readonly merchant?: string;
    readonly effective_date?: string;
    readonly currency?: string;
    readonly total?: string;
  };
  readonly items: readonly {
    readonly name?: string;
    readonly amount?: string;
    readonly quantity?: string;
    readonly unit?: string;
    readonly unit_price?: string;
    readonly discount?: string;
  }[];
  readonly warnings: readonly ('receipt_structure_unresolved' | 'empty_text')[];
}
export interface ReceiptOcrProvider {
  readonly id: string;
  recognize(image: Uint8Array, signal: AbortSignal): Promise<ReceiptOcrDraft>;
}
export class ReceiptOcrFailure extends Error {
  constructor(readonly code: 'invalid_image' | 'provider_unavailable' | 'invalid_response') {
    super(code);
  }
}
