import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSession } from '@/lib/auth';
import { AttendanceStatus, LeaveStatus, Role } from '@prisma/client';
import {
  PUNCH_IN_LATE_END_MINUTES,
  PUNCH_IN_ONTIME_END_MINUTES,
  PUNCH_IN_START_MINUTES,
  PUNCH_OUT_START_MINUTES,
  getLocalTimeParts,
} from '@/lib/attendance-schedule';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(request.url);
    const dateStr = searchParams.get('date');
    const month = searchParams.get('month');
    const year = searchParams.get('year');
    const employeeIdParam = searchParams.get('employeeId');

    const where: any = {};

    // Non-manager (regular employee) can only see their own attendance
    let targetEmployeeId: string | null = null;
    if (session.role === Role.EMPLOYEE) {
      if (!session.employeeId) {
        return NextResponse.json({ records: [], todayRecord: null, approvedLeaves: [] });
      }
      where.employeeId = session.employeeId;
      targetEmployeeId = session.employeeId;
    } else if (employeeIdParam) {
      where.employeeId = employeeIdParam;
      targetEmployeeId = employeeIdParam;
    }

    let hasValidDateFilter = false;
    if (month && year) {
      const m = parseInt(month, 10);
      const y = parseInt(year, 10);
      const startOfMonth = new Date(Date.UTC(y, m - 1, 1));
      const endOfMonth = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
      where.date = {
        gte: startOfMonth,
        lte: endOfMonth,
      };
    } else if (dateStr) {
      const parts = dateStr.split('-').map(Number);
      if (parts.length === 3 && parts.every((n) => !Number.isNaN(n))) {
        hasValidDateFilter = true;
        const [y, m, d] = parts;
        const startOfDay = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
        const endOfDay = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
        where.date = {
          gte: startOfDay,
          lte: endOfDay,
        };
      }
    }

    const { dateOnlyUTC: today } = getLocalTimeParts(new Date());

    const [records, todayRecord, approvedLeaves] = await Promise.all([
      prisma.attendanceRecord.findMany({
        where,
        include: {
          employee: {
            select: {
              id: true,
              employeeCode: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: dateStr ? [{ clockIn: 'asc' }, { employee: { firstName: 'asc' } }] : { date: 'asc' },
        ...((month && year) || hasValidDateFilter ? {} : { take: 100 }),
      }),
      session.employeeId
        ? prisma.attendanceRecord.findFirst({
            where: {
              employeeId: session.employeeId,
              date: today,
            },
          })
        : Promise.resolve(null),
      targetEmployeeId
        ? prisma.leaveRequest.findMany({
            where: {
              employeeId: targetEmployeeId,
              status: LeaveStatus.APPROVED,
            },
            include: {
              leaveType: { select: { name: true, code: true } },
            },
          })
        : Promise.resolve([]),
    ]);

    return NextResponse.json({ records, todayRecord, approvedLeaves });
  } catch (error) {
    console.error('Fetch attendance error:', error);
    return NextResponse.json({ error: 'Failed to fetch attendance' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session || !session.employeeId) {
      return NextResponse.json({ error: 'Employee profile not associated with account' }, { status: 400 });
    }

    const body = await request.json();
    const action = body.action; // 'CLOCK_IN' | 'CLOCK_OUT'

    const now = new Date();
    const { totalMinutes, dateOnlyUTC: today } = getLocalTimeParts(now);

    if (action === 'CLOCK_IN') {
      const existing = await prisma.attendanceRecord.findFirst({
        where: { employeeId: session.employeeId, date: today },
      });

      if (existing && existing.clockIn) {
        return NextResponse.json({ error: 'Already clocked in for today' }, { status: 400 });
      }

      if (totalMinutes < PUNCH_IN_START_MINUTES) {
        return NextResponse.json(
          { error: 'Punch-in opens at 9:30 AM (On-time: 9:30 AM – 9:35 AM)' },
          { status: 400 }
        );
      }

      if (totalMinutes > PUNCH_IN_LATE_END_MINUTES) {
        return NextResponse.json(
          { error: 'Punch-in closed. Late punch-in is allowed up to 11:00 AM' },
          { status: 400 }
        );
      }

      const isLate = totalMinutes > PUNCH_IN_ONTIME_END_MINUTES;

      const record = await prisma.attendanceRecord.upsert({
        where: {
          employeeId_date: {
            employeeId: session.employeeId,
            date: today,
          },
        },
        update: {
          clockIn: now,
          status: isLate ? AttendanceStatus.LATE : AttendanceStatus.PRESENT,
        },
        create: {
          employeeId: session.employeeId,
          date: today,
          clockIn: now,
          status: isLate ? AttendanceStatus.LATE : AttendanceStatus.PRESENT,
        },
      });

      return NextResponse.json({ success: true, record });
    }

    if (action === 'CLOCK_OUT') {
      const record = await prisma.attendanceRecord.findFirst({
        where: { employeeId: session.employeeId, date: today },
      });

      if (!record || !record.clockIn) {
        return NextResponse.json({ error: 'You must clock in before clocking out' }, { status: 400 });
      }

      if (record.clockOut) {
        return NextResponse.json({ error: 'Already clocked out for today' }, { status: 400 });
      }

      if (totalMinutes < PUNCH_OUT_START_MINUTES) {
        return NextResponse.json(
          { error: 'Punch-out is available from 5:00 PM onwards' },
          { status: 400 }
        );
      }

      const updated = await prisma.attendanceRecord.update({
        where: { id: record.id },
        data: { clockOut: now },
      });

      return NextResponse.json({ success: true, record: updated });
    }

    return NextResponse.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    console.error('Attendance action error:', error);
    return NextResponse.json({ error: 'Failed to record attendance' }, { status: 500 });
  }
}

