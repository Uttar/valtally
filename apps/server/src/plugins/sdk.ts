import type { PluginManifest } from '../../plugin-manifest.js';
export type { PluginManifest } from '../../plugin-manifest.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FinancialOverview } from '../reporting/overview.js';

/** Experimental SDK 1: trusted in-process code, not an isolation boundary. */
export interface PluginPrincipal {
  readonly actorId: string;
  readonly financialSpaceId: string;
}
export interface PluginApi {
  /** Encapsulated /api/v1/spaces/:space_id/plugins/<id> routes; host-authenticated. */
  readonly http: FastifyInstance;
  principal(request: FastifyRequest): PluginPrincipal;
  readonly finance: {
    overview(request: FastifyRequest): Promise<FinancialOverview | undefined>;
  };
  /** Global package shutdown, not an individual account's activation switch. */
  onDispose(dispose: () => void | Promise<void>): void;
}
export type PluginFactory = (api: PluginApi) => void | Promise<void>;
export type TransactionAdmission = (
  trx: import('kysely').Transaction<import('../database.js').DatabaseSchema>,
  actorId: string,
) => Promise<
  { status: 404; code: 'not_found' } | { status: 403; code: 'pro_required' } | undefined
>;

/** Only bundled owners can opt into admission inside an existing tenant transaction. */
export type PluginRegistration =
  | {
      readonly setup: PluginFactory;
      readonly administratorOnly?: boolean;
      readonly inTransaction?: never;
    }
  | {
      readonly setup?: never;
      readonly administratorOnly?: never;
      readonly inTransaction: (http: FastifyInstance, admit: TransactionAdmission) => void;
    };

export type InstalledPlugin = PluginRegistration & {
  readonly manifest: PluginManifest;
  readonly source: 'bundled' | 'local';
  /** One self-contained browser ESM bundle, loaded only for an enabled account. */
  readonly app?: string;
};
