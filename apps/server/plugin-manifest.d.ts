/** Existing trusted local plugin packages; no domain-table or root-route capability. */
export type PluginSurface = 'navigation' | 'overview' | 'journal' | 'entry' | 'accounts';

export interface PluginManifest {
  /** Optional browser contributions. An app without surfaces keeps its standalone page. */
  readonly surfaces?: readonly PluginSurface[];
  /** English uses the required top-level text. */
  readonly translations?: Partial<Record<'ru' | 'fr', { name: string; description: string }>>;
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly sdkVersion: 1;
  readonly defaultEnabled: boolean;
  /** Saved administrator policy overrides this installation default. */
  readonly defaultRequiresPro?: boolean;
}

/** The valtally field in an operator-installed package.json. */
export type PluginPackage = PluginManifest &
  (
    | { readonly app: string; readonly server?: string }
    | { readonly server: string; readonly app?: never; readonly surfaces?: readonly [] }
  );
