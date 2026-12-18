import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CashFlowData, Expense, SavingsGoal } from '../src/lib/types';
import { cleared, checkbookTotals, movePosting, outstandingForDay, packClearances, paymentImpact, toggleClearance, unpackClearances } from '../src/lib/checkbook';
import { checkpointHistory, forecast, postingId, projectDays } from '../src/lib/projection';
import { anchorGoal, availableTransfer, changeTransfer, compareTransfer, confirmed, goalStatus, planTransfers, plannedThisMonth } from '../src/lib/goalPlanning';
import { projectGoal, requiredMonthlyFor, syncGoalExpense } from '../src/lib/goals';
import { buildTrial } from '../src/lib/trials';
import { paycheckOutlook } from '../src/lib/entries';

const today='2026-12-15';
const data:CashFlowData={startingDate:'2026-12-01',startingBalance:1000,warningThreshold:500,
  floorThreshold:100,incomes:[],expenses:[]};
const bill:Expense={id:'bill',name:'Power',category:'other',frequency:'once',date:today,amount:450};
const goal:SavingsGoal={id:'g',name:'Bike',targetAmount:1200,savedAsOfDate:today,savedSoFar:0,
  monthlyAmount:100,planBy:'amount',startDate:'2027-01-05'};

const checkDay:CashFlowData={...data,startingBalance:232.45,
  incomes:[{id:'pay',name:'Freelance',frequency:'once',date:today,amount:450}],
  expenses:[{...bill,amount:250}]};

test('the same bank figure gives distinct opening and closing comparisons',()=>{
  const check={id:'balance',date:today,actualBalance:229.95};
  const opening={...checkDay,checkpoints:[check]};
  const closing:CashFlowData={...checkDay,checkpoints:[{...check,timing:'closing'}]};
  assert.equal(checkpointHistory(opening)[0].drift,-2.50);
  assert.equal(checkpointHistory(closing)[0].drift,-202.50);
  assert.equal(forecast(opening,opening,today).end,429.95);
  assert.equal(forecast(closing,closing,today).end,229.95);
});

test('a partial check applies pending activity once across date windows, scenarios and clearance changes',()=>{
  const [pay,bill]=forecast(checkDay,checkDay,today).today!.events;
  const d:CashFlowData={...checkDay,checkpoints:[{id:'balance',date:today,timing:'partial',
    includedEntries:[postingId(pay)],actualBalance:680.12}]};
  const result=forecast(d,d,today);
  assert.equal(result.today?.opening,230.12);
  assert.equal(result.today?.recordedPartial,680.12);
  assert.equal(result.end,430.12);
  assert.equal(checkpointHistory(d)[0].predicted,682.45);
  assert.equal(checkpointHistory(d)[0].drift,-2.33);
  const marked={...d,clearances:toggleClearance(undefined,bill)};
  assert.equal(forecast(marked,marked,'2027-01-01').end,430.12);
  const trial=buildTrial(d,{kind:'purchase',name:'Tires',amount:'350',date:today},today,'trial');
  assert.equal(forecast(d,trial,today).end,80.12);
  assert.equal(forecast(d,d,today).end,430.12);
});

test('a partial check distinguishes same-day deposits with identical amounts',()=>{
  const gig:CashFlowData={...data,incomes:[{id:'gig',name:'Tips',frequency:'gig',amount:0,
    scheduledPayments:['a','b'].map(id=>({id,date:today,amount:35.33}))}]};
  const [a,b]=forecast(gig,gig,today).today!.events;
  assert.notEqual(postingId(a),postingId(b));
  gig.checkpoints=[{id:'check',date:today,actualBalance:1035.33,timing:'partial',includedEntries:[postingId(a)]}];
  assert.equal(forecast(gig,gig,today).end,1070.66);
});

test('next paycheck excludes only the deposits included in a partial check',()=>{
  const incomes:CashFlowData['incomes']=['a','b'].map(id=>({id,name:id,amount:400,startDate:today,frequency:'monthly'}));
  const [a,b]=forecast(data,{...data,incomes},today).today!.events;
  assert.equal(paycheckOutlook(incomes,today,data.startingDate,false,[postingId(a)]).next?.name,'b');
  assert.equal(paycheckOutlook(incomes,today,data.startingDate,false,[postingId(a),postingId(b)]).next?.date,'2027-01-15');
});

