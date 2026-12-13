import { readFile } from 'node:fs/promises';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { InjectOptions, LightMyRequestResponse } from 'fastify';

import { refreshSetupAuthority } from '../../src/access/setup-authority.js';
import { createMigrationDatabase } from '../../src/database.js';
import { CSRF_COOKIE, CSRF_HEADER, SESSION_COOKIE } from '../../src/http/cookies.js';
import { loadMigrationCatalog } from '../../src/migration/catalog.js';
import { migrateToLatest } from '../../src/migration/runner.js';
import { productionMigrationsDirectory } from './helpers/fixtures.js';
import { createTestDatabase, withSuperuser, type TestDatabase } from './helpers/postgres.js';
import { startTestServer, type TestServerFixture } from './helpers/server.js';

/**
 * Onboarding over the public contract: the owner states an interface language and
 * creates the one financial space, whose timezone, base reporting asset, and default
 * locale are three independent settings.
 */

const discardDatabaseErrors = { error() {} };

const ORIGIN = 'https://valtally.test';
const HOST = 'valtally.test';
const USERNAME = 'owner';
const PASSWORD = 'synthetic-owner-passphrase';

let database: TestDatabase;
let fixture: TestServerFixture;

beforeEach(async () => {
  database = await createTestDatabase();
  const migration = createMigrationDatabase(database.migrationUrl, discardDatabaseErrors);
  try {
    await migrateToLatest(
      migration.db,
      await loadMigrationCatalog(productionMigrationsDirectory()),
    );
  } finally {
    await migration.close();
  }
  fixture = await startTestServer({ database });
});

afterEach(async () => {
  await fixture.close();
  await database.drop();
});

function cookiesOf(response: LightMyRequestResponse): Record<string, string> {
  const jar: Record<string, string> = {};
  for (const cookie of response.cookies) {
    jar[cookie.name] = cookie.value;
  }
  return jar;
}

async function request(options: InjectOptions): Promise<LightMyRequestResponse> {
  return fixture.server.inject({ ...options, headers: { host: HOST, ...options.headers } });
}

interface Established {
  readonly session: string;
  readonly csrf: string;
  readonly csrfCookie: string;
}

async function bootstrapOwner(): Promise<Established> {
  const opened = await request({ method: 'GET', url: '/api/v1/auth/session' });
  await refreshSetupAuthority(fixture.runtime.db, fixture.setupSecretPath);
  const secret = (await readFile(fixture.setupSecretPath, 'utf8')).trim();

  const response = await request({
    method: 'POST',
    url: '/api/v1/setup/owner',
    headers: { origin: ORIGIN, [CSRF_HEADER]: opened.json<{ csrf_token: string }>().csrf_token },
    cookies: cookiesOf(opened),
    payload: { username: USERNAME, password: PASSWORD, setup_secret: secret },
  });
  const issued = cookiesOf(response);
  return {
    session: issued[SESSION_COOKIE] ?? '',
    csrf: response.json<{ csrf_token: string }>().csrf_token,
    csrfCookie: issued[CSRF_COOKIE] ?? '',
  };
}

function asOwner(
  established: Established,
  options: InjectOptions,
): Promise<LightMyRequestResponse> {
  const stateChanging = options.method !== undefined && options.method !== 'GET';
  return request({
    ...options,
    cookies: { [SESSION_COOKIE]: established.session, [CSRF_COOKIE]: established.csrfCookie },
    headers: {
      ...(stateChanging ? { origin: ORIGIN, [CSRF_HEADER]: established.csrf } : {}),
      ...options.headers,
    },
  });
}

/** The current preference together with the precondition tag that represents it. */
async function readPreferences(
  established: Established,
): Promise<{ readonly tag: string; readonly uiLocale: string | null }> {
  const response = await asOwner(established, { method: 'GET', url: '/api/v1/preferences' });
  return {
    tag: String(response.headers['etag'] ?? ''),
    uiLocale: response.json<{ ui_locale: string | null }>().ui_locale,
  };
}

