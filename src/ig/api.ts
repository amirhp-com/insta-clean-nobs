import type { IgApi } from '../types';

export interface IgApiOptions {
  /** origin to call, default '' (same origin, i.e. https://www.instagram.com). Tests and the dev page point it at the mock server. */
  base?: string;
  fetch?: typeof fetch;
}

/** The real Instagram web API client. The only file that knows endpoint paths and headers. */
export function createIgApi(_opts: IgApiOptions = {}): IgApi {
  throw new Error('not implemented');
}