test('outstanding and cleared subtotals reconcile with the daily net and omit skipped entries',()=>{
  const day=forecast(checkDay,checkDay,today).today!;
  const [pay,expense]=day.events;
  const filtered=outstandingForDay([...day.events,{...pay,isSkipped:true}],toggleClearance(undefined,pay));
  assert.deepEqual(filtered.hidden,[pay]);
  assert.deepEqual(filtered.pending,[expense]);
  assert.equal(filtered.hiddenNet,450);
  assert.equal(filtered.pendingNet,-250);
  assert.equal(filtered.pendingNet+filtered.hiddenNet,day.change);
});

test('goals compare lows from the first actual transfer but retain the full-period floor check',()=>{
  const budget:CashFlowData={...data,startingBalance:432.45,
    incomes:[{id:'a',name:'Pay',frequency:'monthly',amount:2500,startDate:'2026-12-18'}]};
  const target={...goal,targetAmount:12000};
  const a=compareTransfer(budget,budget,target,today,200);
  const b=compareTransfer(budget,budget,target,today,800);
  assert.equal(a.low?.balance,432.45);
  assert.equal(b.low?.balance,432.45);
  assert.equal(a.transferLow?.balance,2732.45);
  assert.equal(b.transferLow?.balance,2132.45);
  const skip=compareTransfer(budget,budget,{...target,skippedDates:[goal.startDate]},today,800);
  assert.equal(skip.first,'2027-02-05');
  const delayed=compareTransfer(budget,budget,{...target,startDate:'2028-01-01'},today,800);
  assert.equal(delayed.transferLow,undefined);
  assert.equal(availableTransfer({...budget,startingBalance:98},budget,target,today),0);
});

test('day and month totals account for opening checks, scheduled activity and recorded closes',()=>{
  const d:CashFlowData={...data,expenses:[bill],checkpoints:[
    {id:'a',date:today,actualBalance:650},{id:'b',date:'2026-12-16',actualBalance:580,timing:'closing'}]};
  const days=projectDays(d,d,d.startingDate,'2026-12-31');
  const summary=checkbookTotals(days)!;
  assert.equal(summary.first.opening,1000);
  assert.equal(summary.low.date,today);
  assert.equal(summary.low.opening,650);
  assert.equal(summary.low.change,-450);
  assert.equal(summary.low.balance,200);
  assert.equal(days[15].opening,200);
  assert.equal(summary.last.balance,580);
});

test('clearing one installment round trips through the saved JSON without changing cash flow',()=>{
  const d:CashFlowData={...data,expenses:[{...bill,frequency:'monthly',startDate:today,overrides:[
    {originalDate:today,newDate:today,split:{firstAmount:225,secondAmount:225,secondDate:today}}]}]};
  const before=forecast(d,d,today);
  const [first,second]=before.today!.events;
  const marks=toggleClearance(undefined,first);
  const packed=JSON.parse(JSON.stringify(packClearances({...d,clearances:marks})));
  const restored={...d,...unpackClearances(packed.incomes,packed.expenses)};
  assert.ok(cleared(restored.clearances,first));
  assert.ok(!cleared(restored.clearances,second));
  assert.ok(!cleared(marks,{...first,amount:200}));
  assert.ok(!cleared(marks,{...first,instanceDate:'2026-12-18'}));
  assert.ok(!cleared(toggleClearance(marks,first),first));
  assert.deepEqual(restored.expenses,d.expenses);
  assert.deepEqual(forecast(restored,restored,today),before);
});

test('move preview uses both affected month ends and the same three-month window as Forecast',()=>{
  const before={...data,expenses:[bill]};
  const after={...data,expenses:[{...bill,date:'2027-01-05'}]};
  const preview=paymentImpact(data,before,after,today,today,'2027-01-05');
  assert.deepEqual(preview.monthEnds,[
    {date:'2026-12-31',before:550,after:1000},{date:'2027-01-31',before:550,after:550}]);
  assert.equal(preview.newLow?.date,'2027-01-05');
  assert.equal(preview.newEnd,forecast(data,after,today).end);
});

test('budget mode finds the largest cent that protects the floor, including a partial last transfer',()=>{
  assert.equal(availableTransfer(data,data,goal,today),75);
  assert.equal(compareTransfer(data,data,goal,today,75).low?.balance,100);
  assert.ok(compareTransfer(data,data,goal,today,75.01).low!.balance<100);
  assert.equal(availableTransfer(data,data,{...goal,targetAmount:800.03},today),800.03);
  assert.equal(availableTransfer({...data,startingBalance:50},data,goal,today),0);
  assert.equal(availableTransfer(data,data,{...goal,targetAmount:Infinity},today),0);
});

