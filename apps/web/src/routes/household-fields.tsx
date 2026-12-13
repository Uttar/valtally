import { useQuery } from '@tanstack/react-query';
import { defineMessages, useIntl } from 'react-intl';
import { getHousehold, type ListJournalParams } from '../api/generated/valtally.js';
import { spaceQueryKey } from '../api/space-cache.js';
import { problemMessage } from '../auth/problems.js';
import { problemCodeOf } from '../auth/session.js';
import { FormAlert } from './credential-form.js';
import { SearchableSelect } from './searchable-select.js';
import styles from './workspace.module.css';
export function orderedFieldOptions<T extends { id: string; name: string }>(
  options: readonly T[],
  locale: string,
): T[] {
  return [...options].sort(
    (a, b) => a.name.localeCompare(b.name, locale) || a.id.localeCompare(b.id),
  );
}
export const householdMessages = defineMessages({
  alphabeticalOptions: {
    defaultMessage: 'Choices are shown alphabetically in previews and transactions.',
    description: 'Document the stable custom-field choice display order.',
  },
  emptyPeople: {
    defaultMessage:
      'No participants to show. Add people such as family members to track who an account or transaction belongs to. This is optional.',
    description: 'Empty participants list purpose and an example, including archived-only lists.',
  },
  emptyFields: {
    defaultMessage:
      'No transaction fields to show. Add optional choices such as Project or Trip to group and filter transactions.',
    description: 'Empty custom fields list purpose and examples.',
  },
  propertyOwners: {
    defaultMessage: 'Property owners',
    description: 'Household participants assigned to this property object.',
  },
  walletOwners: {
    defaultMessage: 'Wallet owners',
    description: 'Ownership settings for this wallet and its linked accounts.',
  },
  saveOwners: { defaultMessage: 'Save owners', description: 'Save current ownership selection.' },
  ownersSaved: { defaultMessage: 'Owners saved.', description: 'Ownership update confirmation.' },
  showArchived: {
    defaultMessage: 'Show archived',
    description: 'Include archived participants or custom fields.',
  },
  options: {
    defaultMessage: 'Choices',
    description: 'Available values for a custom transaction field.',
  },
  visible: {
    defaultMessage: 'Available',
    description: 'Whether an existing option is available for new operations.',
  },
  removeOption: {
    defaultMessage: 'Remove',
    description: 'Remove an unsaved choice from a custom field.',
  },
  preview: {
    defaultMessage: 'In the transaction form',
    description: 'Live preview of the custom field.',
  },
  fieldExample: {
    defaultMessage: 'For example, Priority',
    description: 'Example custom field name placeholder.',
  },
  optionExample: {
    defaultMessage: 'Choice name',
    description: 'Custom field option input placeholder.',
  },

  title: {
    defaultMessage: 'Participants',
    description: 'Manage household people and account ownership.',
  },
  everyone: {
    defaultMessage: 'All',
    description: 'A shared operation without attribution to one participant.',
  },
  participant: {
    defaultMessage: 'Participant',
    description: 'Optional person attributed to this operation, independent of account ownership.',
  },
  people: { defaultMessage: 'People', description: 'Household people list.' },
  fields: { defaultMessage: 'Transaction fields', description: 'Optional operation fields list.' },
  owners: {
    defaultMessage: 'Account owners',
    description: 'Manage current account or wallet ownership.',
  },
  addPerson: {
    defaultMessage: 'Add participant',
    description: 'Create a household person without login.',
  },
  addField: {
    defaultMessage: 'Add field',
    description: 'Create an optional single-choice transaction field.',
  },
  addOption: {
    defaultMessage: 'Add option',
    description: 'Append an option with a new stable identity.',
  },
  optionName: { defaultMessage: 'Option name', description: 'Label for a single-choice option.' },
  fieldName: {
    defaultMessage: 'Field name',
    description: 'Name of a configurable transaction field.',
  },
  personName: { defaultMessage: 'Participant name', description: 'Name of a household person.' },
  archived: {
    defaultMessage: 'Archived',
    description: 'Hide this reference from new selections while retaining history.',
  },
  applies: {
    defaultMessage: 'Show for',
    description: 'Operation kinds where an optional field is available.',
  },
  unspecified: {
    defaultMessage: 'Not specified',
    description: 'No optional field value or ownership selection.',
  },
  allPeople: {
    defaultMessage: 'All participants',
    description: 'Do not filter by current account ownership.',
  },
  allFields: { defaultMessage: 'All fields', description: 'Do not filter by transaction field.' },
  anyOption: {
    defaultMessage: 'Any selected value',
    description: 'Match operations with any value for the selected field.',
  },
  owner: { defaultMessage: 'Account owner', description: 'Filter by current account ownership.' },
  field: {
    defaultMessage: 'Transaction field',
    description: 'Filter operations by an optional field.',
  },
  option: {
    defaultMessage: 'Field value',
    description: 'Filter operations by a single-choice value.',
  },
  personHint: {
    defaultMessage:
      'Add people to assign to transactions and manage their accounts. Adding a person does not give them access.',
    description: 'Explain the boundary between household people and login authority.',
  },
  fieldHint: {
    defaultMessage:
      'Fields are optional. Used field names, option names and transaction kinds stay fixed; archive old options and add new ones when their meaning changes.',
    description: 'Explain revision-safe field configuration.',
  },
  inherit: {
    defaultMessage:
      'This account inherits its owners from its wallet. Edit the wallet owners to change them.',
    description: 'Explain why attached account owners cannot be edited separately.',
  },
  wallet: {
    defaultMessage: 'Wallet',
    description: 'Choose a wallet whose accounts inherit its owners.',
  },
  choose: {
    defaultMessage: 'Choose an account or wallet',
    description: 'Empty ownership target selection.',
  },
  save: { defaultMessage: 'Save', description: 'Commit the current household configuration.' },
  retry: {
    defaultMessage: 'Retry save',
    description: 'Retry the exact pending configuration command.',
  },
  cancel: {
    defaultMessage: 'Cancel',
    description: 'Explicitly discard the unsaved household editor.',
  },
  edit: { defaultMessage: 'Edit', description: 'Open a household reference for editing.' },
  reload: {
    defaultMessage: 'Reload saved version',
    description: 'Discard stale draft and load current configuration.',
  },
  previous: {
    defaultMessage: 'Previous page',
    description: 'Read the previous ownership target page.',
  },
  next: { defaultMessage: 'Next page', description: 'Read the next ownership target page.' },
});
export function useHousehold(spaceId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: spaceQueryKey(spaceId, 'household'),
    queryFn: async ({ signal }) => {
      const r = await getHousehold(spaceId, { signal });
      if (r.status !== 200) throw new Error('household unavailable');
      return r.data;
    },
    retry: false,
  });
}
export type FieldSelection = { field_id: string; option_id: string };
export function TransactionFields({
  spaceId,
  kind,
  value,
  onChange,
  disabled = false,
}: {
  readonly spaceId: string;
  readonly kind: 'expense' | 'income' | 'transfer';
  readonly value: readonly FieldSelection[];
  readonly onChange: (value: FieldSelection[]) => void;
  readonly disabled?: boolean;
}) {
  const query = useHousehold(spaceId),
    intl = useIntl();
  const fields = query.data?.fields.filter(
    (f) => (!f.archived && f.applies_to.includes(kind)) || value.some((v) => v.field_id === f.id),
  );
  if (!fields?.length && !query.isError) return null;
  return (
    <fieldset disabled={disabled} className={styles['transactionFields']}>
      <legend className={styles['searchLabel']}>
        {intl.formatMessage(householdMessages.fields)}
      </legend>
      {query.isError ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      {fields?.map((f) => (
        <SearchableSelect
          key={f.id}
          name={`entry-field-${f.id}`}
          label={f.name}
          value={value.find((v) => v.field_id === f.id)?.option_id ?? ''}
          options={orderedFieldOptions(f.options, intl.locale)
            .filter((o) => (!f.archived && !o.archived) || value.some((v) => v.option_id === o.id))
            .map((o) => ({ id: o.id, name: o.name }))}
          emptyLabel={intl.formatMessage(householdMessages.unspecified)}
          disabled={disabled || !f.applies_to.includes(kind)}
          onChange={(id) =>
            onChange([
              ...value.filter((v) => v.field_id !== f.id),
              ...(id ? [{ field_id: f.id, option_id: id }] : []),
            ])
          }
        />
      ))}
    </fieldset>
  );
}
export function HouseholdFilters({
  spaceId,
  value,
  onChange,
}: {
  readonly spaceId: string;
  readonly value: ListJournalParams;
  readonly onChange: (v: {
    person_id?: string | undefined;
    field_id?: string | undefined;
    option_id?: string | undefined;
  }) => void;
}) {
  const query = useHousehold(spaceId),
    intl = useIntl(),
    t = (key: keyof typeof householdMessages) => intl.formatMessage(householdMessages[key]);
  const field = query.data?.fields.find((f) => f.id === value.field_id);
  return (
    <>
      {query.isError ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      <SearchableSelect
        name="household-owner"
        label={t('owner')}
        value={value.person_id ?? ''}
        options={query.data?.people.map((p) => ({ id: p.id, name: p.name })) ?? []}
        emptyLabel={t('allPeople')}
        onChange={(id) => onChange({ person_id: id || undefined })}
      />
      <SearchableSelect
        name="household-field"
        label={t('field')}
        value={value.field_id ?? ''}
        options={query.data?.fields.map((f) => ({ id: f.id, name: f.name })) ?? []}
        emptyLabel={t('allFields')}
        onChange={(id) => onChange({ field_id: id || undefined, option_id: undefined })}
      />
      {field ? (
        <SearchableSelect
          name="household-option"
          label={t('option')}
          value={value.option_id ?? ''}
          options={orderedFieldOptions(field.options, intl.locale).map((o) => ({
            id: o.id,
            name: o.name,
          }))}
          emptyLabel={t('anyOption')}
          onChange={(id) => onChange({ option_id: id || undefined })}
        />
      ) : null}
    </>
  );
}

export function TransactionParticipant({
  spaceId,
  value,
  onChange,
  disabled = false,
}: {
  readonly spaceId: string;
  readonly value: string | null;
  readonly onChange: (value: string | null) => void;
  readonly disabled?: boolean;
}) {
  const query = useHousehold(spaceId),
    intl = useIntl();
  return (
    <>
      {query.isError ? <FormAlert message={problemMessage(problemCodeOf(query.error))} /> : null}
      <SearchableSelect
        name="entry-participant"
        label={intl.formatMessage(householdMessages.participant)}
        value={value ?? ''}
        options={
          query.data?.people
            .filter((person) => !person.archived || person.id === value)
            .map((person) => ({ id: person.id, name: person.name })) ?? []
        }
        emptyLabel={intl.formatMessage(householdMessages.everyone)}
        disabled={disabled || !query.data}
        onChange={(id) => onChange(id || null)}
      />
    </>
  );
}
