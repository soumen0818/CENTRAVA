import type { ResponseInfo, WithResponse } from "./transport.js";

export interface PageData<T> {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

/** One page of a list, newest first. Iterating it continues through all later pages. */
export class Page<T> implements AsyncIterable<T> {
  readonly data: T[];
  readonly has_more: boolean;
  readonly next_cursor: string | null;
  readonly lastResponse: ResponseInfo;
  readonly #load: (cursor: string) => Promise<Page<T>>;

  constructor(page: WithResponse<PageData<T>>, load: (cursor: string) => Promise<Page<T>>) {
    this.data = page.data;
    this.has_more = page.has_more;
    this.next_cursor = page.next_cursor;
    this.lastResponse = page.lastResponse;
    this.#load = load;
    // Like on single objects: there when asked for, but not in logs or JSON.
    Object.defineProperty(this, "lastResponse", { enumerable: false });
  }

  /** The next page, or null after the last one. */
  async nextPage(): Promise<Page<T> | null> {
    return this.has_more && this.next_cursor !== null ? this.#load(this.next_cursor) : null;
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<T, void, undefined> {
    for (let page: Page<T> | null = this; page !== null; page = await page.nextPage()) yield* page.data;
  }
}

/** Await it for one page, or loop over it with `for await` for every record. */
export type PagePromise<T> = Promise<Page<T>> & AsyncIterable<T>;

/** `load` reads the page after `cursor`; undefined is the first page. */
export function paginate<T>(load: (cursor?: string) => Promise<WithResponse<PageData<T>>>): PagePromise<T> {
  const open = async (cursor?: string): Promise<Page<T>> => new Page(await load(cursor), open);
  const first = open();
  return Object.assign(first, {
    async *[Symbol.asyncIterator]() {
      yield* await first;
    },
  });
}
