'use client';

import { useMemo, useState } from 'react';
import type { CashFlowData, SavingsGoal } from '@/lib/types';
import type { EntryPlan } from '@/lib/entries';
import { availableTransfer, compareTransfer, later } from '@/lib/goalPlanning';
import { nthContributionAfter, requiredMonthlyFor, projectGoal } from '@/lib/goals';
import { cents, formatCurrency as money, shortDate, projectDays, summarizeMonths } from '@/lib/projection';
import { parseDate } from '@/lib/schedule';

export const readyLabel=(date:string|null)=>date?parseDate(date).toLocaleDateString('en-US',{month:'short',year:'numeric'}):'—';
interface CalculatorProps {
  data:CashFlowData;plan:EntryPlan;today:string;goal:SavingsGoal;
  children:(candidate:SavingsGoal,valid:boolean)=>React.ReactNode;
}

export default function GoalCalculator({data,plan,today,goal,children}:CalculatorProps) {
  const [mode,setMode]=useState<'amount'|'date'|'available'>(goal.planBy);
  const [amount,setAmount]=useState(String(goal.monthlyAmount||''));
  const [date,setDate]=useState(goal.targetDate??later(today,6));
  const enough=goal.targetAmount>0 && goal.savedSoFar>=goal.targetAmount;
  const canPlan=goal.targetAmount>0 && goal.targetAmount<=99999999 && goal.savedSoFar>=0 &&
    /^\d{4}-\d{2}-\d{2}$/.test(goal.startDate) && !enough;
  const first=canPlan?nthContributionAfter(goal,goal.savedAsOfDate>today?goal.savedAsOfDate:today,1):null;
  const required=canPlan && mode==='date' && date ? requiredMonthlyFor(goal,date,today):null;
  const available=useMemo(()=>canPlan && mode==='available'?availableTransfer(data,plan,goal,today):0,
    [canPlan,mode,data,plan,goal,today]);
  const monthly=mode==='available'?available:mode==='date'?required??0:Number(amount);
  const candidate={...goal,monthlyAmount:monthly,planBy:mode==='date'?'date' as const:'amount' as const,
    targetDate:mode==='date'?date:undefined};
  const valid=canPlan && monthly>0 && monthly<=99999999 && (mode!=='amount'||/^\d+(\.\d{1,2})?$/.test(amount)) && !!projectGoal(candidate,today).readyDate;
  const balance=Math.round((goal.targetAmount-goal.savedSoFar)*100)/100;
  const base=Math.min(balance,goal.monthlyAmount || Math.min(200,Math.max(1,Math.ceil(balance/12))));
  const comparisons=useMemo(()=>{
    if (!canPlan) return [];
    const amounts=[Math.max(1,Math.round(base/2)),base,Math.ceil(base*1.5),Math.ceil(base*2)].map(n=>Math.min(n,balance));
    if (valid && !amounts.includes(monthly)) amounts.push(monthly);
    return [...new Set(amounts)].sort((a,b)=>a-b).map(n=>compareTransfer(data,plan,goal,today,n));
  },[data,plan,goal,base,balance,canPlan,monthly,today,valid]);
  const current=useMemo(()=>summarizeMonths(projectDays(data,plan,today,later(today,12))),[data,plan,today]);
  const selected=comparisons.find(r=>r.amount===monthly);
  const start=selected?.first??comparisons.find(r=>r.first)?.first;
  const level=(value:number)=>value<data.floorThreshold?'negative':value<data.warningThreshold || value===data.floorThreshold?'caution':'';
  const margin=selected?.low ? (cents(selected.low.balance)-cents(data.floorThreshold))/100 : null;
  return <>
    {!enough && <>
      <h3>When can I buy it?</h3>
      <div className="group cf-methods">
        {(['amount','date','available'] as const).map((option,i)=><button key={option} type="button" aria-pressed={mode===option}
          onClick={()=>setMode(option)}>{['Monthly amount','Target date','Max at floor'][i]}</button>)}
      </div>
      {mode==='amount' && <label>Monthly transfer ($)<input type="number" step="0.01" min="0.01" inputMode="decimal" value={amount}
        onChange={e=>setAmount(e.target.value)} placeholder="Choose or enter an amount"/></label>}
      {mode==='date' && <label>Buy by<input type="date" value={date} min={today} onChange={e=>setDate(e.target.value)}/></label>}
      {mode==='available' && <p className="muted">Largest transfer that keeps daily closes at or above your {money(data.floorThreshold)} floor for 12 months, capped at the remaining goal.</p>}
      {valid && selected && <div className="cf-goal-result" aria-live="polite">
        <div className="between"><strong>{money(monthly)}/mo</strong><b>Ready {readyLabel(selected.ready)}</b></div>
        {first && <p className="muted">Next transfer · {parseDate(first).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'})}</p>}
        {selected.transferLow && <p>Low from first transfer · <b className={level(selected.transferLow.balance)}>{money(selected.transferLow.balance)}</b> on {shortDate(selected.transferLow.date)}</p>}
        {selected.low && margin!=null && <>
          {selected.low.date!==selected.transferLow?.date && <p className="muted">Full 12-month low · {money(selected.low.balance)} on {shortDate(selected.low.date)}</p>}
          <p className={level(selected.low.balance)||'muted'}>
            {margin===0?'At your floor · $0 cushion':money(Math.abs(margin))+(margin<0?' below floor':' above floor')}
            {selected.low.balance<data.warningThreshold && ' · Below '+money(data.warningThreshold)+' warning'}
          </p>
        </>}
      </div>}
      {canPlan && !valid && <p className="caution" role="status">{mode==='date'?'Choose a target after an available contribution date.':
        mode==='available'?'No qualifying transfer found within the next 12 months.':amount?'Choose a positive amount that reaches the goal within 50 years.':'Choose a monthly amount below.'}</p>}
      {comparisons.length>0 && <>
        <p className="muted">{start?'Checking lows from '+shortDate(start)+' through '+parseDate(later(today,12)).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'}):'No transfers in the next 12 months.'}</p>
        <div className="cf-compare">
        <div><span>Monthly</span><span>Ready</span><span>Checking low</span></div>
        {comparisons.map(r=><button type="button" key={r.amount} aria-pressed={r.amount===monthly}
          onClick={()=>{setMode('amount');setAmount(String(r.amount))}}>
          <span>{money(r.amount)}</span><span>{readyLabel(r.ready)}</span>
          <span className={r.transferLow?level(r.transferLow.balance):''}>{r.ready && r.transferLow?money(r.transferLow.balance):'—'}</span>
        </button>)}
      </div></>}
      {valid && selected && <details>
        <summary>Monthly checking lows</summary>
        <p className="muted">{shortDate(today)} through {shortDate(later(today,12))} next year</p>
        <div className="cf-compare">
          <div><span>Month</span><span>Current</span><span>Proposed</span></div>
          {selected.months.map((m,i)=><div key={m.year+'-'+m.month}>
            <span>{new Date(m.year,m.month,1).toLocaleDateString('en-US',{month:'short',year:'numeric'})}</span>
            <span>{money(current[i].lowest)}</span>
            <strong className={level(m.lowest)}>{money(m.lowest)}</strong>
          </div>)}
        </div>
      </details>}
    </>}
    {children(candidate,!!valid||enough)}
  </>;
}
