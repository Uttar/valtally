import { Type } from '@sinclair/typebox';
import type { TypeBoxTypeProvider } from '@fastify/type-provider-typebox';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { IdentityProvider, FeedbackReport } from '../../identity-provider.js';
import type { AuthenticatedSession } from '../access/sessions.js';
import { sendProblem } from './problem.js';
import { problemResponses } from './schemas.js';

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
const closed = { additionalProperties: false } as const;
const security = [{ sessionCookie: [] }];

/** Canonical base64 and image signatures, never paths, URLs or active SVG content. */
export function feedbackImage(contentType: 'image/png' | 'image/jpeg', data: string) {
  if (!data.length || data.length > MAX_BASE64_LENGTH || data.length % 4 !== 0) return;
  const content = Buffer.from(data, 'base64');
  if (content.length > MAX_IMAGE_BYTES || content.toString('base64') !== data) return;
  const signature =
    contentType === 'image/png'
      ? content.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : content.length >= 4 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  return signature ? { contentType, content } : undefined;
}

export function registerFeedbackRoutes(
  server: FastifyInstance,
  provider: IdentityProvider | undefined,
  session: (request: FastifyRequest) => AuthenticatedSession | undefined,
) {
  const routes = server.withTypeProvider<TypeBoxTypeProvider>();
  // Bounded process-local backpressure: one attempt/user/minute, twenty total/minute,
  // four concurrent sends. No message bodies are retained after the request finishes.
  const attempts = new Map<string, number>();
  let inFlight = 0;
  routes.get(
    '/feedback',
    {
      schema: {
        operationId: 'getFeedbackAvailability',
        tags: ['feedback'],
        security,
        summary: 'Read optional feedback email availability and its operator-selected recipient.',
        description:
          'Browser session required. Reports whether the instance can send feedback email and the operator-selected recipient. Does not collect or send submitted content.',
        response: {
          200: Type.Object(
            { enabled: Type.Boolean(), recipient: Type.Union([Type.String(), Type.Null()]) },
            closed,
          ),
          ...problemResponses(401, 503),
        },
      },
    },
    async (request, reply) => {
      if (!session(request)) return sendProblem(reply, 401, 'authentication_required');
      try {
        const enabled = provider?.feedback
          ? await (provider.feedback.available?.() ?? true)
          : false;
        return { enabled, recipient: enabled ? provider!.feedback!.recipient : null };
      } catch {
        return sendProblem(reply, 503, 'feedback_unavailable');
      }
    },
  );
  routes.post(
    '/feedback',
    {
      bodyLimit: MAX_BASE64_LENGTH + 64 * 1024,
      onRequest: async (request, reply) => {
        // Refuse unauthenticated uploads before parsing their body.
        if (!session(request)) return sendProblem(reply, 401, 'authentication_required');
      },
      schema: {
        operationId: 'sendFeedback',
        tags: ['feedback'],
        security,
        summary: 'Email user-submitted feedback with one optional PNG/JPEG screenshot.',
        description:
          'Browser session, same-origin and CSRF required. Message: 1–5000 nonblank characters; image: at most 5 MiB, canonical base64 with matching PNG/JPEG signature. Recipient is operator-owned. The email includes the actor identifier and verified session email when available. Optional application metadata identifies the browser-reported UI build, not a trusted server release. No financial data or browser diagnostics are collected automatically. Content is not stored or logged. Per server process: one attempt per user per minute, twenty attempts per minute total, four concurrent sends; limits reset on restart. Success means SMTP acceptance, not inbox delivery. Delivery is not idempotent; a lost response may require checking the mailbox before retrying.',
        body: Type.Object(
          {
            message: Type.String({ minLength: 1, maxLength: 5000 }),
            application: Type.Optional(
              Type.Object(
                {
                  version: Type.String({
                    minLength: 1,
                    maxLength: 128,
                    pattern: '^[A-Za-z0-9.+-]+$',
                  }),
                  commit: Type.Union([
                    Type.String({ pattern: '^[a-f0-9]{7,40}$', minLength: 7, maxLength: 40 }),
                    Type.Null(),
                  ]),
                },
                closed,
              ),
            ),
            screenshot: Type.Optional(
              Type.Object(
                {
                  content_type: Type.Union([Type.Literal('image/png'), Type.Literal('image/jpeg')]),
                  data: Type.String({ minLength: 4, maxLength: MAX_BASE64_LENGTH }),
                },
                closed,
              ),
            ),
          },
          closed,
        ),
        response: {
          200: Type.Object({ delivery: Type.Literal('sent') }, closed),
          ...problemResponses(400, 401, 403, 413, 422, 429, 503),
        },
      },
    },
    async (request, reply) => {
      const actor = session(request)!;
      const mailer = provider?.feedback;
      if (!mailer) return sendProblem(reply, 503, 'feedback_unavailable');
      const message = request.body.message.trim();
      const input = request.body.screenshot;
      const screenshot = input ? feedbackImage(input.content_type, input.data) : undefined;
      if (!message || (input && !screenshot)) return sendProblem(reply, 422, 'validation_failed');
      const now = Date.now();
      for (const [user, expiry] of attempts) if (expiry <= now) attempts.delete(user);
      if (attempts.has(actor.userId) || attempts.size >= 20 || inFlight >= 4) {
        reply.header('Retry-After', '60');
        return sendProblem(reply, 429, 'feedback_rate_limited');
      }
      attempts.set(actor.userId, now + 60_000);
      inFlight++;
      const report: FeedbackReport = {
        userId: actor.userId,
        ...(actor.verifiedEmail ? { userEmail: actor.verifiedEmail } : {}),
        ...(request.body.application ? { application: request.body.application } : {}),
        message,
        ...(screenshot ? { screenshot } : {}),
      };
      try {
        await mailer.send(report);
        return { delivery: 'sent' as const };
      } catch {
        // Provider exceptions may contain submitted content or credentials.
        return sendProblem(reply, 503, 'feedback_delivery_failed');
      } finally {
        inFlight--;
      }
    },
  );
}
