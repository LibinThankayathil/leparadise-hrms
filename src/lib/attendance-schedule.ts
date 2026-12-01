export const ATTENDANCE_TIMEZONE = process.env.ATTENDANCE_TIMEZONE || 'Asia/Kolkata';

export const PUNCH_IN_START_MINUTES = 9 * 60 + 30; // 9:30 AM
export const PUNCH_IN_ONTIME_END_MINUTES = 9 * 60 + 35; // 9:35 AM
export const PUNCH_IN_LATE_END_MINUTES = 11 * 60; // 11:00 AM
export const PUNCH_OUT_START_MINUTES = 17 * 60; // 5:00 PM

/**
 * Extracts local calendar date and time-of-day in the resort's configured timezone.
 */
export function getLocalTimeParts(date: Date, timeZone = ATTENDANCE_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour) % 24;
  const minute = Number(map.minute);

  return {
    year,
    month,
    day,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
    dateOnlyUTC: new Date(Date.UTC(year, month - 1, day)),
  };
}
