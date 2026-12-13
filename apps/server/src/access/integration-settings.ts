// tenancy-family: foundation
import { sql, type Kysely, type Transaction } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import type {
  IntegrationDefinition,
  IntegrationMode,
  IntegrationRegistry,
  IntegrationValues,
  ResolvedIntegration,
} from '../../integration-settings.js';
import { createIntegrationVault } from './integration-vault.js';

export type IntegrationContext = Kysely<DatabaseSchema> | Transaction<DatabaseSchema>;
export class IntegrationFailure extends Error {
  constructor(readonly code: 'not_found' | 'validation_failed' | 'precondition_failed') {
    super(code);
  }
}
export interface IntegrationCommand {
  mode: IntegrationMode;
  values: Record<string, string>;
}
export function createIntegrationSettings(db: Kysely<DatabaseSchema>, masterKey: Buffer) {
  const definitions = new Map<string, IntegrationDefinition>();
  const vault = createIntegrationVault(masterKey);
  function definition(id: string) {
    const found = definitions.get(id);
    if (!found) throw new IntegrationFailure('not_found');
    return found;
  }
  const row = (trx: IntegrationContext, id: string) =>
    trx
      .selectFrom('server_integrations')
      .selectAll()
      .where('integration_id', '=', id)
      .executeTakeFirst();
  async function resolve(trx: IntegrationContext, id: string): Promise<ResolvedIntegration> {
    const def = definition(id),
      saved = await row(trx, id);
    const mode = saved?.mode ?? 'environment';
    return {
      version: saved?.version ?? 0,
      mode,
      values:
        mode === 'disabled'
          ? null
          : mode === 'environment'
            ? await def.environment()
            : vault.open(id, saved!.version, saved!.ciphertext!),
    };
  }
  async function environment(def: IntegrationDefinition) {
    try {
      return await def.environment();
    } catch {
      return null;
    }
  }
  async function metadata(trx: IntegrationContext, id: string) {
    const def = definition(id),
      saved = await row(trx, id);
    const mode = saved?.mode ?? 'environment';
    const values = saved?.ciphertext
      ? vault.open(id, saved.version, saved.ciphertext)
      : mode === 'environment'
        ? await environment(def)
        : null;
    return {
      id,
      name: def.name,
      mode,
      version: saved?.version ?? 0,
      configured: mode !== 'disabled' && values !== null,
      updated_at: saved?.updated_at.toISOString() ?? null,
      fields: def.fields.map((field) => ({
        ...field,
        options: [...(field.options ?? [])],
        value: field.secret ? null : (values?.[field.key] ?? ''),
        configured: Boolean(values?.[field.key]),
      })),
    };
  }
  const registry = {
    register(def: IntegrationDefinition) {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(def.id) || definitions.has(def.id))
        throw new Error('invalid_integration_definition');
      definitions.set(def.id, def);
      return (trx: IntegrationContext = db) => resolve(trx, def.id);
    },
  } satisfies IntegrationRegistry;
  return {
    registry,
    async list(trx: IntegrationContext) {
      return {
        integrations: await Promise.all([...definitions.keys()].map((id) => metadata(trx, id))),
      };
    },
    async prepare(
      trx: IntegrationContext,
      id: string,
      command: IntegrationCommand,
      expected: number,
    ) {
      const def = definition(id),
        saved = await row(trx, id);
      if ((saved?.version ?? 0) !== expected) throw new IntegrationFailure('precondition_failed');
      if (
        Object.keys(command.values).some((key) => !def.fields.some((field) => field.key === key)) ||
        (command.mode !== 'configured' && Object.keys(command.values).length)
      )
        throw new IntegrationFailure('validation_failed');
      const previous = saved?.ciphertext
        ? vault.open(id, saved.version, saved.ciphertext)
        : command.mode === 'configured'
          ? await environment(def)
          : null;
      const values: Record<string, string> =
        command.mode === 'configured' ? { ...previous, ...command.values } : {};
      if (command.mode === 'configured') {
        for (const field of def.fields) {
          const value = values[field.key];
          if (
            (field.required && !value) ||
            (value !== undefined &&
              (value.length > 4096 ||
                /[\r\n\0]/.test(value) ||
                (field.options?.length && !field.options.includes(value))))
          )
            throw new IntegrationFailure('validation_failed');
        }
      }
      return {
        id,
        mode: command.mode,
        expected,
        values:
          command.mode === 'environment' ? null : command.mode === 'disabled' ? previous : values,
        changed: Object.keys(command.values),
      };
    },
    async validate(prepared: {
      id: string;
      mode: IntegrationMode;
      values: IntegrationValues | null;
    }) {
      if (prepared.mode !== 'configured') return;
      try {
        await definition(prepared.id).validate(prepared.values!);
      } catch {
        throw new IntegrationFailure('validation_failed');
      }
    },
    async commit(
      trx: Transaction<DatabaseSchema>,
      actor: string,
      prepared: {
        id: string;
        mode: IntegrationMode;
        expected: number;
        values: IntegrationValues | null;
        changed: string[];
      },
    ) {
      const version = prepared.expected + 1;
      const values = {
        mode: prepared.mode,
        version,
        updated_at: sql<Date>`clock_timestamp()`,
        ciphertext:
          prepared.values === null ? null : vault.seal(prepared.id, version, prepared.values),
      };
      const saved =
        prepared.expected === 0
          ? await trx
              .insertInto('server_integrations')
              .values({ integration_id: prepared.id, ...values })
              .onConflict((c) => c.column('integration_id').doNothing())
              .returning('version')
              .executeTakeFirst()
          : await trx
              .updateTable('server_integrations')
              .set(values)
              .where('integration_id', '=', prepared.id)
              .where('version', '=', prepared.expected)
              .returning('version')
              .executeTakeFirst();
      if (!saved) throw new IntegrationFailure('precondition_failed');
      await trx
        .insertInto('server_integration_events')
        .values({
          actor_id: actor,
          integration_id: prepared.id,
          mode: prepared.mode,
          version,
          changed_fields: prepared.changed,
        })
        .execute();
      return metadata(trx, prepared.id);
    },
  };
}
export type IntegrationSettings = ReturnType<typeof createIntegrationSettings>;
