import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { AttendanceStatus, EmploymentStatus, LeaveStatus, PayrollStatus, Role } from '@prisma/client';
import { z } from 'zod';
import { sendPushToUser } from '@/lib/push';
import { MONTHLY_LEAVE_LIMIT, countDaysInMonth, toUTCDateOnly } from '@/lib/leave-policy';

export const dynamic = 'force-dynamic';

const generatePayrollSchema = z.object({
  month: z.number().min(1).max(12),
  year: z.number().min(2020),
});

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const month = searchParams.get('month');
    const year = searchParams.get('year');

    const where: any = {};
    if (session.role === Role.EMPLOYEE) {
      if (!session.employeeId) {
        return NextResponse.json({ payslips: [] });
      }
      where.employeeId = session.employeeId;
    }

    if (month) where.month = parseInt(month, 10);
    if (year) where.year = parseInt(year, 10);

    const payslips = await prisma.payslip.findMany({
      where,
      include: {
        employee: {
          select: {
            id: true,
            employeeCode: true,
            firstName: true,
            lastName: true,
            designation: true,
          },
        },
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
    });

    if (payslips.length === 0) {
      return NextResponse.json({ payslips: [] });
    }

    const empIds = Array.from(new Set(payslips.map((p) => p.employeeId)));
    const periodBounds = payslips.map((p) => ({
      start: new Date(Date.UTC(p.year, p.month - 1, 1)),
      end: new Date(Date.UTC(p.year, p.month, 0)),
    }));
    const minStart = new Date(Math.min(...periodBounds.map((b) => b.start.getTime())));
    const maxEnd = new Date(Math.max(...periodBounds.map((b) => b.end.getTime())));

    const [approvedLeaves, attendanceRecords] = await Promise.all([
      prisma.leaveRequest.findMany({
        where: {
          employeeId: { in: empIds },
          status: LeaveStatus.APPROVED,
          startDate: { lte: maxEnd },
          endDate: { gte: minStart },
        },
        select: { employeeId: true, startDate: true, endDate: true },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          employeeId: { in: empIds },
          date: { gte: minStart, lte: maxEnd },
          status: { in: [AttendanceStatus.ABSENT, AttendanceStatus.HALF_DAY] },
        },
        select: { employeeId: true, date: true, status: true },
      }),
    ]);

    const enrichedPayslips = payslips.map((ps) => {
      const mIdx = ps.month - 1;
      const mStart = new Date(Date.UTC(ps.year, mIdx, 1));
      const mEnd = new Date(Date.UTC(ps.year, mIdx + 1, 0));

      const coveredLeaveDates = new Set<string>();
      let approvedLeaveDays = 0;

      for (const lv of approvedLeaves) {
        if (lv.employeeId !== ps.employeeId) continue;
        const lvStart = toUTCDateOnly(lv.startDate);
        const lvEnd = toUTCDateOnly(lv.endDate);
        const days = countDaysInMonth(lvStart, lvEnd, ps.year, mIdx);
        if (days <= 0) continue;
        approvedLeaveDays += days;

        const cur = new Date(Math.max(lvStart.getTime(), mStart.getTime()));
        const end = new Date(Math.min(lvEnd.getTime(), mEnd.getTime()));
        while (cur <= end) {
          coveredLeaveDates.add(cur.toISOString().slice(0, 10));
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }

      let absentDays = 0;
      let halfDays = 0;
      for (const rec of attendanceRecords) {
        if (rec.employeeId !== ps.employeeId) continue;
        const recDate = toUTCDateOnly(rec.date);
        if (recDate < mStart || recDate > mEnd) continue;
        const key = recDate.toISOString().slice(0, 10);
        if (rec.status === AttendanceStatus.HALF_DAY) {
          halfDays += 1;
        } else if (rec.status === AttendanceStatus.ABSENT && !coveredLeaveDates.has(key)) {
          absentDays += 1;
        }
      }

      const unpaidLeaveDays = Math.max(0, approvedLeaveDays + absentDays - MONTHLY_LEAVE_LIMIT);
      return { ...ps, unpaidLeaveDays, halfDays };
    });

    return NextResponse.json({ payslips: enrichedPayslips });
  } catch (error) {
    console.error('Fetch payslips error:', error);
    return NextResponse.json({ error: 'Failed to fetch payslips' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || session.role !== Role.MANAGER) {
      return NextResponse.json({ error: 'Forbidden: Manager access required' }, { status: 403 });
    }

    const body = await request.json();
    const parsed = generatePayrollSchema.safeParse(body);

    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid month or year' }, { status: 400 });
    }

    const { month, year } = parsed.data;

    // Fetch active employees
    const employees = await prisma.employee.findMany({
      where: { status: EmploymentStatus.ACTIVE },
    });

    if (employees.length === 0) {
      return NextResponse.json({ error: 'No active employees found to generate payroll' }, { status: 400 });
    }

    const monthIndex0 = month - 1;
    const monthStart = new Date(Date.UTC(year, monthIndex0, 1));
    const monthEnd = new Date(Date.UTC(year, monthIndex0 + 1, 0));

    const employeeIds = employees.map((e) => e.id);

    // Fetch all approved leaves & attendance records for the month in 2 parallel queries
    const [allApprovedLeaves, allAttendanceRecords] = await Promise.all([
      prisma.leaveRequest.findMany({
        where: {
          employeeId: { in: employeeIds },
          status: LeaveStatus.APPROVED,
          startDate: { lte: monthEnd },
          endDate: { gte: monthStart },
        },
        select: { employeeId: true, startDate: true, endDate: true },
      }),
      prisma.attendanceRecord.findMany({
        where: {
          employeeId: { in: employeeIds },
          date: { gte: monthStart, lte: monthEnd },
          status: { in: [AttendanceStatus.ABSENT, AttendanceStatus.HALF_DAY] },
        },
        select: { employeeId: true, date: true, status: true },
      }),
    ]);

    const leavesByEmp = new Map<string, typeof allApprovedLeaves>();
    for (const lv of allApprovedLeaves) {
      const list = leavesByEmp.get(lv.employeeId) ?? [];
      list.push(lv);
      leavesByEmp.set(lv.employeeId, list);
    }

    const attByEmp = new Map<string, typeof allAttendanceRecords>();
    for (const rec of allAttendanceRecords) {
      const list = attByEmp.get(rec.employeeId) ?? [];
      list.push(rec);
      attByEmp.set(rec.employeeId, list);
    }

    const payslipPayloads = employees.map((emp) => {
      const monthlyBase = Number(emp.baseSalary) / 12;
      const perDayWage = monthlyBase / 30;
      const approvedLeaves = leavesByEmp.get(emp.id) ?? [];

      const coveredLeaveDates = new Set<string>();
      let approvedLeaveDays = 0;

      for (const lv of approvedLeaves) {
        const lvStart = toUTCDateOnly(lv.startDate);
        const lvEnd = toUTCDateOnly(lv.endDate);
        approvedLeaveDays += countDaysInMonth(lvStart, lvEnd, year, monthIndex0);

        const cur = new Date(Math.max(lvStart.getTime(), monthStart.getTime()));
        const end = new Date(Math.min(lvEnd.getTime(), monthEnd.getTime()));
        while (cur <= end) {
          coveredLeaveDates.add(cur.toISOString().slice(0, 10));
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }

      let absentDays = 0;
      let halfDays = 0;
      for (const rec of attByEmp.get(emp.id) ?? []) {
        const key = toUTCDateOnly(rec.date).toISOString().slice(0, 10);
        if (rec.status === AttendanceStatus.HALF_DAY) {
          halfDays += 1;
        } else if (rec.status === AttendanceStatus.ABSENT && !coveredLeaveDates.has(key)) {
          absentDays += 1;
        }
      }

      const totalLeaveDays = approvedLeaveDays + absentDays;
      const unpaidLeaveDays = Math.max(0, totalLeaveDays - MONTHLY_LEAVE_LIMIT);

      const basicSalary = Math.round(monthlyBase * 100) / 100;
      const allowances = 0;
      const rawDeductions = (unpaidLeaveDays * perDayWage) + (halfDays * (perDayWage / 2));
      const deductions = Math.round(rawDeductions * 100) / 100;
      const netSalary = Math.max(0, Math.round((basicSalary + allowances - deductions) * 100) / 100);

      return { employeeId: emp.id, basicSalary, allowances, deductions, netSalary };
    });

    const createdPayslips = await prisma.$transaction((tx) =>
      Promise.all(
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
              basicSalary: p.basicSalary,
              allowances: p.allowances,
              deductions: p.deductions,
              netSalary: p.netSalary,
              status: PayrollStatus.PAID,
            },
          })
        )
      )
    );

    // Fire-and-forget: notify each employee their payslip is ready
    const monthNames = [
      'January','February','March','April','May','June',
      'July','August','September','October','November','December'
    ];
    const monthLabel = monthNames[(month - 1)] ?? `Month ${month}`;
    const employeesWithUsers = await prisma.employee.findMany({
      where: { status: EmploymentStatus.ACTIVE },
      select: { userId: true },
    });
    Promise.allSettled(
      employeesWithUsers.map((emp) =>
        sendPushToUser(emp.userId, {
          title: '💰 Payslip Published',
          body: `Your ${monthLabel} ${year} payslip is ready. Tap to view.`,
          url: '/payroll',
          tag: `payslip-${month}-${year}`,
        })
      )
    ).catch(console.error);

    return NextResponse.json({
      success: true,
      message: `Successfully processed payroll for ${createdPayslips.length} employees`,
      count: createdPayslips.length,
    });
  } catch (error) {
    console.error('Generate payroll error:', error);
    return NextResponse.json({ error: 'Failed to generate payroll' }, { status: 500 });
  }
}

