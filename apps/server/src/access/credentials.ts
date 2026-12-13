/**
 * What the instance accepts as owner credentials.
 *
 * The username is a bounded lower-case ASCII identifier rather than an email address:
 * v0.1 delivers no mail, so an address would be a concept with no owner, and a
 * restricted character set keeps confusable Unicode away from the only credential that
 * exists. Rules live here rather than in a route schema because they are domain rules
 * that answer with a field code, not shape violations that answer with `400`.
 */

const USERNAME = /^[a-z0-9][a-z0-9._-]{2,63}$/;

export const MINIMUM_PASSWORD_LENGTH = 12;
export const MAXIMUM_PASSWORD_LENGTH = 256;

export type CredentialField = 'username' | 'password';

export interface ValidationIssue {
  readonly field: CredentialField;
}

export function credentialIssues(username: string, password: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!USERNAME.test(username)) {
    issues.push({ field: 'username' });
  }
  if (password.length < MINIMUM_PASSWORD_LENGTH || password.length > MAXIMUM_PASSWORD_LENGTH) {
    issues.push({ field: 'password' });
  }
  return issues;
}
