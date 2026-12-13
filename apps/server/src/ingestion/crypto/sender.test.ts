import { expect, it, vi } from 'vitest';
import { createCryptoSenderResolver, encodeBase58, tronAddress } from './sender.js';
import type { CryptoTransaction } from './model.js';
const hash = 'a'.repeat(64),
  tronTo = tronAddress('1'.repeat(40)),
  tronFrom = tronAddress('2'.repeat(40));
const tx: CryptoTransaction = {
  id: 'synthetic',
  source_id: 'synthetic',
  chain: 'exchange:kucoin',
  hash,
  block_number: null,
  block_hash: null,
  occurred_at: '2026-10-01T00:00:00Z',
  status: 'confirmed',
  kind: 'transfer',
  network: 'TRC20',
  internal: false,
  transfers: [
    {
      asset_id: 'exchange:kucoin/asset:USDT',
      amount: '1.000001',
      from: null,
      to: tronTo,
      direction: 'in',
    },
  ],
  trades: [],
  rewards: [],
  fees: [],
};
const response = (body: unknown) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const event = {
  transaction_id: hash,
  event_name: 'Transfer',
  contract_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
  event_index: 0,
  result: { from: '0x' + '2'.repeat(40), to: '0x' + '1'.repeat(40), value: '1000001' },
};
function tron(events: unknown[], next?: string) {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response({ id: hash, blockNumber: 1, receipt: { result: 'SUCCESS' } }))
    .mockResolvedValueOnce(
      response({ success: true, meta: { links: next ? { next } : {} }, data: events }),
    );
  return { http, resolver: createCryptoSenderResolver({ tronApiKey: 'synthetic-key' }, http) };
}
it('verifies confirmed TRON token contract, exact quantity and recipient before converting sender address', async () => {
  const { http, resolver } = tron([event]);
  expect(await resolver(tx)).toEqual({ status: 'resolved', sender: tronFrom, network: 'tron' });
  expect(http.mock.calls[0]?.[0]).toBe(
    'https://api.trongrid.io/walletsolidity/gettransactioninfobyid',
  );
  expect(http.mock.calls[0]?.[1]?.headers).toMatchObject({ 'TRON-PRO-API-KEY': 'synthetic-key' });
  expect(http.mock.calls[1]?.[0]).toBe(
    `https://api.trongrid.io/v1/transactions/${hash}/events?only_confirmed=true`,
  );
});
it('does not guess TRON sender for mismatching amounts, contracts, ambiguous or truncated events', async () => {
  expect(
    (await tron([{ ...event, result: { ...event.result, value: '1000002' } }]).resolver(tx)).status,
  ).toBe('unavailable');
  expect((await tron([{ ...event, contract_address: tronTo }]).resolver(tx)).status).toBe(
    'unavailable',
  );
  expect((await tron([event, { ...event, event_index: 1 }]).resolver(tx)).status).toBe('ambiguous');
  expect((await tron([event], 'https://untrusted.invalid').resolver(tx)).status).toBe('ambiguous');
});
const solHash = encodeBase58(Buffer.alloc(64, 1)),
  sourceOwner = encodeBase58(Buffer.alloc(32, 2)),
  destinationOwner = encodeBase58(Buffer.alloc(32, 3)),
  sourceAccount = encodeBase58(Buffer.alloc(32, 4)),
  destinationAccount = encodeBase58(Buffer.alloc(32, 5)),
  payer = encodeBase58(Buffer.alloc(32, 6));
const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const solTx = {
  ...tx,
  hash: solHash,
  network: 'SOL',
  transfers: [
    { ...tx.transfers[0]!, asset_id: 'exchange:kucoin/asset:USDC', to: destinationOwner },
  ],
};
function solana(
  options: {
    amount?: string;
    signature?: string;
    mint?: string;
    destination?: string;
    extra?: boolean;
  } = {},
) {
  const instruction = {
    programId: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    parsed: {
      type: 'transferChecked',
      info: {
        source: sourceAccount,
        destination: destinationAccount,
        mint: options.mint ?? mint,
        tokenAmount: { amount: options.amount ?? '1000001', decimals: 6 },
        authority: payer,
      },
    },
  };
  const body = {
    jsonrpc: '2.0',
    id: 1,
    result: {
      slot: 1,
      transaction: {
        signatures: [options.signature ?? solHash],
        message: {
          accountKeys: [
            { pubkey: payer },
            { pubkey: sourceAccount },
            { pubkey: destinationAccount },
          ],
          instructions: [],
        },
      },
      meta: {
        err: null,
        preTokenBalances: [{ accountIndex: 1, owner: sourceOwner, mint }],
        postTokenBalances: [
          { accountIndex: 2, owner: options.destination ?? destinationOwner, mint },
        ],
        innerInstructions: [
          { index: 0, instructions: options.extra ? [instruction, instruction] : [instruction] },
        ],
      },
    },
  };
  const http = vi.fn<typeof fetch>().mockResolvedValue(response(body));
  return { http, resolver: createCryptoSenderResolver({}, http) };
}
it('uses finalized Solana parsed transfer and token-account owner, never fee payer or authority', async () => {
  const { http, resolver } = solana();
  expect(await resolver(solTx)).toEqual({
    status: 'resolved',
    sender: sourceOwner,
    network: 'solana',
  });
  expect(http.mock.calls[0]?.[0]).toBe('https://api.mainnet-beta.solana.com');
  expect(JSON.parse(http.mock.calls[0]?.[1]?.body as string) as unknown).toMatchObject({
    method: 'getTransaction',
    params: [
      solHash,
      { commitment: 'finalized', encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 },
    ],
  });
});
it('rejects Solana mismatched signature, mint, amount and recipient and ambiguous transfers', async () => {
  for (const option of [
    { signature: encodeBase58(Buffer.alloc(64, 2)) },
    { mint: sourceOwner },
    { amount: '1000002' },
    { destination: payer },
  ])
    expect((await solana(option).resolver(solTx)).status).toBe('unavailable');
  expect((await solana({ extra: true }).resolver(solTx)).status).toBe('ambiguous');
});
it('makes no chain request for internal or unknown source assets and fails closed on invalid addresses', async () => {
  const http = vi.fn<typeof fetch>(),
    resolver = createCryptoSenderResolver({}, http);
  expect((await resolver({ ...tx, internal: true })).status).toBe('internal');
  expect((await resolver({ ...tx, network: 'UNSUPPORTED' })).status).toBe('unsupported');
  expect(
    (
      await resolver({
        ...tx,
        transfers: [{ ...tx.transfers[0]!, to: 'https://untrusted.invalid' }],
      })
    ).status,
  ).toBe('unavailable');
  expect(http).not.toHaveBeenCalled();
});

it('bounds provider requests and returns a safe unavailable result on throttling', async () => {
  const http = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response('synthetic diagnostic', { status: 429 }));
  expect(await createCryptoSenderResolver({}, http)(tx)).toEqual({
    status: 'unavailable',
    network: 'tron',
    sender: null,
  });
  expect(http).toHaveBeenCalledOnce();
  expect(http.mock.calls[0]?.[1]).toMatchObject({
    redirect: 'error',
    signal: expect.any(AbortSignal) as AbortSignal,
  });
});
