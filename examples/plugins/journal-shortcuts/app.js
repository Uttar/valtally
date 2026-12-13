const labels = {
  en: ['Find expenses', 'Groceries', 'Transport', 'Rent', 'Salary', 'Between accounts'],
  fr: ['Rechercher une dépense', 'Courses', 'Transport', 'Loyer', 'Salaire', 'Entre comptes'],
  ru: ['Найти расходы', 'Продукты', 'Транспорт', 'Аренда', 'Зарплата', 'Между счетами'],
};

/** @param {HTMLElement} element @param {import('../../../apps/web/src/plugins/sdk.js').PluginContext} context */
export function mount(element, context) {
  const [title, groceries, transport, rent, salary, transfer] =
    labels[context.locale.split('-')[0]] ?? labels.en;
  if (context.entry) {
    // The host offers a button only while the comment is empty. No draft is stored here.
    const { entry } = context;
    return entry.subscribe(({ mode, comment }) => {
      entry.suggestComment(comment ? null : { expense: groceries, income: salary, transfer }[mode]);
    });
  }
  const heading = document.createElement('h2');
  heading.textContent = title;
  const group = document.createElement('div');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', title);
  for (const term of [groceries, transport, rent]) {
    const item = document.createElement(context.openJournal ? 'button' : 'span');
    item.textContent = term;
    if (context.openJournal) {
      item.type = 'button';
      item.addEventListener('click', () => context.openJournal(term), { signal: context.signal });
    }
    group.append(item);
  }
  if (!context.openJournal) element.append(heading);
  element.append(group);
  return () => element.replaceChildren();
}
