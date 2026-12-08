'use client';

import React, { useState, useMemo } from 'react';
import { db, type Course, type CourseBatch, type Enrollment, type FeePayment, type ShopModules, getSettings, getActiveCashSessionId } from '@/lib/db';
import { printEnrollmentReceiptDocument } from '@/lib/print';
import { DEFAULT_MODULES } from '@/lib/modules';
import { useLiveQuery } from 'dexie-react-hooks';
import { format } from 'date-fns';
import Link from 'next/link';
import { Search, X, Printer, Plus, Edit2, CheckCircle, Clock, AlertCircle } from 'lucide-react';
import { useAuth } from '@/hooks/use-auth';

// HTML escaping for printed documents lives in lib/print.ts (escapeHtml, v2.6).

const DISCOUNT_CHIPS = ['မောင်နှမ', 'ပညာသင်ဆု', 'အခြား'];

// Same discount semantics as the POS transaction discount: fixed is
// an amount, percent is a share of the price, never above the price.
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

function toDateInput(ts: number): string {
  return format(new Date(ts), 'yyyy-MM-dd');
}

const ENROLL_STATUS_LABEL: Record<Enrollment['status'], string> = {
  open: 'မပေးရသေး',
  partial: 'တစ်စိတ်တစ်ပိုင်း',
  paid: 'ပြည့်ဆပ်ပြီ',
  cancelled: 'ပယ်ဖျက်ပြီး',
};

function EnrollStatusBadge({ enr }: { enr: Enrollment }) {
  const remaining = enr.total - enr.paidAmount;
  if (enr.status === 'paid') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-emerald-50 text-emerald-700 px-2 py-1 rounded-full"><CheckCircle size={10} /> ပြည့်ဆပ်ပြီ</span>;
  if (enr.status === 'cancelled') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-gray-100 text-gray-500 px-2 py-1 rounded-full"><X size={10} /> ပယ်ဖျက်ပြီး</span>;
  if (enr.status === 'partial') return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-amber-50 text-amber-700 px-2 py-1 rounded-full"><Clock size={10} /> တစ်စိတ်တစ်ပိုင်း ပေးပြီး</span>;
  return <span className="flex items-center gap-1 text-[9px] font-black uppercase tracking-widest bg-red-50 text-red-600 px-2 py-1 rounded-full"><AlertCircle size={10} /> မပေးရသေး · {remaining.toLocaleString()} Ks</span>;
}

// Enrollment receipts are printed by lib/print.ts (printEnrollmentReceiptDocument, v2.6).

