import { Expense, Income, isSkippedOverride } from './types';
import { getPeriodRate, getDailyRate, daysBetween, resolveInterestMethod } from './payoff';

export const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();

// Parse date string without timezone issues
export const parseDate = (dateStr: string): Date => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day, 12, 0, 0);
};

// Format date to YYYY-MM-DD
export const formatDateStr = (date: Date): string => {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

// 'YYYY-MM' key for a year/month pair. Zero-padded so keys sort as strings.
export const monthKey = (year: number, month: number) => `${year}-${String(month + 1).padStart(2, '0')}`;

interface OccurrenceInfo {
  paymentId?: string;
  day: number;
  dateStr: string;
  amount: number;
  isOverride: boolean;
  isSkipped?: boolean;
  isSplit?: boolean;
  splitPart?: 1 | 2;
  originalDate?: string;
}

// The schedule an item would follow on its own, before any balance/payoff
// tracking is applied. Handles frequency, overrides, splits and endDate.
const getRawOccurrencesInMonth = (item: Income | Expense, year: number, month: number): OccurrenceInfo[] => {
  const occurrences: OccurrenceInfo[] = [];
  const monthStart = new Date(year, month, 1);
  // End of the last day: occurrence dates are parsed at noon, so a midnight
  // monthEnd would drop anything landing on the final day of the month.
  const monthEnd = new Date(year, month + 1, 0, 23, 59, 59);
  const overrides = item.overrides || [];

  // Drop any occurrences past endDate (inclusive), then dedupe + sort.
  // endDate = "last date this recurring item occurs"; history before it stays.
  const finalize = (occs: OccurrenceInfo[]): OccurrenceInfo[] => {
    const filtered = item.endDate ? occs.filter(o => o.dateStr <= item.endDate!) : occs;
    const seen = new Set<string>();
    return filtered.filter(o => {
      const key = o.paymentId ?? [o.originalDate ?? o.dateStr, o.splitPart ?? 0].join('/');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).sort((a, b) => a.day - b.day);
  };

  // Helper to check if a date is overridden (moved or skipped)
  const getOverride = (dateStr: string) => overrides.find(o => o.originalDate === dateStr);

  // Helper to add occurrence (including skipped ones and splits)
  const addOccurrence = (date: Date, originalDateStr?: string) => {
    const dateStr = formatDateStr(date);
    const override = originalDateStr ? getOverride(originalDateStr) : getOverride(dateStr);

    if (override) {
      if (isSkippedOverride(override)) {
        // Skipped - show with $0 amount at original date
        if (date.getFullYear() === year && date.getMonth() === month) {
          occurrences.push({
            day: date.getDate(),
            dateStr,
            amount: 0,
            isOverride: true,
            isSkipped: true,
            originalDate: originalDateStr || dateStr
          });
        }
        return;
      }

      const newDate = parseDate(override.newDate!);

      // Check if this override has a split
      if (override.split) {
        const firstDate = newDate;
        const secondDate = parseDate(override.split.secondDate);

        // First payment
        if (firstDate.getFullYear() === year && firstDate.getMonth() === month) {
          occurrences.push({
            day: firstDate.getDate(),
            dateStr: override.newDate!,
            amount: override.split.firstAmount,
            isOverride: true,
            isSplit: true,
            splitPart: 1,
            originalDate: originalDateStr || dateStr
          });
        }

        // Second payment
        if (secondDate.getFullYear() === year && secondDate.getMonth() === month) {
          occurrences.push({
            day: secondDate.getDate(),
            dateStr: override.split.secondDate,
            amount: override.split.secondAmount,
            isOverride: true,
            isSplit: true,
            splitPart: 2,
            originalDate: originalDateStr || dateStr
          });
        }
      } else {
        // Regular override (no split)
        if (newDate.getFullYear() === year && newDate.getMonth() === month) {
          occurrences.push({
            day: newDate.getDate(),
            dateStr: override.newDate!,
            amount: override.newAmount ?? item.amount,
            isOverride: true,
            originalDate: originalDateStr || dateStr
          });
        }
      }
    } else if (date.getFullYear() === year && date.getMonth() === month) {
      occurrences.push({
        day: date.getDate(),
        dateStr,
        amount: item.amount,
        isOverride: false
      });
    }
  };

  // Check for overrides that move INTO this month from other months
  overrides.forEach(override => {
    if (override.newDate && !isSkippedOverride(override)) {
      const newDate = parseDate(override.newDate);
      const origDate = parseDate(override.originalDate);
      const isFromDifferentMonth = !(origDate.getFullYear() === year && origDate.getMonth() === month);

      if (isFromDifferentMonth) {
        // Check if this override has a split
        if (override.split) {
          const firstDate = newDate;
          const secondDate = parseDate(override.split.secondDate);

          // First payment moved into this month
          if (firstDate.getFullYear() === year && firstDate.getMonth() === month) {
            occurrences.push({
              day: firstDate.getDate(),
              dateStr: override.newDate,
              amount: override.split.firstAmount,
              isOverride: true,
              isSplit: true,
              splitPart: 1,
              originalDate: override.originalDate
            });
          }

          // Second payment in this month
          if (secondDate.getFullYear() === year && secondDate.getMonth() === month) {
            occurrences.push({
              day: secondDate.getDate(),
              dateStr: override.split.secondDate,
              amount: override.split.secondAmount,
              isOverride: true,
              isSplit: true,
              splitPart: 2,
              originalDate: override.originalDate
            });
          }
        } else {
          // Regular override moved into this month
          const split = (item as Expense).splitConfig;
          const part = split && origDate.getDate() === split.firstDay ? 1 : 2;
          const totalAmount = override.newAmount ?? (split ? (part === 1 ? split.firstAmount : split.secondAmount) : item.amount);
          if (newDate.getFullYear() === year && newDate.getMonth() === month) {
            occurrences.push({
              day: newDate.getDate(),
              dateStr: override.newDate,
              amount: totalAmount,
              ...(split ? { isSplit: true, splitPart: part } : {}),
              isOverride: true,
              originalDate: override.originalDate
            });
          }
        }
      }
    }
  });

  if (item.frequency === 'once') {
    const itemDate = parseDate(item.date!);
    addOccurrence(itemDate);
    return finalize(occurrences);
  }

  // Handle gig frequency - return only scheduled payments in this month
  if (item.frequency === 'gig') {
    const income = item as Income;
    const scheduledPayments = income.scheduledPayments || [];

    scheduledPayments.forEach(payment => {
      const paymentDate = parseDate(payment.date);
      if (paymentDate.getFullYear() === year && paymentDate.getMonth() === month) {
        occurrences.push({
          day: paymentDate.getDate(),
          dateStr: payment.date,
          paymentId: payment.id,
          amount: payment.amount,
          isOverride: false
        });
      }
    });

    return finalize(occurrences);
  }

  const start = parseDate(item.startDate || item.date!);
  const expense = item as Expense;

  // Handle split frequency separately (not part of payment plan frequencies)
  if (item.frequency === 'split') {
    const splitConfig = expense.splitConfig;
    if (splitConfig) {
      const monthsFromStart = (year - start.getFullYear()) * 12 + (month - start.getMonth());
      if (monthsFromStart >= 0) {
        const daysInMonth = getDaysInMonth(year, month);

        // First payment
        const firstDay = Math.min(splitConfig.firstDay, daysInMonth);
        const firstDateStr = formatDateStr(new Date(year, month, firstDay));
        const firstOverride = overrides.find(o => o.originalDate === firstDateStr);

        if (firstOverride) {
          if (isSkippedOverride(firstOverride)) {
            occurrences.push({
              day: firstDay,
              dateStr: firstDateStr,
              amount: 0,
              isOverride: true,
              isSkipped: true,
              isSplit: true,
              splitPart: 1,
              originalDate: firstDateStr
            });
          } else if (firstOverride.newDate) {
            const newDate = parseDate(firstOverride.newDate);
            if (newDate.getFullYear() === year && newDate.getMonth() === month) {
              occurrences.push({
                day: newDate.getDate(),
                dateStr: firstOverride.newDate,
                amount: firstOverride.newAmount ?? splitConfig.firstAmount,
                isOverride: true,
                isSplit: true,
                splitPart: 1,
                originalDate: firstDateStr
              });
            }
          }
        } else {
          occurrences.push({
            day: firstDay,
            dateStr: firstDateStr,
            amount: splitConfig.firstAmount,
            isOverride: false,
            isSplit: true,
            splitPart: 1
          });
        }

        // Second payment
        const secondDay = Math.min(splitConfig.secondDay, daysInMonth);
        const secondDateStr = formatDateStr(new Date(year, month, secondDay));
        const secondOverride = overrides.find(o => o.originalDate === secondDateStr);

        if (secondOverride) {
          if (isSkippedOverride(secondOverride)) {
            occurrences.push({
              day: secondDay,
              dateStr: secondDateStr,
              amount: 0,
              isOverride: true,
              isSkipped: true,
              isSplit: true,
              splitPart: 2,
              originalDate: secondDateStr
            });
          } else if (secondOverride.newDate) {
            const newDate = parseDate(secondOverride.newDate);
            if (newDate.getFullYear() === year && newDate.getMonth() === month) {
              occurrences.push({
                day: newDate.getDate(),
                dateStr: secondOverride.newDate,
                amount: secondOverride.newAmount ?? splitConfig.secondAmount,
                isOverride: true,
                isSplit: true,
                splitPart: 2,
                originalDate: secondDateStr
              });
            }
          }
        } else {
          occurrences.push({
            day: secondDay,
            dateStr: secondDateStr,
            amount: splitConfig.secondAmount,
            isOverride: false,
            isSplit: true,
            splitPart: 2
          });
        }
      }
    }
    return finalize(occurrences);
  }

  const freq = expense.paymentPlan?.frequency || item.frequency;
  const maxPayments = expense.paymentPlan?.paymentCount || Infinity;

  switch (freq) {
    case 'weekly': {
      let d = new Date(start); let count = 1;
      while (d < monthStart && count <= maxPayments) { d.setDate(d.getDate() + 7); count++; }
      while (d <= monthEnd && count <= maxPayments) {
        if (d >= monthStart) addOccurrence(new Date(d));
        d.setDate(d.getDate() + 7); count++;
      }
      break;
    }
    case 'biweekly': {
      let d = new Date(start); let count = 1;
      while (d < monthStart && count <= maxPayments) { d.setDate(d.getDate() + 14); count++; }
      while (d <= monthEnd && count <= maxPayments) {
        if (d >= monthStart) addOccurrence(new Date(d));
        d.setDate(d.getDate() + 14); count++;
      }
      break;
    }
    case 'semimonthly': {
      // For payment plans, use the secondDay from the plan; for incomes, use default logic
      const firstDay = start.getDate();
      const secondDay = expense.paymentPlan?.secondDay || (start.getDate() <= 15 ? 15 : 28);
      const daysInMonth = getDaysInMonth(year, month);

      // Check if we're within the payment plan duration (if applicable)
      const monthsFromStart = (year - start.getFullYear()) * 12 + (month - start.getMonth());
      const withinPlanDuration = maxPayments === Infinity || monthsFromStart < maxPayments;

      if (monthsFromStart >= 0 && withinPlanDuration) {
        // First payment of the month
        const actualFirstDay = Math.min(firstDay, daysInMonth);
        addOccurrence(new Date(year, month, actualFirstDay));

        // Second payment of the month
        const actualSecondDay = Math.min(secondDay, daysInMonth);
        if (actualSecondDay > actualFirstDay) {
          addOccurrence(new Date(year, month, actualSecondDay));
        }
      }
      break;
    }
    case 'bimonthly': {
      const dayOfMonth = Math.min(start.getDate(), getDaysInMonth(year, month));
      const monthsFromStart = (year - start.getFullYear()) * 12 + (month - start.getMonth());
      if (monthsFromStart >= 0 && monthsFromStart % 2 === 0) {
        if (maxPayments < Infinity) {
          const paymentNumber = monthsFromStart / 2;
          if (paymentNumber < maxPayments) addOccurrence(new Date(year, month, dayOfMonth));
        } else addOccurrence(new Date(year, month, dayOfMonth));
      }
      break;
    }
    case 'quarterly': {
      const dayOfMonth = Math.min(start.getDate(), getDaysInMonth(year, month));
      const monthsFromStart = (year - start.getFullYear()) * 12 + (month - start.getMonth());
      if (monthsFromStart >= 0 && monthsFromStart % 3 === 0) {
        if (maxPayments < Infinity) {
          const paymentNumber = monthsFromStart / 3;
          if (paymentNumber < maxPayments) addOccurrence(new Date(year, month, dayOfMonth));
        } else addOccurrence(new Date(year, month, dayOfMonth));
      }
      break;
    }
    default: {
      const dayOfMonth = Math.min(expense.contributionDay ?? start.getDate(), getDaysInMonth(year, month));
      const monthsFromStart = (year - start.getFullYear()) * 12 + (month - start.getMonth());
      if (monthsFromStart >= 0) {
        if (maxPayments < Infinity) {
          if (monthsFromStart < maxPayments) {
            addOccurrence(new Date(year, month, dayOfMonth));
          }
        } else {
          addOccurrence(new Date(year, month, dayOfMonth));
        }
      }
    }
  }

  return finalize(occurrences);
};

// ---------------------------------------------------------------------------
// Balance / payoff tracking
//
// Any expense can carry a `creditCard` block (balance + as-of date + APR). The
// schedule below amortizes that balance across the expense's own occurrences —
// whatever its frequency — so interest accrues each payment period, the final
// payment shrinks to whatever is left, and payments stop once it hits $0.
// ---------------------------------------------------------------------------

// One amortized payment: what left the account, and how it split.
interface LedgerEntry {
  date: string; // YYYY-MM-DD
  payment: number; // cash out of pocket, escrow included
  interest: number; // interest charged for the period ending on this date
  principal: number; // the part that reduced the balance
  balanceAfter: number;
}

interface BalanceSchedule {
  // 'YYYY-MM' -> amount actually paid for each raw occurrence that month.
  // null means the occurrence falls after payoff and should be dropped.
  months: Map<string, (number | null)[]>;
  // 'YYYY-MM' -> balance remaining at the end of that month
  endBalances: Map<string, number>;
  // Every payment the projection actually amortizes, oldest first — anything on or
  // before the as-of date is history and stays out. One ordered ledger answers
  // "balance on date X", "interest still to come" and "how many payments left"
  // without anyone re-deriving the amortization.
  ledger: LedgerEntry[];
  firstMonth: string; // month containing balanceAsOfDate; nothing before it is touched
  startBalance: number;
  paidOffDate: string | null; // date of the payment that cleared the balance
  neverPaysOff: boolean; // payments never exceed the interest charge
}

const MAX_SCHEDULE_MONTHS = 600; // 50 years — stops runaway projections

// Schedules are keyed on the expense object itself. Expenses are replaced (never
// mutated) on every edit, so a stale schedule can't outlive its expense.
const scheduleCache = new WeakMap<Expense, BalanceSchedule>();

const buildBalanceSchedule = (expense: Expense): BalanceSchedule => {
  const cc = expense.creditCard!;
  const asOf = cc.balanceAsOfDate || formatDateStr(new Date());
  const periodRate = getPeriodRate(cc.apr || 0, expense.frequency);
  const dailyRate = getDailyRate(cc.apr || 0);
  const method = resolveInterestMethod(cc.interestMethod, expense.category);
  // Escrow / taxes / insurance leave the bank account but never touch the balance.
  const escrow = Math.max(0, cc.escrowPortion || 0);
  const startBalance = Math.max(0, cc.currentBalance ?? cc.totalDebt ?? 0);

  const months = new Map<string, (number | null)[]>();
  const endBalances = new Map<string, number>();
  const ledger: LedgerEntry[] = [];
  // Daily compounding needs to know how long the money sat. The recorded balance
  // is the starting point, so the first stretch runs from the as-of date.
  let lastAccrual = asOf;

  const asOfDate = parseDate(asOf);
  let year = asOfDate.getFullYear();
  let month = asOfDate.getMonth();
  const firstMonth = monthKey(year, month);

  let balance = startBalance;
  let paidOffDate: string | null = null;
  let processed = 0;

  while (processed < MAX_SCHEDULE_MONTHS) {
    const key = monthKey(year, month);
    const raw = getRawOccurrencesInMonth(expense, year, month);

    const adjusted = raw.map(occ => {
      // On or before the as-of date this is history — the balance the user
      // recorded already reflects it, so leave the amount untouched.
      if (occ.dateStr <= asOf) return occ.amount;
      if (balance <= 0.005) return null; // paid off before this payment came due

      // Interest accrues even when a payment is skipped. Daily compounding uses
      // the real gap since the last payment, so a payment 3 days after the as-of
      // date isn't charged a whole month of interest.
      const before = balance;
      if (method === 'daily') {
        balance *= Math.pow(1 + dailyRate, daysBetween(lastAccrual, occ.dateStr));
      } else {
        balance += balance * periodRate;
      }
      const interest = balance - before;
      lastAccrual = occ.dateStr;

      // Only what's left after escrow pays the balance down.
      const principalDue = Math.max(0, occ.amount - escrow);
      const principal = occ.isSkipped ? 0 : Math.min(principalDue, balance);
      balance -= principal;
      if (balance <= 0.005) {
        balance = 0;
        paidOffDate = occ.dateStr;
      }
      // What actually leaves the account: principal plus the escrow that rode
      // along with it. Only the final payment differs from the full amount.
      const payment = occ.isSkipped ? 0 : principal + escrow;
      ledger.push({ date: occ.dateStr, payment, interest, principal, balanceAfter: balance });
      return payment;
    });

    months.set(key, adjusted);
    endBalances.set(key, balance);
    processed++;

    if (balance <= 0.005) break;
    // Nothing left to project once the series has ended.
    if (expense.endDate && monthKey(year, month) >= expense.endDate.substring(0, 7)) break;

    month++;
    if (month > 11) { month = 0; year++; }
  }

  return {
    months,
    endBalances,
    ledger,
    firstMonth,
    startBalance,
    paidOffDate,
    neverPaysOff: balance > 0.005,
  };
};

export const getBalanceSchedule = (expense: Expense): BalanceSchedule => {
  let schedule = scheduleCache.get(expense);
  if (!schedule) {
    schedule = buildBalanceSchedule(expense);
    scheduleCache.set(expense, schedule);
  }
  return schedule;
};

// Occurrences are asked for repeatedly — once per day of the month per item, and
// again for every month between the anchor and the view. Cache per item object;
// items are replaced (never mutated) on edit, so entries can't go stale.
const occurrenceCache = new WeakMap<Income | Expense, Map<string, OccurrenceInfo[]>>();

export const getOccurrencesInMonth = (item: Income | Expense, year: number, month: number): OccurrenceInfo[] => {
  const key = monthKey(year, month);
  let perItem = occurrenceCache.get(item);
  if (!perItem) {
    perItem = new Map();
    occurrenceCache.set(item, perItem);
  }
  const hit = perItem.get(key);
  if (hit) return hit;
  const computed = computeOccurrencesInMonth(item, year, month);
  perItem.set(key, computed);
  return computed;
};

const computeOccurrencesInMonth = (item: Income | Expense, year: number, month: number): OccurrenceInfo[] => {
  const raw = getRawOccurrencesInMonth(item, year, month);
  const expense = item as Expense;
  if (!expense.creditCard || raw.length === 0) return raw;

  const schedule = getBalanceSchedule(expense);
  const key = monthKey(year, month);

  // Before the balance was recorded these are historical payments — show them
  // as they were, so converting an existing expense never erases its history.
  if (key < schedule.firstMonth) return raw;

  const adjusted = schedule.months.get(key);
  // Past the end of the schedule: everything after payoff is gone; if the
  // balance never clears, payments simply continue.
  if (!adjusted) return schedule.paidOffDate ? [] : raw;

  const result: OccurrenceInfo[] = [];
  raw.forEach((occ, i) => {
    const amount = adjusted[i];
    if (amount === null || amount === undefined) return;
    result.push(amount === occ.amount ? occ : { ...occ, amount });
  });
  return result;
};

// Overrides are matched by the date an instance would naturally fall on. When the
// schedule moves — a new start date, a new frequency — an override can stop
// lining up with any real occurrence. That's not just dead data: one that moved
// an instance into another month keeps injecting a phantom payment there while
// the original instance quietly reappears. Drop the ones that no longer match.
export const pruneOrphanedOverrides = <T extends Income | Expense>(item: T): T => {
  const overrides = item.overrides;
  if (!overrides || overrides.length === 0) return item;

  const withoutOverrides = { ...item, overrides: undefined } as T;
  const kept = overrides.filter(override => {
    const date = parseDate(override.originalDate);
    return getRawOccurrencesInMonth(withoutOverrides, date.getFullYear(), date.getMonth())
      .some(occ => occ.dateStr === override.originalDate);
  });

  return kept.length === overrides.length ? item : ({ ...item, overrides: kept } as T);
};

// Balance remaining at the end of the given month.
export const getRemainingBalanceAtMonth = (expense: Expense, year: number, month: number): number => {
  if (!expense.creditCard) return 0;
  const schedule = getBalanceSchedule(expense);
  const key = monthKey(year, month);
  if (key < schedule.firstMonth) return schedule.startBalance;
  const end = schedule.endBalances.get(key);
  if (end !== undefined) return Math.max(0, end);
  // Past the schedule horizon.
  return schedule.paidOffDate ? 0 : schedule.startBalance;
};

export interface MonthProjection {
  year: number;
  month: number;
  monthEnd: number;
  lowest: number;
  lowestDay: number;
  income: number;
  expenses: number;
}
