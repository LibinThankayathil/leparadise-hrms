import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { EmploymentStatus, PayrollStatus, Role } from '@prisma/client';
import { MONTHLY_LEAVE_LIMIT } from '@/lib/leave-policy';
import { AttendanceSheetError, parsePunchingMachineFile } from '@/lib/attendance-sheet-parser';
import { sendPushToUser } from '@/lib/push';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || session.role !== Role.MANAGER) {
      return NextResponse.json({ error: 'Forbidden: Manager access required' }, { status: 403 });
    }

    const formData = await request.formData();
    const file = formData.get('file');
    const monthParam = formData.get('month');
    const yearParam = formData.get('year');

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: 'Please upload an Excel or CSV attendance sheet' }, { status: 400 });
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const parsed = parsePunchingMachineFile(buffer, file.name);

    if (parsed.employees.length === 0) {
      return NextResponse.json(
        { error: 'No attendance records found in the uploaded file. Please check the file format.' },
        { status: 400 }
      );
    }

    const month = monthParam ? Number(monthParam) : parsed.month;
    const year = yearParam ? Number(yearParam) : parsed.year;

    if (!month || month < 1 || month > 12 || !year || year < 2020) {
      return NextResponse.json(
        { error: 'Could not determine valid month and year from the sheet' },
        { status: 400 }
      );
    }

    if (month !== parsed.month || year !== parsed.year) {
      return NextResponse.json({ error: 'Report period does not match the selected payroll period' }, { status: 400 });
    }

    const activeEmployees = await prisma.employee.findMany({
      where: { status: EmploymentStatus.ACTIVE },
      select: {
        id: true,
        userId: true,
        employeeCode: true,
        firstName: true,
        lastName: true,
        baseSalary: true,
      },
    });

    const matchEmployee = (eCode: string, name: string) => {
      const codeNorm = eCode.trim().toLowerCase();
      const nameNorm = name.trim().toLowerCase();

      // 1. Exact employeeCode match (case-insensitive)
      const exactCode = activeEmployees.find(
        (e) => e.employeeCode.trim().toLowerCase() === codeNorm
      );
      if (exactCode) return exactCode;

      // 2. Name match (full name or unique first name)
      const fullMatches = activeEmployees.filter(
        (e) => `${e.firstName} ${e.lastName}`.trim().toLowerCase() === nameNorm
      );
      if (fullMatches.length === 1) return fullMatches[0];

      const firstMatches = activeEmployees.filter(
        (e) => e.firstName.trim().toLowerCase() === nameNorm
      );
      if (firstMatches.length === 1) return firstMatches[0];

      return null;
    };

    const matchedResults: Array<{
      eCode: string;
      name: string;
      employeeName: string;
      presentDays: number;
      halfDays: number;
      absentDays: number;
      unpaidLeaveDays: number;
      deductions: number;
      netSalary: number;
    }> = [];
    const unmatched: Array<{ eCode: string; name: string }> = [];
    const notifiedUserIds: string[] = [];

    const matchedEmployeeIds: string[] = [];
    const attendanceRowsToInsert: Array<{
      employeeId: string;
      date: Date;
      clockIn: Date | null;
      clockOut: Date | null;
      status: NonNullable<(typeof parsed.employees)[number]['entries'][number]['status']>;
      note: string;
    }> = [];
    const payslipPayloads: Array<{
      employeeId: string;
      unpaidLeaveDays: number;
      halfDays: number;
      basicSalary: number;
      allowances: number;
      deductions: number;
      netSalary: number;
    }> = [];

    type Summary = (typeof parsed.employees)[number];
    const grouped = new Map<string, { emp: (typeof activeEmployees)[number]; sheetEmp: Summary }>();
    for (const sheetEmp of parsed.employees) {
      const emp = matchEmployee(sheetEmp.eCode, sheetEmp.name);
      if (!emp) {
        unmatched.push({ eCode: sheetEmp.eCode, name: sheetEmp.name });
        continue;
      }

      const existing = grouped.get(emp.id);
      if (existing) existing.sheetEmp.entries = existing.sheetEmp.entries.concat(sheetEmp.entries);
      else grouped.set(emp.id, { emp, sheetEmp: { ...sheetEmp } });
    }

    for (const { emp, sheetEmp } of Array.from(grouped.values())) {
      matchedEmployeeIds.push(emp.id);
      const days = new Map<number, Summary['entries'][number]>();
      for (const entry of sheetEmp.entries) {
        if (entry.dateUTC.getUTCMonth() + 1 !== month || entry.dateUTC.getUTCFullYear() !== year) {
          throw new AttendanceSheetError(`Date outside the payroll period: ${entry.dateUTC.toISOString().slice(0, 10)}`);
        }
        const day = entry.dateUTC.getUTCDate();
        const prior = days.get(day);
        if (prior && prior.status !== entry.status) {
          throw new AttendanceSheetError(`Conflicting statuses for ${sheetEmp.name} on ${entry.dateUTC.toISOString().slice(0, 10)}`);
        }
        if (!prior) days.set(day, entry);
      }
      const missing: string[] = [];
      for (let day = 1; day <= new Date(Date.UTC(year, month, 0)).getUTCDate(); day++) {
        if (!days.has(day)) missing.push(new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10));
      }
      if (missing.length) throw new AttendanceSheetError(`Missing dates for ${sheetEmp.name}: ${missing.join(', ')}`);
      const targetEntries = Array.from(days.values()).filter(entry => entry.status !== null);

      for (const entry of targetEntries) {
        attendanceRowsToInsert.push({
          employeeId: emp.id,
          date: entry.dateUTC,
          clockIn: entry.clockIn,
          clockOut: entry.clockOut,
          status: entry.status!,
          note: `Imported (${entry.rawStatus})`,
        });
      }

      const targetAbsentDays = targetEntries.filter((e) => e.status === 'ABSENT').length;
      const targetHalfDays = targetEntries.filter((e) => e.status === 'HALF_DAY').length;
      const targetPresentDays = targetEntries.filter(
        (e) => e.status === 'PRESENT' || e.status === 'LATE'
      ).length;

      // Compute 30-day salary with 2 paid leaves/month, unpaid leave deduction, and 0.5x half-day deduction
      const monthlyBase = Number(emp.baseSalary) / 12;
      const perDayWage = monthlyBase / 30;
      const unpaidLeaveDays = Math.max(0, targetAbsentDays - MONTHLY_LEAVE_LIMIT);

      const basicSalary = Math.round(monthlyBase * 100) / 100;
      const allowances = 0;
      const rawDeductions =
        unpaidLeaveDays * perDayWage + targetHalfDays * (perDayWage / 2);
      const deductions = Math.round(rawDeductions * 100) / 100;
      const netSalary = Math.max(
        0,
        Math.round((basicSalary + allowances - deductions) * 100) / 100
      );

      payslipPayloads.push({
        employeeId: emp.id,
        unpaidLeaveDays,
        halfDays: targetHalfDays,
        basicSalary,
        allowances,
        deductions,
        netSalary,
      });

      notifiedUserIds.push(emp.userId);
      matchedResults.push({
        eCode: sheetEmp.eCode,
        name: sheetEmp.name,
        employeeName: `${emp.firstName} ${emp.lastName}`,
        presentDays: targetPresentDays,
        halfDays: targetHalfDays,
        absentDays: targetAbsentDays,
        unpaidLeaveDays,
        deductions,
        netSalary,
      });
    }

    // Bulk write attendance records and payslips to avoid hundreds of sequential DB round-trips
    if (matchedEmployeeIds.length > 0) {
      const monthStart = new Date(Date.UTC(year, month - 1, 1));
      const monthEnd = new Date(Date.UTC(year, month, 0));

      await prisma.$transaction(async (tx) => {
        await tx.attendanceRecord.deleteMany({
          where: {
            employeeId: { in: matchedEmployeeIds },
            date: { gte: monthStart, lte: monthEnd },
          },
        });

        if (attendanceRowsToInsert.length > 0) {
          await tx.attendanceRecord.createMany({
            data: attendanceRowsToInsert,
          });
        }

        await Promise.all(
          payslipPayloads.map((p) =>
            tx.payslip.upsert({
              where: {
                employeeId_month_year: {
                  employeeId: p.employeeId,
                  month,
                  year,
                },
              },
              update: {
                unpaidLeaveDays: p.unpaidLeaveDays,
                halfDays: p.halfDays,
                basicSalary: p.basicSalary,
                allowances: p.allowances,
                deductions: p.deductions,
                netSalary: p.netSalary,
                status: PayrollStatus.PAID,
              },
              create: {
                employeeId: p.employeeId,
                month,
                year,
                unpaidLeaveDays: p.unpaidLeaveDays,
                halfDays: p.halfDays,
                basicSalary: p.basicSalary,
                allowances: p.allowances,
                deductions: p.deductions,
                netSalary: p.netSalary,
                status: PayrollStatus.PAID,
              },
            })
          )
        );
      });
    }

    const monthNames = [
      'January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December',
    ];
    const monthLabel = monthNames[month - 1] ?? `Month ${month}`;

    Promise.allSettled(
      notifiedUserIds.map((userId) =>
        sendPushToUser(userId, {
          title: '💰 Payslip Published',
          body: `Your ${monthLabel} ${year} payslip is ready. Tap to view.`,
          url: '/payroll',
          tag: `payslip-${month}-${year}`,
        })
      )
    ).catch(console.error);

    return NextResponse.json({
      success: true,
      month,
      year,
      processedCount: matchedResults.length,
      matched: matchedResults,
      unmatched,
      message: `Generated ${matchedResults.length} payslip(s) for ${monthLabel} ${year} from attendance sheet`,
    });
  } catch (error) {
    if (error instanceof AttendanceSheetError) return NextResponse.json({ error: error.message }, { status: 400 });
    console.error('Import attendance payroll error:', error);
    return NextResponse.json(
      { error: 'Failed to process uploaded attendance sheet' },
      { status: 500 }
    );
  }
}