function statePreference(
  established: Established,
  uiLocale: string | null,
  tag: string,
): Promise<LightMyRequestResponse> {
  return asOwner(established, {
    method: 'PUT',
    url: '/api/v1/preferences',
    headers: { 'if-match': tag },
    payload: { ui_locale: uiLocale },
  });
}

/** A space whose language, timezone, and reporting currency deliberately disagree. */
const SPACE = {
  name: 'Household',
  timezone: 'Pacific/Auckland',
  default_locale: 'ru',
  base_asset: { code: 'RUB' },
};

interface SpaceView {
  readonly id: string;
  readonly name: string;
  readonly timezone: string;
  readonly default_locale: string;
  readonly created_at: string;
  readonly base_asset: {
    readonly id: string;
    readonly code: string;
    readonly kind: string;
    readonly decimal_places: number;
    readonly display_precision: number;
  };
}

async function createSpace(
  established: Established,
  payload: Record<string, unknown> = SPACE,
): Promise<LightMyRequestResponse> {
  return asOwner(established, { method: 'POST', url: '/api/v1/spaces', payload });
}

describe('unnamed onboarding', () => {
  it.each(['en', 'ru', 'fr'])('provisions a new account with EUR, Paris and %s', async (locale) => {
    const established = await bootstrapOwner();
    const before = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });
    expect(before.json()).toEqual({ spaces: [], next_cursor: null });
    const payload = {
      timezone: 'Europe/Paris',
      default_locale: locale,
      base_asset: { code: 'EUR' },
    };
    const response = await createSpace(established, payload);
    expect(response.statusCode).toBe(201);
    const created = response.json<SpaceView>();
    expect(created).toMatchObject({
      timezone: payload.timezone,
      default_locale: locale,
      base_asset: { code: 'EUR' },
    });
    const listed = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });
    expect(listed.json<{ spaces: SpaceView[] }>().spaces).toEqual([created]);
    const categories = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM categories WHERE financial_space_id = $1',
        [created.id],
      ),
    );
    expect(categories.rows).toEqual([{ count: '58' }]);
    expect((await createSpace(established, payload)).statusCode).toBe(409);
  });

  it('creates and reads the actor-owned space without a legacy name', async () => {
    const established = await bootstrapOwner();
    const response = await createSpace(established, {
      timezone: SPACE.timezone,
      default_locale: SPACE.default_locale,
      base_asset: SPACE.base_asset,
    });
    expect(response.statusCode).toBe(201);
    const created = response.json<SpaceView>();
    const listed = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });
    expect(listed.statusCode).toBe(200);
    expect(listed.json<{ spaces: SpaceView[] }>().spaces).toEqual([created]);
    const duplicate = await createSpace(established, {
      timezone: SPACE.timezone,
      default_locale: SPACE.default_locale,
      base_asset: SPACE.base_asset,
    });
    expect(duplicate.statusCode).toBe(409);
  });
});

describe('GET /api/v1/preferences', () => {
  it('refuses an anonymous caller', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/preferences' });

    expect(response.statusCode).toBe(401);
    expect(response.json<{ code: string }>().code).toBe('authentication_required');
  });

  it('reports no stated interface language until the owner states one', async () => {
    const established = await bootstrapOwner();

    const response = await asOwner(established, { method: 'GET', url: '/api/v1/preferences' });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ ui_locale: string | null }>().ui_locale).toBeNull();
  });

  it('offers a strong precondition tag, including for the state where none is stated', async () => {
    const established = await bootstrapOwner();

    const before = await readPreferences(established);
    await statePreference(established, 'ru', before.tag);
    const after = await readPreferences(established);

    // Strong: no weak `W/` prefix, because this represents the exact current state.
    expect(before.tag).toMatch(/^"[^"]+"$/);
    expect(after.tag).toMatch(/^"[^"]+"$/);
    expect(after.tag).not.toBe(before.tag);
  });
});

