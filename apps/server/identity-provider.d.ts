import type { OperatorDirectory } from './operator-directory.js';
import type { IntegrationRegistry } from './integration-settings.js';
/** Versioned contract for operator-installed identity adapters. No domain-table access. */
export interface IdentityFlow {
  readonly intent: 'login' | 'register' | 'recover' | 'google' | 'reauthenticate';
  readonly locale: 'en' | 'ru' | 'fr';
  readonly returnTo:
    | '/'
    | '/settings'
    | '/settings/bank-connections'
    | '/operator'
    | '/plugins/server-integrations'
    | '/invitations'
    | '/account/billing';
  readonly sessionId: string | null;
}
export interface VerifiedIdentity {
  /** Validated, verified email claim; never used to merge accounts. */
  readonly verifiedEmail?: string;
  readonly issuer: string;
  readonly subject: string;
  readonly providerSessionId: string;
  readonly authenticatedAt: number;
  /** Conservative instant of explicit identity confirmation under provider policy, absent on ordinary sign-in. */
  readonly confirmedAt?: number;
}
export interface IdentityLogout {
  readonly issuer: string;
  readonly subject?: string;
  readonly providerSessionId?: string;
  readonly eventId: string;
  readonly issuedAt: number;
}
export interface IdentityProvider {
  readonly apiVersion: 1;
  /** Best-effort operator notification after a first federated sign-in commits a
   * new local actor. Never called for existing actors or reauthentication.
   * Dispatched in the background after the login response finishes; delivery is
   * never awaited by the browser. No durable queue, shutdown drain or retry is
   * provided, so process termination or an unfinished response can lose a notice.
   * Implementations must bound provider work and never log personal data. */
  readonly onUserRegistered?: (registration: {
    readonly userId: string;
    /** Verified identity claim, never browser-supplied or an identity key. */
    readonly userEmail?: string;
  }) => Promise<void>;
  /** Idempotently erase one closed account by issuer/subject, including provider sessions.
   * Resolve for an already absent subject. Honor the signal, never log private data.
   * Absent capability disables hosted self-service erasure before any local mutation. */
  readonly deleteAccount?: (identity: {
    issuer: string;
    subject: string;
    signal: AbortSignal;
  }) => Promise<void>;
  /** Optional feedback delivery; the operator fixes the recipient, never the browser. */
  readonly feedback?: {
    readonly recipient: string;
    /** Optional runtime availability, including administrator-disabled SMTP. */
    available?(): Promise<boolean>;
    send(report: FeedbackReport): Promise<void>;
  };
  /** Optional SMTP delivery. No domain data or user-provided message content. */
  /** Optional live mail availability, checked before admitting an invitation. */
  readonly spaceInvitationAvailable?: () => Promise<boolean>;
  readonly sendSpaceInvitation?: (email: string, locale: 'en' | 'ru' | 'fr') => Promise<void>;
  readonly mcp?: McpIdentityProvider;
  readonly operatorDirectory?: OperatorDirectory;
  readonly issuer: string;
  readonly publicOrigin: string;
  readonly accountUrl: string;
  /** Optional provider-owned destinations; core never constructs provider-specific routes. */
  readonly accountLinks?: Readonly<{
    profile: string;
    security: string;
    sessions: string;
    connections: string;
  }>;
  readonly logoutUrl: string;
  begin(flow: IdentityFlow): Promise<{ readonly url: string; readonly sealedState: string }>;
  complete(
    url: URL,
    sealedState: string,
  ): Promise<{
    readonly identity: VerifiedIdentity;
    readonly flow: IdentityFlow;
  }>;
  verifyLogout(token: string): Promise<IdentityLogout>;
}
/** Submitted content and support context; no financial data or session credentials. */
export interface FeedbackReport {
  readonly userId: string;
  /** Verified email from the authenticated server session, never browser input. */
  readonly userEmail?: string;
  /** Browser-reported UI build, which may differ from the current server release. */
  readonly application?: { readonly version: string; readonly commit: string | null };
  readonly message: string;
  readonly screenshot?: {
    readonly contentType: 'image/png' | 'image/jpeg';
    readonly content: Uint8Array;
  };
}
/** OAuth credentials are consumed by transport code, never exposed as tool arguments. */
export interface McpIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly clientId: string;
  readonly sessionId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly scopes: readonly string[];
}
export interface McpIdentityProvider {
  /** Public distribution: only financial work in the granted space. Omission preserves v1. */
  readonly toolProfile?: 'financial';
  /** Hosted client setup policy; original v1 clients retain their legacy callback default. */
  readonly callbackPort?: number;
  readonly resource: string;
  readonly clients: readonly { readonly id: string; readonly name: string }[];
  verify(token: string): Promise<McpIdentity>;
}
export type IdentityProviderFactory = (options: {
  readonly integrations?: IntegrationRegistry;
  readonly masterKey: Uint8Array;
  readonly env: Readonly<Record<string, string | undefined>>;
}) => Promise<IdentityProvider>;
