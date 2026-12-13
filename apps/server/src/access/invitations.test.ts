import { expect, it } from 'vitest';
import { invitationEmail } from './invitations.js';
it('normalizes one mailbox without accepting SMTP header or recipient-list injection', () => {
  expect(invitationEmail(' Person+family@Example.invalid ')).toBe('person+family@example.invalid');
  for (const value of [
    'a@example.invalid\r\nBcc:b@example.invalid',
    'a@example.invalid,b@example.invalid',
    'A <a@example.invalid>',
    'a@',
    'x'.repeat(250) + '@example.invalid',
  ])
    expect(invitationEmail(value)).toBeUndefined();
});
