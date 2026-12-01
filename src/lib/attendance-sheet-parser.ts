import { AttendanceStatus } from '@prisma/client';
import * as XLSX from 'xlsx';
import { getLocalTimeParts, PUNCH_IN_ONTIME_END_MINUTES } from './attendance-schedule';

export interface ParsedAttendanceEntry {
  dateUTC: Date;
  inTime: string | null;
  outTime: string | null;
  clockIn: Date | null;
  clockOut: Date | null;
  status: AttendanceStatus | null; // null for WeeklyOff (rest day)
  rawStatus: string;
}

export interface ParsedEmployeeSheetSummary {
  eCode: string;
  name: string;
  presentDays: number;
  halfDays: number;
  absentDays: number;
  weeklyOffDays: number;
  entries: ParsedAttendanceEntry[];
}

export interface ParsedAttendanceSheet {
  month: number | null; // 1-12
  year: number | null;
  employees: ParsedEmployeeSheetSummary[];
}

const MONTH_ABBR: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

export class AttendanceSheetError extends Error {}

function calendarDate(year: number, month: number, day: number) {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() + 1 === month &&
    date.getUTCDate() === day ? date : null;
}

function parseReportDate(raw: string): Date | null {
  const trimmed = raw.trim();
  // Matches "01-Nov-2026" or "1-Nov-26"
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{2,4})$/.exec(trimmed);
  if (m) {
    const day = Number(m[1]);
    const month = MONTH_ABBR[m[2].toLowerCase()];
    const rawYear = Number(m[3]);
    const year = rawYear < 100 ? 2000 + rawYear : rawYear;
    if (!month || !day || !year) return null;
    return calendarDate(year, month, day);
  }
  // Matches "YYYY-MM-DD"
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) {
    return calendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  return null;
}

function parseHeaderRangeMonthYear(lineCells: string[]): { month: number; year: number } | null {
  // Matches "Nov 01 2026  To  Nov 30 2026"
  for (const cell of lineCells) {
    const m = /^([A-Za-z]{3})\s+\d{1,2}\s+(\d{4})\s+To\s+/i.exec(cell);
    if (m) {
      const month = MONTH_ABBR[m[1].toLowerCase()];
      const year = Number(m[2]);
      if (month && year) return { month, year };
    }
  }
  return null;
}

function buildLocalTimestamp(dateUTC: Date, hhmm: string): Date | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (hh > 23 || mm > 59) return null;
  const target = dateUTC.getTime() + (hh * 60 + mm) * 60000;
  let guess = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = getLocalTimeParts(new Date(guess));
    const difference = target - (parts.dateOnlyUTC.getTime() + parts.totalMinutes * 60000);
    if (!difference) return new Date(guess);
    guess += difference;
  }
  throw new AttendanceSheetError(`Invalid local time: ${hhmm} on ${dateUTC.toISOString().slice(0, 10)}`);
}

function mapMachineStatus(rawStatus: string, inTime: string | null): AttendanceStatus | null {
  const normalized = rawStatus.replace(/\s+/g, ' ').trim().toLowerCase();

  // Half day ("½Present", "1/2Present", "Half Day", etc.)
  if (/^(?:½|1\/2|half)(?:\s*(?:present|day))?$/.test(normalized)) {
    return AttendanceStatus.HALF_DAY;
  }

  // WeeklyOff Present counts as Present
  if (/^weekly\s*off\s*present$/.test(normalized)) {
    return AttendanceStatus.PRESENT;
  }

  // Plain WeeklyOff is a rest day (not absent, not deducted)
  if (/^weekly\s*off$/.test(normalized)) {
    return null;
  }

  // Absent / Absent (No OutPunch)
  if (/^absent(?:\s*\(no outpunch\))?$/.test(normalized)) {
    return AttendanceStatus.ABSENT;
  }

  // Present — check if InTime is past 9:35 AM
  if (normalized === 'present') {
    if (inTime) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(inTime.trim());
      if (m && Number(m[1]) * 60 + Number(m[2]) > PUNCH_IN_ONTIME_END_MINUTES) {
        return AttendanceStatus.LATE;
      }
    }
    return AttendanceStatus.PRESENT;
  }

  throw new AttendanceSheetError(`Unknown attendance status: ${rawStatus || "(blank)"}`);
}

