import type { Scheduler } from '../queue/scheduler';

/** find the chat id from the bot's updates after the user pressed Start; returns undefined if not found yet */
export async function detectChatId(_token: string): Promise<{ chatId: string; name: string } | undefined> {
  throw new Error('not implemented');
}

export async function sendTest(_token: string, _chatId: string): Promise<void> {
  throw new Error('not implemented');
}

/**
 * Subscribe to the bus: live progress message (edited in place), start/pause/resume/stop/done messages,
 * the usernames list, the final report files, and poll /status /pause /resume /stop /list while a run is active.
 * Returns an unsubscribe function.
 */
export function attachTelegram(_scheduler: Scheduler): () => void {
  return () => {};
}
