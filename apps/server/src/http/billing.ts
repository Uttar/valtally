import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { PluginAccessService } from '../access/plugin-access.js';
import { Type } from '@sinclair/typebox';
import { BillingConflict, type BillingService } from '../access/billing.js';
import { sendProblem } from './problem.js';
import { LocaleSchema, problemResponses } from './schemas.js';

import type { UiLocale } from '../locales.js';

const closed = { additionalProperties: false } as const;
const state = Type.Object(
  {
    configured: Type.Literal(true),
    mode: Type.Union([Type.Literal('test'), Type.Literal('live')]),
    plan: Type.Union([Type.Literal('free'), Type.Literal('pro')]),
    complimentary_pro: Type.Boolean(),
    status: Type.String(),
    paid_until: Type.Union([Type.String({ format: 'date-time' }), Type.Null()]),
    cancel_at_period_end: Type.Boolean(),
    can_manage: Type.Boolean(),
    price: Type.Object(
      {
        id: Type.String(),
        amount: Type.String(),
        currency: Type.String(),
        interval: Type.Union([Type.Literal('month'), Type.Literal('year')]),
      },
      closed,
    ),
  },
  closed,
);
const sessionOnly = [{ sessionCookie: [] }];
export function registerBillingRoutes(
  server: FastifyInstance,
  billing: BillingService | undefined,
  owner: (request: FastifyRequest) => string | undefined,
  access: PluginAccessService,
) {
  async function read(actor: string, refresh = false) {
    const current = await access.read(actor);
    const entitlement = {
      plan: current.pro ? ('pro' as const) : ('free' as const),
      complimentary_pro:
        current.pro_grant.enabled &&
        (current.pro_grant.expires_at == null ||
          new Date(current.pro_grant.expires_at) > new Date()),
    };
    if (!billing) return { configured: false as const, ...entitlement };
    const paid = refresh ? await billing.refresh(actor) : await billing.read(actor);
    // Refresh may have changed paid access after the first snapshot.
    return {
      ...paid,
      ...entitlement,
      plan: current.pro || paid.plan === 'pro' ? ('pro' as const) : ('free' as const),
    };
  }
  server.get(
    '/billing',
    {
      schema: {
        operationId: 'getAccountBilling',
        tags: ['billing'],
        summary: 'Read the signed-in account’s effective plan and optional subscription.',
        description:
          'Browser session only. Returns the effective plan and complimentary Pro flag, plus the configured provider price and subscription state when billing is configured. Complimentary Pro is independent of payment billing and remains visible without billing. This read changes no entitlement.',
        security: sessionOnly,
        response: {
          200: Type.Union([
            state,
            Type.Object(
              {
                configured: Type.Literal(false),
                plan: Type.Union([Type.Literal('free'), Type.Literal('pro')]),
                complimentary_pro: Type.Boolean(),
              },
              closed,
            ),
          ]),
          ...problemResponses(401, 503),
        },
      },
    },
    async (request, reply) => {
      const actor = owner(request);
      if (!actor) return sendProblem(reply, 401, 'authentication_required');
      try {
        return await read(actor);
      } catch {
        return sendProblem(reply, 503, 'billing_unavailable');
      }
    },
  );
  for (const [action, operationId] of [
    ['checkout', 'startSubscriptionCheckout'],
    ['portal', 'openSubscriptionPortal'],
    ['refresh', 'refreshAccountBilling'],
  ] as const) {
    server.post(
      `/billing/${action}`,
      {
        schema: {
          operationId,
          tags: ['billing'],
          security: sessionOnly,
          summary: `${action === 'checkout' ? 'Start or resume' : action === 'portal' ? 'Manage' : 'Refresh'} the signed-in account’s subscription.`,
          description:
            'Session, same-origin and CSRF required. The server selects customer, price and return URL. Checkout persists an idempotent intent before contacting the payment provider; unresolved old attempts require operator reconciliation.',
          body:
            action === 'refresh'
              ? Type.Object({}, closed)
              : Type.Object({ locale: Type.Optional(LocaleSchema) }, closed),
          response: {
            200:
              action === 'refresh'
                ? state
                : Type.Object({ url: Type.String({ format: 'uri' }) }, closed),
            ...problemResponses(400, 401, 403, 404, 409, 503),
          },
        },
      },
      async (request, reply) => {
        const actor = owner(request);
        if (!actor) return sendProblem(reply, 401, 'authentication_required');
        if (!billing) return sendProblem(reply, 404, 'not_found');
        try {
          const locale = (request.body as { locale?: UiLocale }).locale;
          if (action === 'checkout') return { url: await billing.checkout(actor, locale) };
          if (action === 'portal') return { url: await billing.portal(actor, locale) };
          return await read(actor, true);
        } catch (error) {
          return error instanceof BillingConflict
            ? sendProblem(reply, 409, 'billing_conflict')
            : sendProblem(reply, 503, 'billing_unavailable');
        }
      },
    );
  }
  // Parser and CSRF exception belong only to this signed protocol route.
  void server.register((scope, _options, done) => {
    scope.removeContentTypeParser('application/json');
    scope.addContentTypeParser(
      'application/json',
      { parseAs: 'buffer', bodyLimit: 65536 },
      (_request, body, done) => done(null, body),
    );
    scope.post(
      '/billing/webhook',
      {
        config: { billingWebhook: true },
        schema: {
          operationId: 'receiveBillingWebhook',
          tags: ['billing'],
          security: [],
          summary: 'Verify a signed provider event and atomically refresh its bound account.',
          description:
            'Raw JSON and the configured provider signature required. Cookies and Bearer credentials are refused. No browser-controlled actor or customer selection. Repeated events are deduplicated; state is re-read from the provider under the account lock.',
          response: {
            200: Type.Object({ received: Type.Literal(true) }, closed),
            ...problemResponses(400, 401, 404, 413, 503),
          },
        },
      },
      async (request, reply) => {
        if (!billing) return sendProblem(reply, 404, 'not_found');
        if (!Buffer.isBuffer(request.body)) return sendProblem(reply, 400, 'malformed_request');
        try {
          await billing.webhook(request.body, request.headers);
          return { received: true };
        } catch (error) {
          return error instanceof Error && error.message === 'billing_signature_invalid'
            ? sendProblem(reply, 400, 'malformed_request')
            : sendProblem(reply, 503, 'billing_unavailable');
        }
      },
    );
    done();
  });
}
