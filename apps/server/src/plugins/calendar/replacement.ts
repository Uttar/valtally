import { ConfigurationFailure } from '../../commands/configuration.js';
import type { SchedulesTable } from '../../database.js';
import { validDate, type Frequency } from './dates.js';

/** A replacement preserves the anchor only when the next payment itself is unchanged. */
export function replacementRecurrence(
  source: Pick<
    SchedulesTable,
    'start_date' | 'frequency' | 'next_index' | 'next_date' | 'archived'
  >,
  date: string,
  frequency: Frequency,
  lastProcessedDate?: string,
): Pick<SchedulesTable, 'start_date' | 'next_index' | 'next_date'> {
  if (source.archived || !source.next_date) throw new ConfigurationFailure('precondition_failed');
  if (
    !validDate(date) ||
    date < source.next_date ||
    (lastProcessedDate !== undefined && date <= lastProcessedDate)
  )
    throw new ConfigurationFailure('validation_failed');
  return {
    start_date:
      frequency === source.frequency && date === source.next_date ? source.start_date : date,
    next_index: frequency === source.frequency && date === source.next_date ? source.next_index : 0,
    next_date: date,
  };
}
