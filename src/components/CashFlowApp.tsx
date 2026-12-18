'use client';

import { useState, useEffect, useMemo } from 'react';
import { createClient } from '@/lib/supabase';
import { User } from '@supabase/supabase-js';
import { CashFlowData, CreditCard, Income, Expense, DayEvent, InstanceOverride, categoryColorOptions, defaultCategoryColors, ScheduledPayment, SavingsGoal } from '@/lib/types';
import { getBalanceSchedule, getRemainingBalanceAtMonth, getOccurrencesInMonth, pruneOrphanedOverrides, formatDateStr, parseDate, monthKey, MonthProjection } from '@/lib/schedule';
import { useBudget } from '@/lib/useBudget';
import { cents, checkpointHistory, formatCurrency, monthEnd, projectDays, ranges, shortDate, summarizeMonths, forecast } from '@/lib/projection';
import { Trial, buildTrial, goalChanges, promoteGoal } from '@/lib/trials';
import { Checkbook, MoveEntry, MoveImpact } from './Checkbook';
import { toggleClearance } from '@/lib/checkbook';
import { monthOf } from '@/lib/entries';
import { Forecast, AppNav, type AppTab, SettingsButton, Brand, BudgetSettings } from './Planner';
import RecordBalance from './RecordBalance';
import { summarizeDebt, summarizePortfolio, withExtraPayment, compareTargets, ExtraPaymentMode } from '@/lib/debt';
import { syncGoalExpense } from '@/lib/goals';
import { planTransfers, linkedGoal, changeTransfer } from '@/lib/goalPlanning';
import Goals from './Goals';
import Modal from './Modal';
import { Entries, AddEntry, EntryActions, ImpactReview, type Selection } from './Entries';
import { replaceSchedule, revisedSchedules, type EntryDraft, type EntryKind, type EntryPatch, type ItemSeries } from '@/lib/entries';
import IncomeForm from './forms/IncomeForm';
import OneTimeIncomeForm from './forms/OneTimeIncomeForm';
import GigIncomeForm from './forms/GigIncomeForm';
import GigPaymentForm from './forms/GigPaymentForm';
import ExpenseForm from './forms/ExpenseForm';
import OneTimeExpenseForm from './forms/OneTimeExpenseForm';
import CreditCardForm from './forms/CreditCardForm';
import PaymentPlanForm from './forms/PaymentPlanForm';
import InstanceEditForm from './forms/InstanceEditForm';
import BalanceUpdateForm from './forms/BalanceUpdateForm';
import SavingsGoalForm from './forms/SavingsGoalForm';

const expenseCategories = [
  { value: 'housing', label: 'Housing' }, { value: 'utilities', label: 'Utilities' }, { value: 'auto', label: 'Auto/Transport' },
  { value: 'insurance', label: 'Insurance' }, { value: 'food', label: 'Food/Groceries' }, { value: 'health', label: 'Health/Medical' },
  { value: 'entertainment', label: 'Entertainment' }, { value: 'subscriptions', label: 'Subscriptions' },
  { value: 'credit_card', label: 'Credit Cards' }, { value: 'loan', label: 'Loans' }, { value: 'savings', label: 'Savings' }, { value: 'other', label: 'Other' }
];

// Helper to get color classes for a category
const getCategoryColor = (category: string, categoryColors: Record<string, string> = {}) => {
  const colorKey = categoryColors[category] || defaultCategoryColors[category] || 'orange';
  const color = categoryColorOptions.find(c => c.key === colorKey) || categoryColorOptions[0];
  return color;
};

const frequencyLabels: Record<string, string> = {
  once: 'One-time', weekly: 'Weekly', biweekly: 'Every 2 weeks', semimonthly: 'Twice a month', monthly: 'Monthly', bimonthly: 'Every 2 months', quarterly: 'Quarterly', payment_plan: 'Payment Plan', split: 'Split Monthly', gig: 'Gig/Variable'
};

// One difference between a scenario and Reality
interface ScenarioChange {
  scheduleKey?: string;
  key: string;
  kind: 'added' | 'removed' | 'changed';
  type: 'income' | 'expense' | 'goal';
  id: string;
  name: string;
  details: string[];
}

// Human-readable summary of what changed on an item
const describeItemChange = (before: Income | Expense, after: Income | Expense): string[] => {
  const details: string[] = [];
  if ((before as Income).variable !== (after as Income).variable) details.push((after as Income).variable ? 'temporary or irregular' : 'regular income');
  if (before.name !== after.name) details.push(`renamed from "${before.name}"`);
  if (before.amount !== after.amount) details.push(`${formatCurrency(before.amount)} → ${formatCurrency(after.amount)}`);
  if (before.frequency !== after.frequency) details.push(`${frequencyLabels[before.frequency]} → ${frequencyLabels[after.frequency]}`);
  if (after.frequency!=='once' && (before.startDate || before.date) !== (after.startDate || after.date)) {
    details.push(`starts ${after.startDate || after.date}`);
  }
  if (before.endDate !== after.endDate) {
    details.push(after.endDate ? `ends ${after.endDate}` : 'end date removed');
  }
  const beforeCategory = (before as Expense).category;
  const afterCategory = (after as Expense).category;
  if (beforeCategory !== afterCategory) details.push(`category → ${afterCategory}`);
  if (JSON.stringify((before as Expense).creditCard) !== JSON.stringify((after as Expense).creditCard)) {
    details.push((after as Expense).creditCard ? 'balance tracking changed' : 'balance tracking removed');
  }
  if (after.frequency==='once' && before.amount===after.amount) details.push(formatCurrency(after.amount)+' One-time');
  if (details.length === 0) details.push('modified');
  return details;
};

// What a form hands back — loose enough to describe either an income or an
// expense without collapsing their differing frequency unions.
interface ItemDraft {
  amount?: number;
  frequency?: string;
  startDate?: string;
  date?: string;
  endDate?: string;
  splitConfig?: unknown;
  creditCard?: unknown;
  paymentPlan?: unknown;
}

// Fields that change what the projection draws. Renaming or recategorizing is
// harmless to apply retroactively; these rewrite history.
const getProjectionChanges = (before: Income | Expense, after: ItemDraft): string[] => {
  const changes: string[] = [];
  if (after.amount !== undefined && before.amount !== after.amount) {
    changes.push(`${formatCurrency(before.amount)} → ${formatCurrency(after.amount)}`);
  }
  if (after.frequency && before.frequency !== after.frequency) {
    changes.push(`${frequencyLabels[before.frequency]} → ${frequencyLabels[after.frequency]}`);
  }
  const beforeStart = before.startDate || before.date;
  const afterStart = after.startDate || after.date;
  if (afterStart && beforeStart !== afterStart) {
    changes.push(`starts ${new Date(afterStart + 'T12:00:00').toLocaleDateString()} instead of ${beforeStart ? new Date(beforeStart + 'T12:00:00').toLocaleDateString() : '—'}`);
  }
  if (JSON.stringify((before as Expense).splitConfig) !== JSON.stringify(after.splitConfig)) changes.push('split amounts changed');
  if (JSON.stringify((before as Expense).paymentPlan) !== JSON.stringify(after.paymentPlan)) changes.push('payment plan changed');
  // Deliberately not compared: `creditCard`. A balance is a fact re-measured over
  // time — new charges land on the card, so it moves for reasons the schedule
  // knows nothing about. buildBalanceSchedule already leaves every occurrence on
  // or before balanceAsOfDate untouched, so re-recording a balance can't rewrite
  // history and must never fork a new version (that's what produced duplicate
  // monthly payments). The payment amount still supersedes — that one is a
  // schedule change.
  return changes;
};

interface CashFlowAppProps {
  user: User | null;
  onExitPreview?: () => void;
}

