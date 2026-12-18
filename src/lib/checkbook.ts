import type { CashFlowData, DayEvent, Expense, Income } from './types';
import { cents, forecast, LedgerDay, monthEnd, netCents, projectDays, type Budget } from './projection';
import { monthOf, type EntryPatch, type EntryPlan } from './entries';
import { formatDateStr, getOccurrencesInMonth, parseDate } from './schedule';
import { changeTransfer } from './goalPlanning';
import { syncGoalExpense } from './goals';

export type Clearances = Record<string,string[]>;
type Stored<T> = T & {clearedEntries?:string[]};
const owner = (event:DayEvent) => event.type+':'+event.id;

// A date change belongs to one posting, even when two checks share a day
// or only one part of a split is late. Preview and commit the same patch.
export function movePosting(plan:EntryPlan,event:DayEvent,to:string,today:string):EntryPatch|undefined {
  if (event.isSkipped || event.instanceDate===to || formatDateStr(parseDate(to))!==to) return;
  const item=(event.type==='income'?plan.incomes:plan.expenses).find(i=>i.id===event.id);
  if (!item) return;
  const originalDate=event.originalDate??event.instanceDate;
  const prior=item.overrides?.find(o=>o.originalDate===originalDate);
  const override=event.splitPart===2 && prior?.split
    ? {...prior,split:{...prior.split,secondDate:to}}
    : {...prior,originalDate,newDate:to};
  const restore=to===originalDate && !prior?.split && !prior?.note && prior?.newAmount==null;
  const goal='goalId' in item && item.goalId && (item.goalRole??'contribution')==='contribution'
    ? plan.goals?.find(g=>g.id===item.goalId) : undefined;
  let patch:EntryPatch;
  if (goal) {
    const next=changeTransfer(goal,plan.expenses,originalDate,restore?undefined:override);
    patch={goals:plan.goals?.map(g=>g.id===goal.id?next:g),expenses:syncGoalExpense(next,plan.expenses,today)};
  } else {
    function change<T extends Income|Expense>(entry:T):T {
      if (entry.id!==event.id) return entry;
      if (entry.frequency==='gig') return {...entry,scheduledPayments:entry.scheduledPayments?.map(p=>
        p.id===event.paymentId?{...p,date:to}:p)};
      if (entry.frequency==='once' && !prior) return {...entry,date:to};
      const overrides=(entry.overrides??[]).filter(o=>o.originalDate!==originalDate);
      if (!restore) overrides.push(override);
      return {...entry,overrides:overrides.length?overrides:undefined};
    }
    patch=event.type==='income'?{incomes:plan.incomes.map(change)}:{expenses:plan.expenses.map(change)};
  }
  // End dates, debt payoff and a completed savings schedule may suppress
  // a posting at its new date. Never turn a move into an accidental deletion.
  const moved=(patch.incomes??patch.expenses)?.find(i=>i.id===event.id);
  const {year,month}=monthOf(to);
  const landed=moved && getOccurrencesInMonth(moved,year,month).some(o=>
    !o.isSkipped && o.dateStr===to && o.splitPart===event.splitPart && o.paymentId===event.paymentId &&
    (item.frequency==='once' || item.frequency==='gig' || (o.originalDate??o.dateStr)===originalDate));
  return landed?patch:undefined;
}

// A moved, split or repriced payment needs a fresh review. Notes and other
// cosmetic edits do not invalidate the user's check.
export function occurrenceKey(event:DayEvent) {
  return JSON.stringify([event.originalDate??event.instanceDate,event.instanceDate,
    event.splitPart??0,event.paymentId??'',cents(event.amount)]);
}
export const cleared = (state:Clearances|undefined,event:DayEvent) =>
  !event.isSkipped && !!state?.[owner(event)]?.includes(occurrenceKey(event));

export function toggleClearance(state:Clearances={},event:DayEvent):Clearances {
  if (event.isSkipped) return state;
  const id=owner(event), key=occurrenceKey(event);
  const marks=state[id]??[];
  return {...state,[id]:marks.includes(key)?marks.filter(k=>k!==key):[...marks,key]};
}

// Only Reality owns check marks. Store them in its existing JSON columns and
// keep them out of scenario snapshots, schedule comparisons and projections.
export function unpackClearances(incomes:Stored<Income>[],expenses:Stored<Expense>[]) {
  const clearances:Clearances={};
  function unpack<T extends Income|Expense>(items:Stored<T>[],type:DayEvent['type']):T[] {
    return items.map(item=>{
      const {clearedEntries,...rest}=item;
      if (Array.isArray(clearedEntries)) clearances[type+':'+item.id]=clearedEntries;
      return rest as T;
    });
  }
  return {incomes:unpack(incomes,'income'),expenses:unpack(expenses,'expense'),clearances};
}

export function packClearances(data:CashFlowData) {
  function pack<T extends Income|Expense>(item:T,type:DayEvent['type']):Stored<T> {
    const marks=data.clearances?.[type+':'+item.id];
    return marks?.length?{...item,clearedEntries:marks}:item;
  }
  return {incomes:data.incomes.map(i=>pack(i,'income')),expenses:data.expenses.map(e=>pack(e,'expense'))};
}

export function checkbookTotals(days:LedgerDay[]) {
  if (!days.length) return null;
  const low=days.reduce((a,b)=>b.balance<a.balance?b:a);
  return {first:days[0],last:days[days.length-1],low};
}

export function outstandingForDay(events:DayEvent[],marks?:Clearances) {
  const pending=events.filter(e=>!e.isSkipped && !cleared(marks,e));
  const hidden=events.filter(e=>cleared(marks,e));
  return {pending,hidden,pendingNet:netCents(pending)/100,hiddenNet:netCents(hidden)/100};
}

export function paymentImpact(data:CashFlowData,before:Budget,after:Budget,today:string,from:string,to:string) {
  const a=forecast(data,before,today), b=forecast(data,after,today);
  const monthEnds=[...new Set([from.slice(0,7),to.slice(0,7)])].sort().map(key=>{
    const m=monthOf(key);
    const date=monthEnd(m.year,m.month);
    return {date,before:projectDays(data,before,date,date)[0]?.balance,after:projectDays(data,after,date,date)[0]?.balance};
  });
  return {oldLow:a.low,newLow:b.low,monthEnds,oldEnd:a.end,newEnd:b.end,target:b.target};
}