describe('PUT /api/v1/preferences', () => {
  it('stores the interface language the owner chose', async () => {
    const established = await bootstrapOwner();
    const before = await readPreferences(established);

    const stored = await statePreference(established, 'ru', before.tag);
    const read = await readPreferences(established);

    expect(stored.statusCode).toBe(200);
    expect(stored.json<{ ui_locale: string }>().ui_locale).toBe('ru');
    expect(read.uiLocale).toBe('ru');
  });

  it('clears the preference, which is how the browser language takes over again', async () => {
    const established = await bootstrapOwner();
    const before = await readPreferences(established);
    await statePreference(established, 'ru', before.tag);
    const stated = await readPreferences(established);

    const cleared = await statePreference(established, null, stated.tag);

    expect(cleared.statusCode).toBe(200);
    expect(cleared.json<{ ui_locale: string | null }>().ui_locale).toBeNull();
  });

  it('refuses a change that states no precondition at all', async () => {
    const established = await bootstrapOwner();

    const response = await asOwner(established, {
      method: 'PUT',
      url: '/api/v1/preferences',
      payload: { ui_locale: 'ru' },
    });

    expect(response.statusCode).toBe(428);
    expect(response.json<{ code: string }>().code).toBe('precondition_required');
  });

  it('refuses a change against a precondition that is no longer current', async () => {
    const established = await bootstrapOwner();
    const stale = await readPreferences(established);
    await statePreference(established, 'ru', stale.tag);

    const response = await statePreference(established, 'en', stale.tag);

    expect(response.statusCode).toBe(412);
    expect(response.json<{ code: string }>().code).toBe('precondition_failed');
    const current = await readPreferences(established);
    expect(current.uiLocale).toBe('ru');
  });

  it('refuses a leading-zero alias for the current tag without changing the preference', async () => {
    const established = await bootstrapOwner();
    const absent = await readPreferences(established);
    await statePreference(established, 'ru', absent.tag);
    const current = await readPreferences(established);
    expect(current).toEqual({ tag: '"1"', uiLocale: 'ru' });

    const response = await statePreference(established, 'en', '"01"');

    expect(response.statusCode).toBe(412);
    expect(response.json<{ code: string }>().code).toBe('precondition_failed');
    expect(await readPreferences(established)).toEqual(current);
  });

  it('refuses a stale precondition even once the state matches what it named again', async () => {
    const established = await bootstrapOwner();
    const start = await readPreferences(established);
    await statePreference(established, 'ru', start.tag);
    const stated = await readPreferences(established);

    // Clear it, then state the very same locale again. The visible state is now what it
    // was when `stated.tag` was issued, but two changes have happened since.
    const cleared = await readPreferences(established);
    await statePreference(established, null, cleared.tag);
    const emptied = await readPreferences(established);
    await statePreference(established, 'ru', emptied.tag);

    const response = await statePreference(established, 'en', stated.tag);

    expect(response.statusCode).toBe(412);
    const current = await readPreferences(established);
    expect(current.uiLocale).toBe('ru');
  });

  it('lets exactly one of two simultaneous changes through', async () => {
    const established = await bootstrapOwner();
    const shared = await readPreferences(established);

    const [first, second] = await Promise.all([
      statePreference(established, 'ru', shared.tag),
      statePreference(established, 'en', shared.tag),
    ]);

    expect([first.statusCode, second.statusCode].sort((a, b) => a - b)).toEqual([200, 412]);
  });

  it('refuses a locale this release does not ship', async () => {
    const established = await bootstrapOwner();
    const current = await readPreferences(established);

    const response = await statePreference(established, 'de', current.tag);

    expect(response.statusCode).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('malformed_request');
  });

  it('refuses a development-only pseudolocale, which is never an account setting', async () => {
    const established = await bootstrapOwner();
    const current = await readPreferences(established);

    const response = await statePreference(established, 'en-XA', current.tag);

    expect(response.statusCode).toBe(400);
  });
});

