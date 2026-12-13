interface DisplayedOccurrence {
  readonly scheduleId: string;
  readonly date: string;
  readonly expectedVersion: number;
}

export interface ConfirmationCommand extends DisplayedOccurrence {
  readonly key: string;
}

/** One finite activation, independent of schedules revealed by later reads. */
export function createConfirmationBatch(
  displayed: readonly DisplayedOccurrence[],
  makeKey: () => string,
) {
  const commands = displayed.map((row) => Object.freeze({ ...row, key: makeKey() }));
  let completed = 0;
  let inFlight: Promise<void> | undefined;
  return {
    total: commands.length,
    get completed() {
      return completed;
    },
    run(
      confirm: (command: ConfirmationCommand) => Promise<void>,
      onProgress?: (completed: number) => void,
    ): Promise<void> {
      if (inFlight) return inFlight;
      inFlight = (async () => {
        while (completed < commands.length) {
          // Advance only after a definite success. An unknown response retains this exact object/key.
          await confirm(commands[completed]!);
          completed += 1;
          onProgress?.(completed);
        }
      })().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}

export type ConfirmationBatch = ReturnType<typeof createConfirmationBatch>;
