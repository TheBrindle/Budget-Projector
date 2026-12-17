import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CashFlowData, Expense, SavingsGoal, Scenario } from '../src/lib/types';
import { checkpointHistory, forecast, projectDays } from '../src/lib/projection';
import { projectGoal, syncGoalExpense } from '../src/lib/goals';
import { buildTrial, goalChanges, promoteGoal } from '../src/lib/trials';
import { decodeBudget } from '../src/lib/useBudget';

const today = '2026-12-15';
const budget = (patch: Partial<CashFlowData> = {}): CashFlowData => ({
  startingBalance: 5000, startingDate: today, warningThreshold: 500, floorThreshold: 100,
  incomes: [], expenses: [], ...patch,
});
const rent: Expense = {id: 'r', name: 'Rent', amount: 1500, frequency: 'monthly', startDate: '2027-01-01', category: 'housing'};
const goal: SavingsGoal = {
  id: 'car', name: 'Car', targetAmount: 2000, savedSoFar: 200, savedAsOfDate: '2026-10-15',
  monthlyAmount: 100, startDate: '2026-11-01', planBy: 'amount'
};

test('moving January rent onto February rent keeps both payments and the same final balance', () => {
  const original = budget({expenses: [rent]});
  const moved = budget({expenses: [{...rent, overrides: [{originalDate: '2027-01-01', newDate: '2027-02-01'}]}]});
  const result = forecast(moved, moved, today);
  assert.equal(result.months[1].expenses, 0);
  assert.equal(result.months[2].expenses, 3000);
  assert.equal(result.days.find(d => d.date === '2027-02-01')?.events.length, 2);
  assert.equal(result.end, forecast(original, original, today).end);
});

test('identical gig payments and two equal split installments on one date stay distinct', () => {
  const date = '2027-01-01';
  const plan = budget({
    incomes: [{id:'gig', name:'Tips', amount:0, frequency:'gig',
      scheduledPayments:['a','b'].map(id => ({id, date, amount:52.24}))}],
    expenses:[{...rent, overrides:[{originalDate:date, newDate:date, split:{firstAmount:750, secondAmount:750, secondDate:date}}]}],
  });
  const [day] = projectDays(plan,plan,date,date);
  assert.equal(day.events.length, 4);
  assert.equal(day.balance, 3604.48);
});

test('legacy checks open the day and closing checks do not apply the same activity twice', () => {
  const record = {id:'b', date:today, actualBalance:1000};
  const plan = budget({
    incomes: [{id:'i', name:'Pay', frequency:'once', date:today, amount:450}],
    expenses:[{...rent, frequency:'once', date:today, amount:250}],
    checkpoints:[record]
  });
  assert.equal(forecast(plan,plan,today).today?.balance, 1200);
  assert.equal(forecast(plan,plan,today).today?.recordedOpening,1000);
  assert.equal(checkpointHistory(plan)[0].predicted, 5000);
  plan.checkpoints = [{...record, timing:'closing'}];
  assert.equal(checkpointHistory(plan)[0].predicted, 5200);
  assert.equal(forecast(plan,plan,today).today?.balance, 1000);
  assert.equal(forecast(plan,plan,'2026-12-16').end, 1000);
});

test('low excludes past days and late bills after the three-month cutoff, month rows include the full last month', () => {
  const data = budget({
    startingBalance: 20, startingDate:'2026-12-01',
    incomes:[{id:'i', name:'Pay', frequency:'once', date:today, amount:900}],
    expenses:[{...rent, frequency:'once', date:'2027-03-16'}]
  });
  const f = forecast(data,data,today);
  assert.equal(f.target,'2027-03-15');
  assert.equal(f.low?.balance,920);
  assert.equal(f.end,920);
  assert.equal(f.months[3].monthEnd,-580);
  assert.equal(forecast(data,data,'2027-11-30').target,'2028-02-29');
  assert.equal(forecast(data,data,'2028-11-30').target,'2029-02-28');
});

test('waiting for payday changes the lowest balance but leaves the same three-month total', () => {
  const data = budget({startingBalance:500, incomes:[{id:'i',name:'Pay',amount:800,frequency:'once',date:'2026-12-18'}]});
  const tryOn = (date:string) => forecast(data,buildTrial(data,{kind:'purchase',name:'Tires',amount:'350',date},today,'t'),today);
  const early = tryOn('2026-12-17'), late = tryOn('2026-12-19');
  assert.equal(early.low?.balance,150);
  assert.equal(late.low?.balance,500);
  assert.equal(early.end,late.end);
  assert.equal(late.end,950);
  assert.equal(data.expenses.length,0);
  assert.equal(forecast(data,data,today).end,1300);
});

test('a trial amount preserves previous transfers and only changes future savings', () => {
  const data = budget({startingDate:'2026-10-15', goals:[goal], expenses:syncGoalExpense(goal,[],today)});
  const draft = buildTrial(data,{kind:'goal',goalId:'car',amount:'250'},today,'t');
  assert.equal(projectGoal(draft.goals![0],today).savedToday,400);
  assert.equal(forecast(data,draft,today).today?.balance,4800);
  assert.equal(forecast(data,draft,today).end,4050);
  assert.equal(forecast(data,data,today).end,4500);
  assert.equal(data.goals![0].monthlyAmount,100);
});

test('skipping the first contribution affects only the scenario until promoted', () => {
  const base = {...goal, savedAsOfDate:today, startDate:'2027-01-01'};
  const data = budget({goals:[base], expenses:[rent,...syncGoalExpense(base,[],today)]});
  const skipped = {...base, skippedDates:['2027-01-01']};
  const scenario:Scenario = {id:'s',name:'Wait',createdAt:today,goals:[skipped],incomes:[],
    expenses:syncGoalExpense(skipped,data.expenses,today)};
  assert.equal(forecast(data,scenario,today).months[1].expenses,1500);
  assert.equal(forecast(data,data,today).months[1].expenses,1600);
  assert.equal(goalChanges(data,scenario).length,1);
  const next = {...data,...promoteGoal(data,scenario,goal.id)};
  assert.equal(goalChanges(next,scenario).length,0);
  assert.equal(forecast(next,next,today).months[1].expenses,1500);
  assert.equal(data.goals![0].skippedDates, undefined);
});

test('saved zero thresholds and older scenarios survive decoding, incomplete reads fail closed', () => {
  const row = {id:'d', user_id:'u', updated_at:'2026-12-15T00:00:00Z', starting_date:today, starting_balance:'0.00',
    warning_threshold:0,floor_threshold:0,incomes:[],expenses:[],checkpoints:[],goals:[goal],
    scenarios:[{id:'s',name:'Test',createdAt:today,expenses:[],incomes:[]}]};
  const restored = decodeBudget(row);
  assert.equal(restored.floorThreshold,0);
  assert.equal(restored.warningThreshold,0);
  assert.deepEqual(restored.scenarios![0].goals,[goal]);
  assert.throws(() => decodeBudget({...row, goals:null}));
  assert.throws(() => decodeBudget({...row, updated_at:null}));
});

test('a transfer due on the 31st returns to the 31st after February and stops at the exact target', () => {
  const jan = '2027-01-31';
  const monthEndGoal = {...goal, startDate:jan, savedAsOfDate:jan, targetAmount:350};
  const data = budget({startingDate:jan, expenses:syncGoalExpense(monthEndGoal,[],jan)});
  const days = projectDays(data,data,jan,'2027-04-30').filter(d => d.events.length);
  assert.deepEqual(days.map(d => [d.date, d.change]), [['2027-02-28',-100],['2027-03-31',-50]]);
});
