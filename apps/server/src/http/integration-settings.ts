import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { AuthenticatedSession } from '../access/sessions.js';
import {
  IntegrationReauthentication,
  type IntegrationAdministration,
} from '../access/integration-administration.js';
import { IntegrationFailure } from '../access/integration-settings.js';
import { OperatorRefused } from '../access/operator-monitoring.js';
import { PreconditionHeadersSchema, problemResponses } from './schemas.js';
import { readPrecondition, versionTag } from './preconditions.js';
import { sendProblem } from './problem.js';

const closed = { additionalProperties: false };
const text = Type.String({ maxLength: 4096 });
const localized = Type.Object({ en: text, ru: text, fr: Type.Optional(text) }, closed);
const mode = Type.Union([
  Type.Literal('environment'),
  Type.Literal('configured'),
  Type.Literal('disabled'),
]);
const metadata = Type.Object(
  {
    id: text,
    name: localized,
    mode,
    version: Type.Integer({ minimum: 0 }),
    configured: Type.Boolean(),
    updated_at: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    fields: Type.Array(
      Type.Object(
        {
          key: text,
          label: localized,
          secret: Type.Boolean(),
          required: Type.Boolean(),
          options: Type.Array(text),
          value: Type.Union([text, Type.Null()]),
          configured: Type.Boolean(),
        },
        closed,
      ),
    ),
  },
  closed,
);
const description =
  'Installation-wide credentials. Browser session only: live SaaS operator or local instance owner. Secret values are never returned. Writes require recent authentication, origin/CSRF and If-Match. Configuration and minimized audit commit atomically. New provider operations read the saved revision; in-flight work may finish. No financial-space, PAT or MCP authority.';
export function registerIntegrationSettings(
  server: FastifyInstance,
  management: IntegrationAdministration,
  session: (request: FastifyRequest) => AuthenticatedSession | undefined,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  async function run<T>(reply: FastifyReply, action: () => Promise<T>) {
    reply.header('cache-control', 'no-store');
    try {
      return await action();
    } catch (error) {
      if (error instanceof OperatorRefused)
        return sendProblem(
          reply,
          error.code === 'authentication_required' ? 401 : error.code === 'not_found' ? 404 : 403,
          error.code,
        );
      if (error instanceof IntegrationReauthentication)
        return sendProblem(reply, 403, 'recent_authentication_required');
      if (error instanceof IntegrationFailure)
        return sendProblem(
          reply,
          error.code === 'precondition_failed' ? 412 : error.code === 'not_found' ? 404 : 422,
          error.code,
        );
      return sendProblem(reply, 503, 'internal_error');
    }
  }
  routes.get(
    '/server-integrations',
    {
      schema: {
        operationId: 'listServerIntegrations',
        tags: ['operator'],
        summary: 'Read safe server integration settings and credential presence.',
        description,
        security: [{ sessionCookie: [] }],
        response: {
          200: Type.Object({ integrations: Type.Array(metadata) }, closed),
          ...problemResponses(401, 403, 404, 503),
        },
      },
    },
    (request, reply) => run(reply, () => management.list(session(request))),
  );
  routes.put(
    '/server-integrations/:integration_id',
    {
      schema: {
        operationId: 'setServerIntegration',
        tags: ['operator'],
        summary: 'Replace, disable or reset one server integration configuration.',
        description: `${description} Omitted secret fields preserve the current value. Environment mode clears the stored override. Disabled mode preserves an existing stored configuration but prevents new provider calls.`,
        security: [{ sessionCookie: [] }],
        headers: PreconditionHeadersSchema,
        params: Type.Object(
          { integration_id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }) },
          closed,
        ),
        body: Type.Object(
          {
            mode,
            values: Type.Record(Type.String({ pattern: '^[a-z][a-z0-9_]{0,63}$' }), text, {
              maxProperties: 16,
            }),
          },
          closed,
        ),
        response: { 200: metadata, ...problemResponses(400, 401, 403, 404, 412, 422, 428, 503) },
      },
    },
    (request, reply) =>
      run(reply, async () => {
        const actor = session(request);
        if (!actor) throw new OperatorRefused('authentication_required');
        const expected = readPrecondition(request.headers['if-match']);
        if (expected.kind !== 'version')
          return sendProblem(
            reply,
            expected.kind === 'absent' ? 428 : 412,
            expected.kind === 'absent' ? 'precondition_required' : 'precondition_failed',
          );
        const result = await management.write(
          actor,
          request.params.integration_id,
          request.body,
          expected.version,
        );
        return reply.header('etag', versionTag(result.version)).send(result);
      }),
  );
}
