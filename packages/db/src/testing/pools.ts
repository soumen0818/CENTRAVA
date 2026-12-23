import type pg from "pg";

/**
 * Ends a pg pool and waits until every connection has really closed. `pool.end()` resolves as soon
 * as the pool has let go of its connections, while they are still closing (pg-pool 3.14, V70): a
 * test that stops its database container right after can then hit a closing connection with the
 * server's shutdown message (57P01), which has no listener any more and crashes the test run.
 */
export async function closePool(pool: pg.Pool | undefined): Promise<void> {
  if (pool === undefined || pool.ended || pool.ending) return;
  const open = pool.totalCount;
  const closed = new Promise<void>((resolve) => {
    if (open === 0) {
      resolve();
      return;
    }
    let count = 0;
    pool.on("remove", () => {
      count += 1;
      if (count >= open) resolve();
    });
  });
  await pool.end();
  await closed;
}
