import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { mcpExposedOperations } from './financial-catalog.js';

// This independent list is the agreement with the UI. Every new product operation
// requires executable agent support unless its browser authority is explicitly reviewed.
const browserAuthority = {
  identity: [
    'authorizeMcpClient',
    'bootstrapOwner',
    'createSpace',
    'deleteCurrentAccount',
    'getAccountDeletionAvailability',
    'getMcpAuthorizationRequest',
    'getSession',
    'logIn',
    'logInToDemo',
    'logOut',
    'reauthenticate',
    'startIdentitySignIn',
  ],
  access: [
    'acceptSpaceInvitation',
    'completeBankAuthorization',
    'connectAiClient',
    'createBankProviderCredential',
    'createCryptoConnection',
    'getAiConnections',
    'getSpaceSharing',
    'inviteSpaceMember',
    'issuePersonalAccessToken',
    'listBankProviderCredentials',
    'listMySpaceInvitations',
    'listPersonalAccessTokens',
    'resendSpaceInvitation',
    'revokeAiClient',
    'revokeBankProviderCredential',
    'revokeCryptoConnection',
    'revokePersonalAccessToken',
    'revokeSpaceInvitation',
    'revokeSpaceMember',
    'startBankAuthorization',
    'transferSpaceOwnership',
  ],
  billing: [
    'cancelPayerSubscription',
    'cancelSpaceSubscription',
    'changeSpaceSubscriptionInterval',
    'getAccountBilling',
    'getSpaceBilling',
    'listPayerSubscriptions',
    'mapLegacySpaceBilling',
    'openPayerSubscriptionPortal',
    'openSpaceSubscriptionPortal',
    'openSubscriptionPortal',
    'refreshAccountBilling',
    'refreshPayerSubscription',
    'refreshSpaceBilling',
    'startSpaceSubscriptionCheckout',
    'startSubscriptionCheckout',
  ],
  administration: [
    'getOperatorAccess',
    'getOperatorAccountAccess',
    'getOperatorSpacePro',
    'getOperatorStatistics',
    'listOperatorPluginPolicies',
    'listServerIntegrations',
    'refreshOperatorStatistics',
    'searchOperatorUsers',
    'setOperatorAccountPluginGrant',
    'setOperatorAccountPro',
    'setOperatorPluginPolicy',
    'setOperatorSpacePro',
    'setServerIntegration',
  ],
  support: ['getFeedbackAvailability', 'sendFeedback'],
  serviceCallbacks: [
    'completeIdentitySignIn',
    'identityBackchannelLogout',
    'receiveBillingWebhook',
  ],
};

it('offers executable MCP tools for every first-party financial and UI settings operation', () => {
  const spec = JSON.parse(
    readFileSync(new URL('../../../../openapi/valtally-v1.json', import.meta.url), 'utf8'),
  ) as {
    paths: Record<string, Record<string, { operationId: string }>>;
  };
  const published = Object.values(spec.paths).flatMap((path) =>
    Object.values(path).map((op) => op.operationId),
  );
  const reserved = Object.values(browserAuthority).flat();
  for (const id of reserved) expect(published, id).toContain(id);
  for (const profile of [undefined, 'financial'] as const) {
    const catalog = mcpExposedOperations(profile);
    const executable = new Set(
      catalog.filter((tool) => tool.mode !== 'browser').map((tool) => tool.id),
    );
    for (const id of published) {
      if (reserved.includes(id)) {
        expect(executable.has(id), id).toBe(false);
        continue;
      }
      if (
        profile === 'financial' &&
        (id === 'previewJournalCorrection' || id === 'commitJournalCorrection')
      ) {
        for (const correction of [
          'JournalTransactionEdit',
          'JournalTransferEdit',
          'JournalDeletion',
          'JournalRestoration',
        ])
          expect(executable.has(id.replace('JournalCorrection', correction)), id + correction).toBe(
            true,
          );
      } else {
        expect
          .soft(executable.has(id), id + ' must execute in ' + (profile ?? 'general') + ' MCP')
          .toBe(true);
      }
    }
  }
});

it('keeps persistent financial display choices on the shared API', () => {
  const root = fileURLToPath(new URL('../../../web/src/', import.meta.url));
  // Anonymous locale and appearance remain device fallbacks. Selecting a space
  // is tab navigation. Logout clears private client state.
  const deviceOnly = new Set([
    'appearance/device.ts',
    'i18n/device.ts',
    'spaces/selection.ts',
    'auth/client-state.ts',
  ]);
  const writers = readdirSync(root, { recursive: true, encoding: 'utf8' })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path) && !deviceOnly.has(path))
    .filter((path) =>
      /(?:localStorage|sessionStorage)\s*\.\s*(?:setItem|removeItem|clear)\s*\(/.test(
        readFileSync(join(root, path), 'utf8'),
      ),
    );
  expect(
    writers,
    'Persist new settings through a scoped API that the MCP parity test covers',
  ).toEqual([]);
});
