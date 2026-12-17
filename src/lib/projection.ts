import type { CashFlowData, DayData, DayEvent, Income, Expense } from './types';
import { formatDateStr, getDaysInMonth, getOccurrencesInMonth, monthKey, parseDate, MonthProjection } from './schedule';
import { addMonthsClamped } from './goals';

export type Budget = Pick<CashFlowData, 'incomes' | 'expenses'>;
export type LedgerDay = DayData & { date: string; opening:number; recordedOpening?: number; recordedPartial?: number; recorded?: number };
export const ranges = { '6m': 6, '1y': 12, '2y': 24, '5y': 60, '10y': 120, '15y': 180 };
const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
export const formatCurrency = (amount: number) => currency.format(amount);
export const shortDate = (s: string) => parseDate(s).toLocaleDateString('en-US', {month:'short', day:'numeric'});
export const cents = (n: number) => Math.round(n * 100);

// Identify a posting on the checkpoint date, even if its amount is corrected later.
export const postingId = (e:Pick<DayEvent,'type'|'id'|'originalDate'|'instanceDate'|'splitPart'|'paymentId'>) =>
  JSON.stringify([e.type,e.id,e.originalDate??e.instanceDate,e.splitPart??0,e.paymentId??'']);

export function netCents(events:DayEvent[],included?:string[]) {
  return events.reduce((total,e)=>e.isSkipped || (included && !included.includes(postingId(e)))
    ? total : total+(e.type==='income'?1:-1)*cents(e.amount),0);
}
export function offsetDay(s: string, days: number) {
  const d = parseDate(s);
  d.setDate(d.getDate() + days);
  return formatDateStr(d);
}

export function monthEnd(year: number, month: number) {
  return formatDateStr(new Date(year, month + 1, 0, 12));
}

// For a partial check, back out only the selected postings to derive the opening.
// The ledger can then apply the whole day once, including any pending entries.
// Start at the last known checkpoint before the window. Use cents for every sum.
export function projectDays(data: CashFlowData, budget: Budget, from: string, through: string): LedgerDay[] {
  const checks = new Map((data.checkpoints ?? []).map(c => [c.date, c]));
  let start = data.startingDate;
  let balance = cents(data.startingBalance);
  for (const c of checks.values()) {
    if (c.date < from && c.date >= start) {
      start = c.date;
      balance = cents(c.actualBalance);
    }
  }
  const days: LedgerDay[] = [];
  const d = parseDate(start);
  for (let year = d.getFullYear(), month = d.getMonth(); monthKey(year, month) <= through.slice(0, 7);) {
    const key = monthKey(year, month);
    const byDay: DayEvent[][] = Array.from({length: 32}, () => []);
    function collect(item: Income | Expense, type: DayEvent['type']) {
      for (const occ of getOccurrencesInMonth(item, year, month)) {
        byDay[occ.day].push({
          type, id: item.id, name: item.name + (occ.splitPart ? ' (' + occ.splitPart + '/2)' : ''),
          category: 'category' in item ? item.category : undefined, amount: cents(occ.amount) / 100,
          paymentId: occ.paymentId, instanceDate: occ.dateStr, originalDate: occ.originalDate,
          isSkipped: occ.isSkipped, isOverride: occ.isOverride, isSplit: occ.isSplit, splitPart: occ.splitPart
        });
      }
    }
    budget.incomes.forEach(item => collect(item, 'income'));
    budget.expenses.forEach(item => collect(item, 'expense'));
    const last = getDaysInMonth(year, month);
    for (let day = 1; day <= last; day++) {
      const date = key + '-' + String(day).padStart(2, '0');
      if (date < start) continue;
      if (date > through) return days;
      const checkpoint = checks.get(date);
      const events = byDay[day];
      if (checkpoint && checkpoint.timing !== 'closing') {
        balance = cents(checkpoint.actualBalance);
        if (checkpoint.timing==='partial') balance-=netCents(events,checkpoint.includedEntries??[]);
      }
      const opening = balance;
      for (const event of events) {
        balance += cents(event.amount) * (event.type === 'income' ? 1 : -1);
        event.runningBalance = balance / 100;
      }
      const change = (balance - opening) / 100;
      if (checkpoint?.timing === 'closing') balance = cents(checkpoint.actualBalance);
      if (date >= from) days.push({date, day, opening:opening/100, change, balance: balance / 100, events,
        recordedOpening: (checkpoint?.timing??'opening')==='opening' ? checkpoint?.actualBalance : undefined,
        recordedPartial: checkpoint?.timing==='partial' ? checkpoint.actualBalance : undefined,
        recorded: checkpoint?.timing === 'closing' ? checkpoint.actualBalance : undefined});
    }
    if (++month === 12) { month = 0; year++; }
  }
  return days;
}

export function summarizeMonths(days: LedgerDay[]): MonthProjection[] {
  const months: MonthProjection[] = [];
  let key = '';
  for (const day of days) {
    const k = day.date.slice(0, 7);
    if (key !== k) {
      key = k;
      const d = parseDate(day.date);
      months.push({year: d.getFullYear(), month: d.getMonth(), monthEnd: 0,
        lowest: day.balance, lowestDay: day.day, income: 0, expenses: 0});
    }
    const m = months[months.length - 1];
    if (day.balance < m.lowest) { m.lowest = day.balance; m.lowestDay = day.day; }
    m.monthEnd = day.balance;
    for (const e of day.events) {
      if (e.type === 'income') m.income = (cents(m.income) + cents(e.amount)) / 100;
      else m.expenses = (cents(m.expenses) + cents(e.amount)) / 100;
    }
  }
  return months;
}

export function forecast(data: CashFlowData, budget: Budget, today: string) {
  const end = addMonthsClamped(parseDate(today), 3);
  const target = formatDateStr(end);
  const days = projectDays(data, budget, today, monthEnd(end.getFullYear(), end.getMonth()));
  const window = days.filter(d => d.date <= target);
  const low = window.reduce<LedgerDay | undefined>((a,b) => !a || b.balance < a.balance ? b : a, undefined);
  return { days, target, today: days.find(d => d.date === today), low, end: window.at(-1)?.balance, months: summarizeMonths(days) };
}

export function checkpointHistory(data: CashFlowData) {
  const sorted = [...(data.checkpoints ?? [])].sort((a,b) => a.date.localeCompare(b.date));
  return sorted.map((c, i) => {
    const anchorDate = sorted[i - 1]?.date ?? data.startingDate;
    const prior = { ...data, checkpoints: sorted.slice(0, i) };
    const day = projectDays(prior, data, c.date, c.date)[0];
    const predicted = !day ? data.startingBalance : c.timing==='closing' ? day.balance :
      c.timing==='partial' ? (cents(day.opening)+netCents(day.events,c.includedEntries??[]))/100 : day.opening;
    const days = Math.max(1, Math.round((parseDate(c.date).getTime() - parseDate(anchorDate).getTime()) / 86400000));
    const drift = (cents(c.actualBalance) - cents(predicted)) / 100;
    return { ...c, predicted, drift, anchorDate, days };
  });
}