test('date mode and comparison table use the same skipped and partial transfers as Checkbook',()=>{
  const plan={...goal,targetAmount:350.33,skippedDates:['2027-02-05']};
  const amount=requiredMonthlyFor(plan,'2027-04-30',today)!;
  assert.equal(amount,116.78);
  const result=compareTransfer(data,data,plan,today,amount);
  assert.equal(result.ready,'2027-04-05');
  assert.deepEqual(result.months.slice(1,5).map(m=>m.expenses),[116.78,0,116.78,116.77]);
  assert.equal(result.low?.balance,649.67);
});

test('an old wish accrues nothing before activation and a trial leaves Reality unchanged',()=>{
  const wish={...goal,startDate:'2026-01-05',savedAsOfDate:'2026-01-01'};
  const d={...data,goals:[wish]};
  const trial=buildTrial(d,{kind:'goal',goalId:goal.id,amount:'100'},today,'trial');
  assert.equal(goalStatus(wish,d.expenses,today).stage,'Wish list');
  assert.equal(goalStatus(trial.goals![0],trial.expenses,today).stage,'Actively saving');
  assert.equal(trial.goals![0].savedSoFar,0);
  assert.equal(forecast(data,trial,today).end,700);
  assert.equal(forecast(data,d,today).end,1000);
});

test('keeping a transfer funds the goal on its date without a manual update or a second withdrawal',()=>{
  const saving={...goal,startDate:'2026-12-05',savedAsOfDate:data.startingDate,targetAmount:100};
  const expenses=syncGoalExpense(saving,[],data.startingDate);
  const anchored=anchorGoal(saving,expenses,today);
  assert.equal(projectGoal(anchored,today).isFunded,true);
  assert.equal(confirmed(anchored).amount,0);
  assert.equal(goalStatus(saving,expenses,'2026-12-04').stage,'Actively saving');
  assert.equal(goalStatus(saving,expenses,'2026-12-05').stage,'Funded');
  assert.equal(goalStatus(anchored,expenses,today).stage,'Funded');
  const actual={...saving,savedSoFar:100,savedAsOfDate:today};
  const done=planTransfers(actual,expenses,today,true);
  assert.equal(goalStatus(actual,done,today).stage,'Funded');
  assert.equal(plannedThisMonth(actual,done,today),100);
  assert.equal(forecast(data,{...data,expenses:done},today).end,900);
  const paused=planTransfers(saving,expenses,today,false);
  assert.equal(goalStatus(saving,paused,today).stage,'Funded');
  assert.equal(forecast(data,{...data,expenses:paused},today).end,900);
});

test('moving a kept transfer into the future backs it out until the new date and skips stay excluded',()=>{
  const saving={...goal,startDate:'2026-12-05',savedAsOfDate:data.startingDate,skippedDates:['2027-01-05']};
  const expenses=syncGoalExpense(saving,[],data.startingDate);
  const plan={...data,goals:[saving],expenses};
  const [event]=projectDays(data,plan,saving.startDate,saving.startDate)[0].events;
  const moved=movePosting(plan,event,'2027-01-06',today)!;
  const balance=(date:string)=>anchorGoal(moved.goals![0],moved.expenses!,date).savedSoFar;
  assert.equal(balance(today),0);
  assert.equal(balance('2027-01-05'),0);
  assert.equal(balance('2027-01-06'),100);
  const revised={...anchorGoal(moved.goals![0],moved.expenses!,'2027-01-06'),monthlyAmount:150};
  const updated=planTransfers(revised,moved.expenses!,'2027-01-06',true,'new');
  assert.equal(anchorGoal(revised,updated,'2027-02-05').savedSoFar,250);
  const corrected={...revised,savedAsOfDate:'2027-02-05',savedSoFar:210,confirmedBalance:undefined};
  assert.equal(anchorGoal(corrected,updated,'2027-03-05').savedSoFar,360);
});

