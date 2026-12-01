import { PrismaClient, Role, EmploymentStatus } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting Le Paradise HRMS database seeding...');

  // 1. Seed Single Leave Type (2 leaves per month policy)
  const leaveTypesData = [
    { name: 'Leave', code: 'LEAVE', defaultDays: 2 },
  ];

  const leaveTypes: any[] = [];
  for (const lt of leaveTypesData) {
    const created = await prisma.leaveType.upsert({
      where: { code: lt.code },
      update: { name: lt.name, defaultDays: lt.defaultDays },
      create: lt,
    });
    leaveTypes.push(created);
  }
  console.log(`✅ Seeded ${leaveTypesData.length} leave type`);

  // 2. Seed Users & Employees
  const defaultPassword = await bcrypt.hash('Manager@123', 10);
  const staffPassword = await bcrypt.hash('Employee@123', 10);
  const MONTHLY_SALARY_10K_ANNUAL = 120000.0; // ₹10,000/month * 12

  // Manager Profile (Rabeeh)
  const managerUser = await prisma.user.upsert({
    where: { email: 'manager@leparadise.com' },
    update: {
      role: Role.MANAGER,
      isActive: true,
    },
    create: {
      email: 'manager@leparadise.com',
      passwordHash: defaultPassword,
      role: Role.MANAGER,
      isActive: true,
      employee: {
        create: {
          employeeCode: '19',
          firstName: 'Rabeeh',
          lastName: 'Rahman',
          phone: '+1 555-0101',
          designation: 'General Manager & HR Operations',
          status: EmploymentStatus.ACTIVE,
          baseSalary: MONTHLY_SALARY_10K_ANNUAL,
        },
      },
    },
    include: { employee: true },
  });

  if (managerUser.employee) {
    await prisma.employee.update({
      where: { id: managerUser.employee.id },
      data: {
        firstName: 'Rabeeh',
        status: EmploymentStatus.ACTIVE,
        baseSalary: MONTHLY_SALARY_10K_ANNUAL,
      },
    });
  }
  console.log(`✅ Manager user seeded: ${managerUser.email} (Rabeeh)`);

  // Staff Profiles from Punching Machine Attendance Sheet
  const sheetStaff = [
    { email: 'rithik@leparadise.com', firstName: 'Rithik', lastName: 'Staff', code: '3', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'nidha@leparadise.com', firstName: 'Nidha', lastName: 'Staff', code: '4', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'vishnu@leparadise.com', firstName: 'Vishnu', lastName: 'Staff', code: '7', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'jasir@leparadise.com', firstName: 'Jasir', lastName: 'Staff', code: '11', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'ashiq@leparadise.com', firstName: 'Ashiq', lastName: 'Staff', code: '15', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'anshad@leparadise.com', firstName: 'Anshad', lastName: 'Staff', code: '17', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
    { email: 'shamal@leparadise.com', firstName: 'Shamal', lastName: 'Staff', code: '18', designation: 'Staff Member', salary: MONTHLY_SALARY_10K_ANNUAL },
  ];

  // Match both identifiers from the previous demo seed.
  const obsoleteDemoAccounts = [
    { email: 'employee@leparadise.com', employee: { employeeCode: 'LP-EMP-002' } },
    { email: 'isabella.rossi@leparadise.com', employee: { employeeCode: 'LP-EMP-003' } },
    { email: 'david.miller@leparadise.com', employee: { employeeCode: 'LP-EMP-004' } },
    { email: 'maya.patel@leparadise.com', employee: { employeeCode: 'LP-EMP-005' } },
    { email: 'lucas.silva@leparadise.com', employee: { employeeCode: 'LP-EMP-006' } },
    { email: 'elena.rostova@leparadise.com', employee: { employeeCode: 'LP-EMP-007' } },
    { email: 'marcus.vance@leparadise.com', employee: { employeeCode: 'LP-EMP-008' } },
  ];
  const usersToRemove = await prisma.user.findMany({
    where: { OR: obsoleteDemoAccounts },
    select: { id: true, employee: { select: { id: true } } },
  });

  if (usersToRemove.length > 0) {
    const removeUserIds = usersToRemove.map((u) => u.id);
    const removeEmpIds = usersToRemove
      .map((u) => u.employee?.id)
      .filter((id): id is string => Boolean(id));

    await prisma.$transaction(async (tx) => {
      if (removeEmpIds.length > 0) {
        await tx.employee.updateMany({
          where: { managerId: { in: removeEmpIds } },
          data: { managerId: null },
        });
        await tx.attendanceRecord.deleteMany({ where: { employeeId: { in: removeEmpIds } } });
        await tx.leaveRequest.deleteMany({ where: { employeeId: { in: removeEmpIds } } });
        await tx.leaveBalance.deleteMany({ where: { employeeId: { in: removeEmpIds } } });
        await tx.payslip.deleteMany({ where: { employeeId: { in: removeEmpIds } } });
        await tx.employee.deleteMany({ where: { id: { in: removeEmpIds } } });
      }
      await tx.user.deleteMany({ where: { id: { in: removeUserIds } } });
    });
    console.log(`🗑️ Removed ${usersToRemove.length} obsolete demo user(s)`);
  }

  for (const staff of sheetStaff) {
    await prisma.user.upsert({
      where: { email: staff.email },
      update: {
        role: Role.EMPLOYEE,
        isActive: true,
        employee: {
          update: {
            employeeCode: staff.code,
            firstName: staff.firstName,
            lastName: staff.lastName,
            designation: staff.designation,
            managerId: managerUser.employee?.id,
            status: EmploymentStatus.ACTIVE,
            baseSalary: staff.salary,
          },
        },
      },
      create: {
        email: staff.email,
        passwordHash: staffPassword,
        role: Role.EMPLOYEE,
        isActive: true,
        employee: {
          create: {
            employeeCode: staff.code,
            firstName: staff.firstName,
            lastName: staff.lastName,
            designation: staff.designation,
            managerId: managerUser.employee?.id,
            status: EmploymentStatus.ACTIVE,
            baseSalary: staff.salary,
          },
        },
      },
    });
  }
  console.log(`✅ Seeded ${sheetStaff.length} attendance-sheet staff records (₹10,000/month)`);

  // 3. Initialize Leave Balances for all employees
  const allEmployees = await prisma.employee.findMany();
  const currentYear = new Date().getFullYear();

  for (const emp of allEmployees) {
    for (const lt of leaveTypes) {
      await prisma.leaveBalance.upsert({
        where: {
          employeeId_leaveTypeId_year: {
            employeeId: emp.id,
            leaveTypeId: lt.id,
            year: currentYear,
          },
        },
        update: {},
        create: {
          employeeId: emp.id,
          leaveTypeId: lt.id,
          totalDays: lt.defaultDays,
          usedDays: 0,
          year: currentYear,
        },
      });
    }
  }
  console.log('✅ Leave balances initialized for all employees');

  console.log('🎉 Seeding successfully completed!');
}

main()
  .catch((e) => {
    console.error('❌ Error during database seeding:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
