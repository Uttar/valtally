import type { FastifyInstance } from 'fastify';
import type { Static } from '@sinclair/typebox';
import {
  readSpaceDisplay,
  updateSpaceDisplay,
  SpaceDisplaySchema,
  SpaceDisplayUpdate,
} from '../access/display-preferences.js';
import { SpaceIdParamsSchema, problemResponses } from './schemas.js';
import type { Run } from './structure.js';

export function spaceDisplayRoutes(server: FastifyInstance, run: Run) {
  const path = '/spaces/:space_id/display-preferences';
  const common = {
    params: SpaceIdParamsSchema,
    tags: ['preferences'],
    security: [{ sessionCookie: [] }, { personalAccessToken: [] }],
    response: { 200: SpaceDisplaySchema, ...problemResponses(400, 401, 403, 404, 412, 422) },
  };
  server.get<{ Params: { space_id: string } }>(
    path,
    {
      config: { bearerScopes: ['configuration:read'] },
      schema: {
        ...common,
        operationId: 'getSpaceDisplayPreferences',
        summary: 'Read your journal display and account-group expansion for this space.',
        description:
          'Returns your saved choices and their version for this space. Use that version as expected_version when updating them. Unsaved preferences start at version zero.',
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:read'], (trx, actor) =>
        readSpaceDisplay(trx, actor, request.params.space_id),
      ),
  );
  server.patch<{ Params: { space_id: string }; Body: Static<typeof SpaceDisplayUpdate> }>(
    path,
    {
      config: { bearerScopes: ['configuration:write'] },
      schema: {
        ...common,
        operationId: 'updateSpaceDisplayPreferences',
        summary:
          'Change selected journal display fields or account groups at their current version.',
        description:
          'Omitted fields keep their values. Null clears a saved date. Read again after a version conflict.',
        body: SpaceDisplayUpdate,
      },
    },
    (request, reply) =>
      run(request, reply, request.params.space_id, ['configuration:write'], (trx, actor) =>
        updateSpaceDisplay(trx, actor, request.params.space_id, request.body),
      ),
  );
}
