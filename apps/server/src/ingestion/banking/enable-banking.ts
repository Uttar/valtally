import { createHash, createPrivateKey, sign } from 'node:crypto';
import type { BankAccount, BankBalance, BankInstitution } from './provider.js';

// Only these documented enum values may cross the upstream response/log boundary.
export const PROVIDER_ERROR_CODES = [
  'ACCESS_DENIED',
  'ACCOUNT_DOES_NOT_EXIST',
  'ALREADY_AUTHORIZED',
  'ASPSP_ACCOUNT_NOT_ACCESSIBLE',
  'ASPSP_ERROR',
  'ASPSP_PSU_ACTION_REQUIRED',
  'ASPSP_RATE_LIMIT_EXCEEDED',
  'ASPSP_TIMEOUT',
  'AUTHORIZATION_NOT_PROVIDED',
  'CLOSED_SESSION',
  'EXPIRED_AUTHORIZATION_CODE',
  'EXPIRED_SESSION',
  'INVALID_ACCOUNT_ID',
  'INVALID_HOST',
  'NO_ACCOUNTS_ADDED',
  'PSU_HEADER_INVALID',
  'PSU_HEADER_NOT_PROVIDED',
  'REDIRECT_URI_NOT_ALLOWED',
  'REVOKED_SESSION',
  'SESSION_DOES_NOT_EXIST',
  'UNAUTHORIZED_ACCESS',
  'UNAUTHORIZED_IP',
  'WRONG_ASPSP_PROVIDED',
  'WRONG_AUTHORIZATION_CODE',
  'WRONG_CREDENTIALS_PROVIDED',
  'WRONG_REQUEST_PARAMETERS',
  'WRONG_SESSION_STATUS',
] as const;
type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];
type AuthorizationUrlIssue =
  | 'authorization_url_invalid'
  | 'authorization_url_scheme'
  | 'authorization_url_host'
  | 'authorization_url_port'
  | 'authorization_url_credentials'
  | 'authorization_url_fragment'
  | 'authorization_url_path';
type BalanceField =
  | 'balance_account_id'
  | 'balance_list'
  | 'balance_record'
  | 'balance_amount_object'
  | 'balance_amount'
  | 'balance_currency'
  | 'balance_type'
  | 'balance_reference_date'
  | 'balance_last_change_date_time';
type ProviderOperation =
  'institutions' | 'authorization' | 'application' | 'session' | 'balances' | 'transactions';
