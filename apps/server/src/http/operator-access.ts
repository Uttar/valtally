import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { AuthenticatedSession } from '../access/sessions.js';
import { OperatorRefused } from '../access/operator-monitoring.js';
import { AccessVersionConflict, type createOperatorAccess } from '../access/operator-access.js';
import { PreconditionHeadersSchema, problemResponses } from './schemas.js';
import { readPrecondition, versionTag } from './preconditions.js';
import { sendProblem } from './problem.js';

const closed = { additionalProperties: false };
const version = Type.Integer({ minimum: 0 });
const pluginId = Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' });
const userId = Type.String({ format: 'uuid' });
const policy = { requires_pro: Type.Boolean(), restricted: Type.Boolean(), version };
const expiry = Type.Union([Type.String({ format: 'date-time' }), Type.Null()]);
const grantBody = Type.Object(
  {
    enabled: Type.Boolean(),
    duration_months: Type.Optional(
      Type.Union([Type.Integer({ minimum: 1, maximum: 120 }), Type.Null()]),
    ),
  },
  closed,
);
const proGrant = Type.Object({ enabled: Type.Boolean(), version, expires_at: expiry }, closed);
const pluginGrant = Type.Object({ allowed: Type.Boolean(), version }, closed);
const security = [{ sessionCookie: [] }];
const description =
  'Hosted operator session and live operator role required. Writes also require same-origin CSRF and If-Match with the last returned version. Changes and their minimized audit commit atomically; stale writes return 412. No identity-provider or payment-provider mutation.';
const failures = problemResponses(400, 401, 403, 404, 412, 428, 503);

