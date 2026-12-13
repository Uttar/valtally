import { Type } from '@sinclair/typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { SpaceBillingFailure, type SpaceBillingService } from '../access/space-billing.js';
import type { UiLocale } from '../locales.js';
import { LocaleSchema, problemResponses } from './schemas.js';
import { sendProblem } from './problem.js';
const closed = { additionalProperties: false } as const;
const nullableDate = Type.Union([Type.String({ format: 'date-time' }), Type.Null()]);
const interval = Type.Union([Type.Literal('month'), Type.Literal('year'), Type.Null()]);
const key = Type.Union([Type.Literal('monthly'), Type.Literal('yearly')]);
const common = {
  financial_space_id: Type.String({ format: 'uuid' }),
  status: Type.String(),
  paid_until: nullableDate,
  entitlement_state: Type.Union([
    Type.Literal('confirmed'),
    Type.Literal('suspended'),
    Type.Literal('revoked'),
    Type.Literal('none'),
  ]),
  cancel_at_period_end: Type.Boolean(),
  current_interval: interval,
  next_interval: interval,
  mode: Type.Union([Type.Literal('test'), Type.Literal('live'), Type.Null()]),
};
const payerState = Type.Object(
  { ...common, can_cancel: Type.Boolean(), can_open_portal: Type.Boolean() },
  closed,
);
export const SpaceBillingStateSchema = Type.Object(
  {
    ...common,
    configured: Type.Boolean(),
    checkout_available: Type.Boolean(),
    plan: Type.Union([Type.Literal('free'), Type.Literal('pro')]),
    state: Type.Union([Type.Literal('trial'), Type.Literal('free'), Type.Literal('pro')]),
    usage: Type.String({ pattern: '^[0-9]+$' }),
    operation_limit: Type.String({ pattern: '^[1-9][0-9]*$' }),
    trial_started_at: Type.String({ format: 'date-time' }),
    trial_ends_at: Type.String({ format: 'date-time' }),
    offers: Type.Array(
      Type.Object(
        {
          key,
          amount: Type.String(),
          currency: Type.String(),
          interval: Type.Union([Type.Literal('month'), Type.Literal('year')]),
        },
        closed,
      ),
    ),
    permissions: Type.Object(
      {
        can_checkout: Type.Boolean(),
        can_cancel: Type.Boolean(),
        can_change_interval: Type.Boolean(),
        can_open_portal: Type.Boolean(),
        can_map_legacy: Type.Boolean(),
        can_refresh: Type.Boolean(),
      },
      closed,
    ),
    complimentary_pro: Type.Boolean(),
    complimentary_until: nullableDate,
  },
  { $id: 'SpaceBillingState', ...closed },
);
export function registerSpaceBillingRoutes(
  server: FastifyInstance,
  service: SpaceBillingService,
  actorFor: (request: FastifyRequest) => string | undefined,
) {
  server.addSchema(SpaceBillingStateSchema);
  const params = Type.Object({ space_id: Type.String({ format: 'uuid' }) }, closed);
  const security = [{ sessionCookie: [] }];
  const routes = [
    ['GET', '/spaces/:space_id/billing', 'getSpaceBilling', 'read', false],
    ['POST', '/spaces/:space_id/billing/refresh', 'refreshSpaceBilling', 'refresh', false],
    [
      'POST',
      '/spaces/:space_id/billing/checkout',
      'startSpaceSubscriptionCheckout',
      'checkout',
      false,
    ],
    ['POST', '/spaces/:space_id/billing/cancel', 'cancelSpaceSubscription', 'cancel', false],
    [
      'POST',
      '/spaces/:space_id/billing/interval',
      'changeSpaceSubscriptionInterval',
      'interval',
      false,
    ],
    ['POST', '/spaces/:space_id/billing/portal', 'openSpaceSubscriptionPortal', 'portal', false],
    ['POST', '/spaces/:space_id/billing/map-legacy', 'mapLegacySpaceBilling', 'map', false],
    ['POST', '/billing/spaces/:space_id/refresh', 'refreshPayerSubscription', 'refresh', true],
    ['POST', '/billing/spaces/:space_id/cancel', 'cancelPayerSubscription', 'cancel', true],
    ['POST', '/billing/spaces/:space_id/portal', 'openPayerSubscriptionPortal', 'portal', true],
  ] as const;
  for (const [method, url, operationId, action, payerOnly] of routes)
    server.route({
      method,
      url,
      schema: {
        operationId,
        tags: ['billing'],
        security,
        summary: 'Manage an optional space subscription with separate owner and payer authority.',
        description:
          'Available only with an installed space plan policy. Browser session and existing same-origin/CSRF rules apply. Members receive no payer or provider identifiers. paid_until describes a payment period; continued paid access requires entitlement_state=confirmed and a future paid_until. Archived payer records have entitlement_state=none. Checkout and paid changes require explicit owner/payer consent. Payer-only operations preserve billing management after membership ends.',
        params,
        ...(method === 'POST'
          ? {
              body:
                action === 'checkout'
                  ? Type.Object({ offer_key: key, locale: Type.Optional(LocaleSchema) }, closed)
                  : action === 'interval'
                    ? Type.Object({ offer_key: Type.Union([key, Type.Null()]) }, closed)
                    : action === 'map'
                      ? Type.Object(
                          {
                            kind: Type.Union([
                              Type.Literal('subscription'),
                              Type.Literal('complimentary'),
                            ]),
                            acknowledge: Type.Literal(true),
                          },
                          closed,
                        )
                      : action === 'portal'
                        ? Type.Object({ locale: Type.Optional(LocaleSchema) }, closed)
                        : Type.Object({}, closed),
            }
          : {}),
        response: {
          200:
            action === 'checkout' || action === 'portal'
              ? Type.Object({ url: Type.String({ format: 'uri' }) }, closed)
              : payerOnly
                ? payerState
                : Type.Ref(SpaceBillingStateSchema),
          ...problemResponses(400, 401, 403, 404, 409, 503),
        },
      },
      handler: async (request, reply) => {
        const actor = actorFor(request);
        if (!actor) return sendProblem(reply, 401, 'authentication_required');
        const space = (request.params as { space_id: string }).space_id;
        const body = request.body as {
          offer_key: 'monthly' | 'yearly' | null;
          kind: 'subscription' | 'complimentary';
          locale?: UiLocale;
        };
        try {
          if (action === 'read') return await service.read(actor, space);
          if (action === 'refresh') return await service.refresh(actor, space, payerOnly);
          if (action === 'portal')
            return await service.portal(actor, space, payerOnly, body.locale);
          if (action === 'checkout')
            return await service.checkout(actor, space, body.offer_key!, body.locale);
          if (action === 'map') return await service.mapLegacy(actor, space, body.kind);
          return await service.action(
            actor,
            space,
            action,
            action === 'interval' ? body.offer_key : null,
            payerOnly,
          );
        } catch (error) {
          return failure(reply, error);
        }
      },
    });
  server.get(
    '/billing/spaces',
    {
      schema: {
        operationId: 'listPayerSubscriptions',
        tags: ['billing'],
        security,
        summary: 'Read only the signed-in payer’s own space subscription records.',
        description:
          'Requires a browser session and an installed space plan policy. Returns only subscriptions paid by the signed-in actor, including records for spaces they have left. Provider and customer identifiers are not exposed.',
        response: {
          200: Type.Object({ subscriptions: Type.Array(payerState) }, closed),
          ...problemResponses(401, 404, 503),
        },
      },
    },
    async (request, reply) => {
      const actor = actorFor(request);
      if (!actor) return sendProblem(reply, 401, 'authentication_required');
      try {
        return await service.listForPayer(actor);
      } catch (error) {
        return failure(reply, error);
      }
    },
  );
}
function failure(reply: import('fastify').FastifyReply, error: unknown) {
  if (error instanceof SpaceBillingFailure)
    return sendProblem(
      reply,
      error.code === 'not_found'
        ? 404
        : error.code === 'insufficient_scope'
          ? 403
          : error.code === 'billing_conflict'
            ? 409
            : 503,
      error.code,
    );
  return sendProblem(reply, 503, 'billing_unavailable');
}
