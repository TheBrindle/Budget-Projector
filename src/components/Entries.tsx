'use client';

import { useMemo, useRef, useState } from 'react';
import type { CashFlowData, DayEvent, Expense, Income } from '@/lib/types';
import {
  EntryDraft, EntryKind, EntryPatch, EntryPlan, EntryRow, Month, entryImpact,
  entryRows, nextDue, keyOf, monthActivity, monthLabel, monthOf, moveMonth, paycheckOutlook
} from '@/lib/entries';
import { cents, formatCurrency as money, shortDate } from '@/lib/projection';
import { parseDate } from '@/lib/schedule';
import Modal from './Modal';
import { Icon } from './Planner';

const signed = (n:number) => (n>0?'+':n<0?'−':'') + money(Math.abs(n));
const fullDate = (date:string) => parseDate(date).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric'});
const sumRows = (rows:EntryRow[]) => rows.reduce((n,r)=>n+cents(r.amount),0)/100;
const incomeTypes = ['Regular income','Temporary & irregular'];
const categoryOf = (row:EntryRow) => row.events[0]?.category ?? (row.current as Expense).category;
const incomeType = ({current}:EntryRow) => ['gig','once'].includes(current.frequency)||current.endDate||(current as Income).variable ? 1 : 0;

export type Selection = {row:EntryRow; event?:DayEvent};
interface EntriesProps {
  kind:EntryKind;
  data:CashFlowData;
  plan:EntryPlan;
  today:string;
  month:Month;
  choose:(month:Month)=>void;
  categories:{value:string;label:string;color:string}[];
  labels:Record<string,string>;
  add:()=>void;
  open:(selection:Selection)=>void;
}

function MonthPicker({month,choose,today,data}:Pick<EntriesProps,'month'|'choose'|'today'|'data'>) {
  const start = data.startingDate.slice(0,7);
  const end = keyOf(moveMonth(monthOf(today),179));
  const current = today.slice(0,7);
  return <div className="cf-month-choice">
    <button aria-label="Previous month" disabled={keyOf(month)<=start} onClick={()=>choose(moveMonth(month,-1))}><Icon name="right"/></button>
    <div aria-live="polite"><strong>{monthLabel(month)}</strong>
      {keyOf(month)!==current && <button className="link" onClick={()=>choose(monthOf(today))}>This month</button>}
    </div>
    <button aria-label="Next month" disabled={keyOf(month)>=end} onClick={()=>choose(moveMonth(month,1))}><Icon name="right"/></button>
  </div>;
}

function Paydays({plan,today,data,choose,month}:Pick<EntriesProps,'plan'|'today'|'data'|'choose'|'month'>) {
  const check=data.checkpoints?.find(c=>c.date===today);
  const {next,extras}=useMemo(()=>paycheckOutlook(plan.incomes,today,data.startingDate,
    check?.timing==='closing',check?.timing==='partial'?check.includedEntries:undefined),
    [plan.incomes,today,data.startingDate,check]);
  if (!next && !extras.length) return null;
  return <div className="panel cf-paydays">
    {next && <div className="between">
      <div><h3>Next paycheck</h3><div className="muted">{next.name} · {fullDate(next.date)}</div></div>
      <strong className="green">{money(next.amount)}</strong>
    </div>}
    {extras.length>0 && <div className="cf-extra">
      <div className="muted">Extra biweekly paychecks · Next 12 months</div>
      <div className="flex gap-2 flex-wrap mt-1">
        {extras.map(e=><button key={keyOf(e.month)+e.key} onClick={()=>choose(e.month)}
          aria-pressed={keyOf(e.month)===keyOf(month)}>
          {monthLabel(e.month,true)} · {e.count} checks
          {new Set(extras.map(x=>x.key)).size>1 && <span> · {e.name}</span>}
        </button>)}
      </div>
    </div>}
  </div>;
}

