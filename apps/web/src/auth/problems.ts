import { defineMessages, type MessageDescriptor } from 'react-intl';

/**
 * Every stable API error code this surface can receive, mapped to a message.
 *
 * The server sends a code and never prose, so the mapping lives here and is
 * exhaustive: an unmapped code would otherwise reach a person as a raw identifier.
 */
const messages = defineMessages({
  account_deletion_unavailable: {
    defaultMessage: 'Account deletion is not configured on this instance. Contact the operator.',
    description: 'Hosted identity adapter cannot safely erase an account.',
  },
  account_deletion_transfer_required: {
    defaultMessage:
      'Transfer ownership of each shared space to another member before deleting your account.',
    description: 'Protect other members from shared-space erasure or loss of ownership.',
  },
  account_deletion_billing_active: {
    defaultMessage:
      'Your subscription or payment attempt is still active. Resolve it in subscription settings before deleting your account.',
    description: 'Account erasure cannot leave an active or uncertain payment behind.',
  },
  crypto_history_pending: {
    defaultMessage: 'Finish the current history import before starting a selected date range.',
    description: 'Protect the resumable default crypto history checkpoint.',
  },
  crypto_connection_exists: {
    defaultMessage:
      'This wallet or exchange API key is already connected. Use the existing connection or delete it before adding it again.',
    description: 'Duplicate active crypto wallet or exchange API key.',
  },
  crypto_provider_rejected: {
    defaultMessage:
      'The crypto provider rejected the request. Check the API key and its permissions.',
    description: 'Crypto provider authentication or request rejection.',
  },
  crypto_service_unavailable: {
    defaultMessage:
      'This crypto feature is unavailable in the running app. Ask the operator to update and restart Valtally. Exchange or blockchain API keys are not needed to review saved history.',
    description:
      'Missing local crypto service wiring is distinct from an upstream provider failure.',
  },
  crypto_provider_unavailable: {
    defaultMessage: 'The crypto provider is unavailable. Try again later.',
    description: 'Crypto provider transport or availability error.',
  },
  crypto_provider_invalid_response: {
    defaultMessage:
      'The crypto provider returned unsupported data. The latest update could not be applied.',
    description: 'Crypto response validation failed without exposing upstream data.',
  },
  crypto_provider_rate_limited: {
    defaultMessage:
      'Crypto provider request limit reached. Wait before trying again and check your quota.',
    description: 'Crypto provider rate limit or quota exhausted.',
  },
  feedback_unavailable: {
    defaultMessage: 'Feedback email is not configured on this instance.',
    description: 'Optional feedback mail adapter is unavailable.',
  },
  feedback_delivery_failed: {
    defaultMessage:
      'Delivery could not be confirmed. Your draft is kept. Please wait a minute before trying again.',
    description: 'Feedback email delivery failed or its outcome is uncertain.',
  },
  feedback_rate_limited: {
    defaultMessage: 'Please wait a minute before sending another report. Your draft is kept.',
    description: 'Feedback sending frequency or concurrency limit reached.',
  },
  invitation_unavailable: {
    defaultMessage: 'Email invitations are not configured on this instance. Contact the owner.',
    description: 'Invitation SMTP transport is not configured.',
  },
  invitation_limit: {
    defaultMessage:
      'This invitation cannot be sent now. Check existing invitations, wait at least one minute before resending, or try again later.',
    description: 'Invitation duplicate, expiry, membership or delivery quota reached.',
  },
  billing_unavailable: {
    defaultMessage: 'Subscription service is unavailable. Try again shortly.',
    description: 'Sanitized Stripe or billing storage failure.',
  },
  billing_conflict: {
    defaultMessage:
      'A subscription or payment attempt already exists. Refresh the status or open subscription management. Contact support if the problem continues.',
    description: 'Prevent duplicate subscription or ambiguous old payment attempts.',
  },
  operation_limit_reached: {
    defaultMessage:
      'The space operation limit has been reached. Your draft is preserved. Free capacity or manage the space subscription, then retry.',
    description:
      'An optional edition operation quota rejected a positive increase; existing data stays available.',
  },
  pro_required: {
    defaultMessage: 'This demonstration plugin requires Pro. Check your subscription.',
    description: 'Server refused access to the Pro-only test plugin.',
  },
  bank_provider_unavailable: {
    defaultMessage: 'The bank provider is unavailable. Try again later.',
    description: 'A bounded provider request timed out or was rate limited.',
  },
  bank_provider_rejected: {
    defaultMessage:
      'The provider rejected this request. Check your application key, linked accounts and registered callback URL. Production may require HTTPS.',
    description: 'Safe guidance without exposing provider errors or secrets.',
  },
  bank_provider_unsupported: {
    defaultMessage: 'This bank response is not supported yet. No financial data was changed.',
    description: 'Unsupported bank units, formats or capabilities.',
  },
  bank_authorization_invalid: {
    defaultMessage:
      'This bank authorization expired or belongs to another session. Start connecting again.',
    description: 'Expired, foreign or tampered bank authorization.',
  },
  journal_revision_conflict: {
    defaultMessage:
      'This entry changed. Your draft is kept. Load the current revision and review your correction again.',
    description:
      'A journal correction expected a revision that is no longer current; the draft is retained.',
  },
  journal_entry_deleted: {
    defaultMessage: 'This entry is deleted. Open its history to restore it.',
    description: 'A correction tried to edit or delete an already deleted journal entry.',
  },
  setup_authority_required: {
    defaultMessage: 'This instance needs the one-time setup key to create the owner.',
    description: 'Shown when bootstrap is attempted from another machine without the setup key.',
  },
  setup_authority_invalid: {
    defaultMessage: 'That setup key is not valid. Restart the instance to issue a new one.',
    description: 'Shown when the setup key presented during bootstrap is wrong or already used.',
  },
  bootstrap_closed: {
    defaultMessage: 'This instance already has an owner. Sign in instead.',
    description: 'Shown when bootstrap is attempted after the owner exists.',
  },
  validation_failed: {
    defaultMessage: 'Check the highlighted fields and try again.',
    description: 'Shown when the server rejected one or more submitted fields.',
  },
  malformed_request: {
    defaultMessage: 'Check the highlighted fields and try again.',
    description: 'Shown when the submitted form did not match what the server expects.',
  },
  authentication_failed: {
    defaultMessage: 'That username and password do not match an account.',
    description: 'Shown after a failed sign-in. Deliberately does not say which part was wrong.',
  },
  authentication_required: {
    defaultMessage: 'Your session ended. Sign in and try again.',
    description: 'Shown when an authenticated operation no longer has a valid session.',
  },
  recent_authentication_required: {
    defaultMessage: 'Verify your current password before continuing this sensitive operation.',
    description: 'Shown when an operation needs recent password authentication.',
  },
  insufficient_scope: {
    defaultMessage: 'This token does not have permission for that action.',
    description: 'Shown when a personal access token lacks the required scope.',
  },
  idempotency_conflict: {
    defaultMessage:
      'This retry key was already used for a different request. Try again with a new key.',
    description: 'Shown when one mutation retry key is reused for different command content.',
  },
  idempotency_in_progress: {
    defaultMessage: 'This request is still in progress. Wait a moment and try again.',
    description: 'Shown when the same mutation is still being committed by another request.',
  },
  opening_exists: {
    defaultMessage: 'This account already has an opening balance.',
    description: 'Shown when an account already has its one allowed opening entry.',
  },
  preview_receipt_invalid: {
    defaultMessage: 'That opening preview is no longer valid. Preview it again.',
    description: 'Shown when an opening commit does not carry its exact valid preview proof.',
  },
  preview_receipt_expired: {
    defaultMessage: 'That opening preview expired. Preview it again.',
    description: 'Shown when an opening preview proof is older than its short lifetime.',
  },
  preview_receipt_stale: {
    defaultMessage: 'The account changed after that preview. Preview it again.',
    description: 'Shown when account or ledger versions changed after an opening preview.',
  },
  login_rate_limited: {
    defaultMessage: 'Too many sign-in attempts. Wait a few minutes and try again.',
    description: 'Shown when sign-in is temporarily locked after repeated failures.',
  },
  csrf_token_invalid: {
    defaultMessage: 'This page expired. Reload it and try again.',
    description: 'Shown when the request carried a stale or missing cross-site request token.',
  },
  origin_not_allowed: {
    defaultMessage: 'This page expired. Reload it and try again.',
    description: 'Shown when a request arrived from an origin the server does not serve.',
  },
  credential_confusion: {
    defaultMessage: 'This page expired. Reload it and try again.',
    description: 'Shown when a request carried two kinds of credential at once.',
  },
  precondition_required: {
    defaultMessage: 'Reload this page before saving again.',
    description: 'Shown when a write omitted the server version it must protect.',
  },
  precondition_failed: {
    defaultMessage: 'This changed since you opened it. Review the current values and try again.',
    description: 'Shown when another request changed a resource before this write.',
  },
  space_exists: {
    defaultMessage: 'This instance already has its financial space.',
    description: 'Shown when a second active financial space is refused.',
  },
  not_found: {
    defaultMessage: 'This item is no longer available.',
    description: 'Shown when an addressed resource cannot be read by the current owner.',
  },
  payload_too_large: {
    defaultMessage: 'The request is too large for Valtally.',
    description: 'Shown when a request exceeds the server body limit.',
  },
  unsupported_media_type: {
    defaultMessage: 'Valtally cannot read this request format.',
    description: 'Shown when a request body has an unsupported media type.',
  },
  internal_error: {
    defaultMessage:
      'The request could not be completed. Try again. If it keeps failing, contact the person who manages this instance.',
    description: 'Shown for a sanitized internal server failure.',
  },
  unexpected: {
    defaultMessage:
      'The request could not be completed. Try again. If it keeps failing, contact the person who manages this instance.',
    description: 'Shown for any server failure without a more specific explanation.',
  },
});

export function problemMessage(code: string): MessageDescriptor {
  return Object.hasOwn(messages, code)
    ? ((messages as Record<string, MessageDescriptor>)[code] ?? messages.unexpected)
    : messages.unexpected;
}
