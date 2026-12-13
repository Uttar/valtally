export type ReviewChoice = {
  comment?: string;
  selected: boolean;
  kind: '' | 'import' | 'skip' | 'transfer' | 'link';
  entry: string;
  category: string;
  other: string;
  quantity: string;
  tags: { id?: string; name: string }[];
};

export function reviewTagMetadata(tags: ReviewChoice['tags']) {
  return {
    tag_ids: tags.flatMap((tag) => (tag.id === undefined ? [] : [tag.id])),
    tags: tags.filter((tag) => tag.id === undefined).map((tag) => tag.name),
  };
}

export function patchSelectedReview(
  choices: Record<string, ReviewChoice>,
  patch: Partial<ReviewChoice>,
  importsOnly = false,
): Record<string, ReviewChoice> {
  return Object.fromEntries(
    Object.entries(choices).map(([id, choice]) => [
      id,
      choice.selected && (!importsOnly || choice.kind === 'import' || choice.kind === 'transfer')
        ? { ...choice, ...patch }
        : choice,
    ]),
  );
}
