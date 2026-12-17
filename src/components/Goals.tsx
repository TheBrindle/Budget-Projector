'use client';

import { useMemo, useState } from 'react';
import { anchorGoal, confirmed, goalStage, later, linkedGoal, plannedThisMonth } from '@/lib/goalPlanning';
import { financingTerms, projectGoal, upcomingContributions } from '@/lib/goals';
import { formatCurrency as money, shortDate } from '@/lib/projection';
import type { CashFlowData, SavingsGoal } from '@/lib/types';
import type { EntryPlan } from '@/lib/entries';
import type { Trial } from '@/lib/trials';
import { parseDate } from '@/lib/schedule';
import GoalCalculator, { readyLabel } from './GoalCalculator';
import Modal from './Modal';

type Props = {
  data:CashFlowData; plan:EntryPlan; today:string; trial:Trial|null;
  create:(wish:boolean)=>void;
  edit:(goal:SavingsGoal)=>void;
  remove:(goal:SavingsGoal)=>void;
  save:(goal:SavingsGoal,active:boolean)=>void;
  skip:(goal:SavingsGoal,date:string)=>void;
  tryAmount:(goal:SavingsGoal)=>void;
  showForecast:()=>void;
};

function UpdateSavings({goal,save,today,close}:{goal:SavingsGoal;save:(goal:SavingsGoal)=>void;today:string;close:()=>void}) {
  const actual=confirmed(goal);
  const [value,setValue]=useState(String(actual.amount));
  return <Modal title="Update saved balance" onClose={close}>
    <form className="cf-form" onSubmit={e=>{
      e.preventDefault();
      if (value && Number(value)>=0) save({...goal,savedSoFar:Number(value),savedAsOfDate:today,confirmedBalance:undefined});
    }}>
      <div><h3>{goal.name}</h3><p className="small">Last confirmed · {money(actual.amount)} on {actual.date}</p></div>
      <label>Saved as of {shortDate(today)} ($)<input type="number" min="0" max="99999999" required step="0.01"
        inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)}/></label>
      <p className="muted">Enter the total already set aside. This updates future transfers without making another withdrawal from checking.</p>
      <div className="actions"><button type="button" className="plain" onClick={close}>Cancel</button>
        <button className="plain solid">Confirm savings</button></div>
    </form>
  </Modal>;
}

