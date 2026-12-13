import { defineMessages } from 'react-intl';
export const sharingMessages = defineMessages({
  revokeMember: {
    defaultMessage: 'Revoke access',
    description: 'Owner action to remove an existing editor from this space.',
  },
  revokeMemberHelp: {
    defaultMessage:
      '<name>{identity}</name> will no longer have access to this space. Their operations and the shared history will remain. To restore access, send a new invitation.',
    description: 'Confirm the selected member and explain retained history before revoking access.',
  },
  revokeMemberConfirm: {
    defaultMessage: 'I want to revoke this member’s access.',
    description: 'Explicit confirmation before revoking existing shared-space membership.',
  },
  memberRevoked: {
    defaultMessage: 'Access revoked.',
    description: 'Successful revocation of an existing member’s access.',
  },
  cancelAction: {
    defaultMessage: 'Cancel',
    description: 'Close member revocation without submitting it.',
  },
  title: { defaultMessage: 'Sharing', description: 'Space collaboration settings heading.' },
  invitations: {
    defaultMessage: 'Received invitations',
    description: 'Navigation and heading for invitations addressed to the signed-in email.',
  },
  help: {
    defaultMessage:
      'Invite someone to view this space and manage its transactions. Only the owner can invite others.',
    description: 'Explain editor access before inviting.',
  },
  access: {
    defaultMessage:
      'You will be able to view financial data and manage transactions. Only the owner can invite other users.',
    description: 'Disclose editor permissions before accepting a space invitation.',
  },
  email: {
    defaultMessage: 'Recipient email',
    description: 'Label for the address to invite to a space.',
  },
  send: { defaultMessage: 'Send invitation', description: 'Send a space invitation email.' },
  sent: {
    defaultMessage: 'Email submitted for delivery.',
    description: 'SMTP accepted the invitation, without claiming inbox delivery.',
  },
  failed: {
    defaultMessage:
      'Email was not sent. The invitation is saved; wait one minute and retry sending.',
    description: 'Invitation persisted but mail transport failed.',
  },
  pending: {
    defaultMessage: 'Delivery not confirmed. You can retry after one minute.',
    description: 'Mail attempt has not recorded its outcome.',
  },
  resend: { defaultMessage: 'Resend email', description: 'Retry sending a pending invitation.' },
  revoke: {
    defaultMessage: 'Cancel invitation',
    description: 'Revoke an invitation that has not been accepted.',
  },
  cancelled: {
    defaultMessage: 'Invitation cancelled.',
    description: 'Confirmation after revoking a pending invitation.',
  },
  accepted: { defaultMessage: 'Accepted', description: 'Invitation has been accepted.' },
  expires: {
    defaultMessage: 'Expires: {date}',
    description: 'Invitation expiry; date is formatted in the current locale.',
  },
  member: {
    defaultMessage: '<name>{identity}</name> · {role}',
    description:
      'Member identity and localized role, including the separator. The name tag isolates bidirectional user text.',
  },
  members: { defaultMessage: 'Members', description: 'Heading of the shared-space member roster.' },
  owner: { defaultMessage: 'Owner', description: 'Space owner role.' },
  editor: {
    defaultMessage: 'Editor',
    description: 'Space member who can view and change operations.',
  },
  current: { defaultMessage: 'You', description: 'Label for the signed-in member in a roster.' },
  disabled: {
    defaultMessage: 'Email invitations are not configured on this instance.',
    description: 'No SMTP adapter configured.',
  },
  inboxHelp: {
    defaultMessage:
      'These are invitations sent to your verified email to join another space. Accepting keeps your own space. To invite someone to your current space, use Sharing in Settings.',
    description: 'Invitation acceptance instructions.',
  },
  backToSettings: {
    defaultMessage: 'Back to access & account',
    description: 'Return from received invitations to account and sharing settings.',
  },
  empty: {
    defaultMessage: 'No pending invitations for this email address.',
    description: 'Empty invitation inbox.',
  },
  accept: {
    defaultMessage: 'Accept and open space',
    description: 'Explicitly join the invited space as an editor.',
  },
  selection: {
    defaultMessage: 'Current space',
    description: 'Label of the shared-space switcher.',
  },
  loading: { defaultMessage: 'Loading…', description: 'Loading space sharing data.' },
});
