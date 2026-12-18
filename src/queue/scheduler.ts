import type { ActionType, IgApi, QueueItem, Run } from '../types';

export interface Target {
  id: string;
  username: string;
  picUrl?: string;
}

/**
 * Executes runs one action at a time with random gaps, batch pauses, daily caps, active hours,
 * auto-pause on Instagram push-back, silent-block checks, dry-run, and resume after reload.
 * Only one tab drives it (Web Locks leader).
 */
export class Scheduler {
  constructor(_api: IgApi) {}
  /** create a run for the given accounts; it starts when the scheduler is running */
  async createRun(_type: ActionType, _targets: Target[], _opts?: { dryRun?: boolean }): Promise<Run> {
    throw new Error('not implemented');
  }
  /** queue undo items for the given done items (from any run) as a new undo run */
  async undo(_itemIds: string[]): Promise<Run | undefined> {
    throw new Error('not implemented');
  }
  /** start the worker loop (acquire the leader lock) */
  async start(): Promise<void> {}
  pause(_reason?: string): void {}
  resume(): void {}
  /** stop the current run; pending items become 'cancelled' */
  async stop(): Promise<void> {}
  /** re-queue failed items of a run */
  async retryFailed(_runId: string): Promise<number> {
    throw new Error('not implemented');
  }
  async currentRun(): Promise<Run | undefined> {
    return undefined;
  }
  async items(_runId: string): Promise<QueueItem[]> {
    return [];
  }
}

/** action that undoes `type`, or undefined when it cannot be undone */
export const undoActionFor = (type: ActionType): ActionType | undefined =>
  ({ unfollow: 'follow', block: 'unblock', remove_follower: 'follow', follow: 'unfollow', unblock: 'block' } as const)[type];

/** estimated wall-clock time to finish `count` actions with the current pacing (ms) */
export function estimateDuration(_count: number, _type: ActionType): Promise<number> {
  throw new Error('not implemented');
}
