import type { BillingService } from '../access/billing.js';
import { pluginAvailability, type PluginAccessService } from '../access/plugin-access.js';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PluginPreferencesService } from '../access/plugin-preferences.js';
import { activation } from '../plugins/activation.js';
import { pluginSurfaces } from '../plugins/loader.js';
import type { InstalledPlugin } from '../plugins/sdk.js';
import { readPrecondition, versionTag } from './preconditions.js';
import { sendProblem } from './problem.js';
import { PreconditionHeadersSchema, problemResponses } from './schemas.js';

const closed = { additionalProperties: false } as const;
const label = Type.Object(
  {
    name: Type.String({ minLength: 1, maxLength: 100 }),
    description: Type.String({ maxLength: 500 }),
  },
  closed,
);
const metadata = Type.Object(
  {
    id: Type.String(),
    name: Type.String(),
    description: Type.String(),
    version: Type.String(),
    source: Type.Union([Type.Literal('bundled'), Type.Literal('local')]),
    enabled: Type.Boolean(),
    requires_pro: Type.Boolean(),
    available: Type.Boolean(),
    access_reason: Type.Union([
      Type.Literal('restricted'),
      Type.Literal('pro_required'),
      Type.Null(),
    ]),
    preference_version: Type.Integer({ minimum: 0 }),
    translations: Type.Optional(
      Type.Object({ ru: Type.Optional(label), fr: Type.Optional(label) }, closed),
    ),
    surfaces: Type.Optional(
      Type.Array(
        Type.Unsafe<(typeof pluginSurfaces)[number]>({ type: 'string', enum: [...pluginSurfaces] }),
        {
          uniqueItems: true,
          maxItems: pluginSurfaces.length,
        },
      ),
    ),
    app_url: Type.Union([Type.String(), Type.Null()]),
  },
  closed,
);
export function pluginSettingsRoutes(
  server: FastifyInstance,
  installed: readonly InstalledPlugin[],
  preferences: PluginPreferencesService,
  owner: (request: FastifyRequest) => string | undefined,
  billing: BillingService | undefined,
  access: PluginAccessService,
  administrator?: (request: FastifyRequest) => Promise<boolean>,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  routes.get(
    '/plugins',
    {
      schema: {
        operationId: 'listAccountPlugins',
        summary: 'List installed plugins and this account’s activation.',
        description:
          'Browser sessions and eligible delegated agents may read ordinary modules. Installation is operator-managed. Activation belongs to the authenticated account across its financial spaces; another actor cannot be selected. Local browser apps may declare optional UI surfaces. The standalone page remains available without them. Administrative plugins are omitted unless the live session has installation administrator authority; account grants cannot confer that authority.',
        tags: ['preferences'],
        security: [{ sessionCookie: [] }],
        response: {
          200: Type.Object({ plugins: Type.Array(metadata) }, closed),
          ...problemResponses(401),
        },
      },
    },
    async (request, reply) => {
      const actor = owner(request);
      if (!actor) return sendProblem(reply, 401, 'authentication_required');
      const administrative = installed.some((plugin) => plugin.administratorOnly)
        ? (await administrator?.(request)) === true
        : false;
      const saved = await preferences.read(actor);
      const current = await access.read(actor);
      return {
        plugins: installed
          .filter((plugin) => !plugin.administratorOnly || administrative)
          .filter(
            (plugin) =>
              billing ||
              current.pro ||
              plugin.manifest.defaultRequiresPro !== true ||
              current.policies.has(plugin.manifest.id),
          )
          .map(({ manifest, source, app }) => {
            const preference = saved.get(manifest.id);
            return {
              id: manifest.id,
              name: manifest.name,
              description: manifest.description,
              version: manifest.version,
              source,
              ...activation(manifest, current, preference),
              preference_version: preference?.version ?? 0,
              ...(manifest.translations ? { translations: manifest.translations } : {}),
              ...(manifest.surfaces ? { surfaces: [...manifest.surfaces] } : {}),
              app_url: app === undefined ? null : `/api/v1/plugins/${manifest.id}/app.js`,
            };
          }),
      };
    },
  );
  routes.put(
    '/plugins/:plugin_id',
    {
      schema: {
        operationId: 'setAccountPlugin',
        summary: 'Enable or disable a plugin for this account only.',
        description:
          'A browser session with origin and CSRF protection or a delegated agent with account settings write permission can change an ordinary module. If-Match is the quoted preference_version from listAccountPlugins. Disabling rejects new plugin requests with 404, preserves stored data, and does not cancel requests already admitted or revoke provider consent. No package code is installed or unloaded by this operation. Administrative plugins additionally require live installation administrator authority; disabling their tools does not disable configured integrations.',
        tags: ['preferences'],
        security: [{ sessionCookie: [] }],
        headers: PreconditionHeadersSchema,
        params: Type.Object(
          { plugin_id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }) },
          closed,
        ),
        body: Type.Object({ enabled: Type.Boolean() }, closed),
        response: {
          200: Type.Object({ enabled: Type.Boolean(), version: Type.Integer() }, closed),
          ...problemResponses(400, 401, 403, 404, 412, 428),
        },
      },
    },
    async (request, reply) => {
      const actor = owner(request);
      if (!actor) return sendProblem(reply, 401, 'authentication_required');
      const plugin = installed.find((plugin) => plugin.manifest.id === request.params.plugin_id);
      if (!plugin || (plugin.administratorOnly && !(await administrator?.(request))))
        return sendProblem(reply, 404, 'not_found');
      const availability = pluginAvailability(
        request.params.plugin_id,
        await access.read(actor),
        plugin.manifest.defaultRequiresPro,
      );
      if (request.body.enabled && !availability.available)
        return availability.access_reason === 'restricted'
          ? sendProblem(reply, 404, 'not_found')
          : sendProblem(reply, 403, 'pro_required');
      const condition = readPrecondition(request.headers['if-match']);
      if (condition.kind !== 'version')
        return sendProblem(
          reply,
          condition.kind === 'absent' ? 428 : 412,
          condition.kind === 'absent' ? 'precondition_required' : 'precondition_failed',
        );
      const result = await preferences.write(
        actor,
        request.params.plugin_id,
        request.body.enabled,
        condition.version,
      );
      if (!result) return sendProblem(reply, 412, 'precondition_failed');
      return reply.header('etag', versionTag(result.version)).send(result);
    },
  );
}
