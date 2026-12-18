import type { CashFlowData, DayEvent, Expense, Income } from './types';
import { monthKey, getOccurrencesInMonth } from './schedule';
import { Budget, cents, forecast, monthEnd, postingId, projectDays, summarizeMonths } from './projection';

export type Month = { year:number; month:number };
export type Entry = Income | Expense;
export type EntryKind = DayEvent['type'];
export type EntryPlan = Pick<CashFlowData,'incomes'|'expenses'|'goals'>;
export type EntryPatch = Partial<EntryPlan>;
export type EntryDraft = {
  label: string;
  patch: EntryPatch;
  timing?: {
    effectiveFrom:string;
    pastCount:number;
    forward:(date:string)=>EntryPatch;
  };
};

export const keyOf = (m:Month) => monthKey(m.year,m.month);
export const monthOf = (date:string) => ({year:Number(date.slice(0,4)),month:Number(date.slice(5,7))-1});
export function moveMonth(m:Month, step:number) {
  const d = new Date(m.year,m.month+step,1);
  return {year:d.getFullYear(),month:d.getMonth()};
}
export const monthLabel = (m:Month, short=false) =>
  new Date(m.year,m.month,1).toLocaleDateString('en-US',{month:short?'short':'long',year:'numeric'});

export function monthActivity(data:CashFlowData, plan:Budget, m:Month) {
  const days = projectDays(data,plan,keyOf(m)+'-01',monthEnd(m.year,m.month));
  const {income,expenses} = summarizeMonths(days)[0] ?? {income:0,expenses:0};
  return {income,expenses,net:(cents(income)-cents(expenses))/100,events:days.flatMap(d=>d.events)};
}

export const total = (events:DayEvent[]) => events.reduce((n,e)=>n+cents(e.amount),0)/100;
export interface ItemSeries<T extends Entry> {
  key:string;
  current:T;
  versions:T[];
}
export type EntryRow = ItemSeries<Entry> & {events:DayEvent[];amount:number};
function groupSeries(items:Entry[]):ItemSeries<Entry>[] {
  const groups = new Map<string,Entry[]>();
  for (const item of items) {
    const key = item.seriesId || item.id;
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(item);
  }
  return Array.from(groups,([key,versions])=>{
    versions.sort((a,b)=>(a.startDate||a.date||'').localeCompare(b.startDate||b.date||''));
    return {key,current:versions[versions.length-1],versions};
  });
}

export function entryRows(items:Entry[], events:DayEvent[], kind:EntryKind):EntryRow[] {
  const byId = new Map<string,DayEvent[]>();
  for (const e of events) {
    if (e.type !== kind) continue;
    if (!byId.has(e.id)) byId.set(e.id,[]);
    byId.get(e.id)!.push(e);
  }
  return groupSeries(items).map(({key,current,versions})=>{
    const entries = versions.flatMap(i=>byId.get(i.id)??[]).sort((a,b)=>a.instanceDate.localeCompare(b.instanceDate));
    return {key,current,versions,events:entries,amount:total(entries)};
  });
}

// Look past a bill already paid this month, including split and skipped dates.
export function nextDue(row:EntryRow,from:string) {
  const scheduled=row.events.find(e=>!e.isSkipped && e.instanceDate>=from);
  if (scheduled) return scheduled.instanceDate;
  if (row.current.frequency==='once' || !row.events.length) return undefined;
  const start=monthOf(from);
  for (let step=1;step<=12;step++) {
    const {year,month}=moveMonth(start,step);
    const dates=row.versions.flatMap(item=>getOccurrencesInMonth(item,year,month))
      .filter(occ=>!occ.isSkipped).map(occ=>occ.dateStr);
    if (dates.length) return dates.sort()[0];
  }
  return undefined;
}

// A split paycheck counts once per source. Use the posting date for display
// and the original occurrence for identity, even if two checks land together.
function paydays(incomes:Income[], month:Month, startingDate:string) {
  return incomes.flatMap(source=>{
    if (source.frequency==='gig'||source.frequency==='once'||source.variable) return [];
    return getOccurrencesInMonth(source,month.year,month.month)
      .filter(occ=>!occ.isSkipped && occ.amount>0 && occ.dateStr>=startingDate)
      .map(occ=>({source,occ}));
  }).sort((a,b)=>a.occ.dateStr.localeCompare(b.occ.dateStr));
}

