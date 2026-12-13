import type { FastifyInstance, FastifyRequest } from 'fastify';
import { activation, readActivation } from './activation.js';
import { createPluginAccessService } from '../access/plugin-access.js';
import type { PluginPreferencesService } from '../access/plugin-preferences.js';
import type { ApiOptions } from '../http/api.js';
import { createSpaceAuthorizer, sendAuthorizationFailure } from '../http/principal.js';
import { sendProblem } from '../http/problem.js';
import { validateManifest } from './loader.js';
import type { InstalledPlugin, PluginPrincipal } from './sdk.js';

export interface PluginHostAuth {
  owner(request: FastifyRequest): string | undefined;
  bearer(request: FastifyRequest): string | undefined;
  administrator?(request: FastifyRequest): Promise<boolean>;
}
/** Registrations live for the process; activation is evaluated per authenticated actor. */
export function registerPluginHost(
  server: FastifyInstance,
  installed: readonly InstalledPlugin[],
  preferences: PluginPreferencesService,
  options: ApiOptions,
  auth: PluginHostAuth,
) {
  const authorize = createSpaceAuthorizer({ ...options, ...auth });
  const access =
    options.pluginAccess ?? createPluginAccessService(options.db, options.billing?.priceId);
  const ids = new Set<string>();
  for (const plugin of installed) {
    const manifest = validateManifest(plugin.manifest);
    if (plugin.inTransaction && plugin.source !== 'bundled')
      throw new Error('invalid_plugin_factory');
    if (manifest.surfaces?.length && !plugin.app) throw new Error('invalid_plugin_entry');
    if (ids.has(manifest.id)) throw new Error('duplicate_plugin_id');
    ids.add(manifest.id);
  }
  const admitAccount = async (
    plugin: InstalledPlugin,
    actorId: string,
    request: FastifyRequest,
    reply: import('fastify').FastifyReply,
    bundle = false,
  ) => {
    if (plugin.administratorOnly && !(await auth.administrator?.(request))) {
      sendProblem(reply, 404, 'not_found');
      return false;
    }
    const state = await readActivation(plugin.manifest, actorId, access, preferences);
    if (!bundle && state.access_reason === 'pro_required') {
      sendProblem(reply, 403, 'pro_required');
      return false;
    }
    if (!state.enabled) {
      sendProblem(reply, 404, 'not_found');
      return false;
    }
    return true;
  };
  for (const plugin of installed) {
    const id = plugin.manifest.id;
    if (plugin.app !== undefined)
      server.get(`/plugins/${id}/app.js`, { schema: { hide: true } }, async (request, reply) => {
        const actorId = auth.owner(request);
        if (!actorId) return sendProblem(reply, 401, 'authentication_required');
        if (!(await admitAccount(plugin, actorId, request, reply, true))) return;
        return reply.type('text/javascript; charset=utf-8').send(plugin.app);
      });
    void server.register(
      async (scope) => {
        if (plugin.inTransaction) {
          // The owner authenticates and runs required cleanup before admission. Do not
          // open a second PAT transaction outside the owner's deadline.
          plugin.inTransaction(scope, async (trx, actorId) => {
            const manifest = plugin.manifest;
            const current = await access.readInContext(trx, actorId);
            const saved = preferences.enabledInContext
              ? {
                  enabled: await preferences.enabledInContext(
                    trx,
                    actorId,
                    id,
                    manifest.defaultEnabled,
                  ),
                }
              : (await preferences.read(actorId)).get(id);
            const state = activation(manifest, current, saved);
            if (state.enabled) return undefined;
            return state.access_reason === 'pro_required'
              ? { status: 403, code: 'pro_required' }
              : { status: 404, code: 'not_found' };
          });
          return;
        }
        const principals = new WeakMap<FastifyRequest, PluginPrincipal>();
        const disposers: (() => void | Promise<void>)[] = [];
        let drained = false;
        const drain = async () => {
          if (drained) return;
          drained = true;
          let failed = false;
          for (const dispose of disposers.reverse()) {
            try {
              await dispose();
            } catch {
              failed = true;
            }
          }
          if (failed) throw new Error('plugin_disposal_failed');
        };
        scope.addHook('onClose', drain);
        scope.addHook('preHandler', async (request, reply) => {
          const spaceId = (request.params as { space_id?: string }).space_id;
          let actorId = auth.owner(request);
          const bearer = auth.bearer(request);
          if (bearer !== undefined || plugin.source === 'local') {
            const scopes = request.routeOptions.config.bearerScopes;
            if (bearer !== undefined && (!spaceId || !scopes))
              return sendProblem(reply, 401, 'authentication_required');
            if (!spaceId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(spaceId))
              return sendProblem(reply, 404, 'not_found');
            const result = await authorize(
              { request, financialSpaceId: spaceId, requiredScopes: scopes ?? [] },
              async (_trx, principal) => Promise.resolve(principal.ownerUserId),
            );
            if (!result.ok) return sendAuthorizationFailure(reply, request, result.failure);
            actorId = result.value;
          }
          if (!actorId) return sendProblem(reply, 401, 'authentication_required');
          if (!(await admitAccount(plugin, actorId, request, reply))) return;
          // Bundled domain owners retain their established membership/RLS checks.
          // External route handlers receive a host-verified actor and space only.
          if (plugin.source === 'local')
            principals.set(request, { actorId, financialSpaceId: spaceId! });
        });
        const principal = (request: FastifyRequest) => {
          const result = principals.get(request);
          if (!result) throw new Error('plugin_principal_unavailable');
          return result;
        };
        try {
          await plugin.setup({
            http: scope,
            principal,
            finance: {
              overview: async (request) => {
                const actor = principal(request);
                const result = await authorize(
                  {
                    request,
                    financialSpaceId: actor.financialSpaceId,
                    requiredScopes: ['transactions:read'],
                  },
                  (trx, verified) =>
                    verified.ownerUserId === actor.actorId
                      ? options.overview.readInContext(trx, actor.actorId, actor.financialSpaceId, {
                          activityLimit: 0,
                        })
                      : Promise.resolve(undefined),
                );
                return result.ok ? result.value : undefined;
              },
            },
            onDispose: (dispose) => {
              disposers.push(dispose);
            },
          });
        } catch (error) {
          await drain().catch(() => undefined);
          throw error;
        }
      },
      plugin.source === 'local' ? { prefix: `/spaces/:space_id/plugins/${id}` } : {},
    );
  }
}