export default function CashFlowApp({ user, onExitPreview }: CashFlowAppProps) {
  const isPreviewMode = !user;
  const [activeTab, setActiveTab] = useState<AppTab>('dashboard');
  const { data, status, updateData, retry, reload } = useBudget(user?.id);
  const [today, setToday] = useState(() => formatDateStr(new Date()));
  const [trial, setTrial] = useState<Trial | null>(null);
  const [authError, setAuthError] = useState(false);
  useEffect(() => {
    const refresh = () => setToday(formatDateStr(new Date()));
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const [bookDate,setBookDate] = useState<string>();
  const [moving,setMoving] = useState<{event:DayEvent;focus?:(date:string)=>void}|null>(null);
  const [selectedMonth, setSelectedMonth] = useState(() => { const now = new Date(); return { year: now.getFullYear(), month: now.getMonth() }; });
  const entryKind:EntryKind|null = activeTab==='income'?'income':activeTab==='expenses'?'expense':null;
  const [selection,setSelection] = useState<Selection|null>(null);
  const [review,setReview] = useState<EntryDraft|null>(null);
  const [modal, setModal] = useState<string | null>(null);
  const [editingItem, setEditingItem] = useState<Income | Expense | null>(null);
  const [editingEvent, setEditingEvent] = useState<DayEvent | null>(null);
  const [timeRange, setTimeRange] = useState<'6m' | '1y' | '2y' | '5y' | '10y' | '15y'>('1y');
  const [oldMonthWarning, setOldMonthWarning] = useState<{ show: boolean; event: DayEvent | null; item: Income | Expense | null }>({ show: false, event: null, item: null });
  const [editingGigPayment, setEditingGigPayment] = useState<ScheduledPayment | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<{ type: 'income' | 'expense'; item: Income | Expense } | null>(null);
  // Savings goals ("plan to buy") — the one being edited, and the one about to go
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | null>(null);
  const [deletingGoal, setDeletingGoal] = useState<SavingsGoal | null>(null);
  const [wish,setWish] = useState(false);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [scenarioName, setScenarioName] = useState('');
  const [expandedSeries, setExpandedSeries] = useState<string[]>([]);
  // Promoting a sandbox change into Reality is hard to undo, and the changes list
  // is scrolled by swiping right over the buttons — so it always confirms first.
  const [confirmPromote, setConfirmPromote] = useState<ScenarioChange | null>(null);
  // An earlier version the user wants to correct. Held by id so the modal always
  // reads the live item rather than a snapshot.
  const [versionAction, setVersionAction] = useState<{ type: 'income' | 'expense'; versionId: string; successorId: string } | null>(null);
  const [pendingChange, setPendingChange] = useState<
    | { type: 'income'; id: string; name: string; data: Omit<Income, 'id'>; changes: string[]; pastCount: number; orphanedOverrides: number; effectiveFrom: string }
    | { type: 'expense'; id: string; name: string; data: Omit<Expense, 'id'>; changes: string[]; pastCount: number; orphanedOverrides: number; effectiveFrom: string }
    | null
  >(null);
  // Spare money looking for a home: how much, from when, and whether it's a
  // one-off or a permanent raise to the payment.
  const [extraPayment, setExtraPayment] = useState(() => ({
    amount: '',
    date: formatDateStr(new Date()),
    mode: 'once' as ExtraPaymentMode
  }));
  const getDefaultDateInSelectedMonth = () => activeTab==='ledger' && bookDate ? bookDate : monthKey(selectedMonth.year, selectedMonth.month) === today.slice(0,7)
    ? today : monthKey(selectedMonth.year, selectedMonth.month) + '-01';

  // The budget currently on screen: Reality, or the scenario you're sandboxed in.
  const activeScenario = (data.scenarios || []).find(s => s.id === activeScenarioId) || null;
  const budget = activeScenario ?? data;
  const goals = useMemo(() => budget.goals ?? [], [budget.goals]);
  const updateBudget = (patch: Partial<Pick<CashFlowData, 'expenses' | 'incomes' | 'goals'>>) =>
    updateData(budgetPatch(patch));

  function budgetPatch(patch: Partial<Pick<CashFlowData, 'expenses' | 'incomes' | 'goals'>>): Partial<CashFlowData> {
    if (!activeScenario) return patch;
    return { scenarios: (data.scenarios ?? []).map(s => s.id === activeScenario.id ? { ...s, ...patch } : s) };
  }

  // Fork a new sandbox from Reality — always Reality, even when you're already
  // inside one. Sandboxes are alternatives to what's true, not to each other, so
  // starting a new one can't inherit another sandbox's edits; otherwise every diff
  // and comparison would be measured against changes you didn't make here.
  const createScenario = (name: string) => {
    const id = Date.now().toString();
    const copy = <T,>(items: T[]): T[] => JSON.parse(JSON.stringify(items));
    updateData({
      scenarios: [...(data.scenarios || []), {
        id,
        name: name.trim() || 'Untitled scenario',
        createdAt: formatDateStr(new Date()),
        incomes: copy(data.incomes),
        expenses: copy(data.expenses),
        goals: copy(data.goals || [])
      }]
    });
    setActiveScenarioId(id);
    setModal(null);
    setScenarioName('');
  };

  const deleteScenario = (id: string) => {
    updateData({ scenarios: (data.scenarios || []).filter(s => s.id !== id) });
    if (activeScenarioId === id) setActiveScenarioId(null);
    setModal(null);
  };

  const renameScenario = (id: string, name: string) => {
    updateData({ scenarios: (data.scenarios || []).map(s => s.id === id ? { ...s, name: name.trim() || s.name } : s) });
    setModal(null);
  };

  // What this scenario changed relative to Reality
  const scenarioDiff = useMemo((): ScenarioChange[] => {
    if (!activeScenario) return [];
    const changes: ScenarioChange[] = [];

    const compare = (type: 'income' | 'expense', realityItems: (Income | Expense)[], scenarioItems: (Income | Expense)[]) => {
      const schedules=revisedSchedules(realityItems,scenarioItems);
      for (const [scheduleKey,{old,current}] of schedules) {
        changes.push({ key:type+':series:'+scheduleKey, scheduleKey, kind:'changed', type,
          id:current.id, name:current.name, details:describeItemChange(old,current) });
      }
      const realityById = new Map(realityItems.map(i => [i.id, i]));
      const scenarioById = new Map(scenarioItems.map(i => [i.id, i]));

      scenarioItems.forEach(item => {
        if (schedules.has(item.seriesId||item.id)) return;
        const original = realityById.get(item.id);
        if (!original) {
          changes.push({ key: `${type}:${item.id}`, kind: 'added', type, id: item.id, name: item.name, details: [`${formatCurrency(item.amount)} ${frequencyLabels[item.frequency] || ''}`] });
        } else if (JSON.stringify(original) !== JSON.stringify(item)) {
          changes.push({ key: `${type}:${item.id}`, kind: 'changed', type, id: item.id, name: item.name, details: describeItemChange(original, item) });
        }
      });

      realityItems.forEach(item => {
        if (schedules.has(item.seriesId||item.id)) return;
        if (!scenarioById.has(item.id)) {
          changes.push({ key: `${type}:${item.id}`, kind: 'removed', type, id: item.id, name: item.name, details: [`was ${formatCurrency(item.amount)} ${frequencyLabels[item.frequency] || ''}`] });
        }
      });
    };

    compare('income', data.incomes, activeScenario.incomes);
    const linked = new Set([...(data.goals ?? []), ...goals].map(g => g.id));
    const ordinary = (e: Expense) => !e.goalId || !linked.has(e.goalId);
    compare('expense', data.expenses.filter(ordinary), activeScenario.expenses.filter(ordinary));
    changes.push(...goalChanges(data, activeScenario));
    return changes;
  }, [activeScenario, data, goals]);

  // Apply one scenario change to Reality. A change that would rewrite history
  // supersedes instead, exactly like editing the item directly.
  const promoteInto = <T extends Income | Expense>(
    reality: T[],
    scenario: T[],
    change: ScenarioChange,
    successorId?: string
  ): T[] | null => {
    if (change.scheduleKey) return replaceSchedule(reality,scenario,change.scheduleKey);
    const source=scenario.find(item=>item.id===change.id);
    if (change.kind === 'removed') {
      // Stop it going forward rather than deleting — deleting erases its history
      return reality.map(i => i.id === change.id ? ({ ...i, endDate: todayStr() } as T) : i);
    }
    if (!source) return null;
    const copy = pruneOrphanedOverrides(JSON.parse(JSON.stringify(source)) as T);
    if (change.kind === 'added') return [...reality, copy];

    const original = reality.find(i => i.id === change.id);
    const prep = original ? prepareEdit(original, copy) : null;
    if (original && prep) {
      return supersedeInList(reality, change.id, copy, prep.effectiveFrom,successorId);
    }
    return reality.map(i => i.id === change.id ? copy : i);
  };

  // Preview and commit exactly one change against Reality, excluding other
  // edits in the sandbox. Only a committed successor needs a persistent ID.
  const promotionPatch = (change:ScenarioChange,successorId?:string):EntryPatch|null => {
    if (!activeScenario) return null;
    if (change.type === 'goal') {
      return promoteGoal(data, activeScenario, change.id);
    } else if (change.type === 'income') {
      const incomes=promoteInto(data.incomes,activeScenario.incomes,change,successorId);
      return incomes?{incomes}:null;
    }
    const expenses=promoteInto(data.expenses,activeScenario.expenses,change,successorId);
    return expenses?{expenses}:null;
  };

  // What "Make real" will actually do — spelled out before it happens, since
  // promoting supersedes or stops items in Reality rather than just copying them.
  const describePromotion = (change: ScenarioChange): string => {
    if (change.scheduleKey) return 'Replace the complete '+change.name+' schedule in Reality, including earlier versions and any skipped entries, with the schedule in this scenario.';
    if (change.type === 'goal') return 'Replace this goal and its linked saving and loan schedule in Reality with the scenario version, including any skipped months or removals.';
    if (change.kind === 'added') return `Adds ${change.name} to Reality.`;
    if (change.kind === 'removed') return `Stops ${change.name} in Reality from today. Its history stays visible.`;

    const original: Income | Expense | undefined = change.type === 'income'
      ? data.incomes.find(i => i.id === change.id)
      : data.expenses.find(e => e.id === change.id);
    const source: Income | Expense | undefined = change.type === 'income'
      ? activeScenario?.incomes.find(i => i.id === change.id)
      : activeScenario?.expenses.find(e => e.id === change.id);
    const prep = original && source ? prepareEdit(original, source) : null;

    if (prep) {
      return `Applies to ${change.name} in Reality from `
        + `${new Date(prep.effectiveFrom + 'T12:00:00').toLocaleDateString()}. `
        + 'Everything before that date stays exactly as it was.';
    }
    return `Updates ${change.name} in Reality.`;
  };

  // Forms keep their draft while the user inspects the projected balances.
  // Checkbook retains its quick edits, including its existing history prompt.
  function finishEntry() {
    setModal(null);
    setEditingItem(null);
    setEditingEvent(null);
    setEditingGigPayment(null);
    setSelection(null);
    setReview(null);
  }

  function submitEntry(label:string, patch:EntryPatch, timing?:EntryDraft['timing']) {
    if (entryKind) {
      setReview({label,patch,timing});
    } else {
      updateBudget(patch);
      finishEntry();
    }
  }

  function commitEntry(patch:EntryPatch, fork:boolean) {
    if (!review || !entryKind || trial || status==='conflict') return;
    if (fork && !activeScenario) {
      const id=crypto.randomUUID?.()??Date.now().toString();
      const names=new Set(data.scenarios?.map(s=>s.name));
      const title=review.label+' trial';
      let name=title;
      for (let n=2;names.has(name);n++) name=title+' '+n;
      const scenario={
        id, name, createdAt:today, incomes:data.incomes, expenses:data.expenses,
        goals:data.goals??[], ...patch
      };
      updateData({scenarios:[...(data.scenarios??[]),scenario]});
      setActiveScenarioId(id);
    } else {
      updateBudget(patch);
    }
    finishEntry();
  }

  const updateIncome = (id:string, updates:Partial<Income>, timing?:EntryDraft['timing']) =>
    submitEntry(updates.name || editingItem?.name || 'Update income', {
      incomes:budget.incomes.map(i=>i.id===id ? pruneOrphanedOverrides({...i,...updates}) : i)
    },timing);

  const updateExpense = (id:string, updates:Partial<Expense>, timing?:EntryDraft['timing']) =>
    submitEntry(updates.name || editingItem?.name || 'Update expense', {
      expenses:budget.expenses.map(e=>e.id===id ? pruneOrphanedOverrides({...e,...updates}) : e)
    },timing);

  const deleteIncome = (id:string) => submitEntry('Delete '+(budget.incomes.find(i=>i.id===id)?.name??'income'),
    {incomes:budget.incomes.filter(i=>i.id!==id)});
  const deleteExpense = (id:string) => submitEntry('Delete '+(budget.expenses.find(e=>e.id===id)?.name??'expense'),
    {expenses:budget.expenses.filter(e=>e.id!==id)});

  const deleteCheckpoint = (id: string) => {
    updateData({ checkpoints: (data.checkpoints || []).filter(c => c.id !== id) });
  };

  const todayStr = () => today;

  const requestDelete = (kind:EntryKind,item:Income|Expense) => {
    if (item.frequency==='once' || item.frequency==='gig') {
      if (kind==='income') deleteIncome(item.id);
      else deleteExpense(item.id);
    } else setDeleteConfirm({type:kind,item});
  };

  // Stop the recurrence going forward without wiping history.
  const stopExpenseForward = (id: string) => {
    submitEntry('Stop '+editingItem?.name, { expenses: budget.expenses.map(e => e.id === id ? { ...e, endDate: todayStr() } : e) });
    setDeleteConfirm(null);
  };
  const stopIncomeForward = (id: string) => {
    submitEntry('Stop '+editingItem?.name, { incomes: budget.incomes.map(i => i.id === id ? { ...i, endDate: todayStr() } : i) });
    setDeleteConfirm(null);
  };

  const editGigPayments = (income:Income, payments:ScheduledPayment[], label:string) =>
    submitEntry(label+' · '+income.name, {
      incomes:budget.incomes.map(i=>i.id===income.id?{...i,scheduledPayments:payments}:i)
    });

  // Helper to get gig income sources
  const gigIncomes = useMemo(() =>
    budget.incomes.filter(i => i.frequency === 'gig'),
    [budget.incomes]
  );

  // Type-safe save handlers for modals
  // How many occurrences has this item already produced? Zero means editing it
  // retroactively can't break anything, so we shouldn't ask.
  const countPastOccurrences = (item: Income | Expense): number => {
    const today = todayStr();
    const startStr = item.startDate || item.date;
    if (!startStr || startStr >= today) return 0;

    const start = parseDate(startStr);
    let year = start.getFullYear();
    let month = start.getMonth();
    const now = new Date();
    let guard = 0;
    let count = 0;

    while ((year < now.getFullYear() || (year === now.getFullYear() && month <= now.getMonth())) && guard < 600) {
      count += getOccurrencesInMonth(item, year, month).filter(o => o.dateStr < today).length;
      if (count > 500) break; // enough to know it's "a lot"
      month++;
      if (month > 11) { month = 0; year++; }
      guard++;
    }
    return count;
  };

  // First scheduled occurrence on or after a date — the natural point for a
  // change to take effect, so a mid-cycle edit doesn't invent an extra payment.
  const nextOccurrenceOnOrAfter = (item: Income | Expense, fromDateStr: string): string | null => {
    const from = parseDate(fromDateStr);
    let year = from.getFullYear();
    let month = from.getMonth();
    for (let i = 0; i < 24; i++) {
      const hit = getOccurrencesInMonth(item, year, month).find(o => o.dateStr >= fromDateStr);
      if (hit) return hit.dateStr;
      month++;
      if (month > 11) { month = 0; year++; }
    }
    return null;
  };

  // Cap the old version the day before the change and start a new one, both
  // tagged with the same seriesId so the list still shows a single item.
  const supersedeInList = <T extends Income | Expense>(
    items: T[],
    id: string,
    draft: Partial<T>,
    effectiveFrom: string,
    successorId?: string
  ): T[] | null => {
    const original = items.find(i => i.id === id);
    if (!original) return null;

    const seriesId = original.seriesId || original.id;
    const lastDayOfOldVersion = formatDateStr(new Date(parseDate(effectiveFrom).getTime() - 86400000));
    const draftEnd = (draft as Income).endDate;

    const successor = {
      ...(draft as object),
      id: successorId ?? crypto.randomUUID?.() ?? Date.now().toString(),
      seriesId,
      startDate: effectiveFrom,
      endDate: draftEnd && draftEnd < effectiveFrom ? undefined : draftEnd,
      // Keep future skips and amount edits that still match the new schedule.
      overrides: original.overrides?.filter(o=>o.originalDate>=effectiveFrom)
    } as T;

    // Insert the new version right after the old one so list and day-event
    // ordering stay put instead of the item jumping to the bottom.
    return items.flatMap(i => i.id === id
      ? [pruneOrphanedOverrides({ ...i, seriesId, endDate: i.endDate && i.endDate<lastDayOfOldVersion ? i.endDate : lastDayOfOldVersion } as T), pruneOrphanedOverrides(successor)]
      : [i]);
  };

  // Fold an earlier version back into the one that replaced it: the later version's
  // amounts take over its whole date range and the extra entry disappears. This is
  // the repair for a version that shouldn't have been split off in the first place
  // — no dates lose their payment, so nothing disappears from history.
  const combineVersions = <T extends Income | Expense>(items: T[], versionId: string, successorId: string): T[] => {
    const version = items.find(i => i.id === versionId);
    const successor = items.find(i => i.id === successorId);
    if (!version || !successor) return items;

    const startDate = version.startDate || version.date || successor.startDate;
    return items
      .filter(i => i.id !== versionId)
      .map(i => i.id === successorId
        ? pruneOrphanedOverrides({
            ...i,
            startDate,
            // Per-instance edits from both stretches survive wherever they still
            // line up with a real occurrence; pruning drops the rest.
            overrides: [...(version.overrides || []), ...(successor.overrides || [])]
          } as T)
        : i);
  };

  const applyVersionAction = (mode: 'combine' | 'delete') => {
    if (!versionAction) return;
    const { type, versionId, successorId } = versionAction;

    if (type === 'income') {
      const next = mode === 'combine'
        ? combineVersions(budget.incomes, versionId, successorId)
        : budget.incomes.filter(i => i.id !== versionId);
      submitEntry('Correct income history', { incomes: next });
    } else {
      const next = mode === 'combine'
        ? combineVersions(budget.expenses, versionId, successorId)
        : budget.expenses.filter(e => e.id !== versionId);
      submitEntry('Correct expense history', { expenses: next });
    }

    setVersionAction(null);
  };

  // Would this edit rewrite history? If so, return what to ask the user.
  const prepareEdit = (original: Income | Expense, d: ItemDraft) => {
    // One-time and gig items have no recurring history to rewrite
    if (original.frequency === 'once' || original.frequency === 'gig') return null;
    const changes = getProjectionChanges(original, d);
    if (changes.length === 0) return null;
    const pastCount = countPastOccurrences(original);
    if (pastCount === 0) return null;
    return {
      changes,
      pastCount,
      // Per-instance edits that won't survive a schedule change
      orphanedOverrides: (original.overrides || []).length > 0 && !!d.startDate && d.startDate !== (original.startDate || original.date)
        ? (original.overrides || []).length
        : 0,
      effectiveFrom: nextOccurrenceOnOrAfter(original, todayStr()) || todayStr()
    };
  };

  const applyPendingChange = (mode: 'retroactive' | 'forward') => {
    if (!pendingChange) return;

    if (mode === 'retroactive') {
      if (pendingChange.type === 'expense') updateExpense(pendingChange.id, pendingChange.data);
      else updateIncome(pendingChange.id, pendingChange.data);
    } else if (pendingChange.type === 'expense') {
      const next = supersedeInList(budget.expenses, pendingChange.id, pendingChange.data, pendingChange.effectiveFrom);
      if (next) updateBudget({ expenses: next });
    } else {
      const next = supersedeInList(budget.incomes, pendingChange.id, pendingChange.data, pendingChange.effectiveFrom);
      if (next) updateBudget({ incomes: next });
    }

    setPendingChange(null);
    setModal(null);
    setEditingItem(null);
  };

  function proposedStart(original:Income|Expense, draft:ItemDraft, fallback:string) {
    if (draft.startDate && draft.startDate!==original.startDate && draft.startDate>=today) return draft.startDate;
    const selected=getDefaultDateInSelectedMonth();
    return selected>today ? nextOccurrenceOnOrAfter(original,selected) ?? selected : fallback;
  }

  const handleSaveIncome = (d: Omit<Income, 'id'>) => {
    if (!editingItem) {
      submitEntry(d.name, { incomes:[...budget.incomes,{...d,id:crypto.randomUUID?.()??Date.now().toString()}] });
      return;
    }
    const original = budget.incomes.find(i => i.id === editingItem.id);
    const prep = original ? prepareEdit(original, d) : null;
    if (original && prep) {
      if (entryKind) {
        updateIncome(original.id,d,{
          ...prep,
          effectiveFrom:proposedStart(original,d,prep.effectiveFrom),
          forward:date=>({incomes:supersedeInList(budget.incomes,original.id,{...original,...d},date)??budget.incomes})
        });
        return;
      }
      setPendingChange({ type: 'income', id: original.id, name: original.name, data: d, ...prep });
      setEditingItem(null);
      setModal('apply-change');
      return;
    }
    updateIncome(editingItem.id, d);
  };

  const handleSaveExpense = (d: Omit<Expense, 'id'>) => {
    if (!editingItem) {
      submitEntry(d.name, { expenses:[...budget.expenses,{...d,id:crypto.randomUUID?.()??Date.now().toString()}] });
      return;
    }
    const original = budget.expenses.find(e => e.id === editingItem.id);
    const prep = original ? prepareEdit(original, d) : null;
    if (original && prep) {
      if (entryKind) {
        updateExpense(original.id,d,{
          ...prep,
          effectiveFrom:proposedStart(original,d,prep.effectiveFrom),
          forward:date=>({expenses:supersedeInList(budget.expenses,original.id,{...original,...d},date)??budget.expenses})
        });
        return;
      }
      setPendingChange({ type: 'expense', id: original.id, name: original.name, data: d, ...prep });
      setEditingItem(null);
      setModal('apply-change');
      return;
    }
    updateExpense(editingItem.id, d);
  };

  // Handle gig payment save
  const handleSaveGigPayment = (incomeId: string, payment: Omit<ScheduledPayment, 'id'>) => {
    const income=budget.incomes.find(i=>i.id===incomeId && i.frequency==='gig');
    if (!income) return;
    const payments=income.scheduledPayments??[];
    editGigPayments(income, editingGigPayment
      ? payments.map(p=>p.id===editingGigPayment.id?{...p,...payment}:p)
      : [...payments,{...payment,id:crypto.randomUUID?.()??Date.now().toString()}],
      editingGigPayment?'Edit payment':'Log payment');
  };

  // Handle instance override
  const instancePatch = (override: InstanceOverride):EntryPatch|undefined => {
    if (!editingEvent || !editingItem) return;
    
    const currentItem = editingEvent.type === 'income'
      ? budget.incomes.find(i => i.id === editingItem.id)
      : budget.expenses.find(e => e.id === editingItem.id);
    
    if (!currentItem) return;
    
    const existingOverrides = currentItem.overrides || [];
    const newOverrides = existingOverrides.filter(o => o.originalDate !== override.originalDate);
    newOverrides.push(override);

    // Savings transfers and their ready date share one schedule across views.
    const goal=goalForTransfer(currentItem);
    if (goal) return withTransferChange(goal,override.originalDate,override);

    return editingEvent.type==='income'
      ? {incomes:budget.incomes.map(i=>i.id===editingItem.id?pruneOrphanedOverrides({...i,overrides:newOverrides}):i)}
      : {expenses:budget.expenses.map(e=>e.id===editingItem.id?pruneOrphanedOverrides({...e,overrides:newOverrides}):e)};
  };

  const handleSaveInstanceOverride = (override:InstanceOverride) => {
    const patch=instancePatch(override);
    if (editingEvent && patch) submitEntry(editingEvent.name,patch);
  };

  function previewSingle(date:string,amount:number) {
    if (!editingItem?.date || editingItem.date===date || !date) return null;
    const after='category' in editingItem
      ? {...budget,expenses:budget.expenses.map(e=>e.id===editingItem.id?{...e,date,amount}:e)}
      : {...budget,incomes:budget.incomes.map(i=>i.id===editingItem.id?{...i,date,amount}:i)};
    return <MoveImpact data={data} plan={budget} after={after} today={today} from={editingItem.date} to={date}/>;
  }

  const handleRemoveInstanceOverride = () => {
    if (!editingEvent || !editingItem) return;
    
    // Get fresh reference to the item from current data
    const currentItem = editingEvent.type === 'income'
      ? budget.incomes.find(i => i.id === editingItem.id)
      : budget.expenses.find(e => e.id === editingItem.id);
    
    if (!currentItem) return;
    
    const originalDate = editingEvent.originalDate || editingEvent.instanceDate;
    const newOverrides = (currentItem.overrides || []).filter(o => o.originalDate !== originalDate);

    const goal=goalForTransfer(currentItem);
    if (goal) {
      submitEntry('Restore '+goal.name,withTransferChange(goal,originalDate));
      return;
    }

    if (editingEvent.type === 'income') {
      updateIncome(editingItem.id, { overrides: newOverrides });
    } else {
      updateExpense(editingItem.id, { overrides: newOverrides });
    }
  };

  function editSavingsPlan(goal:SavingsGoal) {
    finishEntry();
    navigate('goals');
    setEditingGoal(goal);
    setModal('goal');
  }

  const handleEditRecurring = () => {
    if (!editingEvent || !editingItem) return;
    const goal=goalForTransfer(editingItem);
    if (goal) return editSavingsPlan(goal);
    setEditingEvent(null);

    if (editingEvent.type === 'income') {
      const income = editingItem as Income;
      setModal(income.frequency === 'once' ? 'income-once' : 'income');
    } else {
      const expense = editingItem as Expense;
      if (expense.category === 'credit_card') setModal('credit-card');
      else if (expense.frequency === 'payment_plan') setModal('payment-plan');
      else if (expense.frequency === 'once') setModal('expense-once');
      else setModal('expense');
    }
  };

  const checkpointAnalysis = useMemo(() => checkpointHistory(data), [data]);

  // What the drift says about the budget as a whole.
  const driftInsight = useMemo(() => {
    if (checkpointAnalysis.length === 0) return null;
    const latest = checkpointAnalysis[checkpointAnalysis.length - 1];
    const elapsedDays = checkpointAnalysis.reduce((sum,c) => sum + c.days, 0);
    const avgPerMonth = checkpointAnalysis.reduce((sum,c) => sum + c.drift, 0) / elapsedDays * 30.44;
    // Clamp: a checkpoint dated in the future shouldn't read as negative days
    const daysSince = Math.max(0, Math.round((parseDate(today).getTime() - parseDate(latest.date).getTime()) / 86400000));
    return { latest, avgPerMonth, daysSince, count: checkpointAnalysis.length };
  }, [checkpointAnalysis, today]);

  const projectTimeline = (incomes: Income[], expenses: Expense[], year: number, month: number) =>
    summarizeMonths(projectDays(data, { incomes, expenses }, today, monthEnd(year, month)));

  // Headline numbers for one budget over the selected time range.
  const summarizeBudget = (incomes: Income[], expenses: Expense[]) => {
    const now = new Date();
    const horizon = new Date(now.getFullYear(), now.getMonth() + ranges[timeRange] - 1, 1);
    const timeline = projectTimeline(incomes, expenses, horizon.getFullYear(), horizon.getMonth());

    // Only look forward — the past is the same for every scenario
    const future = timeline.filter(t => t.year > now.getFullYear() || (t.year === now.getFullYear() && t.month >= now.getMonth()));
    const last = future[future.length - 1] ?? timeline[timeline.length - 1];

    let lowest = Infinity;
    let lowestAt: MonthProjection | null = null;
    let firstNegative: MonthProjection | null = null;
    for (const t of future) {
      if (t.lowest < lowest) { lowest = t.lowest; lowestAt = t; }
      if (!firstNegative && t.lowest < 0) firstNegative = t;
    }

    const totalIncome = future.reduce((sum, t) => sum + t.income, 0);
    const totalSpend = future.reduce((sum, t) => sum + t.expenses, 0);

    // When the last balance-tracked expense clears
    let debtFreeDate: string | null = null;
    let anyNeverClears = false;
    expenses.filter(e => e.creditCard).forEach(e => {
      const schedule = getBalanceSchedule(e);
      if (schedule.neverPaysOff || !schedule.paidOffDate) anyNeverClears = true;
      else if (!debtFreeDate || schedule.paidOffDate > debtFreeDate) debtFreeDate = schedule.paidOffDate;
    });

    return {
      endBalance: last?.monthEnd ?? 0,
      lowest: lowest === Infinity ? (last?.monthEnd ?? 0) : lowest,
      lowestAt,
      firstNegative,
      avgNet: (totalIncome - totalSpend) / Math.max(1, future.length),
      debtFreeDate,
      anyNeverClears,
      hasDebt: expenses.some(e => e.creditCard)
    };
  };

  // Reality vs. every scenario. Only computed while the compare view is open.
  const scenarioComparison = useMemo(() => {
    if (modal !== 'scenario-compare') return null;
    return [
      { id: null as string | null, name: 'Reality', ...summarizeBudget(data.incomes, data.expenses) },
      ...(data.scenarios || []).map(s => ({ id: s.id as string | null, name: s.name, ...summarizeBudget(s.incomes, s.expenses) }))
    ];
  }, [modal, data, today, timeRange]);

  const toggleSeries = (key: string) =>
    setExpandedSeries(prev => prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key]);

  // "Was $1,650.00/mo until Aug 31, 2026"
  // An item's history: every version of it, oldest first, in plain language. Prior
  // versions are the amounts that were really in effect back then, so correcting
  // one is funnelled through a confirm — a stray tap must not rewrite past months.
  const renderItemHistory = (type: 'income' | 'expense', series: ItemSeries<Income | Expense>) => {
    const priorCount = series.versions.length - 1;
    if (priorCount < 1) return null;
    const isExpanded = expandedSeries.includes(series.key);

    return (
      <div className="mt-1">
        <button
          onClick={() => toggleSeries(series.key)}
          className="text-xs text-blue-400 hover:text-blue-300"
        >
          {isExpanded ? '▾' : '▸'} Amount changed {priorCount === 1 ? 'once' : `${priorCount} times`} — show history
        </button>
        {isExpanded && (
          <div className="mt-1 space-y-1 border-l border-gray-700 pl-2">
            {series.versions.map((version, i) => {
              const isCurrent = i === series.versions.length - 1;
              return (
                <div key={version.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className={isCurrent ? 'text-gray-300' : 'text-gray-500'}>
                    {versionSummary(version)}
                    {isCurrent && <span className="text-green-400/80"> — current</span>}
                  </span>
                  {!isCurrent && (
                    <button
                      onClick={() => setVersionAction({ type, versionId: version.id, successorId: series.versions[i + 1].id })}
                      className="text-blue-400/70 hover:text-blue-300 whitespace-nowrap"
                    >
                      Not right?
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  const versionSummary = (item: Income | Expense) =>
    `${formatCurrency(item.amount)} ${frequencyLabels[item.frequency] || ''}`
    + (item.startDate || item.date ? ` from ${new Date((item.startDate || item.date)! + 'T12:00:00').toLocaleDateString()}` : '')
    + (item.endDate ? ` until ${new Date(item.endDate + 'T12:00:00').toLocaleDateString()}` : '');

  // Remaining balance and payoff outlook for any balance-tracked expense,
  // as of the month currently being viewed.
  const getTrackedBalance = (expense: Expense): { remaining: number; isPaidOff: boolean; monthsRemaining: number; payoffDate: string | null; neverPaysOff: boolean } => {
    if (!expense.creditCard) return { remaining: 0, isPaidOff: true, monthsRemaining: 0, payoffDate: null, neverPaysOff: false };

    const { year, month } = selectedMonth;
    const schedule = getBalanceSchedule(expense);
    const remaining = getRemainingBalanceAtMonth(expense, year, month);

    if (remaining <= 0.005) return { remaining: 0, isPaidOff: true, monthsRemaining: 0, payoffDate: null, neverPaysOff: false };
    if (schedule.neverPaysOff || !schedule.paidOffDate) {
      return { remaining, isPaidOff: false, monthsRemaining: 0, payoffDate: 'none at this payment', neverPaysOff: true };
    }

    const payoff = parseDate(schedule.paidOffDate);
    const monthsRemaining = Math.max(0, (payoff.getFullYear() - year) * 12 + (payoff.getMonth() - month));
    return {
      remaining,
      isPaidOff: false,
      monthsRemaining,
      payoffDate: payoff.toLocaleDateString('en-US', { month: 'short', year: 'numeric' }),
      neverPaysOff: false
    };
  };

  // What the projection expects a tracked balance to be on a given date. Used to
  // show the gap when a real balance is re-recorded — that gap is the charges (or
  // extra payments) the projection never knew about.
  const getProjectedBalanceOnDate = (expense: Expense, dateStr: string): number => {
    const cc = expense.creditCard;
    if (!cc) return 0;
    const schedule = getBalanceSchedule(expense);
    // Before the current anchor there's nothing projected yet — the recorded
    // balance is all we know.
    if (dateStr <= (cc.balanceAsOfDate || '')) return schedule.startBalance;

    // The ledger already recorded the balance after every payment, in order, so
    // this is the last entry on or before the date — no second amortization to
    // keep in step with the first.
    let result = schedule.startBalance;
    for (const entry of schedule.ledger) {
      if (entry.date > dateStr) break;
      result = entry.balanceAfter;
    }
    return Math.max(0, result);
  };

  // Every debt in the budget on screen, and what it costs from here.
  const debtExpenses = useMemo(
    () => budget.expenses.filter(e => !!e.creditCard && e.frequency !== 'once'),
    [budget.expenses]
  );

  const debtPortfolio = useMemo(
    () => summarizePortfolio(debtExpenses.map(e => summarizeDebt(e, getBalanceSchedule(e)))),
    [debtExpenses]
  );

  // Where's the next payment on this debt that a one-off could ride along with?
  const nextPaymentDate = (expense: Expense, fromDateStr: string): string | null =>
    nextOccurrenceOnOrAfter(expense, fromDateStr);

  // Can the cash flow actually stand this? A payoff plan the bank account can't
  // fund isn't a plan. Walks the budget for a year and reports the tightest point,
  // measured against the same floor the dashboard warns on.
  const AFFORDABILITY_MONTHS = 12;

  interface CashFlowFit {
    lowest: number;
    year: number;
    month: number;
    breachesFloor: boolean;
    goesNegative: boolean;
  }

  const cashFlowFit = (expenses: Expense[]): CashFlowFit | null => {
    const now = new Date();
    const end = new Date(now.getFullYear(), now.getMonth() + AFFORDABILITY_MONTHS - 1, 1);
    const timeline = projectTimeline(budget.incomes, expenses, end.getFullYear(), end.getMonth())
      // Months already gone can't be made affordable, and their lowest points
      // would drown out anything the extra payment actually causes.
      .filter(m => m.year > now.getFullYear() || (m.year === now.getFullYear() && m.month >= now.getMonth()));
    if (timeline.length === 0) return null;

    const tightest = timeline.reduce((worst, m) => m.lowest < worst.lowest ? m : worst, timeline[0]);
    return {
      lowest: tightest.lowest,
      year: tightest.year,
      month: tightest.month,
      breachesFloor: tightest.lowest < data.floorThreshold,
      goesNegative: tightest.lowest < 0
    };
  };

  // The heart of the "where should this money go?" question: apply the same extra
  // payment to each debt in turn and re-amortize the whole portfolio each time.
  // Cloned expenses get fresh schedules — the cache is keyed on the object — so
  // none of this touches what's on screen.
  const compareExtraPaymentTargets = (amount: number, fromDateStr: string, mode: ExtraPaymentMode) => {
    if (!(amount > 0) || debtExpenses.length === 0) return [];

    const fits = new Map<string, CashFlowFit | null>();
    const candidates = debtExpenses.flatMap(target => {
      const targetDate = mode === 'once' ? nextPaymentDate(target, fromDateStr) : fromDateStr;
      if (!targetDate) return []; // nothing scheduled to attach a one-off to
      const altered = withExtraPayment(target, targetDate, amount, mode);
      if (!altered) return [];

      const result = summarizePortfolio(
        debtExpenses.map(e => {
          const used = e.id === target.id ? altered : e;
          return summarizeDebt(used, getBalanceSchedule(used));
        })
      );
      // Timing is the only thing that differs between targets here — the money
      // leaves the account either way — but a debt due next week strains a
      // different month than one due in three weeks.
      fits.set(target.id, cashFlowFit(budget.expenses.map(e => e.id === target.id ? altered : e)));
      return [{ debtId: target.id, debtName: target.name, result }];
    });

    // Sorted by interest saved, best first.
    const rows = compareTargets(debtPortfolio, candidates)
      .map(row => ({ ...row, fit: fits.get(row.debtId) ?? null }));

    // A plan that overdraws the account isn't the best plan, whatever it saves —
    // hand the crown to the best option that doesn't.
    const affordable = rows.filter(r => !r.fit?.goesNegative);
    if (affordable.length > 0 && affordable.length < rows.length) {
      return rows.map(r => ({ ...r, isBest: r.debtId === affordable[0].debtId }));
    }
    return rows;
  };

  // The most that can go out without any month breaching the floor. Independent of
  // which debt receives it, so it's one number — computed against whichever debt
  // is due soonest, the tightest case for timing.
  const maxAffordableExtra = (fromDateStr: string, mode: ExtraPaymentMode): number => {
    const baseline = cashFlowFit(budget.expenses);
    if (!baseline) return 0;
    const headroom = baseline.lowest - data.floorThreshold;
    if (headroom <= 0) return 0;

    // Soonest payment = the tightest month gets hit first.
    const soonest = debtExpenses
      .map(e => ({ expense: e, date: mode === 'once' ? nextPaymentDate(e, fromDateStr) : fromDateStr }))
      .filter((c): c is { expense: Expense; date: string } => !!c.date)
      .sort((a, b) => a.date.localeCompare(b.date))[0];
    if (!soonest) return 0;

    const fitsAt = (extra: number) => {
      const altered = withExtraPayment(soonest.expense, soonest.date, extra, mode);
      if (!altered) return false;
      const fit = cashFlowFit(budget.expenses.map(e => e.id === soonest.expense.id ? altered : e));
      return !!fit && !fit.breachesFloor;
    };

    // A one-off can't cost more than the headroom; an ongoing raise compounds
    // across months, so the ceiling is far lower and worth searching for.
    let lo = 0;
    let hi = headroom;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (fitsAt(mid)) lo = mid; else hi = mid;
    }
    return Math.floor(lo);
  };

  // ── Savings goals ("plan to buy") ──────────────────────────────────────────
  const saveGoal = (goal:SavingsGoal,active:boolean) => {
    if (trial) return;
    const exists=goals.some(g=>g.id===goal.id);
    const id=crypto.randomUUID?.()??Date.now().toString();
    updateBudget({
      goals:exists?goals.map(g=>g.id===goal.id?goal:g):[...goals,goal],
      expenses:planTransfers(goal,budget.expenses,today,active,id)
    });
    setEditingGoal(null);
    setModal(null);
  };

  function goalForTransfer(item:Income|Expense) {
    if (!('goalId' in item) || !item.goalId || (item.goalRole??'contribution')!=='contribution') return;
    return goals.find(g=>g.id===item.goalId);
  }

  function withTransferChange(goal:SavingsGoal,date:string,edit?:InstanceOverride):EntryPatch {
    const next=changeTransfer(goal,budget.expenses,date,edit);
    return {
      goals:goals.map(g=>g.id===goal.id?next:g),
      expenses:linkedGoal(goal,budget.expenses)?syncGoalExpense(next,budget.expenses,today):budget.expenses
    };
  }

  const toggleGoalSkip = (goal: SavingsGoal, date: string) =>
    updateBudget(withTransferChange(goal,date,goal.skippedDates?.includes(date)?undefined:{originalDate:date,newDate:'SKIPPED'}));

  const deleteGoal = (goal: SavingsGoal) => {
    updateBudget({
      goals: goals.filter(g => g.id !== goal.id),
      expenses: budget.expenses.filter(e => e.goalId !== goal.id)
    });
    setDeletingGoal(null);
    setModal(null);
  };

  // Commit the extra payment to the budget on screen. A one-off becomes an
  // override on that single instance; an ongoing raise supersedes the expense from
  // its next payment, exactly as editing the amount by hand would, so history is
  // left alone either way.
  const applyExtraPayment = (debtId: string) => {
    const amount = parseFloat(extraPayment.amount);
    const target = budget.expenses.find(e => e.id === debtId);
    if (!target || !(amount > 0)) return;

    if (extraPayment.mode === 'once') {
      const date = nextPaymentDate(target, extraPayment.date);
      if (!date) return;
      const altered = withExtraPayment(target, date, amount, 'once');
      if (altered) updateBudget({ expenses: budget.expenses.map(e => e.id === debtId ? altered : e) });
    } else {
      const effectiveFrom = nextOccurrenceOnOrAfter(target, extraPayment.date) || extraPayment.date;
      const draft = { ...target, amount: target.amount + amount };
      const next = supersedeInList(budget.expenses, debtId, draft, effectiveFrom);
      if (next) updateBudget({ expenses: next });
    }

    setExtraPayment({ ...extraPayment, amount: '' });
    setModal(null);
  };

  const handleEditEvent = (event: DayEvent) => {
    // Check if this event is more than 3 months old
    const eventDate = parseDate(event.instanceDate);
    const now = new Date();
    const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, 1);

    const item = event.type === 'income'
      ? budget.incomes.find(i => i.id === event.id)
      : budget.expenses.find(e => e.id === event.id);

    if (!item) return;
    if (item.frequency === 'gig') {
      const payment = item.scheduledPayments?.find(p => p.id === event.paymentId);
      if (payment) { setEditingItem(item); setEditingGigPayment(payment); setModal('gig-payment'); }
      return;
    }
    if (item.frequency === 'once') {
      setEditingItem(item);
      setModal(event.type === 'income' ? 'income-once' : 'expense-once');
      return;
    }

    if (eventDate < threeMonthsAgo) {
      // Show warning for old months
      setOldMonthWarning({ show: true, event, item });
    } else {
      // Proceed directly
      setEditingItem(item);
      setEditingEvent(event);
      setModal('instance-edit');
    }
  };

  const confirmOldMonthEdit = () => {
    if (oldMonthWarning.event && oldMonthWarning.item) {
      setEditingItem(oldMonthWarning.item);
      setEditingEvent(oldMonthWarning.event);
      setModal('instance-edit');
    }
    setOldMonthWarning({ show: false, event: null, item: null });
  };

  // Ranked answer to "where should this money go?". Each candidate costs a
  // portfolio re-amortization plus a cash-flow walk, so it's memoized rather than
  // recomputed on every keystroke elsewhere in the app.
  const extraPaymentAmount = parseFloat(extraPayment.amount);
  const targetComparison = useMemo(
    () => (modal === 'debt-plan' && extraPaymentAmount > 0
      ? compareExtraPaymentTargets(extraPaymentAmount, extraPayment.date, extraPayment.mode)
      : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modal, extraPaymentAmount, extraPayment.date, extraPayment.mode, budget.incomes, budget.expenses, data.floorThreshold]
  );

  // The ceiling doesn't depend on what's been typed, so it survives keystrokes.
  const affordableCeiling = useMemo(
    () => (modal === 'debt-plan' ? maxAffordableExtra(extraPayment.date, extraPayment.mode) : 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [modal, extraPayment.date, extraPayment.mode, budget.incomes, budget.expenses, data.floorThreshold]
  );

  const formatMonthYear = (dateStr: string) =>
    new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  const formatFullDate = (dateStr: string) =>
    new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  const formatYearMonth = (year: number, month: number) =>
    new Date(year, month).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });

  const handleSignOut = async () => {
    if (isPreviewMode) return onExitPreview?.();
    if (status === 'saving') return;
    if ((status === 'unsaved' || status === 'conflict') && !window.confirm('Discard unsaved edits and sign out?')) return;
    try {
      const { error } = await createClient().auth.signOut();
      if (error) setAuthError(true);
    } catch { setAuthError(true); }
  };

  // The live pair behind the "earlier amount" dialog, plus what each option costs.
  const versionDetail = (() => {
    if (!versionAction) return null;
    const items: (Income | Expense)[] = versionAction.type === 'income' ? budget.incomes : budget.expenses;
    const version = items.find(i => i.id === versionAction.versionId);
    const successor = items.find(i => i.id === versionAction.successorId);
    if (!version || !successor) return null;
    return {
      version,
      successor,
      pastCount: countPastOccurrences(version),
      tracksBalance: !!(version as Expense).creditCard || !!(successor as Expense).creditCard
    };
  })();

  const base = useMemo(() => forecast(data, budget, today), [data, budget, today]);
  const validTrial = trial
    && (trial.kind === 'goal' || (trial.date >= today && trial.date <= base.target && !(trial.date === today && base.today?.recorded != null)))
    && Number(trial.amount) > 0 && Number(trial.amount) <= 99999999 && /^\d+(\.\d{1,2})?$/.test(trial.amount);
  const plan = useMemo(() => buildTrial(budget, validTrial ? trial : null, today, 'trial'), [budget, validTrial, trial, today]);
  const summary = useMemo(() => plan === budget ? base : forecast(data, plan, today), [plan, budget, data, today, base]);
  const scope = activeScenario?.name ?? 'Reality';
  const navigate = (tab: AppTab) => {
    if (trial && (tab === 'income' || tab === 'expenses')) return setModal('trial-review');
    setBookDate(undefined);
    setActiveTab(tab);
    setModal(null);
    window.scrollTo(0,0);
  };
  useEffect(() => {
    if (status === 'conflict') {
      setMoving(null);
      setModal(null);
      setConfirmPromote(null);
      setReview(null);
      setVersionAction(null);
      setDeleteConfirm(null);
      setOldMonthWarning({ show: false, event: null, item: null });
    }
  }, [status]);
  const saveTrial = () => {
    if (!trial || !validTrial || plan === budget) return;
    const id = crypto.randomUUID?.() ?? Date.now().toString();
    const draft = buildTrial(budget, trial, today, 'trial-' + id);
    if (activeScenario) {
      updateBudget({goals:draft.goals, expenses:draft.expenses});
    } else {
      const name = (trial.kind==='purchase' ? trial.name.trim() || 'Purchase' : 'Savings') + ' · ' + formatCurrency(Number(trial.amount));
      updateData({scenarios:[...(data.scenarios ?? []), { ...draft, id, createdAt:today, name }]});
      setActiveScenarioId(id);
    }
    setTrial(null);
    setModal('scenario-changes');
  };
  const editEntry = (event: DayEvent) => trial ? setModal('trial-review') : handleEditEvent(event);
  const tools = () => setModal('tools');

  function promotionDate(change:ScenarioChange) {
    const source=change.kind==='removed'?data:activeScenario;
    const item=change.type==='goal'?undefined:
      (change.type==='income'?source?.incomes:source?.expenses)?.find(e=>e.id===change.id);
    return item?.frequency==='once'?item.date:undefined;
  }
  const confirmingDate=confirmPromote && promotionDate(confirmPromote);

  function promotionSummary(change:ScenarioChange) {
    const patch=promotionPatch(change,'preview-'+change.key);
    if (!patch) return null;
    const {low,target}=forecast(data,{...data,...patch},today);
    const date=promotionDate(change);
    const buffer=low?(cents(low.balance)-cents(data.floorThreshold))/100:undefined;
    return <div className="cf-promotion">
      {date && <strong>{change.kind==='removed'?'Original date':change.type==='income'?'Deposit':'Payment'} · {formatFullDate(date)}</strong>}
      <div>Reality with this change · through {shortDate(target)}</div>
      {low && buffer!=null ? <>
        <div className="between"><span>Low on {shortDate(low.date)}</span><b>{formatCurrency(low.balance)}</b></div>
        <div className={buffer<0?'negative':low.balance<data.warningThreshold?'caution':'green'}>
          {buffer===0?'At your floor':formatCurrency(Math.abs(buffer))+(buffer<0?' below':' above')+' your floor'}
        </div>
        {date && date>target && <div className="caution">This entry falls after the three-month window.</div>}
      </> : <div>Outside your tracking period</div>}
    </div>;
  }

  if (status === 'loading' || status === 'load-error') return <div className="cf-app max-w-md mx-auto py-20 px-6">
    <Brand/>
    {status === 'loading' ? <p className="mt-6" role="status">Loading your budget…</p> :
      <div className="space-y-4 mt-6"><p role="alert">Couldn’t load your budget. Editing is paused to protect your saved data.</p>
        <button className="plain solid" onClick={retry}>Retry</button>
        <button className="link ml-5" onClick={handleSignOut}>Sign out</button>
        {authError && <p role="alert">Sign out failed. Please retry.</p>}
      </div>}
  </div>;

  return (
    <div className="cf-app">
      <header className="cf-header">
        <div className="flex items-center gap-2"><Brand/>{isPreviewMode && <button className="cf-demo" onClick={onExitPreview} aria-label="Exit preview">Demo</button>}</div>
        <div className="min-w-0">
          <button className={'cf-scope '+(activeScenario || trial?'testing':'')} disabled={status==='conflict'} onClick={tools} aria-label="Budget and scenario tools">
            <span className="truncate">{trial?'Trial':scope}</span><span aria-hidden="true">⌄</span>
          </button>
          <SettingsButton active={activeTab==='settings'} disabled={status==='conflict'} open={()=>navigate('settings')}/>
        </div>
      </header>
      <div className="cf-sync" aria-live="polite">
        {status==='saving' && 'Saving…'}
        {status==='saved' && 'Saved'}
        {status==='unsaved' && <>Unsaved changes. Keep this window open. <button onClick={retry}>Retry save</button></>}
        {status==='conflict' && <>Another save changed this budget. Your edits are unsaved. <button onClick={reload}>Reload saved budget</button></>}
        {authError && <span role="alert">Sign out failed. Please retry.</span>}
      </div>
      <main className="cf-main" inert={status === 'conflict'}>
        {status==='conflict' && <div className="caution mb-3">Editing paused until you reload.</div>}
        {trial && activeTab!=='dashboard' && !(trial.kind==='goal' && activeTab==='goals') && <button className="whatif mb-3" onClick={()=>navigate('dashboard')}>Review trial · Return to forecast</button>}
        {!trial && activeScenario && <div className="between cf-scenario-banner">
          <button className="link" onClick={()=>setModal('scenario-changes')}><span>Scenario preview</span>Review {scenarioDiff.length} {scenarioDiff.length===1?'change':'changes'}</button>
          <button className="link" onClick={()=>setActiveScenarioId(null)}>Back to Reality</button>
        </div>}
        {activeTab==='dashboard' && <Forecast {...{data,base,summary,today,trial,setTrial,saveTrial,scope}}
          valid={plan!==budget} scenario={!!activeScenario} record={()=>setModal('record')} go={navigate} edit={editEntry}
          showMonth={({year,month})=>{setSelectedMonth({year,month});navigate('ledger')}}/>}
        {activeTab==='ledger' && <Checkbook {...{data,plan,today,timeRange}} selected={selectedMonth} choose={setSelectedMonth}
          move={(event,focus)=>setMoving({event,focus})}
          edit={editEntry} setRange={setTimeRange} canClear={!activeScenario && !trial} trial={!!trial}
          mark={e=>{if (!activeScenario && !trial) updateData({clearances:toggleClearance(data.clearances,e)})}}
          add={(date,action)=>{
            setBookDate(date);
            setSelectedMonth(monthOf(date));
            setEditingItem(null);
            setEditingEvent(null);
            setModal(action);
          }}/>}
        {entryKind && <Entries key={entryKind} kind={entryKind} data={data} plan={budget} today={today}
          month={selectedMonth} choose={setSelectedMonth} labels={frequencyLabels}
          categories={expenseCategories.map(c=>({...c,color:getCategoryColor(c.value,data.categoryColors).text}))}
          move={event=>setMoving({event})}
          add={()=>{setEditingItem(null);setEditingGigPayment(null);setModal('entry-add')}}
          open={s=>{setSelection(s);setEditingItem(s.row.current);setModal('entry-actions')}}/>}

        {activeTab==='goals' && <Goals key={activeScenarioId??'reality'} data={data} plan={plan} today={today} trial={trial}
          create={asWish=>{setWish(asWish);setEditingGoal(null);setModal('goal')}}
          edit={goal=>{setEditingGoal(goal);setModal('goal')}}
          remove={goal=>{setDeletingGoal(goal);setModal('goal-delete')}}
          save={saveGoal} skip={toggleGoalSkip}
          tryAmount={goal=>{
            setTrial({kind:'goal',goalId:goal.id,amount:String(goal.monthlyAmount),targetDate:goal.targetDate});
            navigate('dashboard');
          }} showForecast={()=>navigate('dashboard')}/>}

        {activeTab === 'settings' && (
          <div className="space-y-3">
            <h2>Settings</h2>
            <BudgetSettings data={data} onSave={updateData} />
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-3 bg-gray-800 border-b border-gray-700">
                <h2 className="font-semibold">Balance checks</h2>
                <p className="text-xs text-gray-500 mt-1">Each check updates your forecast. Compare what you recorded with what you expected.</p>
              </div>

              <div className="p-3 space-y-3">
                <button className="cf-primary" onClick={() => setModal('record')}>{trial||activeScenario?'Record real balance':'Record balance'}</button>
                {checkpointAnalysis.length === 0 ? (
                  <div className="text-center py-6 text-gray-500">
                    <div className="text-2xl mb-1">🎯</div>
                    <div className="text-sm">No balance checks yet</div>
                    <div className="text-xs text-gray-600 mt-1">Record today&apos;s balance to compare it with your forecast.</div>
                  </div>
                ) : (
                  <>
                    {driftInsight && (
                      <div className={`p-3 rounded-lg border ${Math.abs(driftInsight.avgPerMonth) < 25 ? 'bg-green-500/10 border-green-500/30' : driftInsight.avgPerMonth < 0 ? 'bg-red-500/10 border-red-500/30' : 'bg-blue-500/10 border-blue-500/30'}`}>
                        {Math.abs(driftInsight.avgPerMonth) < 25 ? (
                          <div className="text-sm text-green-300">
                            <span className="font-semibold">Close to plan.</span> The average difference is {formatCurrency(Math.abs(driftInsight.avgPerMonth))}/mo.
                          </div>
                        ) : driftInsight.avgPerMonth < 0 ? (
                          <div className="text-sm text-red-300">
                            <span className="font-semibold">You&apos;re running {formatCurrency(Math.abs(driftInsight.avgPerMonth))}/mo behind projection.</span>
                            <span className="text-red-300/80"> Check for missing spending, delayed income or changes to payment dates.</span>
                          </div>
                        ) : (
                          <div className="text-sm text-blue-300">
                            <span className="font-semibold">You&apos;re running {formatCurrency(driftInsight.avgPerMonth)}/mo ahead of projection.</span>
                            <span className="text-blue-300/80"> Check for early deposits or payments that have yet to clear.</span>
                          </div>
                        )}
                        <div className="text-xs text-gray-400 mt-1">
                          Based on {driftInsight.count} checkpoint{driftInsight.count === 1 ? '' : 's'} • last recorded {driftInsight.daysSince === 0 ? 'today' : `${driftInsight.daysSince} day${driftInsight.daysSince === 1 ? '' : 's'} ago`}
                        </div>
                      </div>
                    )}

                    {[...checkpointAnalysis].reverse().map(row => (
                      <div key={row.id} className="border-t border-gray-700 pt-3">
                        <div className="between">
                          <span>{formatFullDate(row.date)} · {row.timing ?? 'opening'}</span>
                          <strong>{formatCurrency(row.actualBalance)}</strong>
                        </div>
                        {row.note && <p className="small">{row.note}</p>}
                        <div className="between">
                          <div>
                            <span className="muted">Projected {formatCurrency(row.predicted)} · </span>
                            <span className={row.drift < 0 ? 'negative' : row.drift > 0 ? 'green' : 'muted'}>
                              {row.drift > 0 ? '+' : ''}{formatCurrency(row.drift)}
                            </span>
                          </div>
                          <button aria-label={'Delete balance check for ' + row.date} className="negative px-2 text-sm"
                            onClick={() => { if (window.confirm('Delete this balance check?')) deleteCheckpoint(row.id); }}>
                            Delete
                          </button>
                        </div>
                      </div>
                    ))}
                  </>
                )}
              </div>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-3 bg-gray-800 border-b border-gray-700"><h2 className="font-semibold">Category Colors</h2></div>
              <div className="p-3 space-y-3">
                <div className="text-xs text-gray-500 mb-3">Tap a swatch to change an expense category’s color.</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {expenseCategories.map(cat => {
                    const currentColor = getCategoryColor(cat.value, data.categoryColors);
                    return (
                      <div key={cat.value} className="flex items-center gap-3 p-2 bg-gray-800 rounded-lg">
                        <div className="relative">
                          <button 
                            className={`w-8 h-8 rounded-lg ${currentColor.bg} ${currentColor.text} flex items-center justify-center text-xs font-bold border-2 border-transparent hover:border-white/30`}
                            onClick={() => {
                              const colorPicker = document.getElementById(`color-picker-${cat.value}`);
                              if (colorPicker) colorPicker.classList.toggle('hidden');
                            }}
                          >
                            ●
                          </button>
                          <div id={`color-picker-${cat.value}`} className="hidden absolute top-full left-0 mt-1 p-2 bg-gray-900 border border-gray-700 rounded-lg z-50 grid grid-cols-4 gap-1">
                            {categoryColorOptions.map(color => (
                              <button
                                key={color.key}
                                onClick={() => {
                                  const newColors = { ...data.categoryColors, [cat.value]: color.key };
                                  updateData({ categoryColors: newColors });
                                  document.getElementById(`color-picker-${cat.value}`)?.classList.add('hidden');
                                }}
                                className={`w-6 h-6 rounded ${color.bg} ${color.text} flex items-center justify-center text-[10px] hover:ring-2 ring-white/50 ${currentColor.key === color.key ? 'ring-2 ring-white' : ''}`}
                                title={color.label}
                              >
                                ●
                              </button>
                            ))}
                          </div>
                        </div>
                        <span className="text-sm text-gray-300 flex-1">{cat.label}</span>
                        <span className={`text-xs px-2 py-0.5 rounded ${currentColor.bg} ${currentColor.text}`}>{currentColor.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="bg-gray-900 border border-gray-800 rounded-xl overflow-hidden">
              <div className="p-3 bg-gray-800 border-b border-gray-700"><h2 className="font-semibold">Account</h2></div>
              <div className="p-3 space-y-4">
                {isPreviewMode ? (
                  <>
                    <div className="p-3 bg-emerald-500/10 border border-emerald-500/30 rounded-lg">
                      <div className="text-sm text-emerald-400 font-medium">Preview Mode Active</div>
                      <div className="text-xs text-gray-400 mt-1">This sample budget resets when you leave or reload.</div>
                    </div>
                    <button onClick={onExitPreview} className="px-4 py-2 bg-emerald-500/10 text-emerald-400 rounded-lg hover:bg-emerald-500/20 text-sm">Exit preview</button>
                  </>
                ) : (
                  <>
                    <div className="text-sm text-gray-400">Signed in as: <span className="text-white">{user?.email}</span></div>
                    <button onClick={handleSignOut} className="px-4 py-2 bg-red-500/10 text-red-400 rounded-lg hover:bg-red-500/20 text-sm">Sign Out</button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </main>
      {status!=='conflict' && <AppNav active={activeTab} go={navigate}/>}
      {moving && !trial && status!=='conflict' && <MoveEntry event={moving.event} data={data} plan={budget} today={today} scope={scope}
        close={()=>setMoving(null)} save={(patch,date)=>{
          updateBudget(patch);
          setMoving(null);
          setSelectedMonth(monthOf(date));
          moving.focus?.(date);
        }}/>}
      {modal==='entry-add' && entryKind && <AddEntry kind={entryKind} hasGigs={gigIncomes.length>0} close={finishEntry} choose={setModal}/>}
      {modal==='entry-actions' && selection && entryKind && editingItem && <EntryActions
        selection={selection} kind={entryKind} month={selectedMonth} today={today} labels={frequencyLabels}
        close={finishEntry} history={renderItemHistory(entryKind,selection.row)}
        debt={'category' in editingItem && editingItem.creditCard ? getTrackedBalance(editingItem) : undefined}
        occurrence={handleEditEvent} balance={()=>setModal('update-balance')}
        move={event=>{finishEntry();setMoving({event})}}
        goal={()=>{finishEntry();navigate('goals')}}
        edit={()=>{
          const goal=goalForTransfer(editingItem);
          if (goal) return editSavingsPlan(goal);
          if (entryKind==='income') setModal(editingItem.frequency==='gig'?'gig-income':editingItem.frequency==='once'?'income-once':'income');
          else setModal(editingItem.frequency==='once'?'expense-once':editingItem.frequency==='payment_plan'?'payment-plan':
            (editingItem as Expense).category==='credit_card'?'credit-card':'expense');
        }}
        resume={()=>entryKind==='income'?updateIncome(editingItem.id,{endDate:undefined}):updateExpense(editingItem.id,{endDate:undefined})}
        remove={()=>requestDelete(entryKind,editingItem)}
        payment={payment=>{setEditingGigPayment(payment??null);setModal('gig-payment')}}
        deletePayment={id=>{
          const source=editingItem as Income;
          editGigPayments(source,(source.scheduledPayments??[]).filter(p=>p.id!==id),'Remove payment');
        }}
        clearPast={()=>{
          const source=editingItem as Income;
          editGigPayments(source,(source.scheduledPayments??[]).filter(p=>p.date>=today.slice(0,7)+'-01'),'Clear payment history');
        }}
      />}
      {modal==='trial-review' && <Modal title="Review trial" onClose={()=>setModal(null)}>
        <div className="p-4 space-y-3"><p>Save the trial in a scenario or cancel it before editing entries.</p>
          <button className="plain solid" onClick={()=>navigate('dashboard')}>Review forecast</button></div>
      </Modal>}
      {modal==='record' && <RecordBalance initialDate={activeTab==='ledger'?bookDate:undefined} data={data} today={today} close={()=>setModal(null)} save={checkpoints=>updateData({checkpoints})}/>}
      {modal==='tools' && <Modal title="Budget and scenarios" onClose={()=>setModal(null)}>
        <div className="cf-form">
          {trial ? <>
            <button className="plain solid" onClick={()=>navigate('dashboard')}>Review trial</button>
            <button className="plain" onClick={()=>{setTrial(null);setModal(null)}}>Cancel trial</button>
          </> : <>
            <label>Viewing
              <select value={activeScenarioId ?? ''} onChange={e=>{setActiveScenarioId(e.target.value||null);setModal(null)}}>
                <option value="">Reality</option>
                {(data.scenarios??[]).map(s=><option value={s.id} key={s.id}>{s.name}</option>)}
              </select>
            </label>
            {debtExpenses.length>0 && <button className="plain" onClick={()=>setModal('debt-plan')}>Debt payoff</button>}
            <button className="plain solid" onClick={()=>{setScenarioName('');setModal('scenario-new')}}>+ Scenario</button>
            {!!data.scenarios?.length && <button className="plain" onClick={()=>setModal('scenario-compare')}>Compare scenarios</button>}
            {activeScenario && <>
              <button className="plain" onClick={()=>setModal('scenario-changes')}>Review {scenarioDiff.length} {scenarioDiff.length===1?'change':'changes'}</button>
              <button className="link" onClick={()=>{const name=window.prompt('Rename scenario',activeScenario.name);if(name)renameScenario(activeScenario.id,name)}}>Rename</button>
              <button className="negative" onClick={()=>setModal('scenario-discard')}>Discard scenario</button>
            </>}
          </>}
        </div>
      </Modal>}

      {modal === 'income' && (
        <Modal title={editingItem ? "Edit income schedule" : "Add Recurring Income"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <IncomeForm review={!!entryKind}
            income={editingItem as Income | null} 
            onSave={handleSaveIncome} 
            onClose={() => { setModal(null); setEditingItem(null); }} 
            defaultMonth={`${selectedMonth.year}-${String(selectedMonth.month + 1).padStart(2, '0')}`} 
          />
        </Modal>
      )}
      {modal === 'income-once' && (
        <Modal title={editingItem ? "Edit One-time Income" : "Add One-time Income"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <OneTimeIncomeForm preview={previewSingle} review={!!entryKind}
            income={editingItem as Income | null}
            onSave={handleSaveIncome}
            onClose={() => { setModal(null); setEditingItem(null); }}
            defaultDate={getDefaultDateInSelectedMonth()}
          />
        </Modal>
      )}
      {modal === 'gig-income' && (
        <Modal title={editingItem ? "Edit Gig Income" : "Add Gig Income"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <GigIncomeForm review={!!entryKind}
            income={editingItem as Income | null}
            onSave={handleSaveIncome}
            onClose={() => { setModal(null); setEditingItem(null); }}
          />
        </Modal>
      )}
      {modal === 'gig-payment' && gigIncomes.length > 0 && (
        <Modal
          title={editingGigPayment ? "Edit Gig Payment" : "Log Gig Payment"}
          onClose={() => { setModal(null); setEditingItem(null); setEditingGigPayment(null); }}
        >
          <GigPaymentForm review={!!entryKind}
            gigSources={gigIncomes}
            defaultDate={entryKind ? getDefaultDateInSelectedMonth() : undefined}
            selectedSourceId={editingItem?.id}
            payment={editingGigPayment || undefined}
            preview={(date,amount)=>{
              if (!editingGigPayment || !date || editingGigPayment.date===date) return null;
              const incomes=budget.incomes.map(i=>i.id!==editingItem?.id?i:{...i,
                scheduledPayments:i.scheduledPayments?.map(p=>p.id===editingGigPayment.id?{...p,date,amount}:p)});
              return <MoveImpact data={data} plan={budget} after={{incomes,expenses:budget.expenses}}
                today={today} from={editingGigPayment.date} to={date}/>;
            }}
            onSave={handleSaveGigPayment}
            onClose={() => { setModal(null); setEditingItem(null); setEditingGigPayment(null); }}
          />
        </Modal>
      )}
      {modal === 'expense' && (
        <Modal title={editingItem ? "Edit expense schedule" : "Add Recurring Expense"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <ExpenseForm review={!!entryKind}
            expense={editingItem as Expense | null} 
            onSave={handleSaveExpense} 
            onClose={() => { setModal(null); setEditingItem(null); }} 
            defaultMonth={`${selectedMonth.year}-${String(selectedMonth.month + 1).padStart(2, '0')}`} 
          />
        </Modal>
      )}
      {modal === 'expense-once' && (
        <Modal title={editingItem ? "Edit One-time Expense" : "Add One-time Expense"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <OneTimeExpenseForm preview={previewSingle} review={!!entryKind}
            expense={editingItem as Expense | null} 
            onSave={handleSaveExpense} 
            onClose={() => { setModal(null); setEditingItem(null); }} 
            defaultDate={getDefaultDateInSelectedMonth()} 
          />
        </Modal>
      )}
      {modal === 'payment-plan' && (
        <Modal title={editingItem ? "Edit Payment Plan" : "Add Payment Plan"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <PaymentPlanForm review={!!entryKind}
            expense={editingItem as Expense | null} 
            onSave={handleSaveExpense} 
            onClose={() => { setModal(null); setEditingItem(null); }} 
            defaultMonth={`${selectedMonth.year}-${String(selectedMonth.month + 1).padStart(2, '0')}`} 
          />
        </Modal>
      )}
      {modal === 'credit-card' && (
        <Modal title={editingItem ? "Edit Credit Card" : "Add Credit Card"} onClose={() => { setModal(null); setEditingItem(null); }}>
          <CreditCardForm review={!!entryKind}
            expense={editingItem as Expense | null} 
            onSave={handleSaveExpense} 
            onClose={() => { setModal(null); setEditingItem(null); }} 
            defaultMonth={`${selectedMonth.year}-${String(selectedMonth.month + 1).padStart(2, '0')}`} 
          />
        </Modal>
      )}
      {/* Attach or re-record a real balance. Applies in place — never forks a version. */}
      {modal === 'update-balance' && editingItem && (
        <Modal
          title={(editingItem as Expense).creditCard ? `Update ${editingItem.name} Balance` : `Track ${editingItem.name} Balance`}
          onClose={() => { setModal(null); setEditingItem(null); }}
        >
          <BalanceUpdateForm review={!!entryKind}
            expense={editingItem as Expense}
            projectedBalance={(asOfDate) => getProjectedBalanceOnDate(editingItem as Expense, asOfDate)}
            onSave={(creditCard: CreditCard) => updateExpense(editingItem.id, { creditCard })}
            onStopTracking={() => updateExpense(editingItem.id, { creditCard: undefined })}
            onClose={() => { setModal(null); setEditingItem(null); }}
          />
        </Modal>
      )}
      {modal === 'instance-edit' && editingEvent && editingItem && (
        <Modal title={`Edit ${editingEvent.name}`} onClose={() => { setModal(null); setEditingItem(null); setEditingEvent(null); }}>
          <InstanceEditForm review={!!entryKind}
            event={editingEvent}
            item={editingItem}
            preview={(override,from,to)=>{
              const patch=instancePatch(override);
              return patch && <MoveImpact data={data} plan={budget} after={{...budget,...patch}} today={today} from={from} to={to}/>;
            }}
            onSave={handleSaveInstanceOverride}
            onRemoveOverride={handleRemoveInstanceOverride}
            onEditRecurring={handleEditRecurring}
            onClose={() => { setModal(null); setEditingItem(null); setEditingEvent(null); }}
            trackedBalance={
              (editingItem as Expense).creditCard
                ? getRemainingBalanceAtMonth(
                    editingItem as Expense,
                    parseInt(editingEvent.instanceDate.split('-')[0]),
                    parseInt(editingEvent.instanceDate.split('-')[1]) - 1
                  )
                : undefined
            }
          />
        </Modal>
      )}

      {/* How should an edit to a running item apply — retroactively, or from now? */}
      {modal === 'apply-change' && pendingChange && (
        <Modal title={`Change to ${pendingChange.name}`} onClose={() => { setPendingChange(null); setModal(null); }}>
          <div className="p-4 space-y-4">
            <div className="p-3 bg-gray-800 rounded-lg">
              <div className="text-xs text-gray-500 uppercase mb-1">What&apos;s changing</div>
              {pendingChange.changes.map((c, i) => (
                <div key={i} className="font-mono text-sm text-yellow-400">{c}</div>
              ))}
            </div>

            <div className="text-sm text-gray-400">
              This {pendingChange.type} already has past occurrences. How should the change apply?
            </div>

            <button
              type="button"
              onClick={() => applyPendingChange('forward')}
              className="w-full text-left p-3 bg-blue-600/10 hover:bg-blue-600/20 border border-blue-500/40 rounded-lg"
            >
              <div className="font-medium text-blue-300">Life changed — apply going forward</div>
              <div className="text-xs text-gray-400 mt-1">
                Everything before this date stays exactly as it was. The old version is kept as history.
              </div>
              <div className="mt-2 flex items-center gap-2" onClick={e => e.stopPropagation()}>
                <span className="text-xs text-gray-500 uppercase">Effective</span>
                <input
                  type="date"
                  value={pendingChange.effectiveFrom}
                  onChange={e => setPendingChange({ ...pendingChange, effectiveFrom: e.target.value })}
                  className="p-2 bg-gray-800 border border-gray-700 rounded text-white text-sm"
                />
              </div>
            </button>

            <button
              type="button"
              onClick={() => applyPendingChange('retroactive')}
              className="w-full text-left p-3 bg-gray-800 hover:bg-gray-700 border border-gray-700 rounded-lg"
            >
              <div className="font-medium text-gray-200">Correct a mistake — apply to all history</div>
              <div className="text-xs text-gray-400 mt-1">
                Rewrites {pendingChange.pastCount > 500 ? '500+' : pendingChange.pastCount} past occurrence{pendingChange.pastCount === 1 ? '' : 's'} as if it had always been this way. Past balances will change.
              </div>
              {pendingChange.orphanedOverrides > 0 && (
                <div className="text-xs text-yellow-400/80 mt-1">
                  Moving the start date also discards {pendingChange.orphanedOverrides} per-instance edit{pendingChange.orphanedOverrides === 1 ? '' : 's'} that no longer {pendingChange.orphanedOverrides === 1 ? 'lines' : 'line'} up.
                </div>
              )}
            </button>
          </div>
          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button onClick={() => { setPendingChange(null); setModal(null); }} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Cancel</button>
          </div>
        </Modal>
      )}

      {/* Fork a new scenario from whatever budget is on screen */}
      {modal === 'scenario-new' && (
        <Modal title="New Scenario" onClose={() => setModal(null)}>
          <div className="p-4 space-y-3">
            <div className="text-sm text-gray-300">
              Forks Reality into a sandbox you can change freely. Your real budget stays untouched.
            </div>
            {activeScenario && (
              <div className="text-xs text-purple-300/80">
                Starts from Reality, not from &quot;{activeScenario.name}&quot; — the changes you made there
                won&apos;t come with it.
              </div>
            )}
            <div>
              <label className="text-xs text-gray-500 uppercase block mb-1">Name</label>
              <input
                autoFocus
                type="text"
                value={scenarioName}
                onChange={e => setScenarioName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter' && scenarioName.trim()) createScenario(scenarioName); }}
                className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white"
                placeholder="e.g., New job, Move to Austin, Lose the side gig"
              />
            </div>
            <div className="text-xs text-gray-500">
              Your starting balance and recorded checkpoints are shared — every scenario projects from the same real starting point.
            </div>
          </div>
          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button onClick={() => setModal(null)} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Cancel</button>
            <button
              onClick={() => createScenario(scenarioName)}
              disabled={!scenarioName.trim()}
              className="px-4 py-2 bg-purple-600 text-white rounded-lg font-medium disabled:opacity-50"
            >
              Create sandbox
            </button>
          </div>
        </Modal>
      )}

      {/* What this scenario changed, with the option to make any of it real */}
      {modal === 'scenario-changes' && activeScenario && (
        <Modal title={`${activeScenario.name} vs. Reality`} onClose={() => setModal(null)}>
          <div className="p-4 space-y-2 max-h-[60vh] overflow-y-auto">
            {scenarioDiff.length === 0 ? (
              <div className="text-center py-8 text-gray-500">
                <div className="text-2xl mb-2">🧪</div>
                <div className="text-sm">Identical to Reality so far</div>
                <div className="text-xs text-gray-600 mt-1">Edit income or expenses to see the difference here.</div>
              </div>
            ) : (
              scenarioDiff.map(change => (
                <div key={change.key} className="p-3 bg-gray-800 border border-gray-700 rounded-lg flex flex-col sm:flex-row sm:items-center gap-2">
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`font-mono text-sm ${change.kind === 'added' ? 'text-green-400' : change.kind === 'removed' ? 'text-red-400' : 'text-yellow-400'}`}>
                        {change.kind === 'added' ? '+' : change.kind === 'removed' ? '−' : '~'}
                      </span>
                      <span className="font-medium truncate">{change.name}</span>
                      <span className="text-xs text-gray-500 uppercase">{change.type}</span>
                    </div>
                    <div className="text-xs text-gray-400 ml-5">{change.details.join(' • ')}</div>
                    {promotionSummary(change)}
                  </div>
                  <button
                    onClick={() => setConfirmPromote(change)}
                    className="px-3 py-1.5 bg-green-600/20 hover:bg-green-600/30 text-green-300 border border-green-500/30 rounded text-xs font-medium whitespace-nowrap"
                  >
                    Make real
                  </button>
                </div>
              ))
            )}
          </div>
          <div className="flex justify-between items-center gap-3 p-4 border-t border-gray-800">
            <div className="text-xs text-gray-500">Each preview applies one change to Reality.</div>
            <button onClick={() => setModal(null)} className="shrink-0 whitespace-nowrap px-4 py-2 bg-gray-800 text-white rounded-lg">Done</button>
          </div>
        </Modal>
      )}

      {/* All debts at once, and where a spare payment does the most good. */}
      {modal === 'debt-plan' && (
        <Modal title="Debt payoff" onClose={() => setModal(null)}>
          <div className="p-4 space-y-4">
            {/* Where you stand right now */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="p-2 bg-gray-800 rounded-lg">
                <div className="text-xs text-gray-500 uppercase">Total debt</div>
                <div className="font-mono text-lg font-semibold text-purple-300">{formatCurrency(debtPortfolio.totalBalance)}</div>
              </div>
              <div className="p-2 bg-gray-800 rounded-lg">
                <div className="text-xs text-gray-500 uppercase">Debt-free</div>
                <div className="font-mono text-lg font-semibold text-green-400">
                  {debtPortfolio.debtFreeDate ? formatMonthYear(debtPortfolio.debtFreeDate) : '—'}
                </div>
              </div>
              <div className="p-2 bg-gray-800 rounded-lg">
                <div className="text-xs text-gray-500 uppercase">Interest left</div>
                <div className="font-mono text-lg font-semibold text-yellow-400">{formatCurrency(debtPortfolio.totalInterest)}</div>
              </div>
            </div>

            {debtPortfolio.anyNeverPaysOff && (
              <div className="text-xs text-yellow-400/80">
                One debt never clears at its current payment, so there&apos;s no debt-free date yet.
              </div>
            )}

            {/* Each debt, worst rate first — that's the one interest is compounding on fastest */}
            <div className="space-y-1">
              {[...debtPortfolio.debts].sort((a, b) => b.apr - a.apr).map(debt => (
                <div key={debt.id} className="flex items-center justify-between gap-2 text-xs p-2 bg-gray-800/50 rounded">
                  <div className="min-w-0">
                    <div className="text-gray-200 truncate">{debt.name}</div>
                    <div className="text-gray-500">
                      {debt.apr}% APR • {formatCurrency(debt.payment)} per payment
                    </div>
                  </div>
                  <div className="text-right whitespace-nowrap">
                    <div className="font-mono text-purple-300">{formatCurrency(debt.balance)}</div>
                    <div className="text-gray-500">
                      {debt.neverPaysOff || !debt.payoffDate ? 'no payoff date' : formatMonthYear(debt.payoffDate)}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* The spare money */}
            <div className="p-3 bg-purple-500/5 border border-purple-500/20 rounded-lg space-y-3">
              <div className="text-xs text-purple-400 uppercase font-semibold">Put extra money to work</div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-xs text-gray-500 block mb-1">Extra amount</label>
                  <input
                    type="number"
                    value={extraPayment.amount}
                    onChange={e => setExtraPayment({ ...extraPayment, amount: e.target.value })}
                    className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono"
                    placeholder="500.00"
                    step="0.01"
                    min="0"
                  />
                </div>
                <div>
                  <label className="text-xs text-gray-500 block mb-1">Starting</label>
                  <input
                    type="date"
                    value={extraPayment.date}
                    onChange={e => setExtraPayment({ ...extraPayment, date: e.target.value })}
                    className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white"
                  />
                </div>
              </div>
              {/* What the cash flow can actually stand */}
              <div className="text-xs">
                {affordableCeiling > 0 ? (
                  <span className="text-gray-400">
                    Your projection can spare about{' '}
                    <button
                      type="button"
                      onClick={() => setExtraPayment({ ...extraPayment, amount: String(affordableCeiling) })}
                      className="font-mono text-green-400 hover:text-green-300 underline"
                    >
                      {formatCurrency(affordableCeiling)}
                    </button>
                    {extraPayment.mode === 'ongoing' ? ' per payment' : ''} before a month drops below your{' '}
                    {formatCurrency(data.floorThreshold)} floor.
                  </span>
                ) : (
                  <span className="text-yellow-400/80">
                    Your projection has no room above the {formatCurrency(data.floorThreshold)} floor in the next
                    year — anything extra here will make some month tighter.
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setExtraPayment({ ...extraPayment, mode: 'once' })}
                  className={`p-2 rounded-lg border text-left ${extraPayment.mode === 'once' ? 'bg-purple-500/20 border-purple-500/50' : 'bg-gray-800 border-gray-700'}`}
                >
                  <div className="text-sm font-medium">Just once</div>
                  <div className="text-xs text-gray-400">Added to the next payment.</div>
                </button>
                <button
                  type="button"
                  onClick={() => setExtraPayment({ ...extraPayment, mode: 'ongoing' })}
                  className={`p-2 rounded-lg border text-left ${extraPayment.mode === 'ongoing' ? 'bg-purple-500/20 border-purple-500/50' : 'bg-gray-800 border-gray-700'}`}
                >
                  <div className="text-sm font-medium">Every payment</div>
                  <div className="text-xs text-gray-400">Raises the payment from now on.</div>
                </button>
              </div>
            </div>

            {/* What that money does, depending on where it lands */}
            {targetComparison.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs text-gray-500 uppercase">
                  Effect on all debts — {formatCurrency(extraPaymentAmount)}{extraPayment.mode === 'ongoing' ? ' per payment' : ' once'}
                </div>
                {targetComparison.map(row => (
                  <div
                    key={row.debtId}
                    className={`p-3 rounded-lg border ${row.isBest ? 'bg-green-500/10 border-green-500/40' : 'bg-gray-800 border-gray-700'}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-medium truncate flex items-center gap-2">
                          {row.debtName}
                          {row.isBest && <span className="text-xs bg-green-500/20 text-green-300 px-2 py-0.5 rounded">BEST</span>}
                        </div>
                        <div className="text-xs text-gray-400 mt-0.5">
                          Saves <span className="font-mono text-green-400">{formatCurrency(row.interestSaved)}</span> interest
                          {row.monthsSaved > 0 && <> • debt-free {row.monthsSaved} mo sooner</>}
                        </div>
                        <div className="text-xs text-gray-500">
                          All debts: {formatCurrency(row.totalInterest)} interest, clear by{' '}
                          {row.debtFreeDate ? formatMonthYear(row.debtFreeDate) : '—'}
                        </div>
                        {/* Whether the bank account survives it */}
                        {row.fit && (
                          <div className={`text-xs mt-0.5 ${row.fit.goesNegative ? 'text-red-400' : row.fit.breachesFloor ? 'text-yellow-400' : 'text-gray-500'}`}>
                            {row.fit.goesNegative
                              ? `Overdraws — balance hits ${formatCurrency(row.fit.lowest)} in ${formatYearMonth(row.fit.year, row.fit.month)}`
                              : row.fit.breachesFloor
                                ? `Tight — dips to ${formatCurrency(row.fit.lowest)} in ${formatYearMonth(row.fit.year, row.fit.month)}, under your floor`
                                : `Affordable — lowest ${formatCurrency(row.fit.lowest)} in ${formatYearMonth(row.fit.year, row.fit.month)}`}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => applyExtraPayment(row.debtId)}
                        className={`px-3 py-1.5 rounded text-xs font-medium whitespace-nowrap ${row.fit?.goesNegative ? 'bg-red-600/80 hover:bg-red-600 text-white' : 'bg-purple-600 hover:bg-purple-700 text-white'}`}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                ))}
                {/* The takeaway. Never recommends a target that overdraws, even when
                    it's the one that would save the most. */}
                {(() => {
                  const leader = targetComparison[0];
                  const best = targetComparison.find(r => r.isBest) || leader;
                  const affordable = targetComparison.filter(r => !r.fit?.goesNegative);
                  const worstAffordable = affordable[affordable.length - 1];

                  if (leader.debtId !== best.debtId) {
                    return (
                      <div className="text-xs text-gray-400">
                        {leader.debtName} would save{' '}
                        <span className="font-mono">{formatCurrency(leader.interestSaved - best.interestSaved)}</span>{' '}
                        more, but it overdraws the account
                        {leader.fit ? ` in ${formatYearMonth(leader.fit.year, leader.fit.month)}` : ''}.{' '}
                        {best.debtName} is the best your cash flow can actually cover.
                      </div>
                    );
                  }
                  if (worstAffordable && worstAffordable.debtId !== best.debtId
                      && best.interestSaved - worstAffordable.interestSaved > 0.005) {
                    return (
                      <div className="text-xs text-gray-500">
                        Putting it on {best.debtName} rather than {worstAffordable.debtName} keeps a further{' '}
                        <span className="font-mono text-green-400">
                          {formatCurrency(best.interestSaved - worstAffordable.interestSaved)}
                        </span>.
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>
            )}

            <div className="text-xs text-gray-500">
              {activeScenario
                ? `Applying writes into the ${activeScenario.name} sandbox — Reality stays as it is until you promote it.`
                : 'You\'re in Reality, so applying changes your real budget. Fork a sandbox first if you just want to try numbers.'}
            </div>
          </div>

          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button onClick={() => setModal(null)} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Done</button>
          </div>
        </Modal>
      )}

      {/* Correcting an earlier version. Combining is the safe repair for a version
          that shouldn't exist; deleting drops those months' payments outright. */}
      {versionDetail && (
        <Modal title={`Earlier amount for ${versionDetail.version.name}`} onClose={() => setVersionAction(null)}>
          <div className="p-4 space-y-4">
            <div className="p-3 bg-gray-800 rounded-lg space-y-1 text-sm">
              <div className="text-xs text-gray-500 uppercase">This period</div>
              <div className="font-mono text-yellow-400">{versionSummary(versionDetail.version)}</div>
              <div className="text-xs text-gray-500 uppercase pt-2">Replaced by</div>
              <div className="font-mono text-green-400">{versionSummary(versionDetail.successor)}</div>
            </div>

            <div className="text-sm text-gray-400">
              These are the amounts that were really in effect back then, so both options below
              change what past months look like.
            </div>

            <button
              type="button"
              onClick={() => applyVersionAction('combine')}
              className="w-full text-left p-3 bg-blue-600/10 hover:bg-blue-600/20 border border-blue-500/40 rounded-lg"
            >
              <div className="font-medium text-blue-300">It was always the newer amount</div>
              <div className="text-xs text-gray-400 mt-1">
                Extends {formatCurrency(versionDetail.successor.amount)} back over this period and removes
                the extra entry. Every date keeps a payment — nothing vanishes from the calendar. Use this
                if the split was created by mistake.
              </div>
            </button>

            <button
              type="button"
              onClick={() => applyVersionAction('delete')}
              className="w-full text-left p-3 bg-red-500/5 hover:bg-red-500/10 border border-red-500/30 rounded-lg"
            >
              <div className="font-medium text-red-300">This period never happened</div>
              <div className="text-xs text-gray-400 mt-1">
                Deletes it, removing {versionDetail.pastCount === 1 ? 'its 1 past payment' : `all ${versionDetail.pastCount} of its past payments`} from
                the projection. Balances in those months change.
                {versionDetail.tracksBalance && ' This expense tracks a balance, so its payoff projection shifts too.'}
              </div>
            </button>

            <div className="text-xs text-gray-500">
              {activeScenario
                ? `Only affects the ${activeScenario.name} sandbox — Reality is untouched.`
                : 'This changes your real budget, not a sandbox.'}
            </div>
          </div>

          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button type="button" onClick={() => setVersionAction(null)} className="px-4 py-2 bg-gray-800 text-white rounded-lg">
              Leave it alone
            </button>
          </div>
        </Modal>
      )}

      {/* Confirm before anything from the sandbox lands in Reality. Renders over
          the changes list, which stays open behind it. */}
      {confirmPromote && activeScenario && (
        <Modal title="Make this real?" onClose={() => setConfirmPromote(null)}>
          <div className="p-4 space-y-4">
            <div className="p-3 bg-gray-800 rounded-lg">
              <div className="flex items-center gap-2">
                <span className={`font-mono text-sm ${confirmPromote.kind === 'added' ? 'text-green-400' : confirmPromote.kind === 'removed' ? 'text-red-400' : 'text-yellow-400'}`}>
                  {confirmPromote.kind === 'added' ? '+' : confirmPromote.kind === 'removed' ? '−' : '~'}
                </span>
                <span className="font-medium truncate">{confirmPromote.name}</span>
                <span className="text-xs text-gray-500 uppercase">{confirmPromote.type}</span>
              </div>
              <div className="text-xs text-gray-400 ml-5 mt-0.5">{confirmPromote.details.join(' • ')}</div>
              {promotionSummary(confirmPromote)}
            </div>

            <div className="text-sm text-gray-300">{describePromotion(confirmPromote)}</div>

            <div className="text-xs text-gray-500">
              Your scenario stays saved. This changes Reality and cannot be undone.
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 p-4 border-t border-gray-800">
            <button
              type="button"
              onClick={() => setConfirmPromote(null)}
              className="px-4 py-2 bg-gray-800 text-white rounded-lg"
            >
              No, keep it in the sandbox
            </button>
            <button
              type="button"
              onClick={() => {
                const patch=promotionPatch(confirmPromote);
                if (patch) updateData(patch);
                setConfirmPromote(null);
              }}
              className="plain solid"
            >
              {confirmPromote.kind==='added' && confirmingDate
                ? 'Add to Reality · '+shortDate(confirmingDate)
                : 'Apply to Reality'}
            </button>
          </div>
        </Modal>
      )}

      {/* Side-by-side outcomes */}
      {modal === 'scenario-compare' && scenarioComparison && (
        <Modal title={`Compare — next ${timeRange}`} onClose={() => setModal(null)}>
          <label className="p-4">Range<select value={timeRange} onChange={e=>setTimeRange(e.target.value as keyof typeof ranges)}>{Object.keys(ranges).map(r=><option key={r}>{r}</option>)}</select></label>
          <div className="p-4 overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="text-xs uppercase text-gray-500">
                  <th className="text-left font-semibold py-2 pr-3">Outcome</th>
                  {scenarioComparison.map(row => (
                    <th key={row.id ?? 'reality'} className={`text-right font-semibold py-2 px-3 whitespace-nowrap ${row.id === activeScenarioId ? 'text-purple-300' : row.id === null ? 'text-white' : 'text-gray-400'}`}>
                      {row.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="font-mono">
                <tr className="border-t border-gray-800">
                  <td className="py-2 pr-3 font-sans text-gray-400">Balance at end</td>
                  {scenarioComparison.map(row => (
                    <td key={row.id ?? 'reality'} className={`text-right py-2 px-3 font-semibold ${row.endBalance < 0 ? 'text-red-400' : 'text-green-400'}`}>
                      {formatCurrency(row.endBalance)}
                    </td>
                  ))}
                </tr>
                <tr className="border-t border-gray-800">
                  <td className="py-2 pr-3 font-sans text-gray-400">Lowest point</td>
                  {scenarioComparison.map(row => (
                    <td key={row.id ?? 'reality'} className={`text-right py-2 px-3 ${row.lowest < data.floorThreshold ? 'text-red-400' : 'text-gray-200'}`}>
                      {formatCurrency(row.lowest)}
                      {row.lowestAt && (
                        <div className="text-[10px] font-sans text-gray-600">
                          {new Date(row.lowestAt.year, row.lowestAt.month).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })}
                        </div>
                      )}
                    </td>
                  ))}
                </tr>
                <tr className="border-t border-gray-800">
                  <td className="py-2 pr-3 font-sans text-gray-400">Goes negative</td>
                  {scenarioComparison.map(row => (
                    <td key={row.id ?? 'reality'} className={`text-right py-2 px-3 font-sans ${row.firstNegative ? 'text-red-400' : 'text-green-400'}`}>
                      {row.firstNegative
                        ? new Date(row.firstNegative.year, row.firstNegative.month).toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
                        : 'Never'}
                    </td>
                  ))}
                </tr>
                <tr className="border-t border-gray-800">
                  <td className="py-2 pr-3 font-sans text-gray-400">Avg monthly net</td>
                  {scenarioComparison.map(row => (
                    <td key={row.id ?? 'reality'} className={`text-right py-2 px-3 ${row.avgNet < 0 ? 'text-red-400' : 'text-green-400'}`}>
                      {row.avgNet >= 0 ? '+' : '−'}{formatCurrency(Math.abs(row.avgNet))}
                    </td>
                  ))}
                </tr>
                <tr className="border-t border-gray-800">
                  <td className="py-2 pr-3 font-sans text-gray-400">Debt-free</td>
                  {scenarioComparison.map(row => (
                    <td key={row.id ?? 'reality'} className="text-right py-2 px-3 font-sans text-gray-200">
                      {!row.hasDebt ? <span className="text-gray-600">No balances</span>
                        : row.anyNeverClears ? <span className="text-red-400">Never</span>
                        : row.debtFreeDate ? new Date(row.debtFreeDate + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' })
                        : <span className="text-green-400">Clear</span>}
                    </td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="flex justify-between items-center gap-3 p-4 border-t border-gray-800">
            <div className="text-xs text-gray-500">All scenarios project from the same real starting balance.</div>
            <button onClick={() => setModal(null)} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Close</button>
          </div>
        </Modal>
      )}

      {/* Discard a sandbox */}
      {/* Plan to buy — add or edit a savings goal */}
      {modal === 'goal' && (
        <Modal title={editingGoal ? `Edit "${editingGoal.name}"` : wish?'Add wish':'Add goal'} onClose={() => { setModal(null); setEditingGoal(null); }}>
          <SavingsGoalForm
            goal={editingGoal}
            wish={wish} data={data} today={today} plan={budget}
            onSave={saveGoal}
            onClose={() => { setModal(null); setEditingGoal(null); }}
          />
        </Modal>
      )}

      {modal === 'goal-delete' && deletingGoal && (
        <Modal title={`Remove "${deletingGoal.name}"?`} onClose={() => { setModal(null); setDeletingGoal(null); }}>
          <div className="p-4 space-y-3">
            <p className="text-sm text-gray-300">
              This removes the goal and its linked payments from {activeScenario?.name ?? "Reality"}. Other budgets keep their copies.
            </p>
            <p className="text-xs text-gray-500">What you&apos;ve already set aside stays in your account; the app just stops tracking it.</p>
            <div className="flex justify-end gap-3 pt-1">
              <button onClick={() => { setModal(null); setDeletingGoal(null); }} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Keep it</button>
              <button onClick={() => deleteGoal(deletingGoal)} className="px-4 py-2 bg-red-600 text-white rounded-lg font-medium">Remove goal</button>
            </div>
          </div>
        </Modal>
      )}

      {modal === 'scenario-discard' && activeScenario && (
        <Modal title={`Discard "${activeScenario.name}"?`} onClose={() => setModal(null)}>
          <div className="p-4 space-y-2">
            <div className="text-sm text-gray-300">
              This deletes the sandbox and its {scenarioDiff.length} change{scenarioDiff.length === 1 ? '' : 's'}. Reality is unaffected.
            </div>
            <div className="text-xs text-gray-500">Anything you wanted to keep should be made real first.</div>
          </div>
          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button onClick={() => setModal(null)} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Cancel</button>
            <button onClick={() => deleteScenario(activeScenario.id)} className="px-4 py-2 bg-red-600 text-white rounded-lg font-medium">Discard sandbox</button>
          </div>
        </Modal>
      )}

      {/* Old Month Warning Modal */}
      {oldMonthWarning.show && oldMonthWarning.event && (
        <Modal title="⚠️ Editing Old Transaction" onClose={() => setOldMonthWarning({ show: false, event: null, item: null })}>
          <div className="p-4 space-y-4">
            <div className="p-4 bg-yellow-500/10 border border-yellow-500/30 rounded-lg">
              <div className="text-yellow-400 font-medium mb-2">
                You are about to edit a transaction from:
              </div>
              <div className="text-2xl font-bold text-white">
                {new Date(oldMonthWarning.event.instanceDate + 'T12:00:00').toLocaleDateString('en-US', { 
                  month: 'long', 
                  year: 'numeric',
                  day: 'numeric'
                })}
              </div>
              <div className="text-sm text-gray-400 mt-2">
                This is more than 3 months ago. Please confirm you want to edit this historical transaction.
              </div>
            </div>
            
            <div className="p-3 bg-gray-800 rounded-lg">
              <div className="text-sm text-gray-400">Transaction:</div>
              <div className="font-medium">{oldMonthWarning.event.name}</div>
              <div className="text-sm text-gray-500">{formatCurrency(oldMonthWarning.event.amount)}</div>
            </div>
            
            <div className="text-sm text-gray-500">
              Editing past transactions will affect all balance calculations from that point forward.
            </div>
          </div>
          
          <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
            <button 
              onClick={() => setOldMonthWarning({ show: false, event: null, item: null })} 
              className="px-4 py-2 bg-gray-800 text-white rounded-lg"
            >
              Cancel
            </button>
            <button
              onClick={confirmOldMonthEdit}
              className="px-4 py-2 bg-yellow-600 text-white rounded-lg font-medium"
            >
              Yes, Edit This Transaction
            </button>
          </div>
        </Modal>
      )}

      {/* Delete Recurring Item Modal */}
      {deleteConfirm && (
        <Modal title={`Remove ${deleteConfirm.item.name}?`} onClose={() => setDeleteConfirm(null)}>
          <div className="p-4 space-y-3">
            <div className="text-sm text-gray-300">
              This is a recurring {deleteConfirm.type}. Past occurrences are projections derived from this entry, so deleting it removes them from your history too.
            </div>
            <div className="text-sm text-gray-400">
              Choose how you want to remove it:
            </div>
          </div>
          <div className="p-4 pt-0 space-y-2">
            <button
              onClick={() => {
                if (deleteConfirm.type === 'expense') stopExpenseForward(deleteConfirm.item.id);
                else stopIncomeForward(deleteConfirm.item.id);
              }}
              className="w-full px-4 py-3 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-medium text-left"
            >
              <div>Stop going forward</div>
              <div className="text-xs text-blue-200 font-normal mt-0.5">Keeps history visible. Sets end date to today.</div>
            </button>
            <button
              onClick={() => {
                if (deleteConfirm.type === 'expense') deleteExpense(deleteConfirm.item.id);
                else deleteIncome(deleteConfirm.item.id);
                setDeleteConfirm(null);
              }}
              className="w-full px-4 py-3 bg-red-600/20 hover:bg-red-600/30 text-red-300 border border-red-500/30 rounded-lg font-medium text-left"
            >
              <div>Delete entirely</div>
              <div className="text-xs text-red-300/70 font-normal mt-0.5">Removes all past and future occurrences.</div>
            </button>
            <button
              onClick={() => setDeleteConfirm(null)}
              className="w-full px-4 py-3 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded-lg"
            >
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {review && entryKind && <ImpactReview draft={review} kind={entryKind} data={data} plan={budget} today={today}
        month={selectedMonth} scenario={activeScenario?.name} back={()=>setReview(null)} save={commitEntry}/>}
    </div>
  );
}