export function paycheckOutlook(incomes:Income[], today:string, startingDate:string, todayClosed=false,posted:string[]=[],selected=monthOf(today)) {
  const start=monthOf(today);
  const months=[1,2].map(step=>{
    const month=moveMonth(selected,step);
    const groups=new Map<string,{name:string;checks:Map<string,string>;biweekly:boolean}>();
    for (const {source,occ} of paydays(incomes,month,startingDate)) {
      const key=source.seriesId||source.id;
      if (!groups.has(key)) groups.set(key,{name:source.name,checks:new Map(),biweekly:source.frequency==='biweekly'});
      const {checks}=groups.get(key)!;
      const original=occ.originalDate??occ.dateStr;
      if (!checks.has(original)) checks.set(original,occ.dateStr);
    }
    const sources=Array.from(groups,([key,{name,checks,biweekly}])=>({
      key,name,dates:Array.from(checks.values()),extra:biweekly && checks.size>=3
    }));
    return {month,sources};
  });
  let next: {name:string;amount:number;date:string} | undefined;
  for (let index=0;index<12 && !next;index++) {
    for (const {source,occ} of paydays(incomes,moveMonth(start,index),startingDate)) {
      if (occ.dateStr<today || (occ.dateStr===today && (todayClosed || posted.includes(
        postingId({...occ,type:'income',id:source.id,instanceDate:occ.dateStr}))))) continue;
      next={name:source.name,amount:occ.amount,date:occ.dateStr};
      break;
    }
  }
  return {next,months};
}

// A monthly sum must never read like the value of an individual check.
export function incomeRate(row:EntryRow) {
  const deposits=row.events.filter(e=>!e.isSkipped && e.amount>0);
  if (!deposits.length || deposits.some(e=>e.isSplit || cents(e.amount)!==cents(deposits[0].amount))) return;
  return deposits[0].amount;
}

export function entryImpact(data:CashFlowData,before:EntryPlan,after:EntryPlan,month:Month,today:string,kind:EntryKind) {
  const a=forecast(data,before,today);
  const b=forecast(data,after,today);
  const field=kind==='income'?'income':'expenses';
  const compare = (m:Month)=>{
    const old=monthActivity(data,before,m)[field], updated=monthActivity(data,after,m)[field];
    return {month:m,old,updated,change:(cents(updated)-cents(old))/100};
  };
  const selected=compare(month);
  // A recurring bill may already have cleared this month. Show the first
  // month that changes as well as the selected month in that case.
  let firstChange:ReturnType<typeof compare>|undefined;
  if (!selected.change) {
    for (const m of b.months) {
      if (keyOf(m)===keyOf(month)) continue;
      const original=a.months.find(v=>keyOf(v)===keyOf(m));
      if (original && cents(original[field])!==cents(m[field])) {
        firstChange=compare(m);
        break;
      }
    }
  }
  return {selected,firstChange,oldLow:a.low,newLow:b.low,oldEnd:a.end,newEnd:b.end,target:a.target};
}

// A rate change closes one version and starts another. They must move together.
const seriesKey = (item:Entry) => item.seriesId || item.id;
export function revisedSchedules(before:Entry[],after:Entry[]) {
  const result=new Map<string,{old:Entry;current:Entry}>();
  const originals = new Map(groupSeries(before).map(row=>[row.key,row]));
  for (const row of groupSeries(after)) {
    const prior=originals.get(row.key);
    if (!prior || (prior.versions.length<2 && row.versions.length<2)) continue;
    if (JSON.stringify(prior.versions)!==JSON.stringify(row.versions)) {
      result.set(row.key,{old:prior.current,current:row.current});
    }
  }
  return result;
}

export function replaceSchedule<T extends Entry>(before:T[],after:T[],key:string):T[] {
  const replacement=after.filter(item=>seriesKey(item)===key);
  const position=before.findIndex(item=>seriesKey(item)===key);
  if (position<0 || !replacement.length) return before;
  return before.flatMap((item,index)=>index===position?replacement:seriesKey(item)===key?[]:[item]);
}