function description(row:EntryRow,labels:Record<string,string>,today:string) {
  const {current:item,events}=row;
  const paid=events.filter(e=>!e.isSkipped);
  const inCurrentMonth = events[0]?.instanceDate.slice(0,7)===today.slice(0,7);
  const next=inCurrentMonth?nextDue(row,today):undefined;
  const skipped=events.length-paid.length;
  const parts=[labels[item.frequency]];
  if (paid.length>1) parts.push(paid.length+' entries');
  if (next) parts.push((item.frequency==='once'?'':'Next ')+shortDate(next));
  else if (paid.length) parts.push(shortDate(paid[0].instanceDate));
  if (skipped) parts.push(skipped===1?'Skipped '+shortDate(events.find(e=>e.isSkipped)!.instanceDate):skipped+' skipped');
  if (item.frequency==='gig' && !events.length) parts.push('No payments logged');
  if (!events.length && item.frequency!=='gig' && !item.endDate) {
    const date=item.date||item.startDate;
    if (date) parts.push((item.date?'':'From ')+fullDate(date));
  }
  if (item.endDate) parts.push((item.endDate<today?'Ended ':'Ends ')+fullDate(item.endDate));
  return parts.join(' · ').replace(/([A-Z][a-z]{2}) (\d{1,2})\b/g,'$1\u00A0$2');
}

export function Entries(props:EntriesProps) {
  const {kind,data,plan,today,month,choose,add,open,categories,labels}=props;
  const [byDate,setByDate]=useState(false);
  const [collapsed,setCollapsed]=useState<string[]>([]);
  const touch = useRef<{x:number;y:number}|null>(null);
  const income=kind==='income';
  const monthly=useMemo(()=>monthActivity(data,plan,month),[data,plan,month]);
  const rows=useMemo(()=>entryRows(income?plan.incomes:plan.expenses,monthly.events,kind),[income,kind,plan,monthly]);
  const listed=rows.filter(r=>r.events.length || r.current.frequency==='gig');
  const other=rows.filter(r=>!r.events.length && r.current.frequency!=='gig');
  const rowMap=new Map(rows.flatMap(r=>r.versions.map(item=>[item.id,r] as const)));
  const dated=monthly.events.filter(e=>e.type===kind);
  const sections=income ? incomeTypes.map((label,i)=>({key:label,label,rows:listed.filter(r=>incomeType(r)===i),color:''}))
    : categories.map(c=>({key:c.value,label:c.label,color:c.color,rows:listed.filter(r=> {
      const key=categoryOf(r);
      return c.value===(categories.some(cat=>cat.value===key)?key:'other');
    })}));
  function rowButton(row:EntryRow,inactive=false) {
    return <button className="cf-entry-row" key={row.key} onClick={()=>open({row})}>
      <span><b>{row.current.name}</b><small>{description(row,labels,today)}</small></span>
      <strong className={income && !inactive?'green':''}>{inactive?'':money(row.amount)}</strong><Icon name="right" size={16}/>
    </button>;
  }
  function swipe(x:number,y:number) {
    const start=touch.current;
    touch.current=null;
    if (!start) return;
    const dx=x-start.x;
    if (Math.abs(dx)<56 || Math.abs(dx)<1.6*Math.abs(y-start.y)) return;
    const m=moveMonth(month,dx<0?1:-1);
    if (keyOf(m)>=data.startingDate.slice(0,7) && keyOf(m)<=keyOf(moveMonth(monthOf(today),179))) choose(m);
  }
  return <div className="cf-entries space-y-3"
    onTouchStart={e=>{const p=e.touches[0];touch.current=e.touches.length===1?{x:p.clientX,y:p.clientY}:null}}
    onTouchCancel={()=>{touch.current=null}}
    onTouchEnd={e=>{const p=e.changedTouches[0];if(p) swipe(p.clientX,p.clientY)}}>
    <div className="between"><h2>{income?'Income':'Expenses'}</h2>
      <button className="plain solid" onClick={add}>{income?'+ Add income':'+ Add expense'}</button>
    </div>
    <section className="panel cf-month-summary">
      <MonthPicker {...props}/>
      <div className="cf-month-values">
        <div><span>Income</span><strong className="green">{money(monthly.income)}</strong></div>
        <div><span>Expenses</span><strong>{money(monthly.expenses)}</strong></div>
        <div><span>Monthly net</span><strong className={monthly.net<0?'negative':''}>{signed(monthly.net)}</strong></div>
      </div>
      {keyOf(month)===data.startingDate.slice(0,7) && !data.startingDate.endsWith('-01') &&
        <p className="muted text-center pb-2">Tracking starts {shortDate(data.startingDate)}</p>}
    </section>
    {income ? <Paydays {...props}/> : <div className="group picker">
      <button aria-pressed={!byDate} onClick={()=>setByDate(false)}>By category</button>
      <button aria-pressed={byDate} onClick={()=>setByDate(true)}>By due date</button>
    </div>}
    {(!listed.length || (byDate && !dated.length)) && <p className="small text-center py-4">
      No {income?'income':'expenses'} scheduled for {monthLabel(month)}.
    </p>}
    {byDate ? dated.length>0 && <section className="panel">
      {dated.map((e,i)=><button className="cf-entry-row dated" key={i} onClick={()=>open({row:rowMap.get(e.id)!,event:e})}>
        <span className="cf-day">{parseDate(e.instanceDate).getDate()}</span>
        <span><b>{e.name}</b><small>{categories.find(c=>c.value===e.category)?.label??'Other'}{e.isOverride && !e.isSkipped?' · Edited':''}</small></span>
        <strong className={e.isSkipped?'muted':''}>{e.isSkipped?'Skipped':money(e.amount)}</strong><Icon name="right" size={16}/>
      </button>)}
    </section> : sections.filter(s=>s.rows.length).map(section=>{
      const closed=collapsed.includes(section.key);
      return <section key={section.key} className="panel">
        <button className="cf-cat" aria-expanded={!closed}
          onClick={()=>setCollapsed(prev=>closed?prev.filter(k=>k!==section.key):[...prev,section.key])}>
          {section.color && <i className={section.color}/>}
          <span>{section.label}</span><strong>{money(sumRows(section.rows))}</strong>
          <Icon name={closed?'right':'down'} size={16}/>
        </button>
        {!closed && section.rows.map(r=>rowButton(r))}
      </section>;
    })}
    {other.length>0 && <details className="panel cf-other">
      <summary>Other schedules &amp; past entries ({other.length})</summary>
      {other.map(r=>rowButton(r,true))}
    </details>}
  </div>;
}

