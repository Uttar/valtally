// tenancy-family: foundation
import type { Kysely } from 'kysely';
import type { DatabaseSchema } from '../database.js';
import { createAssetsService } from '../assets/service.js';
import { createAuditWriter } from '../audit/service.js';
import { requireUiLocale } from '../locales.js';
import { createSpacesService, type SpaceView } from './spaces.js';
import { issueLocalAgentToken, revokeLocalAgentTokens } from './personal-access-tokens.js';

export function requireLocalAgent(enabled: string | undefined): void {
  if (enabled !== '1') throw new Error('local_agent_disabled');
}

export function parseLocalSetup(args: readonly string[]) {
  const values = new Map<string, string>();
  const allowed = ['--name', '--currency', '--timezone', '--locale'];
  if (args.length % 2 !== 0) throw new Error('invalid_local_setup');
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]!;
    if (!allowed.includes(flag) || values.has(flag) || !args[index + 1])
      throw new Error('invalid_local_setup');
    values.set(flag, args[index + 1]!);
  }
  if (values.size === 0) return undefined;
  if (!['--currency', '--timezone', '--locale'].every((flag) => values.has(flag)))
    throw new Error('local_space_choices_required');
  return {
    name: values.get('--name'),
    baseAssetCode: values.get('--currency')!,
    timezone: values.get('--timezone')!,
    defaultLocale: requireUiLocale(values.get('--locale')!),
  };
}

/** Only invoked by the explicitly enabled Docker console command, never HTTP. */
export function createLocalAgentService(db: Kysely<DatabaseSchema>, masterKey: Buffer) {
  const spaces = createSpacesService({ db, assets: createAssetsService() });
  const audit = createAuditWriter();
  async function context() {
    const owner = await db
      .selectFrom('users')
      .select('id')
      .where('is_owner', '=', true)
      .executeTakeFirst();
    if (!owner) throw new Error('local_owner_required');
    const listed = await spaces.listForActor(owner.id, { limit: 2 });
    if (listed.spaces.length > 1 || listed.nextCursor) throw new Error('local_space_ambiguous');
    return { actorId: owner.id, space: listed.spaces[0] };
  }
  function sameChoices(space: SpaceView, choices: NonNullable<ReturnType<typeof parseLocalSetup>>) {
    return (
      (choices.name === undefined || space.name === choices.name) &&
      space.timezone === choices.timezone &&
      space.defaultLocale === choices.defaultLocale &&
      space.baseAsset.code === choices.baseAssetCode
    );
  }
  return {
    async setup(args: readonly string[]) {
      const choices = parseLocalSetup(args);
      const current = await context();
      if (current.space) {
        if (choices && !sameChoices(current.space, choices))
          throw new Error('local_space_choices_conflict');
        return { ok: true, space_id: current.space.id, created: false };
      }
      if (!choices) throw new Error('local_space_choices_required');
      const created = await spaces.create({ userId: current.actorId, ...choices });
      if (created.ok) return { ok: true, space_id: created.space.id, created: true };
      if (created.failure.kind === 'space_exists') {
        const winner = await context();
        if (winner.space && sameChoices(winner.space, choices))
          return { ok: true, space_id: winner.space.id, created: false };
      }
      throw new Error('local_space_setup_failed');
    },
    async grant() {
      const current = await context();
      if (!current.space) throw new Error('local_space_choices_required');
      const token = await issueLocalAgentToken(
        { db, masterKey, audit },
        {
          actorId: current.actorId,
          financialSpaceId: current.space.id,
        },
      );
      return { version: 1, space_id: current.space.id, credential: token.credential };
    },
    async revoke() {
      const current = await context();
      if (current.space)
        await revokeLocalAgentTokens(db, audit, {
          actorId: current.actorId,
          financialSpaceId: current.space.id,
        });
      return { ok: true };
    },
  };
}
