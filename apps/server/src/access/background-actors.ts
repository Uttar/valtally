// tenancy-family: background jobs
import type { Kysely } from 'kysely';
import type { DatabaseSchema } from '../database.js';

/** Discover identities only; every work item still uses current actor/space authority. */
export async function* backgroundActors(db: Kysely<DatabaseSchema>) {
  let cursor: string | undefined;
  do {
    const actors = await db
      .selectFrom('users')
      .select('id')
      .where('deleted_at', 'is', null)
      .$if(cursor !== undefined, (query) => query.where('id', '>', cursor!))
      .orderBy('id')
      .limit(50)
      .execute();
    for (const actor of actors) yield actor.id;
    cursor = actors.length === 50 ? actors.at(-1)!.id : undefined;
  } while (cursor !== undefined);
}
