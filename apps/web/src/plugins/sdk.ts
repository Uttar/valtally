/** Browser side of trusted SDK 1. No React or build-time dependency on the host. */
export type MountSurface = 'page' | 'overview' | 'journal' | 'entry' | 'accounts';
export type EntryDraft = Readonly<{
  mode: 'expense' | 'income' | 'transfer';
  merchant: string;
  comment: string;
}>;
export interface PluginContext {
  readonly financialSpaceId: string;
  readonly locale: string;
  readonly signal: AbortSignal;
  readonly surface: MountSurface;
  /** Format an exact canonical decimal string without conversion to a JS number. */
  formatDecimal(quantity: string): string;
  request(
    path: string,
    options?: RequestInit,
  ): Promise<{ data: unknown; status: number; headers: Headers }>;
  /** Invalidate the current space after a confirmed change. */
  refreshSpace(): Promise<void>;
  /** Available in the overview and posted journal. Uses the host's filter owner. */
  readonly openJournal?: (search: string) => void;
  /** New operation drafts only. Suggestions require an explicit host button click. */
  readonly entry?: {
    subscribe(onChange: (draft: EntryDraft) => void): () => void;
    suggestComment(text: string | null): void;
  };
}
export type Dispose = () => void | Promise<void>;
export interface BrowserPlugin {
  mount(element: HTMLElement, context: PluginContext): Dispose | Promise<Dispose>;
}
