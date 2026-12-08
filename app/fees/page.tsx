'use client';

import React, { useState, useMemo } from 'react';
import { db, type FeePlan, type Student, type FeeBill, type FeePayment, type ShopModules, getSettings, getActiveCashSessionId } from '@/lib/db';
import { printFeeReceiptDocument } from '@/lib/print';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import Link from 'next/link';
import { Search, X, Printer, Plus, Edit2, CheckCircle, Clock, AlertCircle } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

// HTML escaping for printed documents lives in lib/print.ts (escapeHtml, v2.6).

const MY_MONTHS = ['ဇန်နဝါရီ', 'ဖေဖော်ဝါရီ', 'မတ်', 'ဧပြီ', 'မေ', 'ဇွန်', 'ဇူလိုင်', 'သြဂုတ်', 'စက်တင်ဘာ', 'အောက်တိုဘာ', 'နိုဝင်ဘာ', 'ဒီဇင်ဘာ'];
const DISCOUNT_CHIPS = ['မောင်နှမ', 'ပညာသင်ဆု', 'အခြား'];

// Same discount semantics as the POS transaction discount: fixed is
// an amount, percent is a share of the amount, never above the amount.
function calcDiscount(amount: number, dtype: 'fixed' | 'percent', dvalue: number): number {
  const v = Math.max(0, dvalue || 0);
  const d = dtype === 'percent' ? (amount * v) / 100 : v;
  return Math.min(amount, Math.max(0, Math.round(d)));
}

function discountLabel(amount: number, dtype: 'fixed' | 'percent', value: number, reason?: string): string {
  if (amount <= 0) return '—';
  const base = dtype === 'percent' ? value + '%' : amount.toLocaleString() + ' Ks';
  return reason ? base + ' · ' + reason : base;
}

function methodLabel(m: FeePayment['method']): string {
  return m === 'cash' ? 'ငွေသား' : m === 'kpay' ? 'KPay' : 'ကတ်';
}

function monthLabel(ym: string): string {
  const parts = ym.split('-');
  if (parts.length !== 2) return ym;
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  if (!y || m < 1 || m > 12) return ym;
  return y + ' ' + MY_MONTHS[m - 1];
}

// Monthly due date: dueDay clamped to the last day of the month.
function dueForMonth(ym: string, dueDay: number): number {
  const parts = ym.split('-');
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const last = new Date(y, m, 0).getDate();
  const day = Math.min(Math.max(1, dueDay), last);
  return new Date(y, m - 1, day).getTime();
}

function toDateInput(ts: number): string {
  return format(new Date(ts), 'yyyy-MM-dd');
}

const BILL_STATUS_LABEL: Record<FeeBill['status'], string> = {
  open: 'မပေးရသေး',
  partial: 'တစ်စိတ်တစ်ပိုင်း',
  paid: 'ပြည့်ဆပ်ပြီ',
  void: 'ပယ်ဖျက်ပြီး',
};

function isOverdue(b: FeeBill): boolean {
  return (b.status === 'open' || b.status === 'partial') && b.dueDate != null && b.dueDate < Date.now();
}

function FeeStatusBadge({ bill }: { bill: FeeBill }) {
  const remaining = bill.total - bill.paidAmount;
  if (bill.status === 'paid') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-emerald-50 text-emerald-700 px-2 py-1 rounded-full"><CheckCircle size={10} /> ပြည့်ဆပ်ပြီ</span>;
  if (bill.status === 'void') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-gray-100 text-gray-500 px-2 py-1 rounded-full"><X size={10} /> ပယ်ဖျက်ပြီး</span>;
  if (bill.status === 'partial') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-amber-50 text-amber-700 px-2 py-1 rounded-full"><Clock size={10} /> တစ်စိတ်တစ်ပိုင်း ပေးပြီး</span>;
  return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-red-50 text-red-600 px-2 py-1 rounded-full"><AlertCircle size={10} /> မပေးရသေး · {remaining.toLocaleString()} Ks</span>;
}

// Fee receipts are printed by lib/print.ts (printFeeReceiptDocument, v2.6).

interface DraftBill {
  student: Student;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  discountReason: string;
  sibling: boolean;
}

