import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryImpact, entryRows, incomeRate, nextDue, monthActivity, paycheckOutlook, replaceSchedule, revisedSchedules, moveMonth } from '../src/lib/entries';
import type { CashFlowData, Expense, Income } from '../src/lib/types';

const today = '2026-12-15';
const dec = {year:2026, month:11};
const jan = moveMonth(dec, 1);
const pay:Income = {id:'p',name:'Paycheck',amount:2000.25,startDate:'2026-12-18',frequency:'biweekly'};
const rent:Expense = {id:'r',name:'Rent',category:'housing',amount:1000,frequency:'monthly',startDate:'2026-12-01'};
const data:CashFlowData = {
  startingDate:'2026-12-01',startingBalance:1100,warningThreshold:500,floorThreshold:100,
  incomes:[pay],expenses:[rent]
};

test('the selected month includes past activity and excludes skipped and moved amounts',()=>{
  const plan = {...data, expenses:[
    {...rent,overrides:[{originalDate:'2026-12-01',newDate:'2027-01-02'},{originalDate:'2027-01-01',newDate:'SKIPPED'}]},
    {...rent,id:'o',frequency:'once' as const,date:'2026-12-24',amount:35.29}
  ]};
  assert.equal(monthActivity(data,plan,dec).net,1964.96);
  const result=monthActivity(data,plan,jan);
  assert.equal(result.income,6000.75);
  assert.equal(result.expenses,1000);
  const [row]=entryRows(plan.expenses,result.events,'expense');
  assert.equal(row.events.length,2);
  assert.equal(row.amount,1000);
  assert.equal(row.events[0].isSkipped,true);
});

test('next paycheck omits variable deposits, one-offs and closed days',()=>{
  const incomes:Income[]=[{...pay,id:'a',variable:true,startDate:today},{...pay,id:'b',frequency:'once',date:today},pay];
  const result=paycheckOutlook(incomes,today,data.startingDate);
  assert.deepEqual(result.next,{date:'2026-12-18',name:'Paycheck',amount:2000.25});
  assert.deepEqual(result.months.map(e=>e.month),[jan,moveMonth(jan,1)]);
  assert.deepEqual(result.months.map(e=>e.sources[0].dates),[
    ['2027-01-01','2027-01-15','2027-01-29'],['2027-02-12','2027-02-26']
  ]);
  assert.equal(paycheckOutlook(incomes,'2026-12-18',data.startingDate,true).next?.date,'2027-01-01');
});

test('biweekly paydays count per source through raises and exclude skips',()=>{
  const source:Income[]=[
    {...pay,seriesId:'a',endDate:'2027-01-10'},
    {...pay,id:'p2',seriesId:'a',amount:2200,startDate:'2027-01-15'},
    {...pay,id:'p3',name:'Second job',overrides:[{originalDate:'2027-01-01',newDate:'SKIPPED'}]}
  ];
  const result=paycheckOutlook(source,today,data.startingDate);
  assert.deepEqual(result.months[0].sources.map(s=>[s.key,s.dates.length,s.extra]),[['a',3,true],['p3',2,false]]);
  assert.deepEqual(result.months[1].sources.map(s=>s.dates.length),[2,2]);
  const rows=entryRows(source,monthActivity(data,{...data,incomes:source},jan).events,'income');
  assert.equal(rows.length,2);
  assert.equal(rows[0].amount,6400.25);
  assert.equal(incomeRate(rows[0]),undefined);
  assert.equal(incomeRate(rows[1]),2000.25);
});

test('the per-check amount is independent of the total and a moved check keeps its identity',()=>{
  const incomes=[{...pay,amount:2300,overrides:[{originalDate:'2027-01-15',newDate:'2027-01-01'}]}];
  const preview=paycheckOutlook(incomes,today,data.startingDate);
  assert.deepEqual(preview.months[0].sources[0].dates,['2027-01-01','2027-01-01','2027-01-29']);
  const [row]=entryRows(incomes,monthActivity(data,{...data,incomes},moveMonth(jan,1)).events,'income');
  assert.equal(incomeRate(row),2300);
  assert.equal(row.amount,4600);
});

test('reviewing a future rate shows the first affected month and three-month net impact',()=>{
  const updated=[{...rent,seriesId:'r',endDate:'2026-12-31'},{...rent,id:'r2',seriesId:'r',amount:1163,startDate:'2027-01-01'}];
  const impact=entryImpact(data,data,{...data,expenses:updated},dec,today,'expense');
  assert.equal(impact.selected.change,0);
  assert.equal(impact.firstChange?.change,163);
  assert.equal(impact.firstChange?.month.month,0);
  assert.equal(impact.newEnd!-impact.oldEnd!,-489);
  assert.equal(data.expenses.length,1);
});

test('a versioned rate change is one operation and leaves unrelated schedules intact',()=>{
  const other={...rent,id:'other',name:'Other'};
  const before=[rent,other];
  const after=[{...rent,seriesId:'r',endDate:'2026-12-31'}, {...rent,seriesId:'r',id:'new',startDate:'2027-01-01',amount:1200}, {...other,amount:2}];
  const changes=revisedSchedules(before,after);
  assert.deepEqual([...changes.keys()],['r']);
  const committed=replaceSchedule(before,after,'r');
  assert.deepEqual(committed,[after[0],after[1],other]);
  assert.equal(revisedSchedules(committed,after).size,0);
  assert.equal(before[0].endDate,undefined);
});

test('the next bill after a past installment skips a paused month',()=>{
  const expenses: Expense[]=[{...rent,overrides:[{originalDate:'2027-01-01',newDate:'SKIPPED'}]}];
  const [row]=entryRows(expenses,monthActivity(data,{incomes:[],expenses},dec).events,'expense');
  assert.equal(nextDue(row,today),'2027-02-01');
});