describe('POST /api/v1/spaces', () => {
  it('creates the agreed two-level category template once in the new space', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);
    expect(created.statusCode).toBe(201);
    const spaceId = created.json<SpaceView>().id;
    const categories = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{
        name: string;
        parent_name: string | null;
        direction: string;
        template_code: string;
        icon: string;
      }>(
        `SELECT c.name, p.name AS parent_name, c.direction, c.template_code, c.icon
         FROM public.categories c
         LEFT JOIN public.categories p ON p.financial_space_id = c.financial_space_id AND p.id = c.parent_id
         WHERE c.financial_space_id = $1 ORDER BY c.sort_order`,
        [spaceId],
      ),
    );
    const grouped = new Map<string, string[]>();
    for (const row of categories.rows.filter((row) => row.direction === 'expense')) {
      if (row.parent_name === null) grouped.set(row.name, []);
      else grouped.get(row.parent_name)?.push(row.name);
    }
    expect([...grouped]).toEqual([
      ['Жильё', ['Аренда', 'Коммунальные услуги', 'Ремонт', 'Содержание']],
      ['Еда', ['Продукты', 'Кафе', 'Рестораны', 'Доставка еды']],
      ['Транспорт', ['Общественный транспорт', 'Такси', 'Автомобиль']],
      ['Покупки', ['Одежда', 'Обувь', 'Техника']],
      ['Быт', ['Товары для дома']],
      ['Здоровье', ['Врачи', 'Анализы', 'Лекарства', 'Спорт']],
      ['Связь', ['Мобильная связь', 'Интернет']],
      ['Сервисы', ['Подписки']],
      ['Досуг', ['Развлечения', 'Хобби']],
      ['Поездки', ['Путешествия']],
      ['Семья', ['Дети', 'Питомцы']],
      ['Образование', ['Обучение']],
      ['Обязательные платежи', ['Налоги', 'Страхование', 'Банковские комиссии', 'Проценты']],
      ['Подарки', ['Подарки']],
      ['Помощь', ['Благотворительность']],
      ['Прочее', ['Прочие расходы']],
    ]);
    expect(
      categories.rows.filter((row) => row.direction === 'income').map((row) => row.name),
    ).toEqual([
      'Доходы',
      'Зарплата',
      'Подработка и бизнес',
      'Проценты и дивиденды',
      'Пособия и выплаты',
      'Подарки',
      'Прочее',
    ]);
    expect(categories.rows).toHaveLength(58);
    expect(
      categories.rows.every((row) => typeof row.icon === 'string' && row.icon.length > 0),
    ).toBe(true);
    expect(categories.rows.find((row) => row.template_code === 'expense_trips_travel')?.icon).toBe(
      'travel',
    );
    expect(
      categories.rows.find((row) => row.template_code === 'income_income_income_gifts')?.icon,
    ).toBe('gift');
    expect(new Set(categories.rows.map((row) => row.template_code)).size).toBe(58);
    const auditResults = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ matched: string; correlations: string }>(
        `SELECT count(*)::text AS matched, count(DISTINCT m.id)::text AS correlations
         FROM public.categories c
         JOIN public.audit_events a
           ON a.financial_space_id = c.financial_space_id AND a.target_id = c.id
           AND a.action = 'category.created' AND a.target_type = 'category'
         JOIN public.mutation_results m
           ON m.financial_space_id = a.financial_space_id AND m.id = a.correlation_id
           AND m.actor_id = a.actor_id AND m.operation_id = 'createCategory'
           AND m.result_resource_type = 'category' AND m.result_resource_id = c.id
         WHERE c.financial_space_id = $1`,
        [spaceId],
      ),
    );
    expect(auditResults.rows).toEqual([{ matched: '58', correlations: '58' }]);
    expect((await createSpace(established)).statusCode).toBe(409);
    const count = await withSuperuser(database.superuserUrl, (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.categories WHERE financial_space_id = $1',
        [spaceId],
      ),
    );
    expect(count.rows[0]?.count).toBe('58');
  });

  it('keeps default-category provisioning keys separate from public category creation', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);
    expect(created.statusCode).toBe(201);
    const spaceId = created.json<SpaceView>().id;
    const command = {
      method: 'POST' as const,
      url: `/api/v1/spaces/${spaceId}/categories`,
      headers: { 'idempotency-key': 'default-category:expense_housing' },
      payload: { name: 'Synthetic public category', direction: 'expense' },
    };
    const saved = await asOwner(established, command);
    expect(saved.statusCode).toBe(201);
    expect((await asOwner(established, command)).json()).toEqual(saved.json());
  });

  it.each(['mutation_results', 'audit_events'] as const)(
    'rolls back the whole new space when default-category %s insertion fails',
    async (table) => {
      const established = await bootstrapOwner();
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(`
          CREATE FUNCTION public.reject_default_category() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF TG_TABLE_NAME = 'audit_events' OR EXISTS (
              SELECT 1 FROM public.mutation_results
              WHERE financial_space_id = NEW.financial_space_id
            ) THEN
              RAISE EXCEPTION 'synthetic default-category failure';
            END IF;
            RETURN NEW;
          END $$;
          CREATE TRIGGER reject_default_category BEFORE INSERT ON public.${table}
          FOR EACH ROW EXECUTE FUNCTION public.reject_default_category();
        `),
      );
      expect((await createSpace(established)).statusCode).toBe(500);
      const counts = await withSuperuser(database.superuserUrl, (client) =>
        client.query<{
          spaces: string;
          members: string;
          assets: string;
          categories: string;
          results: string;
          audits: string;
          outbox: string;
        }>(`
          SELECT
            (SELECT count(*)::text FROM public.financial_spaces) AS spaces,
            (SELECT count(*)::text FROM public.financial_space_members) AS members,
            (SELECT count(*)::text FROM public.assets) AS assets,
            (SELECT count(*)::text FROM public.categories) AS categories,
            (SELECT count(*)::text FROM public.mutation_results) AS results,
            (SELECT count(*)::text FROM public.audit_events WHERE financial_space_id IS NOT NULL) AS audits,
            (SELECT count(*)::text FROM public.outbox_events) AS outbox
        `),
      );
      expect(counts.rows).toEqual([
        {
          spaces: '0',
          members: '0',
          assets: '0',
          categories: '0',
          results: '0',
          audits: '0',
          outbox: '0',
        },
      ]);
      await withSuperuser(database.superuserUrl, (client) =>
        client.query(`DROP TRIGGER reject_default_category ON public.${table};
          DROP FUNCTION public.reject_default_category();`),
      );
      expect((await createSpace(established)).statusCode).toBe(201);
    },
  );

  it('uses English template labels when the new space defaults to English', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established, { ...SPACE, default_locale: 'en' });
    expect(created.statusCode).toBe(201);
    const listed = await asOwner(established, {
      method: 'GET',
      url: `/api/v1/spaces/${created.json<SpaceView>().id}/categories?limit=100`,
    });
    expect(listed.statusCode).toBe(200);
    const names = listed
      .json<{ categories: { name: string }[] }>()
      .categories.map((row) => row.name);
    expect(names).toHaveLength(58);
    expect(names).toContain('Housing');
    expect(names).toContain('Groceries');
    expect(names).toContain('Salary');
    expect(names).not.toContain('Жильё');
  });

  it('refuses an anonymous caller', async () => {
    const response = await request({
      method: 'POST',
      url: '/api/v1/spaces',
      headers: { origin: ORIGIN },
      payload: SPACE,
    });

    expect([401, 403]).toContain(response.statusCode);
  });

  it('creates the space with its language, timezone, and reporting asset independent', async () => {
    const established = await bootstrapOwner();

    const response = await createSpace(established);

    expect(response.statusCode).toBe(201);
    const space = response.json<SpaceView>();
    expect(space.name).toBe('Household');
    expect(space.timezone).toBe('Pacific/Auckland');
    expect(space.default_locale).toBe('ru');
    expect(space.base_asset.code).toBe('RUB');
    expect(space.base_asset.kind).toBe('fiat');
  });

  it('preserves the name exactly through creation and a subsequent read', async () => {
    const established = await bootstrapOwner();
    const exactName = '  Synthetic household  ';

    const response = await createSpace(established, { ...SPACE, name: exactName });

    expect(response.statusCode).toBe(201);
    const created = response.json<SpaceView>();
    expect(created.name).toBe(exactName);

    const read = await asOwner(established, {
      method: 'GET',
      url: `/api/v1/spaces/${created.id}`,
    });
    expect(read.statusCode).toBe(200);
    expect(read.json<SpaceView>().name).toBe(exactName);
  });

  it('takes the reporting asset precision from the currency, not from the caller', async () => {
    const established = await bootstrapOwner();

    const response = await createSpace(established, { ...SPACE, base_asset: { code: 'JPY' } });

    const space = response.json<SpaceView>();
    // The yen has no minor unit; the rouble has two. Neither number is in the request.
    expect(space.base_asset.decimal_places).toBe(0);
    expect(space.base_asset.display_precision).toBe(0);
  });

  it('records the owner as a member of the space it created', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);

    const members = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.financial_space_members WHERE financial_space_id = $1',
        [created.json<SpaceView>().id],
      ),
    );

    expect(members.rows[0]?.count).toBe('1');
  });

  it('creates the base asset through the assets module, inside the same space', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);
    const space = created.json<SpaceView>();

    const asset = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ financial_space_id: string; kind: string }>(
        'SELECT financial_space_id, kind FROM public.assets WHERE id = $1',
        [space.base_asset.id],
      ),
    );

    expect(asset.rows[0]).toEqual({ financial_space_id: space.id, kind: 'fiat' });
  });

  it('refuses a second space and leaves no partial rows behind', async () => {
    const established = await bootstrapOwner();
    await createSpace(established);

    const second = await createSpace(established, { ...SPACE, base_asset: { code: 'USD' } });

    expect(second.statusCode).toBe(409);
    expect(second.json<{ code: string }>().code).toBe('space_exists');
    const assets = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ count: string }>('SELECT count(*)::text AS count FROM public.assets'),
    );
    expect(assets.rows[0]?.count).toBe('1');
  });

  it('refuses two simultaneous attempts to create the first space', async () => {
    const established = await bootstrapOwner();

    const [first, second] = await Promise.all([
      createSpace(established),
      createSpace(established, { ...SPACE, base_asset: { code: 'USD' } }),
    ]);

    expect([first.statusCode, second.statusCode].sort((a, b) => a - b)).toEqual([201, 409]);
    const spaces = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.financial_spaces',
      ),
    );
    expect(spaces.rows[0]?.count).toBe('1');
  });

  it.each([
    ['an unknown timezone', { timezone: 'Mars/Olympus' }, '/timezone'],
    ['an unknown currency', { base_asset: { code: 'ZZZ' } }, '/base_asset/code'],
    ['a blank name', { name: '   ' }, '/name'],
  ])('refuses %s with a field pointer and no partial rows', async (_case, patch, pointer) => {
    const established = await bootstrapOwner();

    const response = await createSpace(established, { ...SPACE, ...patch });

    expect(response.statusCode).toBe(422);
    const problem = response.json<{ code: string; errors: { pointer: string }[] }>();
    expect(problem.code).toBe('validation_failed');
    expect(problem.errors.map((issue) => issue.pointer)).toEqual([pointer]);
    const spaces = await withSuperuser(database.superuserUrl, async (client) =>
      client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM public.financial_spaces',
      ),
    );
    expect(spaces.rows[0]?.count).toBe('0');
  });

  it('refuses a crypto base reporting asset, because the reporting asset is fiat', async () => {
    const established = await bootstrapOwner();

    const response = await createSpace(established, { ...SPACE, base_asset: { code: 'BTC' } });

    expect(response.statusCode).toBe(422);
    expect(response.json<{ errors: { pointer: string }[] }>().errors[0]?.pointer).toBe(
      '/base_asset/code',
    );
  });
});