export default function FeesPage() {
  const { session } = useAuth();
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const modules: ShopModules = { ...DEFAULT_MODULES, ...(settingsRow?.modules ?? {}) };
  const feesOn = modules.fees === true;
  const [feesBannerDismissed, setFeesBannerDismissed] = useState(() => { try { return localStorage.getItem('st-pos:h35-fees-dismissed') === '1'; } catch { return false; } });
  const [tab, setTab] = useState<'bills' | 'students' | 'plans'>('bills');
  const [search, setSearch] = useState('');
  const [billFilter, setBillFilter] = useState<'all' | 'open' | 'partial' | 'paid' | 'void' | 'overdue'>('all');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const plans = useLiveQuery(() => db.feePlans.toArray());
  const students = useLiveQuery(() => db.students.orderBy('name').toArray());
  const bills = useLiveQuery(() => db.feeBills.orderBy('createdAt').reverse().toArray());
  const payments = useLiveQuery(() => db.feePayments.toArray());
  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray());

  const planList = useMemo(() => [...(plans ?? [])].sort((a, b) => a.createdAt - b.createdAt), [plans]);
  const studentList = students ?? [];
  const billList = bills ?? [];
  const paymentList = payments ?? [];
  const customerList = customers ?? [];

  const gradesUsed = useMemo(() => Array.from(new Set(studentList.map(s => s.grade))).sort(), [studentList]);
  const paymentsFor = (billId: string | number) => paymentList.filter(p => String(p.billId) === String(billId)).sort((a, b) => a.createdAt - b.createdAt);
  const payerName = (s: Student) => {
    if (!s.customerId) return '';
    const c = customerList.find(x => x.customerId === s.customerId);
    return c ? c.name : '';
  };

  const summaries = useMemo(() => {
    const live = billList.filter(b => b.status !== 'void');
    return {
      collected: live.reduce((s, b) => s + b.paidAmount, 0),
      remaining: live.reduce((s, b) => s + Math.max(0, b.total - b.paidAmount), 0),
      outstanding: live.filter(b => b.status === 'open' || b.status === 'partial').length,
      overdue: live.filter(isOverdue).length,
    };
  }, [billList]);

  // ── Student form ──
  const [editingStudent, setEditingStudent] = useState<Student | null>(null);
  const [studentFormOpen, setStudentFormOpen] = useState(false);
  const [stNo, setStNo] = useState('');
  const [stName, setStName] = useState('');
  const [stGrade, setStGrade] = useState('');
  const [stGuardian, setStGuardian] = useState('');
  const [stPhone, setStPhone] = useState('');
  const [stCustomer, setStCustomer] = useState('');
  const openStudentForm = (s: Student | null) => {
    setEditingStudent(s);
    setStudentFormOpen(true);
    setStNo(s?.studentId ?? '');
    setStName(s?.name ?? '');
    setStGrade(s?.grade ?? '');
    setStGuardian(s?.guardianName ?? '');
    setStPhone(s?.guardianPhone ?? '');
    setStCustomer(s?.customerId ?? '');
  };
  const saveStudent = async () => {
    const sid = stNo.trim();
    if (!stName.trim() || !stGrade.trim() || !stGuardian.trim() || !stPhone.trim()) {
      alert('အမည်၊ အတန်း၊ အုပ်ထိန်းသူ အမည်နှင့် ဖုန်း ဖြည့်ပါ');
      return;
    }
    if (sid) {
      const clash = studentList.find(s => s.studentId === sid && s.id !== editingStudent?.id);
      if (clash) {
        alert('ဤနံပါတ် (' + sid + ') ကို ' + clash.name + ' အတွက် သုံးထားပြီးဖြစ်သည်');
        return;
      }
    }
    const now = Date.now();
    if (editingStudent?.id != null) {
      await db.students.update(editingStudent.id, {
        studentId: sid || undefined, name: stName.trim(), grade: stGrade.trim(),
        guardianName: stGuardian.trim(), guardianPhone: stPhone.trim(),
        customerId: stCustomer || undefined, updatedAt: now,
      });
    } else {
      await db.students.add({
        studentId: sid || undefined, name: stName.trim(), grade: stGrade.trim(),
        guardianName: stGuardian.trim(), guardianPhone: stPhone.trim(),
        customerId: stCustomer || undefined, active: true, createdAt: now, updatedAt: now,
      });
    }
    setEditingStudent(null);
    setStudentFormOpen(false);
  };
  const toggleStudent = async (s: Student) => {
    if (s.id == null) return;
    await db.students.update(s.id, { active: !s.active, updatedAt: Date.now() });
  };

  // ── Plan form ──
  const [editingPlan, setEditingPlan] = useState<FeePlan | null>(null);
  const [planFormOpen, setPlanFormOpen] = useState(false);
  const [plName, setPlName] = useState('');
  const [plGrade, setPlGrade] = useState('');
  const [plAmount, setPlAmount] = useState('');
  const [plPeriod, setPlPeriod] = useState<'monthly' | 'term'>('monthly');
  const [plDueDay, setPlDueDay] = useState('10');
  const openPlanForm = (p: FeePlan | null) => {
    setEditingPlan(p);
    setPlanFormOpen(true);
    setPlName(p?.name ?? '');
    setPlGrade(p?.grade ?? '');
    setPlAmount(p ? String(p.amount) : '');
    setPlPeriod(p?.period ?? 'monthly');
    setPlDueDay(p?.dueDay != null ? String(p.dueDay) : '10');
  };
  const savePlan = async () => {
    const amount = parseFloat(plAmount);
    if (!plName.trim() || !plGrade.trim() || !amount || amount <= 0) {
      alert('ပုံစံအမည်၊ အတန်း၊ ပမာဏ (> 0) ဖြည့်ပါ');
      return;
    }
    let dueDay: number | undefined;
    if (plPeriod === 'monthly') {
      const d = parseInt(plDueDay, 10);
      if (!d || d < 1 || d > 31) { alert('ပေးရမည့်ရက် (dueDay) ကို 1 မှ 31 အတွင်း ဖြည့်ပါ'); return; }
      dueDay = d;
    }
    const now = Date.now();
    if (editingPlan?.id != null) {
      await db.feePlans.update(editingPlan.id, {
        name: plName.trim(), grade: plGrade.trim(), amount, period: plPeriod,
        dueDay, updatedAt: now,
      });
    } else {
      await db.feePlans.add({
        name: plName.trim(), grade: plGrade.trim(), amount, period: plPeriod,
        dueDay, active: true, createdAt: now, updatedAt: now,
      });
    }
    setEditingPlan(null);
    setPlanFormOpen(false);
  };
  const togglePlan = async (p: FeePlan) => {
    if (p.id == null) return;
    await db.feePlans.update(p.id, { active: !p.active, updatedAt: Date.now() });
  };

  // ── Bill issue ──
  const [issuePlan, setIssuePlan] = useState('__oneoff');
  const [issueMonth, setIssueMonth] = useState(() => format(new Date(), 'yyyy-MM'));
  const [issueTerm, setIssueTerm] = useState('');
  const [issueDue, setIssueDue] = useState('');
  const [preview, setPreview] = useState<DraftBill[] | null>(null);
  const [feeOtherIdx, setFeeOtherIdx] = useState<number | null>(null);
  const [previewSkipped, setPreviewSkipped] = useState(0);
  const [previewLabel, setPreviewLabel] = useState('');
  const [previewDue, setPreviewDue] = useState(0);
  const [previewPlan, setPreviewPlan] = useState<FeePlan | null>(null);
  const [oneAmount, setOneAmount] = useState('');
  const [oneLabel, setOneLabel] = useState('');
  const [oneStudent, setOneStudent] = useState('');
  const [oneDue, setOneDue] = useState('');

  const selectedPlan = planList.find(p => String(p.id) === issuePlan) ?? null;

  const previewIssue = () => {
    if (!selectedPlan || !selectedPlan.active) { alert('လခပုံစံ ရွေးပါ'); return; }
    const label = selectedPlan.period === 'monthly' ? monthLabel(issueMonth) : issueTerm.trim();
    if (!label) { alert('ကာလ အညွှန်း ဖြည့်ပါ'); return; }
    let due: number;
    if (selectedPlan.period === 'monthly') {
      due = issueDue ? new Date(issueDue).getTime() : dueForMonth(issueMonth, selectedPlan.dueDay ?? 1);
    } else {
      if (!issueDue) { alert('ပေးရမည့်ရက် ဖြည့်ပါ'); return; }
      due = new Date(issueDue).getTime();
    }
    if (!due || Number.isNaN(due)) { alert('ပေးရမည့်ရက် မမှန်ပါ'); return; }
    // Skip-if-issued: a student who already has a bill for this
    // (planId + periodLabel) pair is skipped; re-running the same
    // issue bills only the newly added students.
    const issued = new Set(billList.filter(b => b.planId === selectedPlan.id && b.periodLabel === label).map(b => b.studentId));
    const candidates = studentList.filter(s => s.active && s.grade === selectedPlan.grade);
    const fresh = candidates.filter(s => !issued.has(s.id as unknown as string));
    const phoneCount = new Map<string, number>();
    const drafts: DraftBill[] = fresh.map(s => {
      const n = (phoneCount.get(s.guardianPhone) ?? 0) + 1;
      phoneCount.set(s.guardianPhone, n);
      return { student: s, discountType: 'fixed' as const, discountValue: 0, discountReason: '', sibling: n > 1 };
    });
    setPreview(drafts);
    setPreviewSkipped(candidates.length - fresh.length);
    setPreviewLabel(label);
    setPreviewDue(due);
    setPreviewPlan(selectedPlan);
  };

  const confirmIssue = async () => {
    if (!preview || !previewPlan) return;
    for (const d of preview) {
      const disc = calcDiscount(previewPlan.amount, d.discountType, d.discountValue);
      if (disc > 0 && !d.discountReason.trim()) {
        alert(d.student.name + ' ၏ လျှော့စျေး အကြောင်းပြချက် ဖြည့်ပါ');
        return;
      }
    }
    // ONE transaction: all bills or none. The skip check is re-run
    // inside the transaction so a double-tap cannot double-issue.
    const base = Date.now();
    await db.transaction('rw', db.feeBills, async () => {
      const existing = await db.feeBills.toArray();
      // Sithu class 1: same-second batch saves collided on the bare
      // FB timestamp. First candidate keeps the plain pattern; on
      // collision append -2, -3, ... (reuses the fresh read above).
      const usedBillNos = new Set(existing.map(b => b.billNo));
      const issued = new Set(existing.filter(b => b.planId === previewPlan.id && b.periodLabel === previewLabel).map(b => b.studentId));
      let idx = 0;
      for (const d of preview) {
        const sid = d.student.id as unknown as string;
        if (issued.has(sid)) continue;
        const disc = calcDiscount(previewPlan.amount, d.discountType, d.discountValue);
        const total = Math.max(0, previewPlan.amount - disc);
        const billBase = 'FB-' + format(new Date(base + idx * 1000), 'yyyyMMddHHmmss');
        let billNo = billBase;
        let billSuffix = 2;
        while (usedBillNos.has(billNo)) { billNo = billBase + '-' + billSuffix; billSuffix += 1; }
        usedBillNos.add(billNo);
        await db.feeBills.add({
          billNo,
          studentId: sid,
          studentName: d.student.name,
          grade: d.student.grade,
          planId: previewPlan.id as unknown as string,
          planName: previewPlan.name,
          periodLabel: previewLabel,
          amount: previewPlan.amount,
          discountAmount: disc,
          discountType: d.discountType,
          discountValue: d.discountValue,
          discountReason: d.discountReason.trim() || undefined,
          total,
          paidAmount: 0,
          status: total <= 0 ? 'paid' : 'open',
          dueDate: previewDue,
          createdBy: session?.username ?? 'unknown',
          createdAt: base,
          updatedAt: base,
        });
        idx += 1;
      }
    });
    alert('လခ ' + preview.length + ' ခု ထုတ်ပြီး' + (previewSkipped > 0 ? ' (' + previewSkipped + ' ဦး ထုတ်ပြီးသား ကျော်ပါမည်)' : ''));
    setPreview(null);
  };

  const issueOneOff = async () => {
    const student = studentList.find(s => String(s.id) === oneStudent);
    const amount = parseFloat(oneAmount);
    if (!student || !student.active) { alert('ကျောင်းသား ရွေးပါ'); return; }
    if (!amount || amount <= 0) { alert('ပမာဏ (> 0) ဖြည့်ပါ'); return; }
    if (!oneLabel.trim()) { alert('အကြောင်းအရာ (ဥပမာ စာမေးပွဲကြေး) ဖြည့်ပါ'); return; }
    if (!oneDue) { alert('ပေးရမည့်ရက် ဖြည့်ပါ'); return; }
    const due = new Date(oneDue).getTime();
    const now = Date.now();
    await db.transaction('rw', db.feeBills, async () => {
      const usedOneOff = new Set((await db.feeBills.toArray()).map(b => b.billNo));
      const oneBillBase = 'FB-' + format(new Date(now), 'yyyyMMddHHmmss');
      let oneBillNo = oneBillBase;
      let oneBillSuffix = 2;
      while (usedOneOff.has(oneBillNo)) { oneBillNo = oneBillBase + '-' + oneBillSuffix; oneBillSuffix += 1; }
      await db.feeBills.add({
        billNo: oneBillNo,
        studentId: student.id as unknown as string,
        studentName: student.name,
        grade: student.grade,
        planName: 'အပိုကောက်',
        periodLabel: oneLabel.trim(),
        amount,
        discountAmount: 0,
        discountType: 'fixed',
        discountValue: 0,
        total: amount,
        paidAmount: 0,
        status: 'open',
        dueDate: due,
        createdBy: session?.username ?? 'unknown',
        createdAt: now,
        updatedAt: now,
      });
    });
    alert('အပိုကောက် လခ ထုတ်ပြီး');
    setOneAmount(''); setOneLabel(''); setOneStudent(''); setOneDue('');
  };

  // ── Payment / discount / void ──
  const [payBill, setPayBill] = useState<FeeBill | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<FeePayment['method']>('cash');
  const [payNote, setPayNote] = useState('');
  const openPay = (b: FeeBill) => {
    setPayBill(b);
    setPayAmount(String(Math.max(0, b.total - b.paidAmount)));
    setPayMethod('cash');
    setPayNote('');
  };
  const submitPay = async () => {
    if (!payBill) return;
    const billId = payBill.id;
    if (billId == null) return;
    const amt = parseFloat(payAmount);
    if (!amt || amt <= 0) { alert('ပမာဏ ဖြည့်ပါ'); return; }
    // ONE transaction: the payment row and the bill update land
    // together. The bill is re-read inside the transaction and the
    // remaining balance is re-checked, so a stale modal copy can
    // never overpay or pay a voided bill.
    let refused = '';
    const sessionId = await getActiveCashSessionId();
    await db.transaction('rw', db.feePayments, db.feeBills, db.cashMovements, async () => {
      const fresh = await db.feeBills.get(billId);
      if (!fresh || fresh.status === 'void') { refused = 'ဤလခစာရင်း ပယ်ဖျက်ပြီးဖြစ်သည်'; return; }
      const remaining = Math.max(0, fresh.total - fresh.paidAmount);
      if (remaining <= 0) { refused = 'ပေးစရာ မကျန်ပါ'; return; }
      if (amt > remaining) { refused = 'ကျန်ရှိသော ပမာဏမှာ ' + remaining.toLocaleString() + ' Ks သာ ဖြစ်ပါသည်'; return; }
      const newPaid = fresh.paidAmount + amt;
      const newStatus: FeeBill['status'] = newPaid >= fresh.total ? 'paid' : 'partial';
      await db.feePayments.add({
        billId: billId as unknown as string, amount: amt, method: payMethod,
        note: payNote.trim() || undefined,
        createdBy: session?.username ?? 'unknown', createdAt: Date.now(),
      });
      await db.feeBills.update(billId, { paidAmount: newPaid, status: newStatus, updatedAt: Date.now() });
      if (payMethod === 'cash') {
        await db.cashMovements.add({ sessionId, type: 'cashIn', amount: amt, method: 'cash', reason: 'ကျောင်းလခ — ' + fresh.studentName + ' · ' + fresh.billNo, createdBy: session?.username ?? 'unknown', createdAt: Date.now() });
      }
    });
    if (refused) { alert(refused); return; }
    setPayBill(null);
  };

  const [discBill, setDiscBill] = useState<FeeBill | null>(null);
  const [discType, setDiscType] = useState<'fixed' | 'percent'>('fixed');
  const [discValue, setDiscValue] = useState('');
  const [discReason, setDiscReason] = useState('');
  const [discOther, setDiscOther] = useState(false);
  const openDiscount = (b: FeeBill) => {
    setDiscBill(b);
    setDiscType(b.discountType);
    setDiscValue(String(b.discountValue));
    setDiscReason(b.discountReason ?? '');
    setDiscOther(false);
  };
  const submitDiscount = async () => {
    if (!discBill) return;
    const billId = discBill.id;
    if (billId == null) return;
    // Discount-after-payment guard (R6): a bill's discount may be
    // edited ONLY while paidAmount === 0, at every discount-edit site.
    // The bill is re-read inside ONE transaction and the guard runs
    // on the FRESH row, so a stale modal copy can never edit the
    // discount of a bill that has since been paid or voided. The
    // status is recomputed from the new total: a 100% discount
    // (total 0) pays the bill at once, by the paidAmount >= total
    // rule; with paidAmount === 0, 'open' is the only other outcome.
    let refused = '';
    await db.transaction('rw', db.feeBills, async () => {
      const fresh = await db.feeBills.get(billId);
      if (!fresh || fresh.paidAmount !== 0 || fresh.status === 'paid' || fresh.status === 'void') { refused = 'ငွေပေးပြီးသော လခစာရင်း၏ လျှော့စျေးကို ပြင်မရပါ'; return; }
      const disc = calcDiscount(fresh.amount, discType, parseFloat(discValue) || 0);
      if (disc > 0 && !discReason.trim()) { refused = 'လျှော့စျေး အကြောင်းပြချက် ဖြည့်ပါ'; return; }
      const newTotal = Math.max(0, fresh.amount - disc);
      await db.feeBills.update(billId, {
        discountAmount: disc, discountType: discType, discountValue: parseFloat(discValue) || 0,
        discountReason: discReason.trim() || undefined,
        total: newTotal, status: newTotal <= 0 ? 'paid' : 'open', updatedAt: Date.now(),
      });
    });
    if (refused) { alert(refused); return; }
    setDiscBill(null);
  };

  const [voidBill, setVoidBill] = useState<FeeBill | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const submitVoid = async () => {
    if (!voidBill) return;
    const billId = voidBill.id;
    if (billId == null) return;
    if (!voidReason.trim()) { alert('ပယ်ဖျက်ရသည့် အကြောင်းပြချက် ဖြည့်ပါ'); return; }
    // Void keeps the row (struck-through, excluded from arrears
    // and totals). Bills are NEVER deleted.
    await db.feeBills.update(billId, { status: 'void', voidReason: voidReason.trim(), updatedAt: Date.now() });
    setVoidBill(null);
    setVoidReason('');
  };

  // ── Bills list: filter + group by student ──
  const filteredBills = useMemo(() => {
    const s = search.trim().toLowerCase();
    return billList.filter(b => {
      if (billFilter === 'overdue') { if (!isOverdue(b)) return false; }
      else if (billFilter !== 'all' && b.status !== billFilter) return false;
      if (!s) return true;
      return b.studentName.toLowerCase().includes(s) || b.billNo.toLowerCase().includes(s) || b.periodLabel.toLowerCase().includes(s);
    });
  }, [billList, billFilter, search]);

  const billGroups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; grade: string; bills: FeeBill[]; remaining: number }>();
    for (const b of filteredBills) {
      const key = String(b.studentId);
      let g = map.get(key);
      if (!g) { g = { key, name: b.studentName, grade: b.grade, bills: [], remaining: 0 }; map.set(key, g); }
      g.bills.push(b);
      if (b.status !== 'void') g.remaining += Math.max(0, b.total - b.paidAmount);
    }
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [filteredBills]);

  const filteredStudents = useMemo(() => {
    const s = search.trim().toLowerCase();
    return studentList.filter(x => {
      if (gradeFilter !== 'all' && x.grade !== gradeFilter) return false;
      if (!s) return true;
      return x.name.toLowerCase().includes(s) || (x.studentId ?? '').toLowerCase().includes(s) || x.guardianPhone.includes(s) || x.guardianName.toLowerCase().includes(s);
    });
  }, [studentList, search, gradeFilter]);

  const filteredPlans = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return planList;
    return planList.filter(p => p.name.toLowerCase().includes(s) || p.grade.toLowerCase().includes(s));
  }, [planList, search]);

  const inp = 'w-full rounded-xl p-3 text-sm focus:outline-none';
  const inpStyle = { background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' } as React.CSSProperties;
  const goldBtn = 'px-4 py-3 rounded-xl font-black uppercase tracking-widest text-xs flex items-center gap-2';
  const lineBtn = 'px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border flex items-center gap-1';

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1" style={{ color: 'var(--ink)' }}>ကျောင်းလခ</h1>
          <p className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>Fees · Bills · Students · Plans</p>
        </div>
        {feesOn && tab === 'students' && (<button onClick={() => openStudentForm(null)} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}><Plus size={14} /> ကျောင်းသား ထည့်မည်</button>)}
      </div>
      {!feesOn && !feesBannerDismissed && (
        <div className="rounded-2xl border p-4 flex items-start gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="text-xs font-bold flex-1" style={{ color: 'var(--ink)' }}>ကျောင်းလခ Module ပိတ်ထားသည် — <Link href="/settings" className="underline">Settings → Module များ</Link> မှာ ဖွင့်မှ လခထုတ်ခြင်းနှင့် ငွေသွင်းခြင်း လုပ်နိုင်မည်။ ရှိပြီးသား စာရင်းများ မပျက်ပါ။</div>
          <button onClick={() => { try { localStorage.setItem('st-pos:h35-fees-dismissed', '1'); } catch { /* private mode */ } setFeesBannerDismissed(true); }} className="p-1 rounded-full hover:opacity-70 shrink-0" aria-label="ပိတ်မည်"><X size={16} style={{ color: 'var(--ink)' }} /></button>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 st-stats">
        {[
          { label: 'စုစုပေါင်း ပေးပြီး (အားလုံး)', value: summaries.collected.toLocaleString(), unit: 'Ks', color: 'text-emerald-500' },
          { label: 'ကျန်ရှိသော (အားလုံး)', value: summaries.remaining.toLocaleString(), unit: 'Ks', color: 'text-red-500' },
          { label: 'မပေးရသေး (လခ)', value: summaries.outstanding, unit: 'ခု', color: '' },
          { label: 'ရက်လွန်', value: summaries.overdue, unit: 'ခု', color: 'text-red-500' },
        ].map(s => (
          <div key={s.label} className="p-4 rounded-2xl border shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className={'text-[9px] font-black uppercase tracking-widest mb-2 ' + s.color} style={!s.color ? { color: 'var(--ink-light)' } : {}}>{s.label}</div>
            <div className={'font-mono font-black text-xl ' + s.color} style={!s.color ? { color: 'var(--ink)' } : {}}>{s.value}</div>
            <div className="text-[9px] font-bold mt-0.5" style={{ color: 'var(--ink-light)' }}>{s.unit}</div>
          </div>
        ))}
      </div>

      <div className="flex gap-3 flex-wrap items-center">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2" size={16} style={{ color: 'var(--ink-light)' }} />
          <input type="text" placeholder="အမည်၊ နံပါတ်၊ ဖုန်း၊ ကာလ..."
            className="w-full rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none shadow-sm"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {tab === 'students' && (<select value={gradeFilter} onChange={e => setGradeFilter(e.target.value)}
          className="rounded-xl py-3 px-3 text-sm font-bold focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
          <option value="all">အတန်း အားလုံး</option>
          {gradesUsed.map(g => (<option key={g} value={g}>{g}</option>))}
        </select>)}
      </div>

      <div className="flex gap-1 p-1 rounded-2xl w-fit" style={{ background: 'var(--card2)' }}>
        {([['bills', 'လခစာရင်း'], ['students', 'ကျောင်းသား'], ['plans', 'လခပုံစံ']] as const).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className="px-4 py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
            style={tab === id ? { background: 'var(--ink)', color: 'var(--bg)' } : { opacity: 0.45 }}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'bills' && (
        <div className="space-y-4">
          <div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>အစီအစဉ် — ၁ လခပုံစံ ထည့်ပါ၊ ၂ ကျောင်းသား ထည့်ပါ၊ ၃ လခထုတ်ပါ၊ ၄ ငွေသွင်းပါ။</div>
          {feesOn && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>လခထုတ်မည်</div>
            {planList.filter(p => p.active).length === 0 && (<div className="text-[10px] font-bold" style={{ color: 'var(--ink-light)' }}>လခပုံစံ မရှိသေးပါ — လခပုံစံ Tab မှာ အရင်ထည့်မှ အတန်းလိုက် လခထုတ်နိုင်မည်။</div>)}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လခပုံစံ</label>
                <select value={issuePlan} onChange={e => { setIssuePlan(e.target.value); setPreview(null); setIssueDue(''); }}
                  className={inp} style={inpStyle}>
                  <option value="__oneoff">အပိုကောက် (ပုံစံမရှိ)</option>
                  {planList.filter(p => p.active).map(p => (<option key={String(p.id)} value={String(p.id)}>{p.name} · {p.grade} · {p.amount.toLocaleString()} Ks</option>))}
                </select>
              </div>
              {issuePlan === '__oneoff' ? (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ကျောင်းသား</label>
                  <select value={oneStudent} onChange={e => setOneStudent(e.target.value)} className={inp} style={inpStyle}>
                    <option value="">— ရွေးပါ —</option>
                    {studentList.filter(s => s.active).map(s => (<option key={String(s.id)} value={String(s.id)}>{s.name} · {s.grade}</option>))}
                  </select>
                </div>
              ) : (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{selectedPlan?.period === 'term' ? 'ကာလ အညွှန်း' : 'လ'}</label>
                  {selectedPlan?.period === 'term' ? (
                    <input value={issueTerm} onChange={e => setIssueTerm(e.target.value)} placeholder="ဥပမာ Term 1 2026" className={inp} style={inpStyle} />
                  ) : (
                    <input type="month" value={issueMonth} onChange={e => { setIssueMonth(e.target.value); setPreview(null); }} className={inp} style={inpStyle} />
                  )}
                </div>
              )}
              {issuePlan === '__oneoff' ? (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks) *</label>
                  <input type="number" value={oneAmount} onChange={e => setOneAmount(e.target.value)} placeholder="0" className={inp} style={inpStyle} />
                </div>
              ) : (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးရမည့်ရက်</label>
                  <input type="date" value={issueDue || (selectedPlan && selectedPlan.period === 'monthly' ? toDateInput(dueForMonth(issueMonth, selectedPlan.dueDay ?? 1)) : '')} onChange={e => setIssueDue(e.target.value)} className={inp} style={inpStyle} />
                  {selectedPlan?.period === 'monthly' && (<p className="text-[9px] font-bold opacity-50 mt-1">လကုန်ရက်ထက် ကျော်သော dueDay ရှိလျှင် ထိုလ၏ နောက်ဆုံးရက် ဖြစ်မည်။</p>)}
                </div>
              )}
              {issuePlan === '__oneoff' && (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းအရာ *</label>
                  <input value={oneLabel} onChange={e => setOneLabel(e.target.value)} placeholder="ဥပမာ စာမေးပွဲကြေး" className={inp} style={inpStyle} />
                </div>
              )}
              {issuePlan === '__oneoff' && (
                <div>
                  <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးရမည့်ရက် *</label>
                  <input type="date" value={oneDue} onChange={e => setOneDue(e.target.value)} className={inp} style={inpStyle} />
                </div>
              )}
            </div>
            {issuePlan === '__oneoff' ? (
              <button onClick={issueOneOff} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}>အပိုကောက် လခ ထုတ်မည်</button>
            ) : (
              <button onClick={previewIssue} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}>စစ်ဆေးမည်</button>
            )}
          </div>)}

          {preview && previewPlan && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>စစ်ဆေးခြင်း — {previewPlan.name} · {previewLabel} · ပေးရမည့်ရက် {format(previewDue, 'dd/MM/yyyy')}</div>
              <div className="text-[9px] font-bold opacity-50">{previewSkipped > 0 ? previewSkipped + ' ဦး ထုတ်ပြီးသား ကျော်ပါမည်။ ' : ''}{preview.length} ဦး အသစ် ထုတ်မည်။</div>
            </div>
            <div className="text-[10px] font-bold opacity-60">{preview.length + previewSkipped} ဦး ဤအတန်းနှင့် ကိုက်ညီသည်။</div>
            {preview.length === 0 && (<p className="text-xs font-bold opacity-50">ဤအတန်းအတွက် လခထုတ်ရန် ကျောင်းသား အသစ် မရှိပါ။</p>)}
            {preview.map((d, idx) => {
              const disc = calcDiscount(previewPlan.amount, d.discountType, d.discountValue);
              return (
                <div key={String(d.student.id)} className="rounded-xl p-3 space-y-2" style={{ background: 'var(--card2)' }}>
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{d.student.name} · {d.student.grade}</div>
                      <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{d.student.guardianName} · {d.student.guardianPhone}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{(previewPlan.amount - disc).toLocaleString()} Ks</div>
                      <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{previewPlan.amount.toLocaleString()} − {disc.toLocaleString()}</div>
                    </div>
                  </div>
                  <div className="flex gap-2 flex-wrap items-end">
                    <div>
                      <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး ပုံစံ</label>
                      <select value={d.discountType} onChange={e => setPreview(preview.map((x, i) => i === idx ? { ...x, discountType: e.target.value as 'fixed' | 'percent' } : x))} className="rounded-xl py-2 px-2 text-sm font-bold focus:outline-none" style={inpStyle}>
                        <option value="fixed">ကျပ်</option>
                        <option value="percent">%</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး</label>
                      <input type="number" value={d.discountValue || ''} onChange={e => setPreview(preview.map((x, i) => i === idx ? { ...x, discountValue: parseFloat(e.target.value) || 0 } : x))} placeholder="0" className="rounded-xl py-2 px-3 text-sm font-mono font-black focus:outline-none w-28" style={inpStyle} />
                    </div>
                    <div className="flex-1 min-w-[160px]">
                      <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းပြချက် {disc > 0 ? '(လိုအပ်)' : ''}</label>
                      <input id={'fee-reason-' + idx} value={d.discountReason} onChange={e => setPreview(preview.map((x, i) => i === idx ? { ...x, discountReason: e.target.value } : x))} placeholder={feeOtherIdx === idx ? 'အခြား အကြောင်းပြချက် ရိုက်ထည့်ပါ' : 'ဥပမာ မောင်နှမ'} className={inp} style={inpStyle} />
                    </div>
                    {DISCOUNT_CHIPS.map(chip => (
                      <button key={chip} type="button" onClick={() => { if (chip === 'အခြား') { setPreview(preview.map((x, i) => i === idx ? { ...x, discountReason: '' } : x)); setFeeOtherIdx(idx); setTimeout(() => { document.getElementById('fee-reason-' + idx)?.focus(); }, 0); } else if (!d.discountReason.trim()) { setPreview(preview.map((x, i) => i === idx ? { ...x, discountReason: chip } : x)); } }}
                        className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{chip}</button>
                    ))}
                    {d.sibling && (<button type="button" onClick={() => setPreview(preview.map((x, i) => i === idx ? { ...x, discountType: 'percent' as const, discountValue: 10, discountReason: 'မောင်နှမ' } : x))}
                      className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>မောင်နှမ လျှော့ဈေး? (10%)</button>)}
                    {d.sibling && (<div className="text-[9px] font-bold opacity-50 w-full">အုပ်ထိန်းသူ ဖုန်းတူသော ကျောင်းသားများကို မောင်နှမအဖြစ် ယူဆသည်။</div>)}
                  </div>
                </div>
              );
            })}
            <div className="flex gap-3">
              <button onClick={() => setPreview(null)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={confirmIssue} disabled={preview.length === 0} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>အတည်ပြုပြီး လခထုတ်မည်</button>
            </div>
          </div>)}

          <div className="flex gap-2 flex-wrap">
            {(['all', 'open', 'partial', 'paid', 'void', 'overdue'] as const).map(f => (
              <button key={f} onClick={() => setBillFilter(f)}
                className="px-4 py-2 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
                style={billFilter === f ? { background: 'var(--ink)', color: 'var(--bg)' } : { background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink2)' }}>
                {f === 'all' ? 'အားလုံး' : f === 'overdue' ? 'ရက်လွန်' : BILL_STATUS_LABEL[f]}
              </button>
            ))}
          </div>

          <div className="space-y-4">
            {billGroups.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (<span>"{search}" နှင့်ကိုက်ညီသော လခစာရင်း မတွေ့ပါ</span>) : billList.length === 0 ? (<span>လခစာရင်း မရှိပါ</span>) : (<span>လခစာရင်း မတွေ့ပါ</span>)}</div>)}
            {billGroups.map(g => (
              <div key={g.key} className="space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{g.name} <span className="opacity-40 text-[10px]">{g.grade}</span></div>
                  <div className="text-[9px] font-bold" style={{ color: 'var(--ink-light)' }}>ကျန် {g.remaining.toLocaleString()} Ks</div>
                </div>
                {g.bills.map(b => {
                  const remaining = Math.max(0, b.total - b.paidAmount);
                  const isVoid = b.status === 'void';
                  return (
                    <div key={String(b.id)} className="rounded-2xl border p-4 shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className={'font-mono font-black text-sm ' + (isVoid ? 'line-through' : '')} style={{ color: 'var(--ink)' }}>{b.billNo}</span>
                            <FeeStatusBadge bill={b} />
                            {b.dueDate && !isVoid && b.status !== 'paid' && (<span className={'text-[8px] font-black px-1.5 py-0.5 rounded-full ' + (isOverdue(b) ? 'bg-red-50 text-red-600' : 'bg-blue-50 text-blue-600')}>{isOverdue(b) ? '⚠' : '📅'} {format(b.dueDate, 'dd/MM')}</span>)}
                          </div>
                          <div className="text-xs truncate mt-1" style={{ color: 'var(--ink2)' }}>{b.periodLabel} · {b.planName} · {b.amount.toLocaleString()} Ks{b.discountAmount > 0 ? ' − လျှော့စျေး ' + discountLabel(b.discountAmount, b.discountType, b.discountValue, b.discountReason) : ''}</div>
                          <div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>{format(b.createdAt, 'dd/MM/yyyy HH:mm')} · {b.createdBy}{isVoid && b.voidReason ? ' · ပယ်ဖျက်ရသည့် အကြောင်း: ' + b.voidReason : ''}</div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{b.total.toLocaleString()} Ks</div>
                          {b.paidAmount > 0 && (<div className="text-[9px] font-mono text-emerald-600">+{b.paidAmount.toLocaleString()} ပေးပြီး</div>)}
                          {remaining > 0 && !isVoid && (<div className="text-[9px] font-mono text-red-500">{remaining.toLocaleString()} ကျန်</div>)}
                        </div>
                      </div>
                      <div className="flex gap-1.5 mt-3 flex-wrap">
                        <button onClick={() => setExpandedId(expandedId === String(b.id) ? null : String(b.id))}
                          className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပေးချေမှု မှတ်တမ်း</button>
                        <button onClick={() => { void printFeeReceiptDocument(b, paymentsFor(String(b.id))); }}
                          className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Printer size={10} /> ပြေစာ</button>
                        {feesOn && !isVoid && b.status !== 'paid' && (<button onClick={() => openPay(b)}
                          className={lineBtn} style={{ background: 'var(--gold)', color: 'var(--ink)', borderColor: 'transparent' }}>ငွေသွင်းမည်</button>)}
                        {feesOn && !isVoid && b.paidAmount === 0 && b.status !== 'paid' && (<button onClick={() => openDiscount(b)}
                          className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> လျှော့စျေး ပြင်မည်</button>)}
                        {feesOn && !isVoid && (<button onClick={() => { setVoidBill(b); setVoidReason(''); }}
                          className={lineBtn + ' text-red-500'} style={{ borderColor: 'var(--line)' }}>ပယ်ဖျက်ကြောင်း မှတ်မည်</button>)}
                      </div>
                      {b.paidAmount > 0 && (<div className="text-[9px] font-bold text-amber-700 mt-2">ငွေပေးပြီးနောက် လျှော့ဈေး ပြင်၍မရပါ။</div>)}
                      {expandedId === String(b.id) && (<div className="mt-3 space-y-1">
                        {paymentsFor(String(b.id)).length === 0 && (<p className="text-[9px] font-bold opacity-50">ပေးချေမှု မရှိသေးပါ</p>)}
                        {paymentsFor(String(b.id)).map(p => (
                          <div key={String(p.id)} className="flex items-center justify-between bg-emerald-50 rounded-xl px-3 py-2">
                            <div><span className="text-xs font-black text-emerald-700">{p.amount.toLocaleString()} Ks</span><span className="text-[9px] opacity-50 ml-2">{methodLabel(p.method)}</span>{p.note && (<span className="text-[9px] opacity-50 ml-2">{p.note}</span>)}</div>
                            <div className="text-[9px] opacity-40 font-mono">{format(p.createdAt, 'dd/MM HH:mm')} · {p.createdBy}</div>
                          </div>
                        ))}
                      </div>)}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'students' && (
        <div className="space-y-3">
          {feesOn && studentFormOpen && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{editingStudent ? 'ကျောင်းသား ပြင်ဆင်မည်' : 'ကျောင်းသား အသစ်'}</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ကျောင်းသား နံပါတ် (ရွေးချယ်နိုင်)</label>
                <input value={stNo} onChange={e => setStNo(e.target.value)} placeholder="ဥပမာ REG-001" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အမည် *</label>
                <input value={stName} onChange={e => setStName(e.target.value)} placeholder="ကလေး အမည်" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အတန်း * (လခပုံစံ၏ အတန်းနှင့် အတိအကျ တူရမည်)</label>
                <input list="fee-grades" value={stGrade} onChange={e => setStGrade(e.target.value)} placeholder="ဥပမာ Grade 10" className={inp} style={inpStyle} />
                <datalist id="fee-grades">{gradesUsed.map(g => (<option key={g} value={g} />))}</datalist>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အုပ်ထိန်းသူ အမည် *</label>
                <input value={stGuardian} onChange={e => setStGuardian(e.target.value)} placeholder="ငွေပေးသူ အမည်" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အုပ်ထိန်းသူ ဖုန်း *</label>
                <input value={stPhone} onChange={e => setStPhone(e.target.value)} placeholder="09..." type="tel" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ငွေပေးသူ (ဝယ်သူ) ချိတ်ဆက်မှု (ရွေးချယ်နိုင်)</label>
                <select value={stCustomer} onChange={e => setStCustomer(e.target.value)} className={inp} style={inpStyle}>
                  <option value="">— မချိတ်ပါ —</option>
                  {customerList.map(c => (<option key={c.customerId} value={c.customerId}>{c.name} · {c.phone} ({c.customerId})</option>))}
                </select>
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setStudentFormOpen(false)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={saveStudent} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>)}
          <div className="space-y-2">
            {filteredStudents.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (<span>"{search}" နှင့်ကိုက်ညီသော ကျောင်းသား မတွေ့ပါ</span>) : studentList.length === 0 ? (<span>ကျောင်းသား မရှိပါ</span>) : (<span>ကျောင်းသား မတွေ့ပါ</span>)}</div>)}
            {filteredStudents.map(s => (
              <div key={String(s.id)} className="rounded-2xl border p-4 shadow-sm flex items-center gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)', opacity: s.active ? 1 : 0.55 }}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{s.name}</span>
                    {!s.active && (<span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">ပိတ်ထား</span>)}
                  </div>
                  <div className="text-xs truncate mt-0.5" style={{ color: 'var(--ink2)' }}>{s.grade}{s.studentId ? ' · ' + s.studentId : ''} · {s.guardianName} · {s.guardianPhone}</div>
                  {payerName(s) && (<div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>ငွေပေးသူ: {payerName(s)}</div>)}
                </div>
                {feesOn && (<div className="flex gap-1.5 shrink-0">
                  <button onClick={() => openStudentForm(s)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> ပြင်ဆင်မည်</button>
                  <button onClick={() => toggleStudent(s)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{s.active ? 'ပိတ်မည်' : 'ပြန်ဖွင့်မည်'}</button>
                </div>)}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'plans' && (
        <div className="space-y-3">
          {feesOn && (<div className="flex"><button onClick={() => openPlanForm(null)} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}><Plus size={14} /> လခပုံစံ ထည့်မည်</button></div>)}
          {feesOn && planFormOpen && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{editingPlan ? 'လခပုံစံ ပြင်ဆင်မည်' : 'လခပုံစံ အသစ်'}</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပုံစံ အမည် *</label>
                <input value={plName} onChange={e => setPlName(e.target.value)} placeholder="ဥပမာ Grade 10 လခ" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အတန်း *</label>
                <input list="fee-plan-grades" value={plGrade} onChange={e => setPlGrade(e.target.value)} placeholder="ဥပမာ Grade 10" className={inp} style={inpStyle} />
                <datalist id="fee-plan-grades">{gradesUsed.map(g => (<option key={g} value={g} />))}</datalist>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks) *</label>
                <input type="number" value={plAmount} onChange={e => setPlAmount(e.target.value)} placeholder="0" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ကာလ ပုံစံ</label>
                <select value={plPeriod} onChange={e => setPlPeriod(e.target.value as 'monthly' | 'term')} className={inp} style={inpStyle}>
                  <option value="monthly">လစဉ် (monthly)</option>
                  <option value="term">Term (term)</option>
                </select>
              </div>
              {plPeriod === 'monthly' && (<div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပေးရမည့်ရက် (1–31) *</label>
                <input type="number" value={plDueDay} onChange={e => setPlDueDay(e.target.value)} placeholder="10" className={inp} style={inpStyle} />
              </div>)}
            </div>
            <p className="text-[9px] font-bold opacity-50">လခပုံစံ ပြင်ခြင်းသည် အနာဂတ် လခထုတ်ခြင်းကိုသာ သက်ရောက်သည် — ထုတ်ပြီးသား လခစာရင်းများ ပြန်မပြင်ပါ။</p>
            <div className="flex gap-3">
              <button onClick={() => setPlanFormOpen(false)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={savePlan} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>)}
          <div className="space-y-2">
            {filteredPlans.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (
              <span>"{search}" နှင့်ကိုက်ညီသော လခပုံစံ မတွေ့ပါ</span>
            ) : planList.length === 0 ? (
              <span>လခပုံစံ မရှိပါ — အထက်က ခလုတ်ဖြင့် အရင်ထည့်ပါ။</span>
            ) : (
              <span>လခပုံစံ မတွေ့ပါ</span>
            )}</div>)}
            {filteredPlans.map(p => (
              <div key={String(p.id)} className="rounded-2xl border p-4 shadow-sm flex items-center gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)', opacity: p.active ? 1 : 0.55 }}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{p.name}</span>
                    {!p.active && (<span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">ပိတ်ထား</span>)}
                  </div>
                  <div className="text-xs truncate mt-0.5" style={{ color: 'var(--ink2)' }}>{p.grade} · {p.period === 'monthly' ? 'လစဉ်' : 'Term'}{p.period === 'monthly' && p.dueDay != null ? ' · ' + p.dueDay + ' ရက်နေ့ ပေးရမည်' : ''}</div>
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{p.amount.toLocaleString()} Ks</div>
                </div>
                {feesOn && (<div className="flex gap-1.5 shrink-0">
                  <button onClick={() => openPlanForm(p)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> ပြင်ဆင်မည်</button>
                  <button onClick={() => togglePlan(p)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{p.active ? 'ပိတ်မည်' : 'ပြန်ဖွင့်မည်'}</button>
                </div>)}
              </div>
            ))}
          </div>
        </div>
      )}

      {payBill && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setPayBill(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>လခငွေ သွင်းမည်</h2>
              <button onClick={() => setPayBill(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <div className="rounded-2xl p-4 space-y-2" style={{ background: 'var(--card2)' }}>
              <div className="font-bold" style={{ color: 'var(--ink)' }}>{payBill.studentName} · {payBill.grade}</div>
              <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{payBill.billNo} · {payBill.periodLabel}</div>
              <div className="border-t pt-3 space-y-1.5" style={{ borderColor: 'var(--line)' }}>
                <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ကျသင့်ငွေ</span><span className="font-mono font-black" style={{ color: 'var(--ink)' }}>{payBill.total.toLocaleString()} Ks</span></div>
                {payBill.paidAmount > 0 && (<div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ပေးပြီး</span><span className="font-mono text-emerald-600">+{payBill.paidAmount.toLocaleString()} Ks</span></div>)}
                <div className="flex justify-between text-sm font-black border-t pt-2" style={{ borderColor: 'var(--line)' }}><span>ကျန်ရှိသော</span><span className="font-mono text-red-500">{Math.max(0, payBill.total - payBill.paidAmount).toLocaleString()} Ks</span></div>
              </div>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပမာဏ (Ks)</label>
              <input type="number" value={payAmount} onChange={e => setPayAmount(e.target.value)} placeholder="0" autoFocus
                className="w-full rounded-xl py-4 px-4 font-mono font-black text-xl focus:outline-none" style={inpStyle} />
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ငွေပေးပုံ</label>
              <select value={payMethod} onChange={e => setPayMethod(e.target.value as FeePayment['method'])} className={inp} style={inpStyle}>
                <option value="cash">ငွေသား</option>
                <option value="kpay">KPay</option>
                <option value="card">ကတ်</option>
              </select>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>မှတ်ချက်</label>
              <input value={payNote} onChange={e => setPayNote(e.target.value)} placeholder="ဥပမာ ပြေစာ အမှတ်"
                className={inp} style={inpStyle} />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setPayBill(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitPay} disabled={!payAmount || parseFloat(payAmount) <= 0}
                className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40"
                style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ငွေလက်ခံမည်</button>
            </div>
          </div>
        </div>
      )}

      {discBill && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDiscBill(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>လျှော့စျေး ပြင်ဆင်မည်</h2>
              <button onClick={() => setDiscBill(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <p className="text-xs font-bold opacity-60">{discBill.billNo} · {discBill.studentName} · လခပမာဏ {discBill.amount.toLocaleString()} Ks — ငွေပေးပြီးလျှင် လျှော့စျေး ပြင်မရပါ။</p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး ပုံစံ</label>
                <select value={discType} onChange={e => setDiscType(e.target.value as 'fixed' | 'percent')} className={inp} style={inpStyle}>
                  <option value="fixed">ကျပ်</option>
                  <option value="percent">%</option>
                </select>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး</label>
                <input type="number" value={discValue} onChange={e => setDiscValue(e.target.value)} placeholder="0" className={inp} style={inpStyle} />
              </div>
            </div>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းပြချက် {calcDiscount(discBill.amount, discType, parseFloat(discValue) || 0) > 0 ? '(လိုအပ်)' : ''}</label>
              <input id="fee-disc-reason" value={discReason} onChange={e => setDiscReason(e.target.value)} placeholder={discOther ? 'အခြား အကြောင်းပြချက် ရိုက်ထည့်ပါ' : 'ဥပမာ မောင်နှမ'} className={inp} style={inpStyle} />
              <div className="flex gap-2 mt-2 flex-wrap">
                {DISCOUNT_CHIPS.map(chip => (
                  <button key={chip} type="button" onClick={() => { if (chip === 'အခြား') { setDiscReason(''); setDiscOther(true); setTimeout(() => { document.getElementById('fee-disc-reason')?.focus(); }, 0); } else if (!discReason.trim()) { setDiscReason(chip); } }}
                    className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{chip}</button>
                ))}
              </div>
            </div>
            <div className="flex justify-between text-sm font-black border-t pt-3" style={{ borderColor: 'var(--line)' }}><span>ကျသင့်ငွေ အသစ်</span><span className="font-mono" style={{ color: 'var(--ink)' }}>{Math.max(0, discBill.amount - calcDiscount(discBill.amount, discType, parseFloat(discValue) || 0)).toLocaleString()} Ks</span></div>
            <div className="flex gap-3">
              <button onClick={() => setDiscBill(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitDiscount} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>
        </div>
      )}

      {voidBill && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setVoidBill(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>လခစာရင်း ပယ်ဖျက်ကြောင်း မှတ်မည်</h2>
              <button onClick={() => setVoidBill(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <p className="text-xs font-bold opacity-60">{voidBill.billNo} · {voidBill.studentName} — ပယ်ဖျက်ထားသော စာရင်းသည် စာရင်းတွင် ကျန်နေပြီး၊ ကြွေးကျန်နှင့် စုစုပေါင်းတွင် မပါတော့ပါ။ ဖျက်ခြင်း မဟုတ်ပါ။ ပေးပြီးသား ငွေသားသည် Cash Session တွင် ရေတွက်ပြီး ဖြစ်နေမည် — အမှန်တကယ် ပြန်အမ်းရန် Cash စာမျက်နှာတွင် လက်ဖြင့် ငွေထွက်မှတ်ပါ။</p>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပယ်ဖျက်ရသည့် အကြောင်းပြချက် *</label>
              <input value={voidReason} onChange={e => setVoidReason(e.target.value)} placeholder="ဥပမာ ကျောင်းထွက်ပြီး" className={inp} style={inpStyle} />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setVoidBill(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitVoid} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs text-white" style={{ background: '#DC2626' }}>ပယ်ဖျက်ကြောင်း မှတ်မည်</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
