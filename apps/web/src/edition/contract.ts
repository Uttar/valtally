import type { Space } from '../api/generated/valtally.js';
import type { ComponentType } from 'react';
import type { MessageDescriptor } from 'react-intl';

/** Build-time composition API 1; trusted distribution code, never user input. */
export interface FrontendComposition {
  readonly apiVersion: 1;
  /** Optional identity-provider presentation hint; the existing destination is retained. */
  readonly accountLink?: (url: string, mode: 'light' | 'dark') => string;
  readonly OperatorRoute?: ComponentType;
  readonly OperatorLink?: ComponentType;
  readonly BillingSettings?: ComponentType<{ timeZone: string; space: Space }>;
  readonly AccountBillingSettings?: ComponentType;
  readonly SessionNavigation?: ComponentType<{ authenticated: boolean; space: Space | null }>;
  readonly legalLinks?: { readonly privacy: string; readonly terms: string };
  /** Optional additive localization; existing fixed links remain the fallback. */
  readonly legalLinksForLocale?: (locale: string) => {
    readonly privacy: string;
    readonly terms: string;
  };
  readonly pluginPresentation?: Readonly<
    Record<
      string,
      {
        readonly title: MessageDescriptor;
        readonly description: MessageDescriptor;
      }
    >
  >;
}
