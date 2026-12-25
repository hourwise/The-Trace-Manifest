// Public timestamps are normalized without guessing at missing information.
// SQL-style timestamps and ISO timestamps without an offset are UTC.

const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i;

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function validCalendarDate(year: number, month: number, day: number): boolean {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1];
}

/** Parse a stored timestamp to its actual instant, or return null. */
export function parsePublicDate(value: string | null | undefined): Date | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const match = DATE_TIME_PATTERN.exec(value.trim());
  if (!match) return null;

  const [, yearText, monthText, dayText, hourText = "00", minuteText = "00", secondText = "00", fraction, zone = "Z"] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText);
  if (!validCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;

  let normalizedZone = "Z";
  if (zone.toUpperCase() !== "Z") {
    const offset = /^([+-])(\d{2}):?(\d{2})$/.exec(zone);
    if (!offset || Number(offset[2]) > 23 || Number(offset[3]) > 59) return null;
    normalizedZone = `${offset[1]}${offset[2]}:${offset[3]}`;
  }

  const normalized = `${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${secondText}${fraction ? `.${fraction}` : ""}${normalizedZone}`;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** Format a stored timestamp for public feeds, retaining no fractional seconds. */
export function formatPublicDate(value: string | null | undefined): string | null {
  const parsed = parsePublicDate(value);
  return parsed ? `${parsed.toISOString().slice(0, 19)}Z` : null;
}

/** Compare publication instants, placing missing or invalid dates last. */
export function comparePublicDates(left: string | null | undefined, right: string | null | undefined): number {
  const leftDate = parsePublicDate(left);
  const rightDate = parsePublicDate(right);
  if (leftDate && rightDate) {
    const difference = rightDate.getTime() - leftDate.getTime();
    if (difference !== 0) return difference;
  } else if (leftDate) {
    return -1;
  } else if (rightDate) {
    return 1;
  }
  return 0;
}

/** Newest first, with the id descending as the deterministic tie breaker. */
export function sortByPublicDate<T extends { id: number; publishedAt: string | null }>(items: readonly T[]): T[] {
  return [...items].sort((left, right) =>
    comparePublicDates(left.publishedAt, right.publishedAt) || right.id - left.id,
  );
}