interface ProviderDiagnostic {
  readonly operation: ProviderOperation;
  readonly httpStatus: number | null;
  readonly reason:
    'http_error' | 'signing' | 'transport' | 'response' | AuthorizationUrlIssue | BalanceField;
  readonly providerError?: ProviderErrorCode | 'unrecognized' | 'unreadable';
  readonly redirectCheck?: {
    readonly sha256: string;
    readonly registered: boolean | null;
    readonly applicationMatches: boolean | null;
  };
}
export class BankProviderFailure extends Error {
  constructor(
    readonly code:
      | 'bank_provider_unavailable'
      | 'bank_provider_rejected'
      | 'bank_provider_unsupported'
      | 'bank_authorization_invalid',
    readonly diagnostic?: ProviderDiagnostic,
  ) {
    super(code);
  }
}
export interface EnableBankingCredentials {
  readonly applicationId: string;
  readonly privateKey: string;
}
export interface EnableBank extends BankInstitution {
  readonly maximumConsentSeconds: number;
}
export interface EnableSession {
  readonly id: string;
  readonly validUntil: string;
  readonly accounts: readonly (BankAccount & {
    readonly identificationHash: string;
    readonly available: boolean;
  })[];
}
const fail = (): never => {
  throw new BankProviderFailure('bank_provider_unsupported');
};
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : fail();
}
function text(value: unknown, max = 200): string {
  return typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    !value.includes('\u0000') &&
    !/[\p{Cs}]/u.test(value)
    ? value
    : fail();
}
function uuid(value: unknown): string {
  const v = text(value, 36);
  return /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(v) ? v.toLowerCase() : fail();
}
function currency(value: unknown): string {
  const v = text(value, 3);
  return /^[A-Z]{3}$/.test(v) ? v : fail();
}
function array(value: unknown, maximum: number): unknown[] {
  return Array.isArray(value) && value.length <= maximum ? value : fail();
}
function instant(value: unknown): string {
  const v = text(value, 64);
  return /^\d{4}-\d\d-\d\dT/.test(v) && Number.isFinite(Date.parse(v))
    ? new Date(v).toISOString()
    : fail();
}
export function exactBankAmount(value: unknown): { amount: string; atoms: string; scale: number } {
  const raw = text(value, 110);
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return fail();
  const negative = raw.startsWith('-');
  const [whole = '', fraction = ''] = raw.replace(/^-/, '').split('.');
  if (fraction.length > 30) return fail();
  const digits = (whole + fraction).replace(/^0+/, '') || '0';
  if (digits.length > 78) return fail();
  const atoms = (negative && digits !== '0' ? '-' : '') + digits;
  const integral = whole.replace(/^0+/, '') || '0';
  const fractional = fraction.replace(/0+$/, '');
  const amount =
    (negative && digits !== '0' ? '-' : '') + integral + (fractional ? '.' + fractional : '');
  return { amount, atoms, scale: fraction.length };
}
export interface ObservedBankBalance extends BankBalance {
  readonly atoms: string;
  readonly scale: number;
  readonly sourceTime: string | null;
  readonly referenceDate: string | null;
}
export function enableBankingJwt(credentials: EnableBankingCredentials, now = Date.now()): string {
  const encoded = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const unsigned =
    encoded({ typ: 'JWT', alg: 'RS256', kid: credentials.applicationId }) +
    '.' +
    encoded({
      iss: 'enablebanking.com',
      aud: 'api.enablebanking.com',
      iat: Math.floor(now / 1000),
      exp: Math.floor(now / 1000) + 300,
    });
  try {
    return (
      unsigned +
      '.' +
      sign('RSA-SHA256', Buffer.from(unsigned), createPrivateKey(credentials.privateKey)).toString(
        'base64url',
      )
    );
  } catch {
    throw new BankProviderFailure('bank_provider_rejected');
  }
}
export function trustedAuthorizationUrl(value: unknown): string {
  const reject = (reason: AuthorizationUrlIssue): never => {
    throw new BankProviderFailure('bank_provider_unsupported', {
      operation: 'authorization',
      httpStatus: 200,
      reason,
    });
  };
  let url: URL;
  try {
    url = new URL(text(value, 8192));
  } catch {
    return reject('authorization_url_invalid');
  }
  if (url.protocol !== 'https:') return reject('authorization_url_scheme');
  // Both origins are documented during the provider's 2026 authorization UI migration.
  if (!['auth.enablebanking.com', 'tilisy.enablebanking.com'].includes(url.hostname))
    return reject('authorization_url_host');
  if (url.port) return reject('authorization_url_port');
  if (url.username || url.password) return reject('authorization_url_credentials');
  if (url.hash) return reject('authorization_url_fragment');
  if (!url.pathname.startsWith('/ais/')) return reject('authorization_url_path');
  return url.href;
}
/** Read bounded JSON without retaining or propagating provider prose. */
async function responseObject(
  response: Response,
  maximumBytes: number,
): Promise<Record<string, unknown>> {
  if (!response.body) return fail();
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.byteLength;
      if (size > maximumBytes) {
        await reader.cancel();
        return fail();
      }
      chunks.push(next.value);
    }
    return object(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    return fail();
  } finally {
    reader.releaseLock();
  }
}
async function providerErrorCode(
  response: Response,
): Promise<ProviderErrorCode | 'unrecognized' | 'unreadable'> {
  try {
    const value = (await responseObject(response, 16 * 1024))['error'];
    return PROVIDER_ERROR_CODES.find((code) => code === value) ?? 'unrecognized';
  } catch {
    return 'unreadable';
  }
}
/** Fixed API destination; neither bank input nor provider redirects can change server egress. */
export function createEnableBankingProvider(fetcher: typeof fetch = fetch) {
  async function request(
    credentials: EnableBankingCredentials,
    operation: ProviderOperation,
    path: string,
    body?: unknown,
    limits = { timeoutMs: 15000, maximumBytes: 4 * 1024 * 1024 },
  ): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
    let httpStatus: number | null = null;
    let reason: ProviderDiagnostic['reason'] = 'signing';
    try {
      const jwt = enableBankingJwt(credentials);
      reason = 'transport';
      const response = await fetcher('https://api.enablebanking.com' + path, {
        method: body === undefined ? 'GET' : 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          authorization: 'Bearer ' + jwt,
          accept: 'application/json',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      httpStatus = response.status;
      reason = 'response';
      if (!response.ok) {
        const providerError = await providerErrorCode(response);
        throw new BankProviderFailure(
          response.status === 429 || response.status >= 500
            ? 'bank_provider_unavailable'
            : 'bank_provider_rejected',
          { operation, httpStatus, reason: 'http_error', providerError },
        );
      }
      return await responseObject(response, limits.maximumBytes);
    } catch (error) {
      if (error instanceof BankProviderFailure && error.diagnostic) throw error;
      throw new BankProviderFailure(
        error instanceof BankProviderFailure ? error.code : 'bank_provider_unavailable',
        { operation, httpStatus, reason },
      );
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    async transactions(
      credentials: EnableBankingCredentials,
      sourceId: string,
      from: string | null,
      continuation: string | null,
    ) {
      const query = new URLSearchParams({ strategy: 'longest' });
      if (from !== null) query.set('date_from', bankHistoryDate(from));
      if (continuation !== null) query.set('continuation_key', text(continuation, 8192));
      const response = await request(
        credentials,
        'transactions',
        '/accounts/' + uuid(sourceId) + '/transactions?' + query.toString(),
      );
      try {
        return {
          items: array(response['transactions'], 1000).map(normalizeBankTransaction),
          continuation:
            response['continuation_key'] == null ? null : text(response['continuation_key'], 8192),
        };
      } catch {
        throw new BankProviderFailure('bank_provider_unsupported', {
          operation: 'transactions',
          httpStatus: 200,
          reason: 'response',
        });
      }
    },
    kind: 'enable_banking' as const,
    capabilities: { accounts: true, balances: true, transactions: true } as const,
    async banks(credentials: EnableBankingCredentials, country: string): Promise<EnableBank[]> {
      const response = await request(
        credentials,
        'institutions',
        '/aspsps?country=' + encodeURIComponent(country),
      );
      return array(response['aspsps'], 3000).flatMap((item) => {
        const bank = object(item);
        if (!array(bank['psu_types'], 10).includes('personal')) return [];
        const seconds = bank['maximum_consent_validity'];
        if (typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 60)
          return fail();
        return [
          {
            name: text(bank['name']),
            country: text(bank['country'], 2),
            maximumConsentSeconds: seconds,
          },
        ];
      });
    },
    async authorize(
      credentials: EnableBankingCredentials,
      bank: EnableBank,
      state: string,
      redirectUrl: string,
    ): Promise<string> {
      const validUntil = new Date(
        Date.now() + (Math.min(bank.maximumConsentSeconds, 180 * 86400) - 30) * 1000,
      ).toISOString();
      try {
        const response = await request(credentials, 'authorization', '/auth', {
          access: { valid_until: validUntil, balances: true, transactions: true },
          aspsp: { name: bank.name, country: bank.country },
          psu_type: 'personal',
          state,
          redirect_url: redirectUrl,
        });
        return trustedAuthorizationUrl(response['url']);
      } catch (error) {
        if (
          !(error instanceof BankProviderFailure) ||
          error.diagnostic?.providerError !== 'REDIRECT_URI_NOT_ALLOWED'
        )
          throw error;
        let registered: boolean | null = null;
        let applicationMatches: boolean | null = null;
        try {
          // Read metadata only after this specific rejection. Never retry authorization,
          // change the callback, or propagate application metadata into logs/errors.
          const application = await request(credentials, 'application', '/application', undefined, {
            timeoutMs: 3000,
            maximumBytes: 16 * 1024,
          });
          const urls = array(application['redirect_urls'], 100).map((url) => text(url, 8192));
          const kid = uuid(application['kid']);
          registered = urls.includes(redirectUrl);
          applicationMatches = kid === credentials.applicationId.toLowerCase();
        } catch {
          // A failed diagnostic must retain the original authorization error.
        }
        throw new BankProviderFailure(error.code, {
          ...error.diagnostic,
          redirectCheck: {
            sha256: createHash('sha256').update(redirectUrl).digest('hex'),
            registered,
            applicationMatches,
          },
        });
      }
    },
    async session(
      credentials: EnableBankingCredentials,
      code: string,
      expected: BankInstitution,
    ): Promise<EnableSession> {
      const response = await request(credentials, 'session', '/sessions', { code });
      const returnedBank = object(response['aspsp']);
      if (
        returnedBank['name'] !== expected.name ||
        returnedBank['country'] !== expected.country ||
        response['psu_type'] !== 'personal'
      )
        return fail();
      const accounts = array(response['accounts'], 200).map((item) => {
        const account = object(item);
        return {
          identificationHash: text(account['identification_hash'], 2048),
          sourceId:
            account['uid'] === undefined
              ? 'unavailable:' +
                createHash('sha256')
                  .update(text(account['identification_hash'], 2048))
                  .digest('hex')
              : uuid(account['uid']),
          available: account['uid'] !== undefined,
          name: account['name'] === undefined ? '' : text(account['name']),
          currency: currency(account['currency']),
        };
      });
      if (new Set(accounts.map((a) => a.sourceId)).size !== accounts.length) return fail();
      return {
        id: uuid(response['session_id']),
        validUntil: instant(object(response['access'])['valid_until']),
        accounts,
      };
    },
    async balances(
      credentials: EnableBankingCredentials,
      sourceId: string,
    ): Promise<ObservedBankBalance[]> {
      const parse = <T>(field: BalanceField, read: () => T): T => {
        try {
          return read();
        } catch {
          throw new BankProviderFailure('bank_provider_unsupported', {
            operation: 'balances',
            httpStatus: field === 'balance_account_id' ? null : 200,
            reason: field,
          });
        }
      };
      const accountId = parse('balance_account_id', () => uuid(sourceId));
      const response = await request(
        credentials,
        'balances',
        '/accounts/' + accountId + '/balances',
      );
      const observedAt = new Date().toISOString();
      return parse('balance_list', () => array(response['balances'], 50)).map((item) => {
        const balance = parse('balance_record', () => object(item));
        const amount = parse('balance_amount_object', () => object(balance['balance_amount']));
        const exact = parse('balance_amount', () => exactBankAmount(amount['amount']));
        const type = parse('balance_type', () => {
          const value = text(balance['balance_type'], 4);
          return [
            'CLAV',
            'CLBD',
            'FWAV',
            'INFO',
            'ITAV',
            'ITBD',
            'OPAV',
            'OPBD',
            'OTHR',
            'PRCD',
            'VALU',
            'XPCD',
          ].includes(value)
            ? value
            : fail();
        });
        const referenceDate = parse('balance_reference_date', () => {
          if (balance['reference_date'] == null) return null;
          const value = text(balance['reference_date'], 10);
          return /^\d{4}-\d\d-\d\d$/.test(value) ? value : fail();
        });
        return {
          ...exact,
          currency: parse('balance_currency', () => currency(amount['currency'])),
          type,
          observedAt,
          sourceTime: parse('balance_last_change_date_time', () =>
            balance['last_change_date_time'] == null
              ? null
              : instant(balance['last_change_date_time']),
          ),
          referenceDate,
        };
      });
    },
  };
}
export type EnableBankingProvider = ReturnType<typeof createEnableBankingProvider>;

export function bankHistoryDate(value: unknown): string {
  const date = text(value, 10);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || date.startsWith('0000')) return fail();
  const time = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date
    ? date
    : fail();
}
export interface NormalizedBankTransaction {
  readonly reference: string | null;
  readonly amount: string;
  readonly currency: string;
  readonly direction: 'expense' | 'income';
  readonly status: 'BOOK' | 'PDNG' | 'HOLD' | 'CNCL' | 'RJCT' | 'SCHD' | 'OTHR';
  readonly date: string | null;
  readonly merchant?: string | null;
  readonly description: string;
}
export function normalizeBankTransaction(value: unknown): NormalizedBankTransaction {
  const row = object(value);
  const amount = object(row['transaction_amount']);
  const exact = exactBankAmount(amount['amount']);
  if (exact.amount.startsWith('-')) return fail();
  const indicator = row['credit_debit_indicator'];
  if (indicator !== 'CRDT' && indicator !== 'DBIT') return fail();
  const status = row['status'];
  if (!['BOOK', 'PDNG', 'HOLD', 'CNCL', 'RJCT', 'SCHD', 'OTHR'].includes(String(status)))
    return fail();
  const date = row['booking_date'] == null ? null : bankHistoryDate(row['booking_date']);
  if (status === 'BOOK' && date === null) return fail();
  const description =
    row['remittance_information'] == null
      ? ''
      : array(row['remittance_information'], 64)
          .map((line) => text(line, 1024))
          .join('\n');
  if (description.length > 4096) return fail();
  return {
    reference: row['entry_reference'] == null ? null : text(row['entry_reference'], 2048),
    amount: exact.amount,
    currency: currency(amount['currency']),
    direction: indicator === 'CRDT' ? 'income' : 'expense',
    status: status as NormalizedBankTransaction['status'],
    date,
    description,
    ...(() => {
      const party = row[indicator === 'DBIT' ? 'creditor' : 'debtor'];
      if (party == null) return {};
      const name = object(party)['name'];
      return name == null ? {} : { merchant: text(name, 2000) };
    })(),
  };
}
