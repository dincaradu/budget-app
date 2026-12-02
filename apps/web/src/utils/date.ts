/** Adds `days` calendar days to a YYYY-MM-DD date string using UTC arithmetic. */
export function addDaysIso(isoDate: string, days: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return isoDate;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day + Math.trunc(days)));
  return dt.toISOString().slice(0, 10);
}
