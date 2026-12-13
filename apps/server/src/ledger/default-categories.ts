// tenancy-family: ledger
import { randomUUID } from 'node:crypto';

import type { Transaction } from 'kysely';

import { appendAuditBatch } from '../audit/service.js';
import { createMutationResults, sha256 } from '../commands/results.js';
import type { DatabaseSchema } from '../database.js';
import type { UiLocale } from '../locales.js';

import type { CATEGORY_ICONS } from './category-appearance.js';
type CategoryIcon = (typeof CATEGORY_ICONS)[number];
type Labels = Readonly<Record<UiLocale, string>>;
type Template = {
  readonly code: string;
  readonly icon: CategoryIcon;
  readonly labels: Labels;
  readonly children: readonly {
    readonly code: string;
    readonly icon: CategoryIcon;
    readonly labels: Labels;
  }[];
};

/** Codes identify the bundled template; names are chosen from the space locale at creation. */
const EXPENSES: readonly Template[] = [
  {
    code: 'housing',
    icon: 'home',
    labels: { en: 'Housing', ru: 'Жильё', fr: 'Logement' },
    children: [
      { code: 'rent', icon: 'home', labels: { en: 'Rent', ru: 'Аренда', fr: 'Loyer' } },
      {
        code: 'utilities',
        icon: 'home',
        labels: { en: 'Utilities', ru: 'Коммунальные услуги', fr: 'Charges du logement' },
      },
      {
        code: 'repairs',
        icon: 'tools',
        labels: { en: 'Repairs', ru: 'Ремонт', fr: 'Réparations' },
      },
      {
        code: 'maintenance',
        icon: 'tools',
        labels: { en: 'Maintenance', ru: 'Содержание', fr: 'Entretien' },
      },
    ],
  },
  {
    code: 'food',
    icon: 'food',
    labels: { en: 'Food', ru: 'Еда', fr: 'Alimentation' },
    children: [
      {
        code: 'groceries',
        icon: 'groceries',
        labels: { en: 'Groceries', ru: 'Продукты', fr: 'Courses alimentaires' },
      },
      { code: 'cafes', icon: 'cafe', labels: { en: 'Cafes', ru: 'Кафе', fr: 'Cafés' } },
      {
        code: 'restaurants',
        icon: 'food',
        labels: { en: 'Restaurants', ru: 'Рестораны', fr: 'Restaurants' },
      },
      {
        code: 'food_delivery',
        icon: 'food',
        labels: { en: 'Food delivery', ru: 'Доставка еды', fr: 'Livraison de repas' },
      },
    ],
  },
  {
    code: 'transport',
    icon: 'transport',
    labels: { en: 'Transport', ru: 'Транспорт', fr: 'Transport' },
    children: [
      {
        code: 'public_transport',
        icon: 'transport',
        labels: {
          en: 'Public transport',
          ru: 'Общественный транспорт',
          fr: 'Transports en commun',
        },
      },
      { code: 'taxi', icon: 'car', labels: { en: 'Taxi', ru: 'Такси', fr: 'Taxi' } },
      { code: 'car', icon: 'car', labels: { en: 'Car', ru: 'Автомобиль', fr: 'Voiture' } },
    ],
  },
  {
    code: 'shopping',
    icon: 'shopping',
    labels: { en: 'Shopping', ru: 'Покупки', fr: 'Achats' },
    children: [
      {
        code: 'clothing',
        icon: 'clothing',
        labels: { en: 'Clothing', ru: 'Одежда', fr: 'Vêtements' },
      },
      {
        code: 'footwear',
        icon: 'clothing',
        labels: { en: 'Footwear', ru: 'Обувь', fr: 'Chaussures' },
      },
      {
        code: 'electronics',
        icon: 'electronics',
        labels: { en: 'Electronics', ru: 'Техника', fr: 'Électronique' },
      },
    ],
  },
  {
    code: 'household',
    icon: 'home',
    labels: { en: 'Household', ru: 'Быт', fr: 'Vie quotidienne' },
    children: [
      {
        code: 'household_goods',
        icon: 'home',
        labels: { en: 'Household goods', ru: 'Товары для дома', fr: 'Articles pour la maison' },
      },
    ],
  },
  {
    code: 'health',
    icon: 'health',
    labels: { en: 'Health', ru: 'Здоровье', fr: 'Santé' },
    children: [
      {
        code: 'doctor_visits',
        icon: 'health',
        labels: { en: 'Doctor visits', ru: 'Врачи', fr: 'Consultations médicales' },
      },
      {
        code: 'lab_tests',
        icon: 'health',
        labels: { en: 'Lab tests', ru: 'Анализы', fr: 'Analyses médicales' },
      },
      {
        code: 'medicines',
        icon: 'health',
        labels: { en: 'Medicines', ru: 'Лекарства', fr: 'Médicaments' },
      },
      { code: 'sports', icon: 'health', labels: { en: 'Sports', ru: 'Спорт', fr: 'Sport' } },
    ],
  },
  {
    code: 'communication',
    icon: 'communication',
    labels: { en: 'Communication', ru: 'Связь', fr: 'Communication' },
    children: [
      {
        code: 'mobile_service',
        icon: 'communication',
        labels: { en: 'Mobile service', ru: 'Мобильная связь', fr: 'Téléphonie mobile' },
      },
      {
        code: 'internet',
        icon: 'communication',
        labels: { en: 'Internet', ru: 'Интернет', fr: 'Internet' },
      },
    ],
  },
  {
    code: 'services',
    icon: 'subscriptions',
    labels: { en: 'Services', ru: 'Сервисы', fr: 'Services' },
    children: [
      {
        code: 'subscriptions',
        icon: 'subscriptions',
        labels: { en: 'Subscriptions', ru: 'Подписки', fr: 'Abonnements' },
      },
    ],
  },
  {
    code: 'leisure',
    icon: 'leisure',
    labels: { en: 'Leisure', ru: 'Досуг', fr: 'Loisirs' },
    children: [
      {
        code: 'entertainment',
        icon: 'leisure',
        labels: { en: 'Entertainment', ru: 'Развлечения', fr: 'Divertissement' },
      },
      {
        code: 'hobbies',
        icon: 'leisure',
        labels: { en: 'Hobbies', ru: 'Хобби', fr: 'Activités de loisir' },
      },
    ],
  },
  {
    code: 'trips',
    icon: 'travel',
    labels: { en: 'Trips', ru: 'Поездки', fr: 'Déplacements' },
    children: [
      {
        code: 'travel',
        icon: 'travel',
        labels: { en: 'Travel', ru: 'Путешествия', fr: 'Voyages' },
      },
    ],
  },
  {
    code: 'family',
    icon: 'family',
    labels: { en: 'Family', ru: 'Семья', fr: 'Famille' },
    children: [
      { code: 'children', icon: 'family', labels: { en: 'Children', ru: 'Дети', fr: 'Enfants' } },
      { code: 'pets', icon: 'pets', labels: { en: 'Pets', ru: 'Питомцы', fr: 'Animaux' } },
    ],
  },
  {
    code: 'education',
    icon: 'education',
    labels: { en: 'Education', ru: 'Образование', fr: 'Éducation' },
    children: [
      {
        code: 'learning',
        icon: 'education',
        labels: { en: 'Learning', ru: 'Обучение', fr: 'Formation' },
      },
    ],
  },
  {
    code: 'mandatory_payments',
    icon: 'payments',
    labels: { en: 'Mandatory payments', ru: 'Обязательные платежи', fr: 'Paiements obligatoires' },
    children: [
      { code: 'taxes', icon: 'payments', labels: { en: 'Taxes', ru: 'Налоги', fr: 'Impôts' } },
      {
        code: 'insurance',
        icon: 'payments',
        labels: { en: 'Insurance', ru: 'Страхование', fr: 'Assurances' },
      },
      {
        code: 'bank_fees',
        icon: 'payments',
        labels: { en: 'Bank fees', ru: 'Банковские комиссии', fr: 'Frais bancaires' },
      },
      {
        code: 'interest',
        icon: 'payments',
        labels: { en: 'Interest', ru: 'Проценты', fr: 'Intérêts' },
      },
    ],
  },
  {
    code: 'gifts',
    icon: 'gift',
    labels: { en: 'Gifts', ru: 'Подарки', fr: 'Cadeaux' },
    children: [
      {
        code: 'gift_spending',
        icon: 'gift',
        labels: { en: 'Gifts', ru: 'Подарки', fr: 'Cadeaux' },
      },
    ],
  },
  {
    code: 'help',
    icon: 'charity',
    labels: { en: 'Help', ru: 'Помощь', fr: 'Aide' },
    children: [
      {
        code: 'charity',
        icon: 'charity',
        labels: { en: 'Charity', ru: 'Благотворительность', fr: 'Dons' },
      },
    ],
  },
  {
    code: 'other_expenses',
    icon: 'other',
    labels: { en: 'Other', ru: 'Прочее', fr: 'Autres' },
    children: [
      {
        code: 'misc_expenses',
        icon: 'other',
        labels: { en: 'Other expenses', ru: 'Прочие расходы', fr: 'Autres dépenses' },
      },
    ],
  },
];