test('quick moves preserve a split, other dates, notes and the original plan',()=>{
  const originalDate='2026-12-05';
  const edit={originalDate,newDate:'2026-12-07',note:'Part paid',split:{firstAmount:120,secondAmount:330,secondDate:'2026-12-11'}};
  const plan:CashFlowData={...data,expenses:[{...bill,frequency:'monthly',startDate:originalDate,overrides:[edit]}]};
  const [second]=projectDays(data,plan,'2026-12-11','2026-12-11')[0].events;
  const patch=movePosting(plan,second,'2027-01-05',today)!;
  assert.equal(edit.split.secondDate,'2026-12-11');
  assert.deepEqual(patch.expenses![0].overrides,[{...edit,split:{...edit.split,secondDate:'2027-01-05'}}]);
  const days=projectDays(data,{...plan,...patch},originalDate,'2027-01-05');
  assert.deepEqual(days.flatMap(d=>d.events).map(e=>e.amount),[120,330,450]);
  const ended={...plan,expenses:[{...plan.expenses[0],endDate:today}]};
  assert.equal(movePosting(ended,second,'2027-01-05',today),undefined);
});

test('quick moves relocate only the selected gig payment or one-time bill',()=>{
  const payments=['a','b'].map(id=>({id,date:today,amount:45}));
  const plan:CashFlowData={...data,incomes:[{id:'gig',name:'Side job',frequency:'gig',scheduledPayments:payments,amount:0}],expenses:[bill]};
  const [,second,once]=projectDays(data,plan,today,today)[0].events;
  const to='2026-12-16';
  assert.deepEqual(movePosting(plan,second,to,today)?.incomes?.[0].scheduledPayments?.map(p=>p.date),[today,to]);
  assert.deepEqual(movePosting(plan,once,to,today)?.expenses,[{...bill,date:to}]);
});

test('putting a payment back on its original day drops only its date change',()=>{
  const originalDate='2026-12-05';
  for (const detail of [{},{newAmount:290,note:'Actual bill'}]) {
    const edit={originalDate,newDate:today,...detail};
    const plan:CashFlowData={...data,expenses:[{...bill,frequency:'monthly',startDate:originalDate,overrides:[edit]}]};
    const [event]=projectDays(data,plan,today,today)[0].events;
    const moved=movePosting(plan,event,originalDate,today)!;
    assert.deepEqual(moved.expenses![0].overrides,detail.note?[{...edit,newDate:originalDate}]:undefined);
  }
});

test('a moved transfer survives a rate change and an unrelated skip, including when two land together',()=>{
  const originalDate='2027-01-05', newDate='2027-02-05';
  const moved=changeTransfer(goal,[],originalDate,{originalDate,newDate,newAmount:150});
  const active=syncGoalExpense(moved,[],today);
  const skipped=changeTransfer(moved,active,'2027-03-05',{originalDate:'2027-03-05',newDate:'SKIPPED'});
  const next={...anchorGoal(skipped,active,today),monthlyAmount:200};
  const plan={...data,expenses:planTransfers(next,active,today,true)};
  const outlook=projectGoal(next,today);
  const days=projectDays(data,plan,today,'2027-12-31');
  assert.equal(days.find(d=>d.date===originalDate)?.events.length,0);
  assert.deepEqual(days.find(d=>d.date===newDate)?.events.map(e=>e.amount).sort(),[150,200]);
  assert.equal(projectGoal(next,newDate).savedToday,350);
  assert.equal(outlook.readyDate,'2027-08-05');
  assert.equal(outlook.lastContribution,50);
  assert.equal(days.at(-1)?.balance,-200);
});

test('a confirmation between a scheduled date and the postponed transfer counts that transfer once',()=>{
  const start='2027-01-05',actual='2027-01-19';
  const moved=changeTransfer(goal,[],start,{originalDate:start,newDate:actual});
  const expenses=syncGoalExpense(moved,[],today);
  const check='2027-01-10';
  const anchored=anchorGoal(moved,expenses,check);
  assert.equal(anchored.savedSoFar,0);
  const updated=planTransfers(anchored,expenses,check,true,'next');
  assert.equal(plannedThisMonth(anchored,updated,check),100);
  assert.equal(projectGoal(anchored,actual).savedToday,100);
  assert.equal(projectDays(data,{...data,expenses:updated},actual,actual)[0].balance,900);
});

test('postponing the final contribution onto another due date cannot exceed the goal',()=>{
  const single={...goal,targetAmount:85};
  const moved=changeTransfer(single,[],goal.startDate,{originalDate:goal.startDate,newDate:'2027-02-05'});
  const expenses=syncGoalExpense(moved,[],today);
  assert.equal(plannedThisMonth(moved,expenses,'2027-02-01'),85);
  assert.equal(forecast(data,{...data,expenses},today).end,915);
});
