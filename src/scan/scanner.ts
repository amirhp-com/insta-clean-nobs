import type { IgApi, ScanPhase, ScanState } from '../types';

/**
 * Runs the scan phases in order (followers → following → engagement → profiles), paced and resumable.
 * Persists progress in the store after every page, emits 'scan:state' on the bus, and waits out rate limits.
 */
export class Scanner {
  constructor(_api: IgApi) {}
  /** start or continue; phases default to all four */
  async start(_phases?: ScanPhase[]): Promise<void> {
    throw new Error('not implemented');
  }
  pause(): void {}
  resume(): void {}
  stop(): void {}
  get running(): boolean {
    return false;
  }
  async state(): Promise<ScanState> {
    throw new Error('not implemented');
  }
}
