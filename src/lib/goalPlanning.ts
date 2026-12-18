import { isSkippedOverride, type CashFlowData, type Expense, type SavingsGoal, type InstanceOverride } from './types';
import type { EntryPlan } from './entries';
import { addMonthsClamped, nthContributionAfter, projectGoal, syncGoalExpense } from './goals';
import { cents, projectDays, summarizeMonths } from './projection';
import { formatDateStr, getOccurrencesInMonth, parseDate } from './schedule';

export const confirmed = (goal:SavingsGoal) => goal.confirmedBalance ??
  {amount:goal.savedSoFar,date:goal.savedAsOfDate};
export const linkedGoal = (goal:SavingsGoal, expenses:Expense[]) =>
  expenses.some(e=>e.goalId===goal.id && e.goalRole!=='history');
export function goalStatus(goal:SavingsGoal,expenses:Expense[],today:string) {
  const anchor=anchorGoal(goal,expenses,today);
  const active=linkedGoal(goal,expenses);
  const stage=cents(anchor.savedSoFar)>=cents(goal.targetAmount)?'Funded':active?'Actively saving':'Wish list';
  return {goal,anchor,active,stage};
}
export const later = (today:string,months:number)=>formatDateStr(addMonthsClamped(parseDate(today),months));

// Older budgets kept one-off changes only on the linked expense. The automatic
// partial final payment is recalculated on each change to the plan.
function transferEdits(goal:SavingsGoal,expenses:Expense[]) {
  if (goal.transferEdits) return goal.transferEdits;
  const schedule=expenses.find(e=>e.goalId===goal.id && (e.goalRole??'contribution')==='contribution');
  return schedule?.overrides?.filter(o=>!isSkippedOverride(o) &&
    !(o.originalDate===schedule.endDate && o.newDate===o.originalDate && o.note?.startsWith('Last contribution toward ')));
}

export function changeTransfer(goal:SavingsGoal,expenses:Expense[],date:string,edit?:InstanceOverride):SavingsGoal {
  const skipped=(goal.skippedDates??[]).filter(d=>d!==date);
  const adjustments=(transferEdits(goal,expenses)??[]).filter(e=>e.originalDate!==date);
  if (edit) {
    if (isSkippedOverride(edit)) skipped.push(date);
    else adjustments.push(edit);
  }
  return {...goal,skippedDates:skipped.length?skipped.sort():undefined,transferEdits:adjustments};
}

// The last manual balance covers its entire day. Count the checkbook entries
// kept since then, including earlier rates, without needing a clearance mark.
// A wish without transfers never accrues savings simply because time passed.
function keptSavings(goal:SavingsGoal,expenses:Expense[],today:string) {
  const base=confirmed(goal);
  const transfers=expenses.filter(e=>e.goalId===goal.id && e.goalRole!=='payment' && e.category==='savings');
  if (!transfers.length || base.date>=today) return base.amount;
  const start=parseDate(base.date),end=parseDate(today);
  let saved=cents(base.amount);
  for (let d=new Date(start.getFullYear(),start.getMonth(),1); d<=end; d.setMonth(d.getMonth()+1)) {
    for (const item of transfers) {
      for (const occ of getOccurrencesInMonth(item,d.getFullYear(),d.getMonth())) {
        if (occ.dateStr>base.date && occ.dateStr<=today && !occ.isSkipped) saved+=cents(occ.amount);
      }
    }
  }
  return saved/100;
}

export function anchorGoal(goal:SavingsGoal, expenses:Expense[], today:string):SavingsGoal {
  const actual=confirmed(goal);
  const scheduled={...goal,transferEdits:transferEdits(goal,expenses)};
  const amount=keptSavings(goal,expenses,today);
  return {...scheduled,savedSoFar:amount,savedAsOfDate:goal.savedAsOfDate>today?goal.savedAsOfDate:today,
    confirmedBalance:actual};
}

// Existing payments through today still belong to the checkbook. A new rate
// or a savings confirmation only replaces the subsequent contributions.
export function planTransfers(goal:SavingsGoal,expenses:Expense[],today:string,active:boolean,transferId?:string) {
  const retained:Expense[]=[];
  for (const e of expenses) {
    if (e.goalId!==goal.id || e.goalRole==='history') { retained.push(e); continue; }
    if (e.goalRole==='payment' && active) { retained.push(e); continue; }
    if ((e.startDate && e.startDate<=today) || e.overrides?.some(o=>o.newDate && o.newDate<=today)) {
      retained.push({...e,endDate:e.endDate && e.endDate<today?e.endDate:today,goalRole:'history'});
    }
  }
  if (!active) return retained;
  const updated=syncGoalExpense(goal,retained,today);
  return updated.map(e=>e.goalId===goal.id && e.goalRole==='contribution' && transferId ? {...e,id:transferId}:e);
}

export function plannedThisMonth(goal:SavingsGoal,expenses:Expense[],today:string) {
  const d=parseDate(today);
  return expenses.filter(e=>e.goalId===goal.id && e.goalRole!=='payment' && e.category==='savings')
    .flatMap(e=>getOccurrencesInMonth(e,d.getFullYear(),d.getMonth()))
    .reduce((n,e)=>n+cents(e.amount),0)/100;
}

export function compareTransfer(data:CashFlowData,plan:EntryPlan,goal:SavingsGoal,today:string,amount:number) {
  const candidate={...goal,monthlyAmount:amount};
  const outlook=projectGoal(candidate,today);
  const expenses=planTransfers(candidate,plan.expenses,today,true);
  const days=projectDays(data,{incomes:plan.incomes,expenses},today,later(today,12));
  // The safety check includes every day. The comparison starts on the first
  // actual transfer, which may have been moved, skipped or delayed.
  const schedule=new Set(expenses.filter(e=>e.goalId===goal.id && e.goalRole==='contribution').map(e=>e.id));
  const first=days.find(d=>d.date>today && d.events.some(e=>e.type==='expense' && schedule.has(e.id) && !e.isSkipped && e.amount>0));
  let low:typeof first, transferLow:typeof first;
  for (const day of days) {
    if (!low || day.balance<low.balance) low=day;
    if (first && day.date>=first.date && (!transferLow || day.balance<transferLow.balance)) transferLow=day;
  }
  return {amount,ready:outlook.readyDate,low,first:first?.date,transferLow,months:summarizeMonths(days)};
}

export function availableTransfer(data:CashFlowData,plan:EntryPlan,goal:SavingsGoal,today:string) {
  const next=nthContributionAfter(goal,goal.savedAsOfDate>today?goal.savedAsOfDate:today,1);
  if (!next || next>later(today,12)) return 0;
  // Search in cents. A final partial transfer, skipped months and any loan
  // after the purchase use the same schedule as the checkbook.
  let lo=0,hi=Math.max(0,cents(goal.targetAmount)-cents(goal.savedSoFar));
  if (!Number.isSafeInteger(hi) || hi>9999999900) return 0;
  while (lo<hi) {
    const mid=Math.ceil((lo+hi)/2);
    const {low,ready}=compareTransfer(data,plan,goal,today,mid/100);
    if (!ready || (low && low.balance>=data.floorThreshold)) lo=mid;
    else hi=mid-1;
  }
  if (!lo) return 0;
  const best=compareTransfer(data,plan,goal,today,lo/100);
  return best.ready && best.low && best.low.balance>=data.floorThreshold?lo/100:0;
}