function GoalCard({goal,props,expanded,open}:{goal:SavingsGoal;props:Props;expanded:boolean;open:()=>void}) {
  const {data,plan,today,trial,edit,remove,save,skip,tryAmount}=props;
  const stage=goalStage(goal,plan.expenses);
  const active=linkedGoal(goal,plan.expenses);
  const done=stage==='Funded';
  const actual=confirmed(goal);
  const [updating,setUpdating]=useState(false);
  const anchor=useMemo(()=>anchorGoal(goal,plan.expenses,today),[goal,plan.expenses,today]);
  const outlook=projectGoal(anchor,today);
  const terms=financingTerms(goal);
  const pct=Math.min(1,actual.amount/goal.targetAmount);
  const remaining=Math.max(0,goal.targetAmount-actual.amount);
  const target=later(today,3);
  const options=upcomingContributions(anchor,anchor.savedAsOfDate,8).filter(v=>!outlook.readyDate || v.date<=outlook.readyDate);
  const needsConfirmation=!done && outlook.isFunded;
  return <article id={'goal-'+goal.id} className="panel section cf-goal-card">
    <div className="between"><h3>{goal.name}</h3><b className="green">{Math.floor(pct*100)}%</b></div>
    <progress className="cf-progress" aria-label={goal.name+' confirmed'} max={1} value={pct}/>
    <div className="between"><strong>{money(actual.amount)} confirmed</strong><span className="muted">of {money(goal.targetAmount)}</span></div>
    <div className="cf-goal-facts">
      {!done && <span>Remaining<b>{money(remaining)}</b></span>}
      {active && !done && <span>Monthly<b>{money(goal.monthlyAmount)}</b></span>}
      {active && !done && <span>Projected ready<b>{needsConfirmation?'Check savings':readyLabel(outlook.readyDate)}</b></span>}
    </div>
    {needsConfirmation && <p className="caution">Planned transfers reach the target. Confirm your saved balance to mark this goal funded.</p>}
    {!trial && <div className="cf-goal-actions">
      <button className="plain" aria-expanded={expanded} onClick={open}>{expanded?'Close details':done?'View details':'Explore options'}</button>
      <button className="link" onClick={()=>edit(goal)}>Edit</button>
    </div>}
    {!trial && expanded && <div className="cf-goal-more">
      {goal.note && <p className="small">{goal.note}</p>}
      <div>
        <div className="up">Confirmed · {shortDate(actual.date)}<strong>{money(actual.amount)}</strong></div>
        <div className="up">Planned this month<strong>{money(plannedThisMonth(goal,plan.expenses,today))}</strong></div>
        <div className="up">Projected by {shortDate(target)}<strong>{money(active?projectGoal(anchor,target).savedToday:actual.amount)}</strong></div>
      </div>
      <button className="plain" onClick={()=>setUpdating(true)}>Update saved balance</button>
      {terms && <p className="small">After the down payment · {money(terms.payment)}/mo for {terms.termMonths} months on {money(terms.financed)} at {terms.apr}% APR.</p>}
      {!done && !needsConfirmation && <>
        <GoalCalculator data={data} plan={plan} today={today} goal={anchor}>
          {(candidate,valid)=><>
            <button className="plain solid" disabled={!valid} onClick={()=>save(candidate,true)}>
              {active?'Update plan':'Start saving'}{valid?' · '+money(candidate.monthlyAmount)+'/mo':''}
            </button>
            <button className="plain" disabled={!valid} onClick={()=>tryAmount(candidate)}>Try in forecast</button>
          </>}
        </GoalCalculator>
        {active && options.length>0 && <details>
          <summary>Skip or restore a transfer</summary>
          <div className="flex flex-wrap gap-2">
            {options.map(({date,skipped})=><button key={date} aria-pressed={skipped}
              className={'cf-transfer'+(skipped?' line-through':'')} onClick={()=>skip(goal,date)}>
              {parseDate(date).toLocaleDateString('en-US',{month:'short',year:'numeric'})}
            </button>)}
          </div>
          <p className="muted mt-2">Crossed-out months are skipped.</p>
        </details>}
      </>}
      {active && !done && <button className="link" onClick={()=>save({...goal,savedSoFar:actual.amount,savedAsOfDate:actual.date,confirmedBalance:undefined},false)}>Move to wish list</button>}
      <button className="negative" onClick={()=>remove(goal)}>Delete goal</button>
    </div>}
    {updating && <UpdateSavings goal={anchor} today={today} close={()=>setUpdating(false)} save={next=>{save(next,active);setUpdating(false)}}/>}
  </article>;
}

export default function Goals(props:Props) {
  const [expanded,setExpanded]=useState('');
  const {plan,trial}=props;
  const save=(goal:SavingsGoal,active:boolean)=>{
    props.save(goal,active);
    setExpanded('');
    requestAnimationFrame(()=>document.getElementById('goal-'+goal.id)?.scrollIntoView({block:'nearest'}));
  };
  return <div className="cf-goals space-y-3">
    <div className="between"><h2>Savings goals</h2>
      {!trial && <button className="plain solid" onClick={()=>props.create(false)}>+ Goal</button>}
    </div>
    {trial?.kind==='goal' && <button className="whatif" onClick={props.showForecast}>Review transfer trial · {money(Number(trial.amount))}/mo</button>}
    {(['Actively saving','Wish list','Funded'] as const).map(stage=>{
      const goals=(plan.goals??[]).filter(g=>goalStage(g,plan.expenses)===stage);
      if (stage==='Funded' && !goals.length) return null;
      return <section key={stage} className="space-y-2">
        <div className="between"><h3 className="cf-stage">{stage} · {goals.length}</h3>
          {stage==='Wish list' && !trial && <button className="link" onClick={()=>props.create(true)}>+ Wish</button>}
        </div>
        {!goals.length && <p className="muted">{stage==='Wish list'?'Keep ideas here until you’re ready to budget for them.':'Start saving to include transfers in your forecast.'}</p>}
        {goals.map(g=><GoalCard goal={g} key={g.id} props={{...props,save}} expanded={expanded===g.id} open={()=>setExpanded(expanded===g.id?'':g.id)}/>)}
      </section>;
    })}
  </div>;
}
