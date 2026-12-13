// Entirely fictional, fixed-date fixture. All financial calculations use atomic bigint.
export function money(value, scale = 2) {
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  const fraction = digits.slice(-scale).replace(/0+$/, '');
  return `${sign}${digits.slice(0, -scale)}${fraction ? `.${fraction}` : ''}`;
}

export const accounts = [
  { name: 'Everyday account', currency: 'EUR', opening: 450000n, role: 'asset' },
  { name: 'Emergency savings', currency: 'EUR', opening: 1200000n, role: 'asset' },
  { name: 'Pocket cash', currency: 'EUR', opening: 15000n, role: 'asset' },
  { name: 'Travel dollars', currency: 'USD', opening: 25000n, role: 'asset' },
  { name: 'Credit card', currency: 'EUR', opening: 0n, role: 'liability' },
  { name: 'Previous bank', currency: 'EUR', opening: 100000n, role: 'asset' },
  { name: 'Bitcoin savings', currency: 'BTC', opening: 1000000n, role: 'asset' },
];

const categories = [
  'Groceries',
  'Coffee and bakery',
  'Household supplies',
  'Personal care',
  'Leisure',
  'Meals out',
  'Local transport',
  'Health',
];
const purchases = [
  'Produce market',
  'Bakery counter',
  'Home essentials',
  'Pharmacy purchase',
  'Weekend activity',
  'Lunch purchase',
  'Transit ticket',
  'Wellbeing purchase',
];
const date = (value) => value.toISOString().slice(0, 10);
const scaleOf = (currency) => (currency === 'BTC' ? 8 : 2);

export function generateDemo() {
  const entries = [];
  const balances = accounts.map((a) => a.opening);
  const monthly = [];
  let negativeAssetBalances = 0;
  let state = 1272026;
  const random = (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 65536) % bound;
  };
  for (let month = 0; month < 60; month++) {
    const start = new Date(Date.UTC(2021, 8 + month, 14));
    const end = new Date(Date.UTC(2021, 9 + month, 13));
    const days = Math.round((end - start) / 86400000) + 1;
    const target = month < 40 ? 417 : 416;
    const rows = [];
    let income = 0n,
      expense = 0n;
    const add = (day, account, amount, kind, category, comment, destination, received) => {
      const a = accounts[account];
      const dest = destination === undefined ? null : accounts[destination];
      const row = {
        effective_date: date(new Date(start.getTime() + day * 86400000)),
        operation: dest
          ? a.currency === dest.currency
            ? 'same_asset_transfer'
            : 'fx_transfer'
          : kind,
        source_account: a.name,
        source_currency: a.currency,
        source_quantity: money(amount, scaleOf(a.currency)),
        destination: dest
          ? {
              account: dest.name,
              currency: dest.currency,
              quantity: money(received, scaleOf(dest.currency)),
            }
          : null,
        category: dest ? null : { name: category, direction: kind },
        tag: dest
          ? 'Account movement'
          : category === 'Salary'
            ? 'Recurring income'
            : day > 23
              ? 'Month end'
              : 'Daily life',
        comment,
        provenance: {
          reporting_quantity: money(amount, scaleOf(a.currency)),
          reporting_currency: a.currency,
          advisory_rate: null,
          source_precision: scaleOf(a.currency),
          comparison_precision: scaleOf(dest?.currency ?? a.currency),
          system_category: dest ? '' : category,
          transfer_category: dest ? 'Transfer' : null,
        },
        warnings: [],
      };
      rows.push({ row, account, amount, destination, received, kind });
      if (!dest && a.currency === 'EUR') {
        if (kind === 'income') income += amount;
        else expense += amount;
      }
    };
    const salary = 410000n + BigInt(Math.floor(month / 12)) * 15000n;
    add(0, 0, salary, 'income', 'Salary', 'Monthly salary — fictional employer');
    if (month % 6 === 5) add(1, 0, 70000n, 'income', 'Bonus', 'Half-year performance bonus');
    add(
      1,
      0,
      115000n + BigInt(Math.floor(month / 12)) * 2000n,
      'expense',
      'Rent',
      'Apartment rent',
    );
    add(2, 0, 12000n + BigInt(random(5000)), 'expense', 'Utilities', 'Electricity and water');
    add(2, 0, 4500n, 'expense', 'Internet and phone', 'Monthly connectivity');
    add(3, 0, 6500n, 'expense', 'Insurance', 'Home and personal insurance');
    add(3, 4, 8900n, 'expense', 'Subscriptions', 'Gym, media and software');
    add(4, 0, 8900n, 'transfer', null, 'Credit card settlement', 4, 8900n);
    add(4, 0, 40000n, 'transfer', null, 'Emergency fund contribution', 1, 40000n);
    add(4, 0, 18000n, 'transfer', null, 'Cash withdrawal', 2, 18000n);
    add(
      5,
      0,
      10000n,
      'transfer',
      null,
      'Travel currency purchase',
      3,
      10800n + BigInt(month % 7) * 100n,
    );
    add(7, 3, 7500n, 'expense', 'Travel', 'Travel booking in dollars');
    if (month % 12 === 8) add(10, 1, 85000n, 'expense', 'Holiday', 'Annual holiday accommodation');
    if (month % 12 === 2) add(12, 0, 25000n, 'expense', 'Gifts', 'Seasonal gifts');
    if (month % 12 === 6)
      add(8, 0, 10000n, 'transfer', null, 'Small bitcoin savings purchase', 6, 200000n);
    if (month === 0)
      add(0, 5, 100000n, 'transfer', null, 'Close previous bank account', 0, 100000n);
    const smallCount = target - rows.length;
    for (let i = 0; i < smallCount; i++) {
      const day = Math.floor((i * days) / smallCount);
      const category = random(categories.length);
      // Item-level personal ledger: several small lines may form one shopping trip.
      add(
        day,
        i % 10 === 0 ? 2 : 0,
        100n + BigInt(random(600)),
        'expense',
        categories[category],
        `${purchases[category]} — item ${String(i + 1)}`,
      );
    }
    rows.sort((a, b) => a.row.effective_date.localeCompare(b.row.effective_date));
    for (const e of rows) {
      balances[e.account] += e.kind === 'income' ? e.amount : -e.amount;
      if (e.destination !== undefined) balances[e.destination] += e.received;
      if (accounts.some((a, i) => a.role === 'asset' && balances[i] < 0n)) negativeAssetBalances++;
      entries.push(e.row);
    }
    monthly.push({
      from: date(start),
      to: date(end),
      income: income.toString(),
      expense: expense.toString(),
    });
  }
  // Keep the five-year end date represented even when integer day allocation stops early.
  entries.at(-1).effective_date = '2026-09-13';
  return {
    version: 'fictional-person.v1',
    from: '2021-09-14',
    to: '2026-09-13',
    accounts: accounts.map((a, i) => ({
      ...a,
      opening: money(a.opening, scaleOf(a.currency)),
      balance: money(balances[i], scaleOf(a.currency)),
    })),
    entries,
    summary: {
      operations: entries.length,
      months: 60,
      salaryPayments: 60,
      negativeAssetBalances,
      monthly,
    },
  };
}
