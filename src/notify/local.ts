/** Browser notifications for alerts, when allowed. Returns an unsubscribe function. */
export function attachLocalNotifications(): () => void {
  return () => {};
}

export async function requestNotificationPermission(): Promise<boolean> {
  return false;
}