const choices = {
  income: [['income','Recurring income','Paychecks and regular deposits'],['income-once','One-time income','A refund, bonus or gift'],['gig-income','Gig income','Log payments as they come in']],
  expense: [['expense','Recurring expense','Bills, subscriptions and split payments'],['expense-once','One-time expense','A single purchase or payment'],['payment-plan','Payment plan','A fixed number of installments'],['credit-card','Credit card','Track a balance, interest and payments']]
};
export function AddEntry({kind,choose,close}:{kind:EntryKind;choose:(name:string)=>void;close:()=>void}) {
  return <Modal title={'Add '+kind} onClose={close}>
    {choices[kind].map(([id,label,note])=><button key={id} className="cf-entry-row" onClick={()=>choose(id)}>
      <span><b>{label}</b><small>{note}</small></span><Icon name="right" size={17}/>
    </button>)}
  </Modal>;
}

type SheetProps = {
  selection:Selection;
  kind:EntryKind;
  month:Month;
  today:string;
  labels:Record<string,string>;
  close:()=>void;
  edit:()=>void;
  remove:()=>void;
  resume:()=>void;
  balance:()=>void;
  goal:()=>void;
  history:React.ReactNode;
  debt?:{remaining:number;isPaidOff:boolean;payoffDate:string|null;neverPaysOff:boolean};
  occurrence:(e:DayEvent)=>void;
  payment:(payment?:NonNullable<Income['scheduledPayments']>[number])=>void;
  deletePayment:(id:string)=>void;
  clearPast:()=>void;
};

