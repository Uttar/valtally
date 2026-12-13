import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { AuthenticatedSession } from '../access/sessions.js';
import { OperatorRefused, type createOperatorMonitoring } from '../access/operator-monitoring.js';
import { problemResponses } from './schemas.js';
import { sendProblem } from './problem.js';

const closed = { additionalProperties: false };
const instant = Type.String({ format: 'date-time' });
const nullableInstant = Type.Union([instant, Type.Null()]);
const nullableText = (maxLength: number) => Type.Union([Type.String({ maxLength }), Type.Null()]);
const count = Type.Integer({ minimum: 0 });
const registration = {
  registered: count,
  verified: count,
  new_7_days: count,
  new_30_days: count,
  admitted: count,
  unknown_registration: count,
};
const statisticsResponse = Type.Object(
  {
    statistics: Type.Union([
      Type.Null(),
      Type.Object(
        {
          counts: Type.Object(
            {
              ...registration,
              active_spaces: count,
              operations: count,
              accounts: count,
              financial_services: count,
              enabled_modules: count,
              bank_connections: count,
            },
            closed,
          ),
          started_at: instant,
          observed_at: instant,
        },
        closed,
      ),
    ]),
    access_expires_at: instant,
  },
  closed,
);
const user = Type.Object(
  {
    subject: Type.String({ minLength: 1, maxLength: 255 }),
    email: nullableText(320),
    name: nullableText(511),
    registered_at: nullableInstant,
    email_verified: Type.Boolean(),
    enabled: Type.Boolean(),
    internal: Type.Boolean(),
    user_id: Type.Union([Type.String({ format: 'uuid' }), Type.Null()]),
    first_app_entry_at: nullableInstant,
    last_app_login_at: nullableInstant,
    last_authenticated_request_at: nullableInstant,
    ui_locale: nullableText(32),
    has_space_membership: Type.Boolean(),
    usage: Type.Union([
      Type.Null(),
      Type.Object(
        {
          active_spaces: count,
          operations: count,
          accounts: count,
          financial_services: count,
          owned_spaces: count,
          owned_operations: count,
          owned_accounts: count,
          owned_financial_services: count,
          enabled_modules: count,
          bank_connections: count,
        },
        closed,
      ),
    ]),
  },
  closed,
);
export function registerOperatorMonitoring(
  server: FastifyInstance,
  options: {
    monitoring: ReturnType<typeof createOperatorMonitoring>;
    session(request: FastifyRequest): AuthenticatedSession | undefined;
  },
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  async function run<T>(reply: Parameters<typeof sendProblem>[0], action: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    try {
      return await action();
    } catch (error) {
      if (error instanceof OperatorRefused)
        return sendProblem(
          reply,
          error.code === 'not_found' ? 404 : error.code === 'authentication_required' ? 401 : 403,
          error.code,
        );
      return sendProblem(reply, 503, 'internal_error');
    }
  }
  routes.get(
    '/operator/access',
    {
      schema: {
        operationId: 'getOperatorAccess',
        tags: ['operator'],
        security: [{ sessionCookie: [] }],
        summary: 'Check live SaaS operator role and session validity.',
        description:
          'Optional hosted feature. Browser sessions only; local owners and PATs never grant operator authority. No directory data is returned.',
        response: {
          200: Type.Object({ access_expires_at: nullableInstant }, closed),
          ...problemResponses(401, 403, 404, 503),
        },
      },
    },
    async (request, reply) => run(reply, () => options.monitoring.access(options.session(request))),
  );
  routes.post(
    '/operator/users/search',
    {
      schema: {
        operationId: 'searchOperatorUsers',
        tags: ['operator'],
        security: [{ sessionCookie: [] }],
        summary: 'Look up one hosted account by exact ID or email.',
        description:
          'Browser session, same-origin CSRF and live operator role required. POST keeps email out of URLs. Exact email, identity subject or application user UUID lookup returns at most one profile without enumerating the directory. Empty searches and nonzero offsets return no profiles. Legacy cohort/status filters apply only to the found account. The summary is the saved all-account registration snapshot, or zeros before the first explicit statistics refresh; lookup never recalculates it. Usage is null before app admission. Owned-space financial counts exclude archived spaces/accounts/services, deleted operations and openings; edits count once. Existing member-space counters remain unchanged and must not be summed across accounts. Modules reflect effective account activation; saved bank connections are actor-owned and include expired/disconnected records. Up to 100 memberships per account and five seconds per database read; failures refuse partial results. Live role/session checks and minimized audit protect release of profile data. No financial values, search payloads or credentials are logged or persisted.',
        body: Type.Object(
          {
            search: Type.String({ maxLength: 320 }),
            offset: Type.Integer({ minimum: 0, maximum: 1000 }),
            cohort: Type.Union([Type.Literal('customers'), Type.Literal('all')]),
            status: Type.Union(
              (['all', 'verified', 'unverified', 'disabled', 'not_admitted'] as const).map((v) =>
                Type.Literal(v),
              ),
            ),
          },
          closed,
        ),
        response: {
          200: Type.Object(
            {
              users: Type.Array(user, { maxItems: 50 }),
              filtered_total: count,
              summary: Type.Object(registration, closed),
              observed_at: instant,
              access_expires_at: instant,
              next_offset: Type.Union([count, Type.Null()]),
            },
            closed,
          ),
          ...problemResponses(400, 401, 403, 404, 503),
        },
      },
    },
    async (request, reply) =>
      run(reply, () => options.monitoring.search(options.session(request), request.body)),
  );
  routes.get(
    '/operator/statistics',
    {
      schema: {
        operationId: 'getOperatorStatistics',
        tags: ['operator'],
        security: [{ sessionCookie: [] }],
        summary: 'Read saved all-account operator statistics without recalculation.',
        description:
          'Browser session and live operator role required. Returns null before the first explicit refresh. Saved counts include internal human accounts and exclude service accounts. Registration windows are relative to started_at; observed_at marks calculation completion. No directory enumeration or financial reads. Audited and no-store.',
        response: { 200: statisticsResponse, ...problemResponses(401, 403, 404, 503) },
      },
    },
    (request, reply) => run(reply, () => options.monitoring.statistics(options.session(request))),
  );
  routes.post(
    '/operator/statistics/refresh',
    {
      schema: {
        operationId: 'refreshOperatorStatistics',
        tags: ['operator'],
        security: [{ sessionCookie: [] }],
        summary: 'Recalculate and atomically save all-account operator statistics.',
        description:
          'Explicit browser-session action with same-origin CSRF and live operator checks. Reads at most 1,000 retained human provider accounts, in batches of at most 50 product actors; five seconds per database batch and a sixty-second calculation budget. Uses existing actor/space RLS and module-owned count readers. Each owned active space and its financial data count once; bank connections are actor-owned; enabled modules count account/module activations. Cross-provider/module reads are not a transactional historical snapshot. No profiles or financial values are persisted. Incomplete, expired, unauthorized, superseded or unaudited refreshes preserve the previous snapshot. No automatic scheduler or refresh-on-read.',
        response: { 200: statisticsResponse, ...problemResponses(400, 401, 403, 404, 503) },
      },
    },
    (request, reply) =>
      run(reply, () => options.monitoring.refreshStatistics(options.session(request))),
  );
}
