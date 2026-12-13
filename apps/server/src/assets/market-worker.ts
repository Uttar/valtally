// tenancy-family: background jobs
import type { CryptoMarketDataProvider } from '../ingestion/crypto/model.js';
import type { MarketStore } from './market-repository.js';
import { marketLoader, refreshMarketBatch } from './market-refresh.js';

/** Every replica can poll; PostgreSQL grants each due daily job to one collector. */
export function startMarketRefreshWorker(
  store: MarketStore,
  crypto: CryptoMarketDataProvider,
  isCurrent: () => Promise<boolean>,
  report: (result: { completed: number; failed: number } | null) => void,
) {
  let stopped = false;
  let running: Promise<void> | undefined;
  const controller = new AbortController();
  async function tick() {
    if (stopped || !(await isCurrent()) || stopped) return;
    const jobs = await store.claim(new Date(), 16);
    if (stopped || !jobs.length) return;
    report(
      await refreshMarketBatch(
        store,
        jobs,
        marketLoader(jobs, crypto, undefined, controller.signal),
      ),
    );
  }
  const run = () => {
    if (stopped || running) return;
    running = tick()
      .catch(() => report(null))
      .finally(() => {
        running = undefined;
      });
  };
  const timer = setInterval(run, 60_000);
  timer.unref();
  run();
  return async () => {
    stopped = true;
    clearInterval(timer);
    controller.abort();
    await running;
  };
}
