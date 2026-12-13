/** Optional, read-only hosted directory. Implementations receive no product database. */
export interface DirectoryUser {
  readonly subject: string;
  readonly email: string | null;
  readonly name: string | null;
  readonly registered_at: string | null;
  readonly email_verified: boolean;
  readonly enabled: boolean;
  readonly internal: boolean;
}
export interface OperatorDirectory {
  /** Live enabled-account and effective operator-role check, never cached. */
  authorize(this: void, subject: string): Promise<boolean>;
  /** Complete bounded human-account snapshot; refuse rather than truncate. */
  users(this: void): Promise<readonly DirectoryUser[]>;
  /** Exact single-profile lookup. Optional for older adapters; never fall back to users(). */
  find?(this: void, key: { subject: string } | { email: string }): Promise<DirectoryUser | null>;
}