export function EntryActions(p:SheetProps) {
  const {row,event}=p.selection;
  const item=row.current;
  const expense='category' in item?item:undefined;
  const gig=item.frequency==='gig';
  const recurring=!gig && item.frequency!=='once';
  const active=event?[event]:row.events;
  const goalTransfer=expense?.goalId && (expense.goalRole??'contribution')==='contribution';
  const canTrack=expense && recurring && item.frequency!=='payment_plan' && (!expense.goalId||expense.goalRole==='payment');
  const past=keyOf(monthOf(p.today))+'-01';
  const payments=gig?[...(item.scheduledPayments??[])].sort((a,b)=>a.date.localeCompare(b.date)):[];
  return <Modal title={item.name} onClose={p.close}>
    <div className="cf-form cf-entry-actions">
      <div className="between">
        <span className="muted">{p.labels[item.frequency]} · {event?fullDate(event.instanceDate):monthLabel(p.month,true)}</span>
        <strong>{money(event?.amount??row.amount)}</strong>
      </div>
      {recurring && <div className="muted">
        {money(item.amount)} {item.frequency==='split'?'per month': 'scheduled'}{item.startDate && ' from '+fullDate(item.startDate)}
        {item.endDate && ' through '+fullDate(item.endDate)}
      </div>}
      {p.debt && <div className="panel p-3">
        <div className="between"><span>Month-end balance</span><strong>{money(p.debt.remaining)}</strong></div>
        <div className="small">{p.debt.isPaidOff?'Paid off':p.debt.neverPaysOff?'No payoff at this payment':'Projected payoff · '+p.debt.payoffDate}</div>
      </div>}
      {gig && <button className="plain solid" onClick={()=>p.payment()}>Log payment</button>}
      {expense?.goalId && <button className="plain" onClick={p.goal}>View savings goal</button>}
      <button className={gig?'plain':'plain solid'} onClick={p.edit}>
        {goalTransfer?'Edit savings plan':gig?'Edit gig source':recurring?'Edit schedule':'Edit '+p.kind}
      </button>
      {canTrack && <button className="plain" onClick={p.balance}>{expense.creditCard?'Update balance':'Track a balance'}</button>}
      {recurring && item.endDate && !expense?.goalId && <button className="plain" onClick={p.resume}>Remove end date</button>}
      {recurring && active.length>0 && <div>
        <h3>{event?'Selected entry':'This month’s entries'}</h3>
        {active.map((e,i)=><button className="cf-entry-row" key={i} onClick={()=>p.occurrence(e)}>
          <span><b>{fullDate(e.instanceDate)}</b><small>{e.isSkipped?'Restore payment':'Edit or skip'}{e.isSplit?' · Part '+e.splitPart:''}</small></span>
          <strong>{e.isSkipped?'Skipped':money(e.amount)}</strong><Icon name="right" size={16}/>
        </button>)}
      </div>}
      {gig && payments.length>0 && <div>
        <h3>Logged payments</h3>
        {payments.map(payment=><div className="up" key={payment.id}>
          <button className="flex-1 text-left" onClick={()=>p.payment(payment)}>
            <span className="block">{fullDate(payment.date)} · {money(payment.amount)}</span>
            <span className="muted">{payment.note && payment.note+' · '}Edit payment</span>
          </button>
          <button className="negative px-2" aria-label={'Remove payment on '+payment.date} onClick={()=>p.deletePayment(payment.id)}>Remove</button>
        </div>)}
        {payments.some(v=>v.date<past) && <button className="link" onClick={p.clearPast}>Clear payments before {monthLabel(monthOf(p.today))}</button>}
      </div>}
      {p.history}
      {!goalTransfer && <button className="negative" onClick={p.remove}>{recurring?'Stop or delete schedule':'Delete '+p.kind}</button>}
    </div>
  </Modal>;
}

type ReviewProps = Pick<EntriesProps,'kind'|'data'|'plan'|'today'|'month'> & {
  draft:EntryDraft;
  scenario?:string;
  save:(patch:EntryPatch,fork:boolean)=>void;
  back:()=>void;
};

