'use client';

import { useEffect, useRef, useState } from 'react';
import { DashboardLayout } from '@/components/DashboardLayout';
import { useAuth } from '@/context/AuthContext';
import { Permissions } from '@/lib/permissions';
import { 
  CreditCard, 
  Printer, 
  X, 
  ChevronDown,
  Upload,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import { formatCurrency } from '@/lib/utils';
import { getCached, setCached, invalidateCachePrefix } from '@/lib/client-cache';

export default function PayrollPage() {
  const { user } = useAuth();
  const canRunPayroll = Permissions.canRunPayroll(user?.role);
  const isStaff = user?.role === 'EMPLOYEE';

  const currentMonth = new Date().getMonth() + 1;
  const currentYear = new Date().getFullYear();
  const [month, setMonth] = useState(currentMonth);
  const [year, setYear] = useState(currentYear);
  const cacheKey = `payroll:${user?.id ?? 'anon'}:${month}:${year}`;

  const [payslips, setPayslips] = useState<any[]>(() => getCached<any[]>(cacheKey) ?? []);
  const [loading, setLoading] = useState(() => !getCached(cacheKey));
  const [processing, setProcessing] = useState(false);
  const [selectedPayslip, setSelectedPayslip] = useState<any>(null);

  // Attendance sheet upload modal state
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadMonth, setUploadMonth] = useState(currentMonth);
  const [uploadYear, setUploadYear] = useState(currentYear);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  const [uploadResult, setUploadResult] = useState<{
    message: string;
    processedCount: number;
    unmatched: Array<{ eCode: string; name: string }>;
  } | null>(null);

  const activeKey = useRef(cacheKey);
  activeKey.current = cacheKey;
  const sequence = useRef(0);
  const loadPayslips = async () => {
    if (activeKey.current !== cacheKey) return;
    const request = ++sequence.current;
    const isCurrent = () => request === sequence.current && activeKey.current === cacheKey;
    try {
      const cached = getCached<any[]>(cacheKey);
      if (cached) {
        setPayslips(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
      const res = await fetch(`/api/payroll?month=${month}&year=${year}`);
      if (res.ok) {
        const d = await res.json();
        if (!isCurrent()) return;
        setPayslips(d.payslips);
        setCached(cacheKey, d.payslips);
      }
    } catch (e) {
      console.error(e);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  useEffect(() => {
    loadPayslips();
  }, [month, year, user?.id]);

  const handleProcessPayroll = async () => {
    if (!confirm(`Are you sure you want to process payroll for Month ${month}, ${year}?`)) {
      return;
    }
    setProcessing(true);
    try {
      const res = await fetch('/api/payroll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ month, year }),
      });

      const d = await res.json();
      if (res.ok) {
        invalidateCachePrefix('payroll:');
        alert(d.message || 'Payroll processed successfully');
        loadPayslips();
      } else {
        alert(d.error || 'Failed to process payroll');
      }
    } catch (e) {
      console.error(e);
    } finally {
      setProcessing(false);
    }
  };

  const handleOpenUploadModal = () => {
    setUploadFile(null);
    setUploadMonth(month);
    setUploadYear(year);
    setUploadError('');
    setUploadResult(null);
    setShowUploadModal(true);
  };

  const handleUploadAttendanceSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setUploadError('Please select a CSV attendance sheet.');
      return;
    }

    setUploading(true);
    setUploadError('');
    setUploadResult(null);

    try {
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('month', String(uploadMonth));
      formData.append('year', String(uploadYear));

      const res = await fetch('/api/payroll/import', {
        method: 'POST',
        body: formData,
      });

      const d = await res.json();
      if (!res.ok) {
        setUploadError(d.error || 'Failed to import attendance sheet');
        return;
      }

      setUploadResult({
        message: d.message,
        processedCount: d.processedCount,
        unmatched: d.unmatched ?? [],
      });

      invalidateCachePrefix('payroll:');
      invalidateCachePrefix('attendance:');
      // Switch table filter to the imported month/year and refresh
      setMonth(d.month ?? uploadMonth);
      setYear(d.year ?? uploadYear);
      await loadPayslips();
    } catch (err) {
      console.error(err);
      setUploadError('An unexpected error occurred while uploading.');
    } finally {
      setUploading(false);
    }
  };

  const monthNames = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'
  ];

  return (
    <DashboardLayout 
      onActionClick={canRunPayroll ? handleProcessPayroll : undefined} 
      actionLabel={canRunPayroll ? '+ Run Monthly Payroll' : undefined}
    >
      <div className="space-y-6">
        {/* Title Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-xl bg-[#252B37] flex items-center justify-center text-white shadow-sm shrink-0">
              <CreditCard className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="text-xl sm:text-2xl font-bold text-[#181D27] tracking-tight">
                {isStaff ? 'My Payslips & Salary' : 'Payroll & Wages Register'}
              </h1>
              <p className="text-xs text-[#717680] font-normal mt-0.5">
                {isStaff 
                  ? 'Review and download your monthly payslips and payment records'
                  : 'Monthly wage compensation, deductions, and downloadable employee payslips'}
              </p>
            </div>
          </div>

          {canRunPayroll && (
            <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
              <button
                type="button"
                onClick={handleOpenUploadModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white hover:bg-slate-50 text-[#344054] border border-[#EAECF0] rounded-lg text-[13px] font-semibold shadow-subtle transition-all cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-[#2D7A58]" />
                <span>Upload Attendance Sheet</span>
              </button>
              <button
                type="button"
                disabled={processing}
                onClick={handleProcessPayroll}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#2D7A58] hover:bg-[#256549] text-white rounded-lg text-[13px] font-semibold shadow-sm transition-all cursor-pointer disabled:opacity-50"
              >
                <span>+ Run Monthly Payroll</span>
              </button>
            </div>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="relative">
              <select
                value={month}
                onChange={(e) => setMonth(Number(e.target.value))}
                className="appearance-none bg-white border border-[#EAECF0] hover:border-slate-300 text-[#344054] text-[13px] font-medium pl-3.5 pr-8 py-2 rounded-lg shadow-subtle focus:outline-none focus:ring-1 focus:ring-[#2D7A58] cursor-pointer"
              >
                {monthNames.map((name, idx) => (
                  <option key={idx + 1} value={idx + 1}>
                    {name}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>

            <div className="relative">
              <select
                value={year}
                onChange={(e) => setYear(Number(e.target.value))}
                className="appearance-none bg-white border border-[#EAECF0] hover:border-slate-300 text-[#344054] text-[13px] font-medium pl-3.5 pr-8 py-2 rounded-lg shadow-subtle focus:outline-none focus:ring-1 focus:ring-[#2D7A58] cursor-pointer"
              >
                {[2024, 2025, 2026, 2027].map((y) => (
                  <option key={y} value={y}>
                    {y}
                  </option>
                ))}
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            </div>
          </div>

        </div>

        {/* Payslips Table */}
        <div className="border border-[#EAECF0] rounded-xl overflow-hidden shadow-subtle bg-white">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13px] min-w-[760px]">
              <thead>
                <tr className="bg-[#FAFBFB] border-b border-[#EAECF0] text-[11px] font-semibold text-[#535862]">
                  {!isStaff && <th className="py-3 px-4">Staff Member</th>}
                  <th className="py-3 px-4">Base Wages</th>
                  <th className="py-3 px-4">Allowances</th>
                  <th className="py-3 px-4">Deductions</th>
                  <th className="py-3 px-4">Net Salary</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Payslip</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAECF0] text-[#181D27]">
                {loading ? (
                  Array.from({ length: 5 }).map((_, i) => (
                    <tr key={`skel-payslip-${i}`} className="animate-pulse">
                      {!isStaff && (
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-full bg-slate-200 shrink-0" />
                            <div className="h-3.5 w-28 rounded bg-slate-200" />
                          </div>
                        </td>
                      )}
                      <td className="py-3 px-4"><div className="h-3.5 w-20 rounded bg-slate-200" /></td>
                      <td className="py-3 px-4"><div className="h-3.5 w-16 rounded bg-slate-100" /></td>
                      <td className="py-3 px-4"><div className="h-3.5 w-16 rounded bg-slate-100" /></td>
                      <td className="py-3 px-4"><div className="h-3.5 w-20 rounded bg-slate-200" /></td>
                      <td className="py-3 px-4"><div className="h-5 w-14 rounded-full bg-slate-200" /></td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-block h-7 w-24 rounded-lg bg-slate-100" />
                      </td>
                    </tr>
                  ))
                ) : payslips.length === 0 ? (
                  <tr>
                    <td colSpan={isStaff ? 6 : 7} className="py-12 text-center text-slate-400 text-xs">
                      No payroll records processed for {monthNames[month - 1]} {year}. Click "+ Run Monthly Payroll" to disburse.
                    </td>
                  </tr>
                ) : (
                  payslips.map((ps) => (
                    <tr key={ps.id} className="hover:bg-[#F9FAFB] transition-colors">
                      {!isStaff && (
                        <td className="py-3 px-4 font-semibold text-[#181D27]">
                          <div className="flex items-center gap-2.5">
                            <div className="w-7 h-7 rounded-full bg-slate-200 overflow-hidden shrink-0">
                              <img
                                src={`https://api.dicebear.com/7.x/avataaars/svg?seed=${ps.employee?.firstName}`}
                                alt=""
                                className="w-full h-full object-cover"
                              />
                            </div>
                            <span>{ps.employee?.firstName} {ps.employee?.lastName}</span>
                          </div>
                        </td>
                      )}
                      <td className="py-3 px-4 font-mono text-[#535862]">
                        {formatCurrency(ps.basicSalary)}
                      </td>
                      <td className="py-3 px-4 font-mono text-[#2D7A58]">
                        +{formatCurrency(ps.allowances)}
                      </td>
                      <td className="py-3 px-4 font-mono text-rose-600">
                        -{formatCurrency(ps.deductions)}
                      </td>
                      <td className="py-3 px-4 font-bold text-[#181D27]">
                        {formatCurrency(ps.netSalary)}
                      </td>
                      <td className="py-3 px-4">
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-[#EAF6ED] text-[#2D7A58] border border-[#D1EBD9]">
                          {ps.status === 'PAID' ? 'Paid' : ps.status}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          onClick={() => setSelectedPayslip(ps)}
                          className="px-2.5 py-1 text-xs font-semibold bg-white border border-[#EAECF0] hover:bg-slate-50 text-[#344054] rounded-lg transition-colors shadow-subtle cursor-pointer"
                        >
                          View Payslip
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Payslip Modal */}
        {selectedPayslip && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full p-7 shadow-2xl border border-[#EAECF0]">
              <div className="flex items-center justify-between pb-4 border-b border-[#EAECF0]">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-[#2D7A58] text-white font-bold flex items-center justify-center text-sm shadow-sm">
                    LP
                  </div>
                  <div>
                    <h3 className="font-bold text-[#181D27] text-base">Le Paradise HRMS</h3>
                    <p className="text-xs text-[#717680]">Official Staff Payslip</p>
                  </div>
                </div>
                <button
                  onClick={() => setSelectedPayslip(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="mt-5 bg-[#FAFBFB] p-4 rounded-xl border border-[#EAECF0] grid grid-cols-2 gap-3 text-xs">
                <div>
                  <span className="text-[#717680] block text-[11px]">Staff Name:</span>
                  <span className="font-bold text-[#181D27]">
                    {selectedPayslip.employee?.firstName} {selectedPayslip.employee?.lastName}
                  </span>
                </div>
                <div>
                  <span className="text-[#717680] block text-[11px]">Staff ID:</span>
                  <span className="font-mono font-semibold text-[#181D27]">
                    #{selectedPayslip.employee?.employeeCode?.replace(/\D/g, '') || '102112'}
                  </span>
                </div>
                <div>
                  <span className="text-[#717680] block text-[11px]">Designation:</span>
                  <span className="font-semibold text-[#181D27]">
                    {selectedPayslip.employee?.designation}
                  </span>
                </div>
                <div>
                  <span className="text-[#717680] block text-[11px]">Pay Period:</span>
                  <span className="font-semibold text-[#181D27]">
                    {monthNames[selectedPayslip.month - 1]} {selectedPayslip.year}
                  </span>
                </div>
              </div>

              <div className="mt-5 space-y-2 text-xs">
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-[#535862]">Base Monthly Wages:</span>
                  <span className="font-mono font-semibold text-[#181D27]">
                    {formatCurrency(selectedPayslip.basicSalary)}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-[#535862]">Per-Day Wage (30-Day Basis):</span>
                  <span className="font-mono font-semibold text-[#535862]">
                    {formatCurrency(Number(selectedPayslip.basicSalary) / 30)} / day
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-[#535862]">Unpaid Leaves:</span>
                  <span className="font-mono font-semibold text-[#181D27]">
                    {selectedPayslip.unpaidLeaveDays == null ? "Not recorded" : `${selectedPayslip.unpaidLeaveDays} day${selectedPayslip.unpaidLeaveDays === 1 ? '' : 's'}`}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-[#535862]">Half Days:</span>
                  <span className="font-mono font-semibold text-[#181D27]">
                    {selectedPayslip.halfDays == null ? "Not recorded" : `${selectedPayslip.halfDays} day${selectedPayslip.halfDays === 1 ? '' : 's'}`}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-[#2D7A58] font-medium">Allowances:</span>
                  <span className="font-mono font-semibold text-[#2D7A58]">
                    +{formatCurrency(selectedPayslip.allowances)}
                  </span>
                </div>
                <div className="flex justify-between py-1.5 border-b border-[#EAECF0]">
                  <span className="text-rose-600 font-medium">Unpaid Leave &amp; Half-Day Deductions:</span>
                  <span className="font-mono font-semibold text-rose-600">
                    -{formatCurrency(selectedPayslip.deductions)}
                  </span>
                </div>
                <div className="flex justify-between pt-3 text-sm font-bold">
                  <span className="text-[#181D27]">Total Net Disbursement:</span>
                  <span className="font-mono text-[#2D7A58] text-base font-bold">
                    {formatCurrency(selectedPayslip.netSalary)}
                  </span>
                </div>
              </div>

              <div className="mt-6 pt-4 border-t border-[#EAECF0] flex justify-end gap-2.5">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-[#EAECF0] rounded-lg text-xs font-semibold text-[#344054] hover:bg-slate-50 shadow-subtle cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Payslip</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedPayslip(null)}
                  className="px-4 py-2 bg-[#252B37] text-white rounded-lg text-xs font-semibold hover:bg-slate-800 cursor-pointer"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Upload Attendance Sheet Modal */}
        {showUploadModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
            <div className="bg-white rounded-2xl max-w-lg w-full max-h-[90dvh] overflow-y-auto p-6 shadow-2xl border border-[#EAECF0]">
              <div className="flex items-center justify-between pb-4 border-b border-[#EAECF0]">
                <div>
                  <h2 className="text-base font-bold text-[#181D27]">Upload Punching Machine Sheet</h2>
                  <p className="text-xs text-[#717680] mt-0.5">
                    Include every date of the month for each employee, including weekly offs.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {uploadError && (
                <div className="mt-4 p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-lg text-xs font-medium">
                  {uploadError}
                </div>
              )}

              {uploadResult && (
                <div className="mt-4 p-3.5 bg-[#EAF6ED] border border-[#D1EBD9] text-[#2D7A58] rounded-xl text-xs space-y-2">
                  <div className="flex items-center gap-2 font-semibold">
                    <CheckCircle2 className="w-4 h-4 shrink-0" />
                    <span>{uploadResult.message}</span>
                  </div>
                  {uploadResult.unmatched.length > 0 && (
                    <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 space-y-1">
                      <div className="flex items-center gap-1.5 font-semibold">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>{uploadResult.unmatched.length} unmatched staff in sheet:</span>
                      </div>
                      <p className="text-[11px] leading-relaxed">
                        {uploadResult.unmatched.map((u) => `${u.name} (Code: ${u.eCode})`).join(', ')}
                      </p>
                    </div>
                  )}
                </div>
              )}

              <form onSubmit={handleUploadAttendanceSheet} className="mt-5 space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="upload-month" className="block text-xs font-semibold text-[#344054] mb-1">Pay Month</label>
                    <select
                      id="upload-month"
                      value={uploadMonth}
                      onChange={(e) => setUploadMonth(Number(e.target.value))}
                      className="w-full px-3 py-2 bg-white border border-[#EAECF0] rounded-lg text-[13px] focus:ring-1 focus:ring-[#2D7A58] outline-none"
                    >
                      {monthNames.map((name, idx) => (
                        <option key={idx + 1} value={idx + 1}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label htmlFor="upload-year" className="block text-xs font-semibold text-[#344054] mb-1">Pay Year</label>
                    <select
                      id="upload-year"
                      value={uploadYear}
                      onChange={(e) => setUploadYear(Number(e.target.value))}
                      className="w-full px-3 py-2 bg-white border border-[#EAECF0] rounded-lg text-[13px] focus:ring-1 focus:ring-[#2D7A58] outline-none"
                    >
                      {[2024, 2025, 2026, 2027].map((y) => (
                        <option key={y} value={y}>
                          {y}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label htmlFor="upload-file" className="block text-xs font-semibold text-[#344054] mb-1">
                    Attendance Report (.xls, .xlsx, .csv) *
                  </label>
                  <input
                    id="upload-file"
                    type="file"
                    accept=".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
                    required
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setUploadFile(f);
                      setUploadError('');
                    }}
                    className="w-full text-xs text-[#535862] file:mr-3 file:py-2 file:px-3.5 file:rounded-lg file:border file:border-[#EAECF0] file:text-xs file:font-semibold file:bg-[#FAFBFB] file:text-[#181D27] hover:file:bg-slate-100 cursor-pointer border border-[#EAECF0] rounded-lg p-1.5"
                  />
                  <p className="text-[11px] text-[#717680] mt-1.5">
                    30-day salary basis &bull; 2 paid leaves/month &bull; Unpaid leaves &amp; half-days deducted automatically.
                  </p>
                </div>

                <div className="pt-4 flex justify-end gap-2.5 border-t border-[#EAECF0]">
                  <button
                    type="button"
                    onClick={() => setShowUploadModal(false)}
                    className="px-4 py-2 border border-[#EAECF0] rounded-lg text-[13px] font-semibold text-[#344054] hover:bg-slate-50 cursor-pointer"
                  >
                    Close
                  </button>
                  <button
                    type="submit"
                    disabled={uploading || !uploadFile}
                    className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#2D7A58] hover:bg-[#256549] text-white rounded-lg text-[13px] font-semibold shadow-sm disabled:opacity-50 cursor-pointer"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploading ? 'Processing...' : 'Upload & Generate Payroll'}</span>
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
