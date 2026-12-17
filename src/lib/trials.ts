import type { CashFlowData, Expense, SavingsGoal, Scenario } from './types';
import { projectGoal } from './goals';
import { anchorGoal, linkedGoal, planTransfers } from './goalPlanning';

export type Trial =
  | { kind: 'purchase'; name: string; amount: string; date: string }
  | { kind: 'goal'; goalId: string; amount: string; targetDate?:string };

type Plan = Pick<CashFlowData,'expenses'|'goals'|'incomes'>;

export function buildTrial(plan: Plan, trial: Trial | null, today: string, id: string): Plan {
  if (!trial || !(Number(trial.amount) > 0) || !Number.isFinite(Number(trial.amount))) return plan;
  const amount = Math.round(Number(trial.amount) * 100) / 100;
  if (!amount || amount > 99999999) return plan;
  if (trial.kind === 'purchase') {
    if (!trial.date || trial.date < today) return plan;
    const purchase: Expense = { id, name: trial.name.trim() || 'Purchase', amount, date: trial.date, frequency: 'once', category: 'other' };
    return { incomes: plan.incomes, goals: plan.goals, expenses: [...plan.expenses, purchase] };
  }
  const goal = plan.goals?.find(g => g.id === trial.goalId);
  if (!goal) return plan;
  const anchor=anchorGoal(goal,plan.expenses,today);
  if (projectGoal(anchor,today).isFunded) return plan;
  const next = { ...anchor, monthlyAmount:amount, planBy:trial.targetDate?'date' as const:'amount' as const, targetDate:trial.targetDate };
  return {
    incomes: plan.incomes, goals: plan.goals?.map(g => g.id === next.id ? next : g),
    expenses: planTransfers(next,plan.expenses,today,true,id)
  };
}

function linked(plan: Plan, id: string) {
  return plan.expenses.filter(e => e.goalId === id);
}

// Review and promote a goal and its expenses together so that a skip or loan
// cannot be applied without its corresponding savings plan.
export function goalChanges(reality: Plan, scenario: Scenario) {
  const before = new Map(reality.goals?.map(g => [g.id,g]));
  const after = new Map(scenario.goals?.map(g => [g.id,g]));
  return Array.from(new Set([...before.keys(), ...after.keys()])).flatMap(id => {
    const a = before.get(id), b = after.get(id);
    if (JSON.stringify([a,linked(reality,id)]) === JSON.stringify([b,linked(scenario,id)])) return [];
    const kind = !a ? 'added' as const : !b ? 'removed' as const : 'changed' as const;
    const details = b ? [b.monthlyAmount.toLocaleString('en-US',{style:'currency',currency:'USD'}) + ' monthly',
      linkedGoal(b,scenario.expenses) ? 'linked to budget' : 'outside budget',
      (b.skippedDates?.length ?? 0) + ' skipped'] : ['Remove goal and its linked expenses'];
    return [{ key: 'goal:'+id, id, name: (b ?? a)!.name, kind, type: 'goal' as const, details }];
  });
}

export function promoteGoal(reality: Plan, scenario: Scenario, id: string) {
  const replace = (items: SavingsGoal[] = []) => [
    ...items.filter(g => g.id !== id), ...(scenario.goals ?? []).filter(g => g.id === id)
  ];
  return {
    goals: replace(reality.goals),
    expenses: [...reality.expenses.filter(e => e.goalId !== id), ...linked(scenario,id)]
  };
}
