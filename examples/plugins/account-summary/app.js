/** Standalone ESM: no build dependencies, globals, credentials or financial logging. */
export async function mount(element, context) {
  const titles = { ru: 'Остатки по валютам', fr: 'Soldes par devise', en: 'Balances by currency' };
  const title = document.createElement('h2');
  title.textContent = titles[context.locale.split('-')[0]] ?? titles.en;
  if (context.surface !== 'page') element.append(title);
  const { data } = await context.request('plugins/account-summary/summary');
  if (context.signal.aborted) return () => {};
  const list = document.createElement('ul');
  for (const position of data.positions) {
    const item = document.createElement('li');
    const value = document.createElement('bdi');
    value.textContent = `${context.formatDecimal?.(position.quantity) ?? position.quantity} ${position.asset.code}`;
    item.append(value);
    list.append(item);
  }
  element.append(list);
  return () => element.replaceChildren();
}