describe('GET /api/v1/spaces', () => {
  it('reports no space before onboarding, which is what sends the owner to it', async () => {
    const established = await bootstrapOwner();

    const response = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });

    expect(response.statusCode).toBe(200);
    expect(response.json<{ spaces: SpaceView[] }>().spaces).toEqual([]);
  });

  it('reports the space the owner belongs to, with its base reporting asset', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);

    const response = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });

    const { spaces } = response.json<{ spaces: SpaceView[] }>();
    expect(spaces).toHaveLength(1);
    expect(spaces[0]?.id).toBe(created.json<SpaceView>().id);
    expect(spaces[0]?.base_asset.code).toBe('RUB');
    expect(spaces[0]?.timezone).toBe('Pacific/Auckland');
  });

  it('reports a terminal cursor when the whole list fits on one page', async () => {
    const established = await bootstrapOwner();
    await createSpace(established);

    const response = await asOwner(established, { method: 'GET', url: '/api/v1/spaces' });

    const page = response.json<{ spaces: SpaceView[]; next_cursor: string | null }>();
    expect(page.spaces).toHaveLength(1);
    expect(page.next_cursor).toBeNull();
  });

  it('returns nothing after a cursor that has already passed the last space', async () => {
    const established = await bootstrapOwner();
    const created = await createSpace(established);

    const response = await asOwner(established, {
      method: 'GET',
      url: `/api/v1/spaces?cursor=${created.json<SpaceView>().id}`,
    });

    const page = response.json<{ spaces: SpaceView[]; next_cursor: string | null }>();
    expect(page.spaces).toEqual([]);
    expect(page.next_cursor).toBeNull();
  });

  it('refuses a page size outside the published limit', async () => {
    const established = await bootstrapOwner();

    const tooLarge = await asOwner(established, { method: 'GET', url: '/api/v1/spaces?limit=201' });
    const tooSmall = await asOwner(established, { method: 'GET', url: '/api/v1/spaces?limit=0' });

    expect([tooLarge.statusCode, tooSmall.statusCode]).toEqual([400, 400]);
  });

  it('refuses an anonymous caller', async () => {
    const response = await request({ method: 'GET', url: '/api/v1/spaces' });

    expect(response.statusCode).toBe(401);
  });
});

