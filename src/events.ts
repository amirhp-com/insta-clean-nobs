import { Emitter } from './util';
import type { Run, QueueItem, ScanRecord, ScanState } from './types';

export type AlertLevel = 'info' | 'warn' | 'error' | 'success';

/** App-wide events. Scanner and scheduler emit, UI and notifiers listen. */
export interface AppEvents extends Record<string, unknown> {
  'scan:state': ScanState;
  'scan:done': ScanState;
  'scan:history': ScanRecord;
  'run:state': Run;
  'run:item': { run: Run; item: QueueItem };
  'run:done': Run;
  /** a pause / error / anything the user should hear about */
  alert: { level: AlertLevel; title: string; body: string; runId?: string };
  'accounts:changed': { count: number };
}

export const bus = new Emitter<AppEvents>();