const INCOME: readonly Template[] = [
  {
    code: 'income',
    icon: 'income',
    labels: { en: 'Income', ru: 'Доходы', fr: 'Revenus' },
    children: [
      { code: 'salary', icon: 'income', labels: { en: 'Salary', ru: 'Зарплата', fr: 'Salaire' } },
      {
        code: 'side_work_business',
        icon: 'business',
        labels: {
          en: 'Side work and business',
          ru: 'Подработка и бизнес',
          fr: 'Activités complémentaires et professionnelles',
        },
      },
      {
        code: 'interest_dividends',
        icon: 'income',
        labels: {
          en: 'Interest and dividends',
          ru: 'Проценты и дивиденды',
          fr: 'Intérêts et dividendes',
        },
      },
      {
        code: 'benefits_payments',
        icon: 'payments',
        labels: {
          en: 'Benefits and payments',
          ru: 'Пособия и выплаты',
          fr: 'Prestations et allocations',
        },
      },
      { code: 'income_gifts', icon: 'gift', labels: { en: 'Gifts', ru: 'Подарки', fr: 'Cadeaux' } },
      { code: 'other_income', icon: 'other', labels: { en: 'Other', ru: 'Прочее', fr: 'Autres' } },
    ],
  },
];

/** Ledger owns the category write; the caller supplies its space-creation transaction. */
export async function createDefaultCategoriesInContext(
  trx: Transaction<DatabaseSchema>,
  financialSpaceId: string,
  actorId: string,
  locale: UiLocale,
): Promise<void> {
  const rows: {
    id: string;
    financial_space_id: string;
    template_code: string;
    name: string;
    direction: 'expense' | 'income';
    parent_id: string | null;
    sort_order: number;
    icon: CategoryIcon;
  }[] = [];
  let sortOrder = 0;
  for (const [direction, templates] of [
    ['expense', EXPENSES],
    ['income', INCOME],
  ] as const) {
    for (const template of templates) {
      const parentId = randomUUID();
      rows.push({
        id: parentId,
        financial_space_id: financialSpaceId,
        template_code: `${direction}_${template.code}`,
        name: template.labels[locale],
        direction,
        parent_id: null,
        sort_order: sortOrder++,
        icon: template.icon,
      });
      for (const child of template.children) {
        rows.push({
          id: randomUUID(),
          financial_space_id: financialSpaceId,
          template_code: `${direction}_${template.code}_${child.code}`,
          name: child.labels[locale],
          direction,
          parent_id: parentId,
          sort_order: sortOrder++,
          icon: child.icon,
        });
      }
    }
  }
  await trx.insertInto('categories').values(rows).execute();
  const mutations = createMutationResults();
  const correlations = new Map<string, string>();
  for (const row of rows) {
    const reservation = await mutations.reserve(
      trx,
      {
        financialSpaceId,
        actorId,
        operationId: 'createCategory',
        idempotencyKeyHash: sha256(randomUUID()),
        requestDigest: sha256(JSON.stringify({ template: row.template_code, locale })),
      },
      row.id,
    );
    correlations.set(row.id, reservation.correlationId);
  }
  const occurredAt = new Date();
  await appendAuditBatch(
    trx,
    rows.map((row) => ({
      kind: 'category.created' as const,
      financialSpaceId,
      actorId,
      targetId: row.id,
      correlationId: correlations.get(row.id)!,
      occurredAt,
      authentication: { mechanism: 'owner_session' as const },
    })),
  );
}
