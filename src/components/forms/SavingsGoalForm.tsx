'use client';

import { useMemo, useState } from 'react';
import type { CashFlowData, SavingsGoal } from '@/lib/types';
import type { EntryPlan } from '@/lib/entries';
import { anchorGoal, confirmed, linkedGoal } from '@/lib/goalPlanning';
import { financingTerms } from '@/lib/goals';
import { formatCurrency as money, offsetDay } from '@/lib/projection';
import GoalCalculator from '../GoalCalculator';

type Props = {
  goal:SavingsGoal|null; data:CashFlowData; plan:EntryPlan; today:string; wish:boolean;
  onSave:(goal:SavingsGoal,active:boolean)=>void;
  onClose:()=>void;
};

export default function SavingsGoalForm({goal,data,plan,today,wish,onSave,onClose}:Props) {
  const [id]=useState(()=>goal?.id??crypto.randomUUID?.()??Date.now().toString());
  const [active,setActive]=useState(goal?linkedGoal(goal,plan.expenses):!wish);
  const actual=goal?confirmed(goal):{amount:0,date:today};
  const [name,setName]=useState(goal?.name??'');
  const [price,setPrice]=useState(goal?.targetAmount.toString()??'');
  const [saved,setSaved]=useState(String(actual.amount));
  const [start,setStart]=useState(goal?.startDate??offsetDay(today,1));
  const [note,setNote]=useState(goal?.note??'');
  const [financed,setFinanced]=useState(!!goal?.financing);
  const [total,setTotal]=useState(goal?.financing?.totalPrice.toString()??'');
  const [apr,setApr]=useState(String(goal?.financing?.apr??0));
  const [term,setTerm]=useState(String(goal?.financing?.termMonths??60));
  const anchor=useMemo(()=>goal?anchorGoal(goal,plan.expenses,today):null,[goal,plan.expenses,today]);
  const keepEstimate=active && anchor && Number(saved)===actual.amount;
  const draft: SavingsGoal={
    id,name:name.trim(),targetAmount:Number(price),startDate:start,note:note.trim()||undefined,
    savedSoFar:keepEstimate?anchor.savedSoFar:Number(saved),
    savedAsOfDate:keepEstimate?anchor.savedAsOfDate:Number(saved)===actual.amount?actual.date:today,
    confirmedBalance:keepEstimate?actual:undefined,monthlyAmount:goal?.monthlyAmount??0,
    transferEdits:active && start===goal?.startDate?anchor?.transferEdits:undefined,
    skippedDates:start===goal?.startDate?goal?.skippedDates:undefined,planBy:goal?.planBy??'amount',targetDate:goal?.targetDate,
    financing:financed?{totalPrice:Number(total),apr:Number(apr),termMonths:Number(term)}:undefined
  };
  const validMoney=(s:string)=>/^\d+(\.\d{1,2})?$/.test(s) && Number(s)<=99999999;
  const valid=draft.name && validMoney(price) && draft.targetAmount>0 && validMoney(saved) && /^\d{4}-\d{2}-\d{2}$/.test(start) &&
    (!active || !!goal || start>today) &&
    (!financed || (validMoney(total) && Number(total)>draft.targetAmount && apr!=='' && Number(apr)>=0 && Number(apr)<=100 &&
      Number.isInteger(Number(term)) && Number(term)>0 && Number(term)<=600));
  const terms=financingTerms(draft);
  const actions=(candidate:SavingsGoal,ok:boolean)=><div className="actions">
    <button className="plain" onClick={onClose}>Cancel</button>
    <button className="plain solid" disabled={!valid||!ok} onClick={()=>onSave(candidate,active)}>
      {active?goal?'Save plan':'Start saving':'Save to wish list'}
    </button>
  </div>;
  return <div className="cf-form">
    <div className="group">
      <button aria-pressed={active} onClick={()=>setActive(true)}>Actively saving</button>
      <button aria-pressed={!active} onClick={()=>setActive(false)}>Wish list</button>
    </div>
    <label>What are you saving for?<input value={name} onChange={e=>setName(e.target.value)} placeholder="e.g. New tires" maxLength={100}/></label>
    <div className="cf-fields">
      <label>{financed?'Down payment':'Price'} ($)<input type="number" inputMode="decimal" step="0.01" min="0.01" value={price} onChange={e=>setPrice(e.target.value)}/></label>
      <label>Confirmed ($)<input type="number" inputMode="decimal" step="0.01" min="0" value={saved} onChange={e=>setSaved(e.target.value)}/></label>
    </div>
    {active && <label>{goal?'Contribution start':'First contribution'}<input type="date" value={start}
      min={goal?undefined:offsetDay(today,1)} onChange={e=>setStart(e.target.value)}/></label>}
    {active && !goal && start && start<=today && <p className="caution">Include savings through today in Confirmed and choose a future contribution date.</p>}
    {active && goal && goal.startDate!==start && (!!goal.skippedDates?.length || !!anchor?.transferEdits?.length) &&
      <p className="caution">Changing the start date resets individual transfer edits and skips on the new schedule.</p>}
    <details open={financed||!!note}>
      <summary>Financing and notes</summary>
      <div className="cf-form !px-0">
        <label className="cf-finance"><input type="checkbox" checked={financed} onChange={e=>setFinanced(e.target.checked)}/>Finance the remainder</label>
        {financed && <>
          <label>Total price ($)<input type="number" step="0.01" value={total} onChange={e=>setTotal(e.target.value)}/></label>
          <div className="cf-fields">
            <label>APR (%)<input type="number" step="0.01" min="0" value={apr} onChange={e=>setApr(e.target.value)}/></label>
            <label>Term (months)<input type="number" min="1" value={term} onChange={e=>setTerm(e.target.value)}/></label>
          </div>
          <p className="muted">{terms?'Payments after purchase · '+money(terms.payment)+'/mo':'Enter a total price above the down payment and a term.'}</p>
        </>}
        <label>Note<input value={note} onChange={e=>setNote(e.target.value)}/></label>
      </div>
    </details>
    {active ? <GoalCalculator data={data} plan={plan} today={today} goal={draft}>{actions}</GoalCalculator> :
      <><p className="muted">Wish-list items have no future transfers or loan payments in the forecast.</p>{actions(draft,true)}</>}
  </div>;
}