export function parsePunchingMachineRows(rows: string[][]): ParsedAttendanceSheet {
  let detectedMonth: number | null = null;
  let detectedYear: number | null = null;
  let currentDateUTC: Date | null = null;

  let colECode = 2;
  let colName = 3;
  let colInTime = 7;
  let colOutTime = 8;
  let colStatus = 13;

  const employeeMap = new Map<string, ParsedEmployeeSheetSummary>();

  for (const rawCells of rows) {
    const cells = rawCells.map((c) => String(c ?? '').trim());
    if (cells.every((c) => !c)) continue;

    // Check report range header
    if (detectedMonth === null) {
      const range = parseHeaderRangeMonthYear(cells);
      if (range) {
        detectedMonth = range.month;
        detectedYear = range.year;
      }
    }

    // Check "Attendance Date,,,01-Nov-2026"
    const attDateIdx = cells.findIndex((c) => c.toLowerCase() === 'attendance date');
    if (attDateIdx !== -1) {
      const header = cells.slice(attDateIdx + 1).find(Boolean) ?? '';
      currentDateUTC = parseReportDate(header);
      if (!currentDateUTC) throw new AttendanceSheetError(`Invalid attendance date: ${header || '(blank)'}`);
      detectedMonth ??= currentDateUTC.getUTCMonth() + 1;
      detectedYear ??= currentDateUTC.getUTCFullYear();
      continue;
    }

    // Check column header row "SNo,E. Code,Name,..."
    const eCodeHeaderIdx = cells.findIndex((c) => c.toLowerCase().replace(/\./g, '') === 'e code');
    if (eCodeHeaderIdx !== -1) {
      colECode = eCodeHeaderIdx;
      const nameIdx = cells.findIndex((c) => c.toLowerCase() === 'name');
      const inIdx = cells.findIndex((c) => c.toLowerCase() === 'intime');
      const outIdx = cells.findIndex((c) => c.toLowerCase() === 'outtime');
      const statusIdx = cells.findIndex((c) => c.toLowerCase() === 'status');
      if (nameIdx !== -1) colName = nameIdx;
      if (inIdx !== -1) colInTime = inIdx;
      if (outIdx !== -1) colOutTime = outIdx;
      if (statusIdx !== -1) colStatus = statusIdx;
      continue;
    }

    // Data row: must have currentDateUTC, numeric SNo, E. Code, and Name
    if (!currentDateUTC) continue;
    const eCode = cells[colECode] ?? '';
    const name = cells[colName] ?? '';
    const rawStatus = cells[colStatus] ?? '';

    if (!eCode || !name) continue;
    // Skip non-data rows like "Department"
    if (eCode.toLowerCase() === 'default' || name.toLowerCase() === 'default') continue;

    const inTime = cells[colInTime] || null;
    const outTime = cells[colOutTime] || null;
    const mappedStatus = mapMachineStatus(rawStatus, inTime);

    const key = eCode.toLowerCase();
    let summary = employeeMap.get(key);
    if (!summary) {
      summary = {
        eCode,
        name,
        presentDays: 0,
        halfDays: 0,
        absentDays: 0,
        weeklyOffDays: 0,
        entries: [],
      };
      employeeMap.set(key, summary);
    }

    if (mappedStatus === AttendanceStatus.PRESENT || mappedStatus === AttendanceStatus.LATE) {
      summary.presentDays += 1;
    } else if (mappedStatus === AttendanceStatus.HALF_DAY) {
      summary.halfDays += 1;
    } else if (mappedStatus === AttendanceStatus.ABSENT) {
      summary.absentDays += 1;
    } else {
      summary.weeklyOffDays += 1;
    }

    summary.entries.push({
      dateUTC: currentDateUTC,
      inTime,
      outTime,
      clockIn: inTime ? buildLocalTimestamp(currentDateUTC, inTime) : null,
      clockOut: outTime ? buildLocalTimestamp(currentDateUTC, outTime) : null,
      status: mappedStatus,
      rawStatus,
    });
  }

  return {
    month: detectedMonth,
    year: detectedYear,
    employees: Array.from(employeeMap.values()),
  };
}

export function parsePunchingMachineCSV(csvText: string): ParsedAttendanceSheet {
  const rows = csvText.split(/\r?\n/).map(parseCsvLine);
  return parsePunchingMachineRows(rows);
}

export function parsePunchingMachineFile(buffer: Buffer, fileName = ''): ParsedAttendanceSheet {
  if (fileName.toLowerCase().endsWith('.csv')) {
    return parsePunchingMachineCSV(buffer.toString('utf8'));
  }

  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) {
    return { month: null, year: null, employees: [] };
  }

  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
    header: 1,
    raw: false,
    defval: '',
  });
  const rows = rawRows.map((row) => row.map((cell) => String(cell ?? '').trim()));
  return parsePunchingMachineRows(rows);
}
