import { createHash } from 'node:crypto';
import { readExactCryptoJson, exactCryptoDecimal } from './transport.js';
import type { CryptoTransaction } from './model.js';
export interface SenderLookup {
  readonly status: 'resolved' | 'unsupported' | 'unavailable' | 'ambiguous' | 'internal';
  readonly sender: string | null;
  readonly network: 'tron' | 'solana' | null;
}
export interface CryptoSenderConfig {
  readonly tronApiKey?: string;
  readonly solanaApiKey?: string;
}
const TRON_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const SOLANA_USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const SPL_TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const invalid = (): never => {
  throw new Error('invalid_chain_response');
};
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : invalid();
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) && value.length <= 10000 ? value : invalid();
}
function text(value: unknown): string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : invalid();
}
function integer(value: unknown): number {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
    ? number
    : invalid();
}
export function encodeBase58(bytes: Uint8Array): string {
  let value = BigInt('0x' + Buffer.from(bytes).toString('hex')),
    result = '';
  while (value > 0n) {
    result = alphabet[Number(value % 58n)] + result;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    result = '1' + result;
  }
  return result;
}
function decodeBase58(value: string, length: number): Buffer {
  if (value.length > 100 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(value)) return invalid();
  let number = 0n;
  for (const char of value) number = number * 58n + BigInt(alphabet.indexOf(char));
  let hex = number.toString(16);
  if (hex.length % 2) hex = '0' + hex;
  const body = number === 0n ? Buffer.alloc(0) : Buffer.from(hex, 'hex');
  const zeros = value.length - value.replace(/^1+/, '').length;
  const result = Buffer.concat([Buffer.alloc(zeros), body]);
  return result.length === length ? result : invalid();
}
export function tronAddress(value: string): string {
  if (/^(?:0x)?[0-9a-fA-F]{40}$/.test(value) || /^41[0-9a-fA-F]{40}$/.test(value)) {
    const body = Buffer.from('41' + value.replace(/^0x/, '').slice(-40), 'hex');
    const checksum = createHash('sha256')
      .update(createHash('sha256').update(body).digest())
      .digest()
      .subarray(0, 4);
    return encodeBase58(Buffer.concat([body, checksum]));
  }
  const decoded = decodeBase58(value, 25);
  const check = createHash('sha256')
    .update(createHash('sha256').update(decoded.subarray(0, 21)).digest())
    .digest()
    .subarray(0, 4);
  if (decoded[0] !== 0x41 || !decoded.subarray(21).equals(check)) return invalid();
  return value;
}
function atoms(amount: string, decimals: number): string {
  const normalized = exactCryptoDecimal(amount),
    [whole, fraction = ''] = normalized.split('.');
  if (normalized.startsWith('-') || fraction.length > decimals) return invalid();
  return BigInt(whole! + fraction.padEnd(decimals, '0')).toString();
}
function result(
  status: SenderLookup['status'],
  network: SenderLookup['network'],
  sender: string | null = null,
): SenderLookup {
  return { status, network, sender };
}
export function createCryptoSenderResolver(
  config: CryptoSenderConfig = {},
  fetcher: typeof fetch = fetch,
) {
  async function request(url: string, body?: unknown, headers: Record<string, string> = {}) {
    const response = await fetcher(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return invalid();
    return object(await readExactCryptoJson(response));
  }
  return async (tx: CryptoTransaction): Promise<SenderLookup> => {
    if (tx.internal === true) return result('internal', null);
    const transfer = tx.transfers[0];
    if (
      tx.status !== 'confirmed' ||
      tx.kind !== 'transfer' ||
      tx.transfers.length !== 1 ||
      !transfer ||
      transfer.direction !== 'in' ||
      !tx.hash ||
      !transfer.to
    )
      return result('unsupported', null);
    const network = (tx.network ?? '').toUpperCase();
    const tron =
      ['TRC20', 'TRX', 'TRON'].includes(network) &&
      transfer.asset_id === 'exchange:kucoin/asset:USDT';
    const solana =
      ['SOL', 'SOLANA'].includes(network) && transfer.asset_id === 'exchange:kucoin/asset:USDC';
    if (!tron && !solana) return result('unsupported', null);
    const chain = tron ? 'tron' : 'solana';
    try {
      const expectedAmount = atoms(transfer.amount, 6);
      if (expectedAmount === '0') return result('unsupported', chain);
      if (tron) {
        if (!/^[0-9a-f]{64}$/i.test(tx.hash)) return result('unsupported', chain);
        const destination = tronAddress(transfer.to);
        const headers = config.tronApiKey ? { 'TRON-PRO-API-KEY': config.tronApiKey } : {};
        const info = await request(
          'https://api.trongrid.io/walletsolidity/gettransactioninfobyid',
          { value: tx.hash },
          headers,
        );
        if (
          info['id'] !== tx.hash ||
          object(info['receipt'])['result'] !== 'SUCCESS' ||
          integer(info['blockNumber']) === 0
        )
          return result('unavailable', chain);
        const response = await request(
          `https://api.trongrid.io/v1/transactions/${tx.hash}/events?only_confirmed=true`,
          undefined,
          headers,
        );
        if (response['success'] !== true) return result('unavailable', chain);
        const meta = object(response['meta']);
        if (meta['links'] != null && object(meta['links'])['next'] != null)
          return result('ambiguous', chain);
        const candidates: string[] = [],
          seen = new Set<string>();
        for (const raw of array(response['data'])) {
          const event = object(raw);
          if (
            event['transaction_id'] !== tx.hash ||
            event['event_name'] !== 'Transfer' ||
            event['contract_address'] !== TRON_USDT ||
            event['unconfirmed'] === true
          )
            continue;
          const eventIndex = String(integer(event['event_index']));
          if (seen.has(eventIndex)) return result('ambiguous', chain);
          seen.add(eventIndex);
          const value = object(event['result']);
          if (
            tronAddress(text(value['to'])) !== destination ||
            text(value['value']) !== expectedAmount
          )
            continue;
          const { from: sender } = value;
          candidates.push(tronAddress(text(sender)));
        }
        return candidates.length === 1
          ? result('resolved', chain, candidates[0])
          : result(candidates.length > 1 ? 'ambiguous' : 'unavailable', chain);
      }
      decodeBase58(tx.hash, 64);
      decodeBase58(transfer.to, 32);
      const endpoint = config.solanaApiKey
        ? `https://mainnet.helius-rpc.com/?api-key=${encodeURIComponent(config.solanaApiKey)}`
        : 'https://api.mainnet-beta.solana.com';
      const response = await request(endpoint, {
        jsonrpc: '2.0',
        id: 1,
        method: 'getTransaction',
        params: [
          tx.hash,
          { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 },
        ],
      });
      if (
        response['jsonrpc'] !== '2.0' ||
        integer(response['id']) !== 1 ||
        response['error'] != null ||
        response['result'] == null
      )
        return result('unavailable', chain);
      const transaction = object(response['result']),
        meta = object(transaction['meta']);
      if (meta['err'] !== null || integer(transaction['slot']) === 0)
        return result('unavailable', chain);
      const body = object(transaction['transaction']);
      if (array(body['signatures'])[0] !== tx.hash) return result('unavailable', chain);
      const message = object(body['message']);
      const keys = array(message['accountKeys']).map((value) => text(object(value)['pubkey']));
      const owners = new Map<string, { owner: string; mint: string }>();
      for (const raw of [...array(meta['preTokenBalances']), ...array(meta['postTokenBalances'])]) {
        const balance = object(raw),
          index = integer(balance['accountIndex']),
          account = keys[index];
        if (!account) return invalid();
        if (balance['owner'] == null) continue;
        const owner = text(balance['owner']),
          mint = text(balance['mint']);
        decodeBase58(owner, 32);
        decodeBase58(mint, 32);
        const prior = owners.get(account);
        if (prior && (prior.owner !== owner || prior.mint !== mint))
          return result('ambiguous', chain);
        owners.set(account, { owner, mint });
      }
      const instructions = [
        ...array(message['instructions']),
        ...array(meta['innerInstructions'] ?? []).flatMap((raw) =>
          array(object(raw)['instructions']),
        ),
      ];
      if (instructions.length > 10000) return invalid();
      const candidates: string[] = [];
      for (const raw of instructions) {
        const instruction = object(raw);
        if (instruction['programId'] !== SPL_TOKEN || instruction['parsed'] == null) continue;
        const parsed = object(instruction['parsed']);
        if (parsed['type'] !== 'transfer' && parsed['type'] !== 'transferChecked') continue;
        const info = object(parsed['info']),
          source = owners.get(text(info['source'])),
          destination = owners.get(text(info['destination']));
        if (
          !source ||
          !destination ||
          source.mint !== SOLANA_USDC ||
          destination.mint !== SOLANA_USDC ||
          destination.owner !== transfer.to
        )
          continue;
        const tokenAmount =
          parsed['type'] === 'transferChecked' ? object(info['tokenAmount']) : null;
        if (tokenAmount && (info['mint'] !== SOLANA_USDC || integer(tokenAmount['decimals']) !== 6))
          continue;
        const amount = text(tokenAmount ? tokenAmount['amount'] : info['amount']);
        if (!/^\d+$/.test(amount) || BigInt(amount).toString() !== expectedAmount) continue;
        candidates.push(source.owner);
      }
      return candidates.length === 1
        ? result('resolved', chain, candidates[0])
        : result(candidates.length > 1 ? 'ambiguous' : 'unavailable', chain);
    } catch {
      return result('unavailable', chain);
    }
  };
}