export default function CoursesPage() {
  const { session } = useAuth();
  const settingsRow = useLiveQuery(() => db.settings.toCollection().first());
  const modules: ShopModules = { ...DEFAULT_MODULES, ...(settingsRow?.modules ?? {}) };
  const coursesOn = modules.courses === true;
  const [coursesBannerDismissed, setCoursesBannerDismissed] = useState(() => { try { return localStorage.getItem('st-pos:h35-courses-dismissed') === '1'; } catch { return false; } });
  const feesOn = modules.fees === true;
  const [tab, setTab] = useState<'courses' | 'batches' | 'enrollments'>('courses');
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('all');
  const [enrollFilter, setEnrollFilter] = useState<'all' | Enrollment['status']>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const courses = useLiveQuery(() => db.courses.orderBy('name').toArray());
  const batches = useLiveQuery(() => db.courseBatches.toArray());
  const enrollments = useLiveQuery(() => db.enrollments.orderBy('createdAt').reverse().toArray());
  const payments = useLiveQuery(() => db.feePayments.toArray());
  const students = useLiveQuery(() => db.students.orderBy('name').toArray());
  const customers = useLiveQuery(() => db.customers.orderBy('name').toArray());

  const courseList = courses ?? [];
  const batchList = useMemo(() => [...(batches ?? [])].sort((a, b) => (a.startDate ?? a.createdAt) - (b.startDate ?? b.createdAt)), [batches]);
  const enrollList = enrollments ?? [];
  const paymentList = payments ?? [];
  const studentList = students ?? [];
  const customerList = customers ?? [];

  const courseOf = (id: string) => courseList.find(c => String(c.id) === id);
  const batchOf = (id: string) => batchList.find(b => String(b.id) === id);
  const paymentsForEnroll = (enrollId: string | number) => paymentList.filter(p => String(p.enrollmentId) === String(enrollId)).sort((a, b) => a.createdAt - b.createdAt);

  // Seats taken = enrollments with status open/partial/paid.
  // Cancelled enrollments free their seat immediately.
  const seatsTaken = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of enrollList) {
      if (e.status === 'open' || e.status === 'partial' || e.status === 'paid') {
        const k = String(e.batchId);
        m.set(k, (m.get(k) ?? 0) + 1);
      }
    }
    return m;
  }, [enrollList]);

  const summaries = useMemo(() => {
    const live = enrollList.filter(e => e.status !== 'cancelled');
    return {
      collected: live.reduce((s, e) => s + e.paidAmount, 0),
      remaining: live.reduce((s, e) => s + Math.max(0, e.total - e.paidAmount), 0),
      active: live.filter(e => e.status === 'open' || e.status === 'partial').length,
      paid: live.filter(e => e.status === 'paid').length,
    };
  }, [enrollList]);

  // ── Course form ──
  const [editingCourse, setEditingCourse] = useState<Course | null>(null);
  const [courseFormOpen, setCourseFormOpen] = useState(false);
  const [coName, setCoName] = useState('');
  const [coDesc, setCoDesc] = useState('');
  const [coFee, setCoFee] = useState('');
  const [coTrainer, setCoTrainer] = useState('');
  const openCourseForm = (c: Course | null) => {
    setEditingCourse(c);
    setCourseFormOpen(true);
    setCoName(c?.name ?? '');
    setCoDesc(c?.description ?? '');
    setCoFee(c ? String(c.fee) : '');
    setCoTrainer(c?.trainer ?? '');
  };
  const saveCourse = async () => {
    const fee = parseFloat(coFee);
    if (!coName.trim()) { alert('သင်တန်း အမည် ဖြည့်ပါ'); return; }
    if (coFee === '' || Number.isNaN(fee) || fee < 0) { alert('သင်တန်းကြေး (0 နှင့်အထက်) ဖြည့်ပါ — အခမဲ့ သင်တန်းဆိုလျှင် 0'); return; }
    const now = Date.now();
    if (editingCourse?.id != null) {
      await db.courses.update(editingCourse.id, {
        name: coName.trim(), description: coDesc.trim() || undefined, fee,
        trainer: coTrainer.trim() || undefined, updatedAt: now,
      });
    } else {
      await db.courses.add({
        name: coName.trim(), description: coDesc.trim() || undefined, fee,
        trainer: coTrainer.trim() || undefined, active: true, createdAt: now, updatedAt: now,
      });
    }
    setEditingCourse(null);
    setCourseFormOpen(false);
  };
  const toggleCourse = async (c: Course) => {
    if (c.id == null) return;
    await db.courses.update(c.id, { active: !c.active, updatedAt: Date.now() });
  };

  // ── Batch form ──
  const [editingBatch, setEditingBatch] = useState<CourseBatch | null>(null);
  const [batchFormOpen, setBatchFormOpen] = useState(false);
  const [baCourse, setBaCourse] = useState('');
  const [baName, setBaName] = useState('');
  const [baStart, setBaStart] = useState('');
  const [baEnd, setBaEnd] = useState('');
  const [baSchedule, setBaSchedule] = useState('');
  const [baCapacity, setBaCapacity] = useState('');
  const [baTrainer, setBaTrainer] = useState('');
  const openBatchForm = (b: CourseBatch | null) => {
    setEditingBatch(b);
    setBatchFormOpen(true);
    setBaCourse(b ? String(b.courseId) : (courseList.find(c => c.active) ? String(courseList.find(c => c.active)!.id) : ''));
    setBaName(b?.name ?? '');
    setBaStart(b?.startDate ? toDateInput(b.startDate) : '');
    setBaEnd(b?.endDate ? toDateInput(b.endDate) : '');
    setBaSchedule(b?.schedule ?? '');
    setBaCapacity(b?.capacity != null ? String(b.capacity) : '');
    setBaTrainer(b?.trainer ?? '');
  };
  const saveBatch = async () => {
    const course = courseOf(baCourse);
    if (!course) { alert('သင်တန်း ရွေးပါ'); return; }
    if (!baName.trim()) { alert('အတန်းခွဲ အမည် ဖြည့်ပါ'); return; }
    if (!baSchedule.trim()) { alert('အချိန်အညွှန်း ဖြည့်ပါ (ဥပမာ Mon · Wed · Fri 09:00–11:00)'); return; }
    let capacity: number | undefined;
    if (baCapacity.trim() !== '') {
      const cap = parseInt(baCapacity, 10);
      if (!cap || cap <= 0 || String(cap) !== baCapacity.trim()) { alert('နေရာဦးရေမှာ အပေါင်း ကိန်းပြည့် ဖြစ်ရမည် (သို့မဟုတ် ဗလာ = အကန့်အသတ် မရှိ)'); return; }
      capacity = cap;
    }
    const start = baStart ? new Date(baStart).getTime() : undefined;
    const end = baEnd ? new Date(baEnd).getTime() : undefined;
    if (start != null && end != null && end < start) { alert('ပြီးဆုံးရက်သည် စတင်ရက်ထက် စော၍ မရပါ'); return; }
    // Unique name per course among ACTIVE batches (tables pattern).
    const clash = batchList.find(b => String(b.courseId) === String(course.id) && b.active && b.name.trim().toLowerCase() === baName.trim().toLowerCase() && b.id !== editingBatch?.id);
    if (clash) { alert('ဤသင်တန်းတွင် "' + baName.trim() + '" အမည်ရှိ အတန်းခွဲ ရှိနေပြီးဖြစ်သည်'); return; }
    const now = Date.now();
    if (editingBatch?.id != null) {
      await db.courseBatches.update(editingBatch.id, {
        courseId: course.id as unknown as string, name: baName.trim(), startDate: start, endDate: end,
        schedule: baSchedule.trim(), capacity, trainer: baTrainer.trim() || undefined, updatedAt: now,
      });
    } else {
      await db.courseBatches.add({
        courseId: course.id as unknown as string, name: baName.trim(), startDate: start, endDate: end,
        schedule: baSchedule.trim(), capacity, trainer: baTrainer.trim() || undefined,
        active: true, createdAt: now, updatedAt: now,
      });
    }
    setEditingBatch(null);
    setBatchFormOpen(false);
  };
  const toggleBatch = async (b: CourseBatch) => {
    if (b.id == null) return;
    await db.courseBatches.update(b.id, { active: !b.active, updatedAt: Date.now() });
  };

  // ── Enrollment creation ──
  // Picker default: Students when the roster is non-empty AND fees
  // is ON; Customers when fees is OFF (or the roster is empty). When
  // fees is OFF the student picker is hidden entirely: no NEW
  // student-linked enrollments while the module is OFF.
  const [pickerOverride, setPickerOverride] = useState<'students' | 'customers' | null>(null);
  const picker = pickerOverride ?? (feesOn && studentList.length > 0 ? 'students' : 'customers');
  const effectivePicker = feesOn ? picker : 'customers';
  const [enBatch, setEnBatch] = useState('');
  const [enLearner, setEnLearner] = useState('');
  const [enPrice, setEnPrice] = useState('');
  const [enDiscType, setEnDiscType] = useState<'fixed' | 'percent'>('fixed');
  const [enDiscValue, setEnDiscValue] = useState('');
  const [enDiscReason, setEnDiscReason] = useState('');
  const [enOther, setEnOther] = useState(false);

  const onBatchChange = (value: string) => {
    setEnBatch(value);
    setEnLearner('');
    const batch = batchOf(value);
    const course = batch ? courseOf(String(batch.courseId)) : undefined;
    if (course) setEnPrice(String(course.fee));
  };

  const createEnrollment = async () => {
    const batch = batchOf(enBatch);
    if (!batch || !batch.active) { alert('အတန်းခွဲ ရွေးပါ (ဖွင့်ထားသော အတန်းခွဲသာ)'); return; }
    const course = courseOf(String(batch.courseId));
    if (!course) { alert('အတန်းခွဲ၏ သင်တန်း မတွေ့ပါ'); return; }
    const price = parseFloat(enPrice);
    if (enPrice === '' || Number.isNaN(price) || price < 0) { alert('ဈေး (0 နှင့်အထက်) ဖြည့်ပါ'); return; }
    const disc = calcDiscount(price, enDiscType, parseFloat(enDiscValue) || 0);
    if (disc > 0 && !enDiscReason.trim()) { alert('လျှော့စျေး အကြောင်းပြချက် ဖြည့်ပါ'); return; }
    // Exactly one FK: the picked row decides which one is set.
    let studentId: string | undefined;
    let customerId: string | undefined;
    let learnerName = '';
    let learnerPhone: string | undefined;
    if (effectivePicker === 'students') {
      const s = studentList.find(x => String(x.id) === enLearner);
      if (!s || !s.active) { alert('ကျောင်းသား ရွေးပါ'); return; }
      studentId = s.id as unknown as string;
      learnerName = s.name;
      learnerPhone = s.guardianPhone;
    } else {
      const c = customerList.find(x => String(x.id) === enLearner);
      if (!c) { alert('ဝယ်သူ ရွေးပါ'); return; }
      customerId = c.customerId;
      learnerName = c.name;
      learnerPhone = c.phone;
    }
    if ((studentId && customerId) || (!studentId && !customerId)) { alert('သင်ယူသူ ရွေးချယ်မှု မမှန်ပါ'); return; }
    const total = Math.max(0, price - disc);
    const now = Date.now();
    // Capacity check + insert in ONE Dexie transaction: the count is
    // re-read inside the transaction, so two rapid taps cannot
    // oversell the last seat on one device.
    let fullInfo = '';
    try {
      await db.transaction('rw', db.enrollments, db.courseBatches, async () => {
        const freshBatch = await db.courseBatches.get(batch.id!);
        if (!freshBatch || !freshBatch.active) { alert('ဤအတန်းခွဲ ပိတ်ထားပါသည်'); throw new Error('BATCH_INACTIVE'); }
        const taken = await db.enrollments.where('batchId').equals(batch.id as unknown as string)
          .filter(e => e.status === 'open' || e.status === 'partial' || e.status === 'paid').count();
        if (freshBatch.capacity != null && taken >= freshBatch.capacity) {
          fullInfo = batch.name + ' — ' + taken + '/' + freshBatch.capacity + ' ပြည့်နေပါပြီ';
          throw new Error('BATCH_FULL');
        }
        await db.enrollments.add({
          batchId: batch.id as unknown as string,
          studentId, customerId,
          name: learnerName, phone: learnerPhone,
          courseName: course.name, batchName: batch.name,
          total,
          discountAmount: disc, discountType: enDiscType,
          discountValue: parseFloat(enDiscValue) || 0,
          discountReason: enDiscReason.trim() || undefined,
          paidAmount: 0,
          // Free course (total 0): paid at once by the
          // paidAmount >= total rule. Seats still count.
          status: total <= 0 ? 'paid' : 'open',
          createdBy: session?.username ?? 'unknown',
          createdAt: now, updatedAt: now,
        });
      });
    } catch (e) {
      if (fullInfo) { alert(fullInfo); return; }
      if ((e as Error).message === 'BATCH_INACTIVE') return;
      throw e;
    }
    alert('အပ်နှံပြီးပါပြီ');
    setEnBatch(''); setEnLearner(''); setEnPrice('');
    setEnDiscValue(''); setEnDiscReason('');
  };

  // ── Enrollment payment / discount / cancel ──
  const [payEnr, setPayEnr] = useState<Enrollment | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<FeePayment['method']>('cash');
  const [payNote, setPayNote] = useState('');
  const openPay = (e: Enrollment) => {
    setPayEnr(e);
    setPayAmount(String(Math.max(0, e.total - e.paidAmount)));
    setPayMethod('cash');
    setPayNote('');
  };
  const submitPay = async () => {
    if (!payEnr) return;
    const enrollId = payEnr.id;
    if (enrollId == null) return;
    const amt = parseFloat(payAmount);
    if (!amt || amt <= 0) { alert('ပမာဏ ဖြည့်ပါ'); return; }
    // ONE transaction: payment row + enrollment update together,
    // with the enrollment re-read and the remaining balance
    // re-checked inside. A payment on a cancelled enrollment is
    // refused.
    let refused = '';
    const sessionId = await getActiveCashSessionId();
    await db.transaction('rw', db.feePayments, db.enrollments, db.cashMovements, async () => {
      const fresh = await db.enrollments.get(enrollId);
      if (!fresh || fresh.status === 'cancelled') { refused = 'ဤအပ်နှံမှု ပယ်ဖျက်ပြီးဖြစ်သည်'; return; }
      const remaining = Math.max(0, fresh.total - fresh.paidAmount);
      if (remaining <= 0) { refused = 'ပေးစရာ မကျန်ပါ'; return; }
      if (amt > remaining) { refused = 'ကျန်ရှိသော ပမာဏမှာ ' + remaining.toLocaleString() + ' Ks သာ ဖြစ်ပါသည်'; return; }
      const newPaid = fresh.paidAmount + amt;
      const newStatus: Enrollment['status'] = newPaid >= fresh.total ? 'paid' : 'partial';
      await db.feePayments.add({
        enrollmentId: enrollId as unknown as string, amount: amt, method: payMethod,
        note: payNote.trim() || undefined,
        createdBy: session?.username ?? 'unknown', createdAt: Date.now(),
      });
      await db.enrollments.update(enrollId, { paidAmount: newPaid, status: newStatus, updatedAt: Date.now() });
      if (payMethod === 'cash') {
        await db.cashMovements.add({ sessionId, type: 'cashIn', amount: amt, method: 'cash', reason: 'သင်တန်းကြေး — ' + fresh.name + ' · ' + fresh.courseName + ' · ' + fresh.batchName, createdBy: session?.username ?? 'unknown', createdAt: Date.now() });
      }
    });
    if (refused) { alert(refused); return; }
    setPayEnr(null);
  };

  const [discEnr, setDiscEnr] = useState<Enrollment | null>(null);
  const [discType, setDiscType] = useState<'fixed' | 'percent'>('fixed');
  const [discValue, setDiscValue] = useState('');
  const [discReason, setDiscReason] = useState('');
  const [coDiscOther, setCoDiscOther] = useState(false);
  const openDiscount = (e: Enrollment) => {
    setDiscEnr(e);
    setDiscType(e.discountType);
    setDiscValue(String(e.discountValue));
    setDiscReason(e.discountReason ?? '');
    setCoDiscOther(false);
  };
  const submitDiscount = async () => {
    if (!discEnr) return;
    const enrollId = discEnr.id;
    if (enrollId == null) return;
    // Discount-after-payment guard (R6): editable ONLY while
    // paidAmount === 0, at every discount-edit site.
    // The enrollment is re-read inside ONE transaction and the guard
    // runs on the FRESH row, so a stale modal copy can never edit
    // the discount of an enrollment that has since been paid or
    // cancelled. The status is recomputed from the new total: a
    // 100% discount (total 0) pays the enrollment at once, by the
    // paidAmount >= total rule; with paidAmount === 0, 'open' is
    // the only other outcome.
    let refused = '';
    await db.transaction('rw', db.enrollments, async () => {
      const fresh = await db.enrollments.get(enrollId);
      if (!fresh || fresh.paidAmount !== 0 || fresh.status === 'paid' || fresh.status === 'cancelled') { refused = 'ငွေပေးပြီးသော အပ်နှံမှု၏ လျှော့စျေးကို ပြင်မရပါ'; return; }
      const base = fresh.total + fresh.discountAmount;
      const disc = calcDiscount(base, discType, parseFloat(discValue) || 0);
      if (disc > 0 && !discReason.trim()) { refused = 'လျှော့စျေး အကြောင်းပြချက် ဖြည့်ပါ'; return; }
      const newTotal = Math.max(0, base - disc);
      await db.enrollments.update(enrollId, {
        discountAmount: disc, discountType: discType, discountValue: parseFloat(discValue) || 0,
        discountReason: discReason.trim() || undefined,
        total: newTotal, status: newTotal <= 0 ? 'paid' : 'open', updatedAt: Date.now(),
      });
    });
    if (refused) { alert(refused); return; }
    setDiscEnr(null);
  };

  const [cancelEnr, setCancelEnr] = useState<Enrollment | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const submitCancel = async () => {
    if (!cancelEnr) return;
    const enrollId = cancelEnr.id;
    if (enrollId == null) return;
    if (!cancelReason.trim()) { alert('ပယ်ဖျက်ရသည့် အကြောင်းပြချက် ဖြည့်ပါ'); return; }
    // Cancel keeps the row (struck-through) and KEEPS paidAmount as
    // history: money already taken is not auto-refunded. The seat
    // frees immediately. Enrollments are NEVER deleted.
    await db.enrollments.update(enrollId, { status: 'cancelled', cancelReason: cancelReason.trim(), updatedAt: Date.now() });
    setCancelEnr(null);
    setCancelReason('');
  };

  const filteredCourses = useMemo(() => {
    const s = search.trim().toLowerCase();
    if (!s) return courseList;
    return courseList.filter(c => c.name.toLowerCase().includes(s) || (c.trainer ?? '').toLowerCase().includes(s));
  }, [courseList, search]);

  const filteredBatches = useMemo(() => {
    const s = search.trim().toLowerCase();
    return batchList.filter(b => {
      if (courseFilter !== 'all' && String(b.courseId) !== courseFilter) return false;
      if (!s) return true;
      const course = courseOf(String(b.courseId));
      return b.name.toLowerCase().includes(s) || b.schedule.toLowerCase().includes(s) || (course?.name ?? '').toLowerCase().includes(s);
    });
  }, [batchList, courseFilter, search]);

  const filteredEnrollments = useMemo(() => {
    const s = search.trim().toLowerCase();
    return enrollList.filter(e => {
      if (enrollFilter !== 'all' && e.status !== enrollFilter) return false;
      if (!s) return true;
      return e.name.toLowerCase().includes(s) || e.courseName.toLowerCase().includes(s) || e.batchName.toLowerCase().includes(s) || (e.phone ?? '').includes(s);
    });
  }, [enrollList, enrollFilter, search]);

  const inp = 'w-full rounded-xl p-3 text-sm focus:outline-none';
  const inpStyle = { background: 'var(--card2)', color: 'var(--ink)', border: '1px solid var(--line)' } as React.CSSProperties;
  const goldBtn = 'px-4 py-3 rounded-xl font-black uppercase tracking-widest text-xs flex items-center gap-2';
  const lineBtn = 'px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border flex items-center gap-1';

  return (
    <div className="space-y-6">
      <div className="flex items-end justify-between gap-3">
        <div>
          <h1 className="font-display italic text-3xl md:text-4xl mb-1" style={{ color: 'var(--ink)' }}>သင်တန်း</h1>
          <p className="text-[9px] font-black uppercase tracking-widest" style={{ color: 'var(--gold)', opacity: 0.6 }}>Courses · Batches · Enrollments</p>
          <p className="text-[10px] font-bold mt-1" style={{ color: 'var(--ink-light)' }}>ဤစာမျက်နှာတွင် တက်ရောက်မှတ်တမ်း၊ အမှတ်စာရင်း၊ အချိန်ဇယား မပါပါ — သင်တန်း၊ အတန်းခွဲ၊ အပ်နှံမှုနှင့် ငွေပေးသွင်းမှုသာ ဖြစ်သည်။</p>
        </div>
        {coursesOn && tab === 'courses' && (<button onClick={() => openCourseForm(null)} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}><Plus size={14} /> သင်တန်း ထည့်မည်</button>)}
      </div>
      {!coursesOn && !coursesBannerDismissed && (
        <div className="rounded-2xl border p-4 flex items-start gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
          <div className="text-xs font-bold flex-1" style={{ color: 'var(--ink)' }}>သင်တန်း Module ပိတ်ထားသည် — <Link href="/settings" className="underline">Settings → Module များ</Link> မှာ ဖွင့်မှ သင်တန်း၊ အတန်းခွဲနှင့် အပ်နှံမှု ထည့်ခြင်း/ငွေသွင်းခြင်း လုပ်နိုင်မည်။ ရှိပြီးသား စာရင်းများ မပျက်ပါ။</div>
          <button onClick={() => { try { localStorage.setItem('st-pos:h35-courses-dismissed', '1'); } catch { /* private mode */ } setCoursesBannerDismissed(true); }} className="p-1 rounded-full hover:opacity-70 shrink-0" aria-label="ပိတ်မည်"><X size={16} style={{ color: 'var(--ink)' }} /></button>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 st-stats">
        {[
          { label: 'စုစုပေါင်း ပေးပြီး (အားလုံး)', value: summaries.collected.toLocaleString(), unit: 'Ks', color: 'text-emerald-500' },
          { label: 'ကျန်ရှိသော (အားလုံး)', value: summaries.remaining.toLocaleString(), unit: 'Ks', color: 'text-red-500' },
          { label: 'အပ်နှံမှု (မပြည့်သေး)', value: summaries.active, unit: 'ခု', color: '' },
          { label: 'ပြည့်ဆပ်ပြီ', value: summaries.paid, unit: 'ခု', color: 'text-emerald-500' },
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
          <input type="text" placeholder="အမည်၊ သင်တန်း၊ အတန်းခွဲ၊ ဖုန်း..."
            className="w-full rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none shadow-sm"
            style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        {tab === 'batches' && (<select value={courseFilter} onChange={e => setCourseFilter(e.target.value)}
          className="rounded-xl py-3 px-3 text-sm font-bold focus:outline-none shadow-sm"
          style={{ background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink)' }}>
          <option value="all">သင်တန်း အားလုံး</option>
          {courseList.map(c => (<option key={String(c.id)} value={String(c.id)}>{c.name}</option>))}
        </select>)}
      </div>

      <div className="flex gap-1 p-1 rounded-2xl w-fit" style={{ background: 'var(--card2)' }}>
        {([['courses', 'သင်တန်း'], ['batches', 'အတန်းခွဲ'], ['enrollments', 'အပ်နှံမှု']] as const).map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)}
            className="px-4 py-2.5 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
            style={tab === id ? { background: 'var(--ink)', color: 'var(--bg)' } : { opacity: 0.45 }}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'courses' && (
        <div className="space-y-3">
          {coursesOn && courseFormOpen && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{editingCourse ? 'သင်တန်း ပြင်ဆင်မည်' : 'သင်တန်း အသစ်'}</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သင်တန်း အမည် *</label>
                <input value={coName} onChange={e => setCoName(e.target.value)} placeholder="ဥပမာ English Intermediate" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သင်တန်းကြေး (Ks) *</label>
                <input type="number" value={coFee} onChange={e => setCoFee(e.target.value)} placeholder="0 = အခမဲ့" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဖော်ပြချက်</label>
                <input value={coDesc} onChange={e => setCoDesc(e.target.value)} placeholder="တစ်ကြောင်း နှစ်ကြောင်း" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သင်ကြားသူ (ပုံသေ)</label>
                <input value={coTrainer} onChange={e => setCoTrainer(e.target.value)} placeholder="ဆရာ/ဆရာမ အမည်" className={inp} style={inpStyle} />
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setCourseFormOpen(false)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={saveCourse} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>)}
          <div className="space-y-2">
            {filteredCourses.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (<span>"{search}" နှင့်ကိုက်ညီသော သင်တန်း မတွေ့ပါ</span>) : courseList.length === 0 ? (<span>သင်တန်း မရှိပါ</span>) : (<span>သင်တန်း မတွေ့ပါ</span>)}</div>)}
            {filteredCourses.map(c => (
              <div key={String(c.id)} className="rounded-2xl border p-4 shadow-sm flex items-center gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)', opacity: c.active ? 1 : 0.55 }}>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{c.name}</span>
                    {!c.active && (<span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">ပိတ်ထား</span>)}
                  </div>
                  {c.description && (<div className="text-xs truncate mt-0.5" style={{ color: 'var(--ink2)' }}>{c.description}</div>)}
                  {c.trainer && (<div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>သင်ကြားသူ: {c.trainer}</div>)}
                </div>
                <div className="text-right shrink-0">
                  <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{c.fee === 0 ? 'အခမဲ့' : c.fee.toLocaleString() + ' Ks'}</div>
                </div>
                {coursesOn && (<div className="flex gap-1.5 shrink-0">
                  <button onClick={() => openCourseForm(c)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> ပြင်ဆင်မည်</button>
                  <button onClick={() => toggleCourse(c)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{c.active ? 'ပိတ်မည်' : 'ပြန်ဖွင့်မည်'}</button>
                </div>)}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === 'batches' && (
        <div className="space-y-3">
          {coursesOn && (<div className="flex"><button onClick={() => openBatchForm(null)} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}><Plus size={14} /> အတန်းခွဲ ထည့်မည်</button></div>)}
          {coursesOn && batchFormOpen && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>{editingBatch ? 'အတန်းခွဲ ပြင်ဆင်မည်' : 'အတန်းခွဲ အသစ်'}</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သင်တန်း *</label>
                <select value={baCourse} onChange={e => setBaCourse(e.target.value)} className={inp} style={inpStyle}>
                  <option value="">— ရွေးပါ —</option>
                  {courseList.filter(c => c.active).map(c => (<option key={String(c.id)} value={String(c.id)}>{c.name}</option>))}
                </select>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အတန်းခွဲ အမည် *</label>
                <input value={baName} onChange={e => setBaName(e.target.value)} placeholder="ဥပမာ Batch A" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အချိန်အညွှန်း (စာသား) *</label>
                <input value={baSchedule} onChange={e => setBaSchedule(e.target.value)} placeholder="ဥပမာ Mon · Wed · Fri 09:00–11:00" className={inp} style={inpStyle} />
                <p className="text-[9px] font-bold opacity-50 mt-1">အချိန်ဇယား အသေးစိတ် (period) မဟုတ်ပါ — စာသားအညွှန်းသာ ဖြစ်ပါသည်။</p>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>နေရာဦးရေ (ဗလာ = အကန့်အသတ် မရှိ)</label>
                <input type="number" value={baCapacity} onChange={e => setBaCapacity(e.target.value)} placeholder="ဥပမာ 20" className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>စတင်ရက်</label>
                <input type="date" value={baStart} onChange={e => setBaStart(e.target.value)} className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပြီးဆုံးရက်</label>
                <input type="date" value={baEnd} onChange={e => setBaEnd(e.target.value)} className={inp} style={inpStyle} />
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>သင်ကြားသူ (သင်တန်း ပုံသေထက် ဦးစားပေး)</label>
                <input value={baTrainer} onChange={e => setBaTrainer(e.target.value)} placeholder="ဗလာဆိုလျှင် သင်တန်း၏ သင်ကြားသူ" className={inp} style={inpStyle} />
              </div>
            </div>
            <div className="flex gap-3">
              <button onClick={() => setBatchFormOpen(false)} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={saveBatch} className="flex-1 py-3 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>)}
          <div className="space-y-2">
            {filteredBatches.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (<span>"{search}" နှင့်ကိုက်ညီသော အတန်းခွဲ မတွေ့ပါ</span>) : batchList.length === 0 ? (<span>အတန်းခွဲ မရှိပါ</span>) : (<span>အတန်းခွဲ မတွေ့ပါ</span>)}</div>)}
            {filteredBatches.map(b => {
              const course = courseOf(String(b.courseId));
              const taken = seatsTaken.get(String(b.id)) ?? 0;
              return (
                <div key={String(b.id)} className="rounded-2xl border p-4 shadow-sm flex items-center gap-3" style={{ background: 'var(--card)', borderColor: 'var(--line)', opacity: b.active ? 1 : 0.55 }}>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm" style={{ color: 'var(--ink)' }}>{b.name}</span>
                      <span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded" style={{ background: 'var(--card2)', color: 'var(--ink2)' }}>{course?.name ?? ''}</span>
                      {!b.active && (<span className="text-[9px] font-black uppercase tracking-widest px-1.5 py-0.5 rounded bg-gray-100 text-gray-500">ပိတ်ထား — အသစ်အပ်နှံမှု လက်မခံပါ</span>)}
                    </div>
                    <div className="text-xs truncate mt-0.5" style={{ color: 'var(--ink2)' }}>{b.schedule}{b.startDate ? ' · ' + format(b.startDate, 'dd/MM/yyyy') : ''}{b.endDate ? ' → ' + format(b.endDate, 'dd/MM/yyyy') : ''}{b.trainer || course?.trainer ? ' · ' + (b.trainer ?? course?.trainer) : ''}</div>
                    <div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>နေရာ: {b.capacity != null ? taken + '/' + b.capacity : taken + ' (အကန့်အသတ် မရှိ)'}</div>
                  </div>
                  {coursesOn && (<div className="flex gap-1.5 shrink-0">
                    <button onClick={() => openBatchForm(b)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> ပြင်ဆင်မည်</button>
                    <button onClick={() => toggleBatch(b)} className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{b.active ? 'ပိတ်မည်' : 'ပြန်ဖွင့်မည်'}</button>
                  </div>)}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {tab === 'enrollments' && (
        <div className="space-y-4">
          {coursesOn && (<div className="rounded-2xl border p-4 shadow-sm space-y-3" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="font-black text-sm" style={{ color: 'var(--ink)' }}>အပ်နှံမှု အသစ်</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အတန်းခွဲ *</label>
                <select value={enBatch} onChange={e => onBatchChange(e.target.value)} className={inp} style={inpStyle}>
                  <option value="">— ရွေးပါ —</option>
                  {batchList.filter(b => b.active).map(b => {
                    const course = courseOf(String(b.courseId));
                    const taken = seatsTaken.get(String(b.id)) ?? 0;
                    const dates = (b.startDate ? format(b.startDate, 'dd/MM/yyyy') : '') + (b.endDate ? ' → ' + format(b.endDate, 'dd/MM/yyyy') : '');
                    return (<option key={String(b.id)} value={String(b.id)}>{course?.name ?? ''} · {b.name} ({b.capacity != null ? taken + '/' + b.capacity : 'နေရာ အကန့်အသတ် မရှိ'}{dates ? ' · ' + dates : ''})</option>);
                  })}
                </select>
              </div>
              <div>
                {!feesOn && (<div className="text-[10px] font-bold mb-2" style={{ color: 'var(--ink-light)' }}>ကျောင်းသားစာရင်း သုံးရန် ကျောင်းလခ Module ကို Settings မှာ ဖွင့်ပါ — ယခု ဝယ်သူစာရင်းမှ ရွေးရမည်။</div>)}
                {feesOn && (<div className="flex gap-1 p-1 rounded-xl w-fit mb-2" style={{ background: 'var(--card2)' }}>
                  {([['students', 'ကျောင်းသား'], ['customers', 'ဝယ်သူ']] as const).map(([id, label]) => (
                    <button key={id} type="button" onClick={() => { setPickerOverride(id); setEnLearner(''); }}
                      className="px-3 py-1.5 rounded-lg font-black uppercase tracking-widest text-[9px] transition-colors"
                      style={effectivePicker === id ? { background: 'var(--ink)', color: 'var(--bg)' } : { opacity: 0.45 }}>
                      {label}
                    </button>
                  ))}
                </div>)}
                {feesOn && (<div className="text-[10px] font-bold mb-2" style={{ color: 'var(--ink-light)' }}>ကျောင်းသားကို ရွေးလျှင် အုပ်ထိန်းသူ ဖုန်းကို အလိုအလျောက် ယူသည်။</div>)}
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>{effectivePicker === 'students' ? 'ကျောင်းသား *' : 'ဝယ်သူ (သင်ယူသူ) *'}</label>
                {effectivePicker === 'students' ? (
                  <select value={enLearner} onChange={e => setEnLearner(e.target.value)} className={inp} style={inpStyle}>
                    <option value="">— ရွေးပါ —</option>
                    {studentList.filter(s => s.active).map(s => (<option key={String(s.id)} value={String(s.id)}>{s.name} · {s.grade} · {s.guardianPhone}</option>))}
                  </select>
                ) : (
                  <select value={enLearner} onChange={e => setEnLearner(e.target.value)} className={inp} style={inpStyle}>
                    <option value="">— ရွေးပါ —</option>
                    {customerList.map(c => (<option key={String(c.id)} value={String(c.id)}>{c.name} · {c.phone} ({c.customerId})</option>))}
                  </select>
                )}
                {effectivePicker === 'students' && studentList.filter(s => s.active).length === 0 && (<p className="text-[9px] font-bold opacity-50 mt-1">ကျောင်းသား မရှိသေးပါ — လခ Module မှာ ကျောင်းသား ထည့်ပြီးမှ ရွေးနိုင်ပါမည်။</p>)}
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ဈေး (Ks) *</label>
                <input type="number" value={enPrice} onChange={e => setEnPrice(e.target.value)} placeholder="0" className={inp} style={inpStyle} />
                <p className="text-[9px] font-bold opacity-50 mt-1">အတန်းခွဲ ရွေးလျှင် သင်တန်းကြေး အလိုအလျောက် ဖြည့်ပေးသည်။ ပြင်နိုင်သည်။</p>
              </div>
              <div>
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး</label>
                <div className="flex gap-2">
                  <select value={enDiscType} onChange={e => setEnDiscType(e.target.value as 'fixed' | 'percent')} className="rounded-xl py-3 px-2 text-sm font-bold focus:outline-none" style={inpStyle}>
                    <option value="fixed">ကျပ်</option>
                    <option value="percent">%</option>
                  </select>
                  <input type="number" value={enDiscValue} onChange={e => setEnDiscValue(e.target.value)} placeholder="0" className={inp} style={inpStyle} />
                </div>
              </div>
              <div className="md:col-span-2">
                <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>လျှော့စျေး အကြောင်းပြချက် {calcDiscount(parseFloat(enPrice) || 0, enDiscType, parseFloat(enDiscValue) || 0) > 0 ? '(လိုအပ်)' : ''}</label>
                <input id="en-disc-reason" value={enDiscReason} onChange={e => setEnDiscReason(e.target.value)} placeholder={enOther ? 'အခြား အကြောင်းပြချက် ရိုက်ထည့်ပါ' : 'ဥပမာ မောင်နှမ'} className={inp} style={inpStyle} />
                <div className="flex gap-2 mt-2 flex-wrap">
                  {DISCOUNT_CHIPS.map(chip => (
                    <button key={chip} type="button" onClick={() => { if (chip === 'အခြား') { setEnDiscReason(''); setEnOther(true); setTimeout(() => { document.getElementById('en-disc-reason')?.focus(); }, 0); } else if (!enDiscReason.trim()) { setEnDiscReason(chip); } }}
                      className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{chip}</button>
                  ))}
                </div>
              </div>
            </div>
            <p className="text-[9px] font-bold opacity-60">သင်တန်းကြေးကို ဤအပ်နှံမှုမှာပဲ ပေးသွင်းရမည် — လခစာရင်း (fee bill) အဖြစ် ပြောင်းမပေးပါ။ လခစာရင်းထဲ ထည့်ချင်လျှင် လခ စာမျက်နှာမှာ အပိုကောက် လခအဖြစ် ကိုယ်တိုင် ထုတ်ပါ။</p>
            <button onClick={createEnrollment} className={goldBtn} style={{ background: 'var(--gold)', color: 'var(--ink)' }}>အပ်နှံမည်</button>
          </div>)}

          <div className="flex gap-2 flex-wrap">
            {(['all', 'open', 'partial', 'paid', 'cancelled'] as const).map(f => (
              <button key={f} onClick={() => setEnrollFilter(f)}
                className="px-4 py-2 rounded-xl font-black uppercase tracking-widest text-[10px] transition-colors"
                style={enrollFilter === f ? { background: 'var(--ink)', color: 'var(--bg)' } : { background: 'var(--card)', border: '1px solid var(--line)', color: 'var(--ink2)' }}>
                {f === 'all' ? 'အားလုံး' : ENROLL_STATUS_LABEL[f]}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {filteredEnrollments.length === 0 && (<div className="py-12 text-center font-display italic text-xl" style={{ opacity: 0.2 }}>{search.trim() ? (<span>"{search}" နှင့်ကိုက်ညီသော အပ်နှံမှု မတွေ့ပါ</span>) : enrollList.length === 0 ? (<span>အပ်နှံမှု မရှိပါ</span>) : (<span>အပ်နှံမှု မတွေ့ပါ</span>)}</div>)}
            {filteredEnrollments.map(e => {
              const remaining = Math.max(0, e.total - e.paidAmount);
              const isCancelled = e.status === 'cancelled';
              const batch = batchOf(String(e.batchId));
              return (
                <div key={String(e.id)} className="rounded-2xl border p-4 shadow-sm" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={'font-bold text-sm ' + (isCancelled ? 'line-through' : '')} style={{ color: 'var(--ink)' }}>{e.name}</span>
                        <EnrollStatusBadge enr={e} />
                      </div>
                      <div className="text-xs truncate mt-1" style={{ color: 'var(--ink2)' }}>{e.courseName} · {e.batchName}{batch ? ' · ' + batch.schedule : ''}{e.phone ? ' · ' + e.phone : ''}</div>
                      <div className="text-[9px] font-mono mt-0.5" style={{ color: 'var(--ink-light)' }}>{format(e.createdAt, 'dd/MM/yyyy HH:mm')} · {e.createdBy}{e.discountAmount > 0 ? ' · လျှော့စျေး ' + discountLabel(e.discountAmount, e.discountType, e.discountValue, e.discountReason) : ''}{isCancelled && e.cancelReason ? ' · ပယ်ဖျက်ရသည့် အကြောင်း: ' + e.cancelReason : ''}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-black text-sm" style={{ color: 'var(--ink)' }}>{e.total.toLocaleString()} Ks</div>
                      {e.paidAmount > 0 && (<div className="text-[9px] font-mono text-emerald-600">+{e.paidAmount.toLocaleString()} ပေးပြီး</div>)}
                      {remaining > 0 && !isCancelled && (<div className="text-[9px] font-mono text-red-500">{remaining.toLocaleString()} ကျန်</div>)}
                    </div>
                  </div>
                  <div className="flex gap-1.5 mt-3 flex-wrap">
                    <button onClick={() => setExpandedId(expandedId === String(e.id) ? null : String(e.id))}
                      className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>ပေးချေမှု မှတ်တမ်း</button>
                    <button onClick={() => { void printEnrollmentReceiptDocument(e, paymentsForEnroll(String(e.id)), batch?.schedule ?? '', batch?.startDate, batch?.endDate); }}
                      className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Printer size={10} /> ပြေစာ</button>
                    {coursesOn && !isCancelled && e.status !== 'paid' && (<button onClick={() => openPay(e)}
                      className={lineBtn} style={{ background: 'var(--gold)', color: 'var(--ink)', borderColor: 'transparent' }}>ငွေသွင်းမည်</button>)}
                    {coursesOn && !isCancelled && e.paidAmount === 0 && e.status !== 'paid' && (<button onClick={() => openDiscount(e)}
                      className={lineBtn} style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}><Edit2 size={10} /> လျှော့စျေး ပြင်မည်</button>)}
                    {coursesOn && !isCancelled && (<button onClick={() => { setCancelEnr(e); setCancelReason(''); }}
                      className={lineBtn + ' text-red-500'} style={{ borderColor: 'var(--line)' }}>ပယ်ဖျက်ကြောင်း မှတ်မည်</button>)}
                  </div>
                  {e.paidAmount > 0 && (<div className="text-[9px] font-bold text-amber-700 mt-2">ငွေပေးပြီးနောက် လျှော့ဈေး ပြင်၍မရပါ။</div>)}
                  {expandedId === String(e.id) && (<div className="mt-3 space-y-1">
                    {paymentsForEnroll(String(e.id)).length === 0 && (<p className="text-[9px] font-bold opacity-50">ပေးချေမှု မရှိသေးပါ</p>)}
                    {paymentsForEnroll(String(e.id)).map(p => (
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
        </div>
      )}

      {payEnr && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setPayEnr(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>သင်တန်းကြေး သွင်းမည်</h2>
              <button onClick={() => setPayEnr(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <div className="rounded-2xl p-4 space-y-2" style={{ background: 'var(--card2)' }}>
              <div className="font-bold" style={{ color: 'var(--ink)' }}>{payEnr.name}</div>
              <div className="text-[9px] font-mono" style={{ color: 'var(--ink-light)' }}>{payEnr.courseName} · {payEnr.batchName}</div>
              <div className="border-t pt-3 space-y-1.5" style={{ borderColor: 'var(--line)' }}>
                <div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ကျသင့်ငွေ</span><span className="font-mono font-black" style={{ color: 'var(--ink)' }}>{payEnr.total.toLocaleString()} Ks</span></div>
                {payEnr.paidAmount > 0 && (<div className="flex justify-between text-sm"><span style={{ opacity: 0.6 }}>ပေးပြီး</span><span className="font-mono text-emerald-600">+{payEnr.paidAmount.toLocaleString()} Ks</span></div>)}
                <div className="flex justify-between text-sm font-black border-t pt-2" style={{ borderColor: 'var(--line)' }}><span>ကျန်ရှိသော</span><span className="font-mono text-red-500">{Math.max(0, payEnr.total - payEnr.paidAmount).toLocaleString()} Ks</span></div>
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
              <button onClick={() => setPayEnr(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitPay} disabled={!payAmount || parseFloat(payAmount) <= 0}
                className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs disabled:opacity-40"
                style={{ background: 'var(--gold)', color: 'var(--ink)' }}>ငွေလက်ခံမည်</button>
            </div>
          </div>
        </div>
      )}

      {discEnr && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDiscEnr(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>လျှော့စျေး ပြင်ဆင်မည်</h2>
              <button onClick={() => setDiscEnr(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <p className="text-xs font-bold opacity-60">{discEnr.courseName} · {discEnr.batchName} · {discEnr.name} — ငွေပေးပြီးလျှင် လျှော့စျေး ပြင်မရပါ။</p>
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
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>အကြောင်းပြချက် {calcDiscount(discEnr.total + discEnr.discountAmount, discType, parseFloat(discValue) || 0) > 0 ? '(လိုအပ်)' : ''}</label>
              <input id="en-edit-disc-reason" value={discReason} onChange={e => setDiscReason(e.target.value)} placeholder={coDiscOther ? 'အခြား အကြောင်းပြချက် ရိုက်ထည့်ပါ' : 'ဥပမာ မောင်နှမ'} className={inp} style={inpStyle} />
              <div className="flex gap-2 mt-2 flex-wrap">
                {DISCOUNT_CHIPS.map(chip => (
                  <button key={chip} type="button" onClick={() => { if (chip === 'အခြား') { setDiscReason(''); setCoDiscOther(true); setTimeout(() => { document.getElementById('en-edit-disc-reason')?.focus(); }, 0); } else if (!discReason.trim()) { setDiscReason(chip); } }}
                    className="px-3 py-2 rounded-xl text-[9px] font-black uppercase tracking-widest border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>{chip}</button>
                ))}
              </div>
            </div>
            <div className="flex justify-between text-sm font-black border-t pt-3" style={{ borderColor: 'var(--line)' }}><span>ကျသင့်ငွေ အသစ်</span><span className="font-mono" style={{ color: 'var(--ink)' }}>{Math.max(0, (discEnr.total + discEnr.discountAmount) - calcDiscount(discEnr.total + discEnr.discountAmount, discType, parseFloat(discValue) || 0)).toLocaleString()} Ks</span></div>
            <div className="flex gap-3">
              <button onClick={() => setDiscEnr(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitDiscount} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs" style={{ background: 'var(--gold)', color: 'var(--ink)' }}>သိမ်းမည်</button>
            </div>
          </div>
        </div>
      )}

      {cancelEnr && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black/50" onClick={() => setCancelEnr(null)} />
          <div className="relative w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-2xl p-5 space-y-4 border" style={{ background: 'var(--card)', borderColor: 'var(--line)' }}>
            <div className="flex justify-between items-center">
              <h2 className="font-display italic text-xl" style={{ color: 'var(--ink)' }}>အပ်နှံမှု ပယ်ဖျက်ကြောင်း မှတ်မည်</h2>
              <button onClick={() => setCancelEnr(null)} className="p-1.5 rounded-full hover:opacity-70"><X size={20} style={{ color: 'var(--ink)' }} /></button>
            </div>
            <p className="text-xs font-bold opacity-60">{cancelEnr.name} · {cancelEnr.courseName} · {cancelEnr.batchName} — ပယ်ဖျက်ထားသော အပ်နှံမှုသည် စာရင်းတွင် ကျန်နေပြီး၊ နေရာဦးရေ ပြန်လွတ်ပါမည်။ ပေးပြီးငွေကို အလိုအလျောက် ပြန်အမ်းခြင်း မလုပ်ပါ။ ပေးပြီးသား ငွေသားသည် Cash Session တွင် ရေတွက်ပြီး ဖြစ်နေမည် — အမှန်တကယ် ပြန်အမ်းရန် Cash စာမျက်နှာတွင် လက်ဖြင့် ငွေထွက်မှတ်ပါ။</p>
            <div>
              <label className="text-[9px] font-black uppercase tracking-widest mb-1 block" style={{ color: 'var(--gold)', opacity: 0.8 }}>ပယ်ဖျက်ရသည့် အကြောင်းပြချက် *</label>
              <input value={cancelReason} onChange={e => setCancelReason(e.target.value)} placeholder="ဥပမာ သင်တန်း မတက်တော့ပါ" className={inp} style={inpStyle} />
            </div>
            <div className="flex gap-3">
              <button onClick={() => setCancelEnr(null)} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs border" style={{ borderColor: 'var(--line)', color: 'var(--ink)' }}>မလုပ်ပါ</button>
              <button onClick={submitCancel} className="flex-1 py-3.5 rounded-xl font-black uppercase tracking-widest text-xs text-white" style={{ background: '#DC2626' }}>ပယ်ဖျက်ကြောင်း မှတ်မည်</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
