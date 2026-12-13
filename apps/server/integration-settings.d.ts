/** Optional API v1 capability for trusted installed adapters. No database access. */
export type IntegrationValues = Readonly<Record<string, string>>;
export type IntegrationMode = 'environment' | 'configured' | 'disabled';
export interface IntegrationField {
  readonly key: string;
  readonly label: { readonly en: string; readonly ru: string; readonly fr?: string };
  readonly secret: boolean;
  readonly required: boolean;
  readonly options?: readonly string[];
}
export interface IntegrationDefinition {
  readonly id: string;
  readonly name: { readonly en: string; readonly ru: string; readonly fr?: string };
  readonly fields: readonly IntegrationField[];
  /** Startup environment is a fallback, never modified by the host. */
  environment(): Promise<IntegrationValues | null>;
  /** Reject invalid complete configurations without logging values or making mutations. */
  validate(values: IntegrationValues): Promise<void>;
}
export interface ResolvedIntegration {
  readonly version: number;
  readonly mode: IntegrationMode;
  readonly values: IntegrationValues | null;
}
export interface IntegrationRegistry {
  /** Register once at boot. Resolve before each new provider operation. */
  register(definition: IntegrationDefinition): () => Promise<ResolvedIntegration>;
}
