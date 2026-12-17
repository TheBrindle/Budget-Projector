import type { CashFlowData, DayEvent, Expense, Income } from './types';
import { cents, forecast, LedgerDay, monthEnd, netCents, projectDays, type Budget } from './projection';
import { monthOf } from './entries';

export type Clearances = Record<string,string[]>;
type Stored<T> = T & {clearedEntries?:string[]};
const owner = (event:DayEvent) => event.type+':'+event.id;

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
