import { defineMessages } from 'react-intl';
export const accountDeletionMessages = defineMessages({
  title: {
    defaultMessage: 'Delete account',
    description: 'Account erasure section and confirmation title.',
  },
  help: {
    defaultMessage:
      'Permanently delete your account and personal financial spaces. Shared history is preserved. Transfer ownership of shared spaces before continuing.',
    description: 'Account erasure scope before opening its confirmation.',
  },
  warning: {
    defaultMessage:
      'This permanently deletes your personal spaces, transactions, imports and preferences. All sessions and access tokens will stop working. This cannot be undone. Shared history keeps anonymous audit references. Backups and legally retained payment records are not erased by this action.',
    description: 'Complete irreversible account erasure warning.',
  },
  localClosure: {
    defaultMessage:
      'Deleting the local instance owner closes this installation. Web setup will remain locked. Starting again requires an administrator to install a new instance with an empty database.',
    description:
      'Local instance owner erasure consequence and explicit administrator-only restart.',
  },
  confirm: {
    defaultMessage:
      'I understand that my account and personal financial data will be permanently deleted.',
    description: 'Explicit confirmation checkbox for account erasure.',
  },
  password: {
    defaultMessage: 'Current password',
    description: 'Local owner password to authenticate account erasure.',
  },
  cancel: {
    defaultMessage: 'Cancel',
    description: 'Cancel account erasure or ownership transfer without writing.',
  },
  deleting: {
    defaultMessage: 'Deleting account…',
    description: 'Pending irreversible account erasure request.',
  },
  deleted: {
    defaultMessage: 'Your account and personal financial spaces have been deleted.',
    description: 'Successful local erasure status on the signed-out screen.',
  },
  pending: {
    defaultMessage:
      'Your account is closed and your personal financial spaces have been deleted. Removal of your sign-in or payment profile is queued and will retry automatically.',
    description: 'Honest status while durable provider erasure is pending.',
  },
  transfer: {
    defaultMessage: 'Transfer ownership',
    description: 'Shared-space ownership transfer button and dialog heading.',
  },
  transferHelp: {
    defaultMessage:
      'Choose an existing member to become the owner. You will become an editor and can then delete your account without deleting this shared space.',
    description: 'Ownership transfer consequences and account erasure prerequisite.',
  },
  successor: {
    defaultMessage: 'New owner',
    description: 'Member selector for space ownership transfer.',
  },
  transferConfirm: {
    defaultMessage: 'I agree to give this member ownership of the space and become an editor.',
    description: 'Explicit confirmation for authority-changing ownership transfer.',
  },
  transferred: {
    defaultMessage: 'Ownership transferred. Shared history is preserved.',
    description: 'Successful shared-space ownership transfer.',
  },
});