export function ImpactReview({draft,kind,data,plan,today,month,scenario,save,back}:ReviewProps) {
  const {timing}=draft;
  const [effective,setEffective]=useState(timing?.effectiveFrom??'');
  const [history,setHistory]=useState(false);
  const invalid=timing && !history && (!effective||effective<today);
  const patch=useMemo(()=>timing && !history && !invalid ? timing.forward(effective) : draft.patch,
    [timing,history,invalid,effective,draft]);
  const result=useMemo(()=>entryImpact(data,plan,{...plan,...patch},month,today,kind),[data,plan,patch,month,today,kind]);
  const {oldLow,newLow,oldEnd,newEnd}=result;
  const lowChange=newLow && oldLow ? (cents(newLow.balance)-cents(oldLow.balance))/100 : null;
  const delta=oldEnd!=null && newEnd!=null ? (cents(newEnd)-cents(oldEnd))/100 : null;
  const threshold = newLow && (cents(newLow.balance)-cents(data.floorThreshold))/100;
  const label=kind==='income'?'income':'expenses';
  const originalItems: (Income|Expense)[]=kind==='income'?plan.incomes:plan.expenses;
  const editedItems=kind==='income'?draft.patch.incomes:draft.patch.expenses;
  const edited=editedItems?.find(item=>!originalItems.includes(item));
  const prior=edited && originalItems.find(item=>item.id===edited.id);
  return <Modal title="Review impact" onClose={back}>
    <div className="cf-form cf-impact">
      <div><h3>{draft.label}</h3>
        {edited?.frequency==='once' && edited.date && <p>{money(edited.amount)} · {fullDate(edited.date)}</p>}
        {edited && edited.frequency!=='once' && prior && edited.amount!==prior.amount &&
          <p>{money(prior.amount)} → {money(edited.amount)} per {kind==='income'?'deposit':'payment'}</p>}
        <p className="muted">Compared with {scenario ?? 'Reality'} · Unsaved</p>
      </div>
      {/^(Delete |Clear payment history|Remove payment)/.test(draft.label) &&
        <p className="caution">Saving removes these entries from the budget, including any past payments.</p>}
      {timing && <>
        <div className="group">
          <button aria-pressed={!history} onClick={()=>setHistory(false)}>Going forward</button>
          <button aria-pressed={history} onClick={()=>setHistory(true)}>All history</button>
        </div>
        {history?<p className="caution">This rewrites {timing.pastCount} past {timing.pastCount===1?'entry':'entries'} and can change past balances.</p>:
          <label>Effective from<input required type="date" min={today} value={effective} onChange={e=>setEffective(e.target.value)}/></label>}
      </>}
      {invalid?<p role="alert" className="negative">Choose today or a future date.</p>:<>
        <div aria-live="polite" className="panel p-3">
          {[result.selected,result.firstChange].map(m=>m && <div className="cf-comparison" key={keyOf(m.month)}>
            <span>{monthLabel(m.month,true)} {label}</span>
            <b>{signed(m.change)}</b>
            <small>{money(m.old)} → {money(m.updated)}</small>
          </div>)}
          <div className="cf-comparison">
            <span>3-month low</span>
            <b>{lowChange==null?'—':lowChange===0?'Unchanged':signed(lowChange)}</b>
            <small>{oldLow && money(oldLow.balance)+' on '+shortDate(oldLow.date)}{newLow && ' → '+money(newLow.balance)+' on '+shortDate(newLow.date)}</small>
          </div>
          <div className="cf-comparison">
            <span>In 3 months · {shortDate(result.target)}</span>
            <b className={delta!=null && delta>0?'green':''}>{delta!=null?signed(delta):'—'}</b>
            <small>{oldEnd!=null && newEnd!=null?money(oldEnd)+' → '+money(newEnd):'Outside your tracking period'}</small>
          </div>
        </div>
        {threshold!=null && <p className={threshold<0?'negative':'muted'}>{threshold===0?'At your floor':money(Math.abs(threshold))+(threshold<0?' below':' above')+' your floor'} at the lowest point.</p>}
        {scenario==null ? <>
          <button className="plain solid" onClick={()=>save(patch,false)}>Save to Reality</button>
          <button className="plain" onClick={()=>save(patch,true)}>Try in scenario</button>
          <p className="muted text-center">A new scenario keeps Reality unchanged.</p>
        </> : <button className="plain solid" onClick={()=>save(patch,false)}>Save to {scenario}</button>}
      </>}
      <button className="link" onClick={back}>Back</button>
    </div>
  </Modal>;
}