export function registerOperatorAccess(
  server: FastifyInstance,
  options: {
    management: ReturnType<typeof createOperatorAccess>;
    session(request: FastifyRequest): AuthenticatedSession | undefined;
  },
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  async function run<T>(reply: FastifyReply, action: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    try {
      return await action();
    } catch (error) {
      if (error instanceof AccessVersionConflict)
        return sendProblem(reply, 412, 'precondition_failed');
      if (error instanceof OperatorRefused)
        return sendProblem(
          reply,
          error.code === 'not_found' ? 404 : error.code === 'authentication_required' ? 401 : 403,
          error.code,
        );
      return sendProblem(reply, 503, 'internal_error');
    }
  }
  function mutate<T extends { version: number }>(
    request: FastifyRequest,
    reply: FastifyReply,
    action: (session: AuthenticatedSession, version: number) => Promise<T>,
  ) {
    return run(reply, async () => {
      const session = options.session(request);
      if (!session) throw new OperatorRefused('authentication_required');
      const condition = readPrecondition(request.headers['if-match']);
      if (condition.kind !== 'version')
        return sendProblem(
          reply,
          condition.kind === 'absent' ? 428 : 412,
          condition.kind === 'absent' ? 'precondition_required' : 'precondition_failed',
        );
      const result = await action(session, condition.version);
      return reply.header('etag', versionTag(result.version)).send(result);
    });
  }
  routes.get(
    '/operator/plugins',
    {
      schema: {
        operationId: 'listOperatorPluginPolicies',
        tags: ['operator'],
        security,
        summary: 'List installed plugin access policies.',
        description,
        response: {
          200: Type.Object(
            {
              plugins: Type.Array(
                Type.Object({ id: pluginId, name: Type.String(), ...policy }, closed),
              ),
            },
            closed,
          ),
          ...failures,
        },
      },
    },
    (request, reply) => run(reply, () => options.management.policies(options.session(request))),
  );
  routes.get(
    '/operator/users/:user_id/access',
    {
      schema: {
        operationId: 'getOperatorAccountAccess',
        tags: ['operator'],
        security,
        summary: 'Read an admitted account’s Pro grant and plugin permissions.',
        description,
        params: Type.Object({ user_id: userId }, closed),
        response: {
          200: Type.Object(
            {
              pro: Type.Boolean(),
              paid_pro: Type.Boolean(),
              pro_grant: proGrant,
              plugins: Type.Array(
                Type.Object(
                  {
                    id: pluginId,
                    name: Type.String(),
                    ...policy,
                    available: Type.Boolean(),
                    access_reason: Type.Union([
                      Type.Literal('restricted'),
                      Type.Literal('pro_required'),
                      Type.Null(),
                    ]),
                    grant: pluginGrant,
                  },
                  closed,
                ),
              ),
            },
            closed,
          ),
          ...failures,
        },
      },
    },
    (request, reply) =>
      run(reply, () =>
        options.management.account(options.session(request), request.params.user_id),
      ),
  );
  routes.get(
    '/operator/spaces/:space_id/pro',
    {
      schema: {
        operationId: 'getOperatorSpacePro',
        summary: 'Read the optional Pro grant for one financial space.',
        tags: ['operator'],
        security,
        description,
        params: Type.Object({ space_id: userId }, closed),
        response: { 200: proGrant, ...failures },
      },
    },
    (request, reply) =>
      run(reply, async () => {
        const result = await options.management.spacePro(
          options.session(request),
          request.params.space_id,
        );
        return reply.header('etag', versionTag(result.version)).send(result);
      }),
  );
  routes.put(
    '/operator/spaces/:space_id/pro',
    {
      schema: {
        operationId: 'setOperatorSpacePro',
        summary: 'Update the optional Pro grant for one financial space.',
        tags: ['operator'],
        security,
        description,
        params: Type.Object({ space_id: userId }, closed),
        headers: PreconditionHeadersSchema,
        body: grantBody,
        response: { 200: proGrant, ...failures },
      },
    },
    (request, reply) =>
      mutate(request, reply, (session, expected) =>
        options.management.setSpacePro(
          session,
          request.params.space_id,
          request.body.enabled,
          expected,
          request.body.duration_months,
        ),
      ),
  );
  routes.put(
    '/operator/users/:user_id/pro',
    {
      schema: {
        operationId: 'setOperatorAccountPro',
        tags: ['operator'],
        security,
        summary: 'Grant or revoke permanent or time-limited complimentary Pro.',
        description: `${description} Revocation preserves any active paid Pro subscription.`,
        headers: PreconditionHeadersSchema,
        params: Type.Object({ user_id: userId }, closed),
        body: grantBody,
        response: { 200: proGrant, ...failures },
      },
    },
    (request, reply) =>
      mutate(request, reply, (session, expected) =>
        options.management.setPro(
          session,
          request.params.user_id,
          request.body.enabled,
          expected,
          request.body.duration_months,
        ),
      ),
  );
  routes.put(
    '/operator/plugins/:plugin_id',
    {
      schema: {
        operationId: 'setOperatorPluginPolicy',
        tags: ['operator'],
        security,
        summary: 'Configure Pro membership and account restriction for an installed plugin.',
        description: `${description} A restricted Pro plugin requires BOTH Pro and an explicit account grant. Existing activation preferences and data are preserved.`,
        headers: PreconditionHeadersSchema,
        params: Type.Object({ plugin_id: pluginId }, closed),
        body: Type.Object({ requires_pro: Type.Boolean(), restricted: Type.Boolean() }, closed),
        response: { 200: Type.Object(policy, closed), ...failures },
      },
    },
    (request, reply) =>
      mutate(request, reply, (session, expected) =>
        options.management.setPolicy(session, request.params.plugin_id, request.body, expected),
      ),
  );
  routes.put(
    '/operator/users/:user_id/plugins/:plugin_id',
    {
      schema: {
        operationId: 'setOperatorAccountPluginGrant',
        tags: ['operator'],
        security,
        summary: 'Allow or deny an account on a restricted plugin’s allowlist.',
        description,
        headers: PreconditionHeadersSchema,
        params: Type.Object({ user_id: userId, plugin_id: pluginId }, closed),
        body: Type.Object({ allowed: Type.Boolean() }, closed),
        response: { 200: pluginGrant, ...failures },
      },
    },
    (request, reply) =>
      mutate(request, reply, (session, expected) =>
        options.management.setGrant(
          session,
          request.params.user_id,
          request.params.plugin_id,
          request.body.allowed,
          expected,
        ),
      ),
  );
}
