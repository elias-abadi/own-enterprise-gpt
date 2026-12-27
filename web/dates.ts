/** The heading a chat appears under in the list. Calendar days count, not hours. */
export function dayGroup(date: Date | undefined, now = new Date()) {
  // A chat that has just begun has no time yet.
  if (!date) return "Today";
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  if (days <= 7) return "Last 7 days";
  return days <= 30 ? "Last 30 days" : "Older";
}

const startOfDay = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