it('saves report presets under preference CAS, preserves omission, and clears explicitly', async () => {
  const owner = await bootstrapOwner();
  const initial = await readPreferences(owner);
  const preset = {
    id: '00000000-0000-4000-8000-000000000021',
    space_id: '00000000-0000-4000-8000-000000000022',
    name: 'Monthly household',
    period: 'month',
    filters: {},
  };
  const saved = await asOwner(owner, {
    method: 'PUT',
    url: '/api/v1/preferences',
    headers: { 'if-match': initial.tag },
    payload: { ui_locale: 'en', report_presets: [preset] },
  });
  expect(saved.statusCode).toBe(200);
  expect(saved.json()).toMatchObject({ report_presets: [preset] });
  expect(
    (
      await asOwner(owner, {
        method: 'PUT',
        url: '/api/v1/preferences',
        headers: { 'if-match': initial.tag },
        payload: { ui_locale: 'en', report_presets: [] },
      })
    ).statusCode,
  ).toBe(412);
  const changed = await statePreference(owner, 'ru', String(saved.headers.etag));
  expect(changed.json()).toMatchObject({ report_presets: [preset] });
  const clear = await asOwner(owner, {
    method: 'PUT',
    url: '/api/v1/preferences',
    headers: { 'if-match': String(changed.headers.etag) },
    payload: { ui_locale: 'ru', report_presets: [] },
  });
  expect(clear.json()).toMatchObject({ report_presets: [] });
});
