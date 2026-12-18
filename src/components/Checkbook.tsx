'use client';

import { useMemo, useRef, useState } from 'react';
import type { CashFlowData, DayEvent } from '@/lib/types';
import { checkbookTotals, cleared, movePosting, occurrenceKey, outstandingForDay, paymentImpact } from '@/lib/checkbook';
import { Budget, formatCurrency as money, monthEnd, offsetDay, projectDays, ranges, shortDate } from '@/lib/projection';
import { EntryPatch, EntryPlan, keyOf, Month, monthLabel, monthOf, moveMonth } from '@/lib/entries';
import { getDaysInMonth, parseDate } from '@/lib/schedule';
import { addMonthsClamped } from '@/lib/goals';
import { Icon } from './Planner';
import Modal from './Modal';

const signed=(n:number)=>(n<0?'−':n>0?'+':'')+money(Math.abs(n));
const tone=(value:number,data:CashFlowData)=>value<data.floorThreshold?'negative':value<data.warningThreshold?'caution':'';
const dayText=(date:string)=>parseDate(date).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
type Action='income-once'|'expense-once'|'record';
const views=['Every day','Activity','Calendar'] as const;
type BookView=typeof views[number];
interface BookProps {
  data:CashFlowData; plan:Budget; today:string; selected:Month; choose:(m:Month)=>void;
  timeRange:keyof typeof ranges; setRange:(r:keyof typeof ranges)=>void;
  move:(e:DayEvent,focus:(date:string)=>void)=>void;
  edit:(e:DayEvent)=>void; mark:(e:DayEvent)=>void; canClear:boolean;
  add:(date:string,action:Action)=>void; trial:boolean;
}

export function Checkbook({data,plan,today,selected,choose,timeRange,setRange,move,edit,mark,canClear,add,trial}:BookProps) {
  const [view,setView]=useState<BookView>('Every day');
  const calendar=view==='Calendar';
  const [focused,setFocused]=useState('');
  const [compact,setCompact]=useState(false);
  const [adding,setAdding]=useState('');
  const swipe=useRef<{x:number;y:number}|null>(null);
  const ledger=useRef<HTMLDivElement>(null);
  const key=keyOf(selected), current=monthOf(today);
  const thisMonth=key===keyOf(current);
  const firstKey=data.startingDate.slice(0,7);
  // Income and Expenses can jump past the selected projection range.
  const range=(Object.keys(ranges) as (keyof typeof ranges)[]).find(r=>
    ranges[r]>=ranges[timeRange] && key<=keyOf(moveMonth(current,ranges[r]-1)))??'15y';
  const lastKey=keyOf(moveMonth(current,ranges[range]-1));
  const days=useMemo(()=>projectDays(data,plan,key+'-01',monthEnd(selected.year,selected.month)),[data,plan,key,selected]);
  const summary=checkbookTotals(days);
  const initial=thisMonth && today>=data.startingDate?today:days[0]?.date;
  const validMonths:Month[]=[];
  for (let d=monthOf(data.startingDate);keyOf(d)<=lastKey;d=moveMonth(d,1)) validMonths.push(d);
  const uncleared=(e:DayEvent)=>!e.isSkipped && !cleared(data.clearances,e);
  const count=compact?days.reduce((n,d)=>n+d.events.filter(uncleared).length,0):0;
  function select(m:Month) {
    choose(m);setFocused('');
    window.scrollTo(0,0);
  }
  function step(n:number) {
    const month=moveMonth(selected,n);
    if (keyOf(month)>=firstKey && keyOf(month)<=lastKey) select(month);
  }
  function jump(date:string) {
    setCompact(false);setFocused(date);
    requestAnimationFrame(()=>{
      const target=ledger.current?.querySelector<HTMLElement>('[data-date="'+date+'"]');
      if (target) target.scrollIntoView({block:'nearest'});
    });
  }
  const everyDay=view==='Every day' && !compact;
  const untracked=everyDay && key===firstKey?Number(data.startingDate.slice(8))-1:0;
  const matches=days.filter(d=>{
    if (calendar) return d.date===(focused||initial);
    if (compact) return d.events.some(uncleared);
    if (everyDay) return true;
    return d.date===focused || d.date===today || d.events.length || d.recorded!=null || d.recordedOpening!=null || d.recordedPartial!=null;
  });
  return <div className="cf-book space-y-3"
    onTouchStart={e=>{const p=e.touches[0];swipe.current=e.touches.length===1?{x:p.clientX,y:p.clientY}:null}}
    onTouchCancel={()=>{swipe.current=null}}
    onTouchEnd={e=>{
      const start=swipe.current,p=e.changedTouches[0];swipe.current=null;
      if (!start||!p) return;
      const dx=p.clientX-start.x;
      if (Math.abs(dx)>56 && Math.abs(dx)>1.6*Math.abs(p.clientY-start.y)) step(dx<0?1:-1);
    }}>
    <div className="between">
      <h2>Daily</h2>
      {!trial && initial && <button className="plain solid" onClick={()=>setAdding(focused||initial)}>+ Entry</button>}
    </div>
    <section className="panel cf-month-summary">
      <div className="cf-month-choice">
        <button aria-label="Previous month" disabled={key<=firstKey} onClick={()=>step(-1)}><Icon name="right"/></button>
        <select aria-label="Month" value={key} onChange={e=>select(monthOf(e.target.value))}>
          {validMonths.map(m=><option key={keyOf(m)} value={keyOf(m)}>{monthLabel(m)}</option>)}
        </select>
        <button aria-label="Next month" disabled={key>=lastKey} onClick={()=>step(1)}><Icon name="right"/></button>
      </div>
      {summary && <div className="cf-month-values" aria-live="polite">
        {[{label:'Opening',day:summary.first,value:summary.first.opening},
          {label:'Full month low',day:summary.low,value:summary.low.balance},
          {label:'Closing',day:summary.last,value:summary.last.balance}].map(({label,day,value})=>
          <button key={label} onClick={()=>jump(day.date)}>
            <span>{label}</span><strong className={tone(value,data)}>{money(value)}</strong>
            <small>{shortDate(day.date)}{label==='Full month low' && thisMonth && day.date<today?' · Past':''}</small>
          </button>)}
      </div>}
    </section>
    <div className="group picker" role="group" aria-label="Daily view">
      {views.map(v=><button key={v} aria-pressed={view===v} onClick={()=>{
        setView(v);setCompact(false);setFocused('');
      }}>{v}</button>)}
    </div>
    <div className="between cf-book-tools">
      <button className="link" disabled={today<data.startingDate} onClick={()=>{if(!thisMonth) select(current);jump(today)}}>Today</button>
      {!calendar && <div className="cf-entry-view" role="group" aria-label="Entry display" data-compact={compact}>
        {(['Full','Compact'] as const).map(label=>{
          const selected=compact===(label==='Compact');
          return <button key={label} aria-controls="daily-entries" aria-pressed={selected}
            onClick={()=>setCompact(label==='Compact')}>
            {selected && <Icon name="check" size={14}/>}{label}
          </button>;
        })}
      </div>}
      <select aria-label="Projection range" value={range} onChange={e=>{
        const value=e.target.value as keyof typeof ranges;
        if (key>keyOf(moveMonth(current,ranges[value]-1))) select(current);
        setRange(value);
      }}>
        {Object.keys(ranges).map(k=><option value={k} key={k}>{k==='6m'?'6 months':k==='1y'?'1 year':k.slice(0,-1)+' years'}</option>)}
      </select>
    </div>
    {calendar && <div className="cf-calendar">
      <div className="calgrid">
        {Array.from('SMTWTFS',(letter,i)=><span key={i} className="muted">{letter}</span>)}
        {days.map((d,i)=>{
          const income=d.events.some(e=>e.type==='income'&&!e.isSkipped);
          const expense=d.events.some(e=>e.type==='expense'&&!e.isSkipped);
          const warning=d.balance<data.floorThreshold?', below floor':d.balance<data.warningThreshold?', low balance':'';
          return <button key={d.date} aria-label={dayText(d.date)+', '+d.events.length+' entries, closing '+money(d.balance)+warning}
            aria-current={d.date===today?'date':undefined} aria-pressed={(focused||initial)===d.date}
            style={i===0?{gridColumnStart:parseDate(d.date).getDay()+1}:undefined}
            className={tone(d.balance,data)} onClick={()=>jump(d.date)}>
            {d.day}<span>{income && <i className="deposit"/>}{expense && <i/>}</span>
          </button>;
        })}
      </div>
      <div className="cf-legend"><span className="green">● Income</span><span>● Bill</span>
        <span className="caution">Low</span><span className="negative">Below floor</span></div>
    </div>}
    {compact && count>0 && <p className="muted" role="status">
      Showing {count} uncleared {count===1?'entry':'entries'}. Balances include cleared entries.
    </p>}
    {!canClear && <p className="muted">Mark entries as cleared in Reality.</p>}
    <div ref={ledger} id="daily-entries" className="cf-ledger">
      {Array.from({length:untracked},(_,i)=>{
        const date=key+'-'+String(i+1).padStart(2,'0');
        return <div className="between cf-idle muted" key={date} data-date={date}>
          <span>{dayText(date)}</span>Before tracking
        </div>;
      })}
      {matches.map(d=>{
        const label=d.date===today?'Today · '+shortDate(today):dayText(d.date);
        const addButton=!trial && <button aria-label={'Add entry on '+shortDate(d.date)} className="link" onClick={()=>setAdding(d.date)}>+</button>;
        if (!calendar && !d.events.length && d.recorded==null && d.recordedPartial==null && d.recordedOpening==null) {
          return <div className="between cf-idle" key={d.date} data-date={d.date} data-highlight={focused===d.date}>
            <h3>{label}</h3><span className="muted">Close <b className={tone(d.balance,data)}>{money(d.balance)}</b></span>
            {addButton}
          </div>;
        }
        const filtered=compact?outstandingForDay(d.events,data.clearances):null;
        return <section className="panel cf-day-card" key={d.date} data-date={d.date} data-highlight={focused===d.date}>
        <div className="between">
          <h3>{label}</h3>
          <b className={(filtered?.pendingNet??d.change)>0?'green':''}>
            {filtered && <small className="muted block">Uncleared</small>}{signed(filtered?.pendingNet??d.change)}
          </b>
          {addButton}
        </div>
        {d.recordedPartial!=null && <div className="between muted"><span>Partial balance check</span>{money(d.recordedPartial)}</div>}
        {(filtered?.pending??d.events).map(e=>{
          const checked=cleared(data.clearances,e);
          const moved=e.originalDate && e.originalDate!==e.instanceDate;
          return <div className="cf-posting" key={e.type+e.id+occurrenceKey(e)}>
            <button className="cf-mark" disabled={!canClear || e.isSkipped} aria-pressed={checked}
              aria-label={(checked?'Mark uncleared ':'Mark cleared ')+e.name+' '+shortDate(d.date)}
              onClick={()=>mark(e)}><span>{e.isSkipped?'–':checked?'✓':''}</span></button>
            <button className="event" onClick={()=>edit(e)}>
              <span>{e.name}<small>{[e.isSkipped?'Skipped':checked?'Cleared':d.date<today?'Uncleared':'Scheduled',moved?'Moved from '+shortDate(e.originalDate!):e.isOverride&&!e.isSkipped?'Edited':''].filter(Boolean).join(' · ')}</small></span>
              <b className={e.type==='income'?'green':''}>{e.isSkipped?'—':signed(e.type==='income'?e.amount:-e.amount)}</b>
            </button>
            {!trial && !e.isSkipped && <button className="link cf-move-date" aria-label={'Move '+e.name+' from '+shortDate(d.date)}
              onClick={()=>move(e,jump)}>Move</button>}
          </div>;
        })}
        {filtered && filtered.hidden.length>0 && <>
          <details className="cf-hidden-postings">
            <summary>{filtered.hidden.length} cleared · {signed(filtered.hiddenNet)}</summary>
            {filtered.hidden.map(e=><div className="between muted" key={e.type+e.id+occurrenceKey(e)}>
              <span>{e.name}</span><span>{signed(e.type==='income'?e.amount:-e.amount)}</span>
            </div>)}
          </details>
          <div className="between cf-day-total"><span>Full day net</span><b>{signed(d.change)}</b></div>
        </>}
        {!d.events.length && <p className="muted text-center py-2">No scheduled entries</p>}
        <div className="between cf-close">
          <span className="muted">{d.recordedOpening!=null?'Recorded open':d.recordedPartial!=null?'Adjusted open':'Open'} {money(d.opening)}</span>
          <span>{d.recorded!=null?'Recorded close':'Close'} <strong className={tone(d.balance,data)}>{money(d.balance)}</strong></span>
        </div>
      </section>})}
      {!matches.length && <p className="small py-6 text-center" role="status">{compact?'No uncleared entries this month.':'No entries for this period.'}</p>}
    </div>
    {adding && <Modal title={'Add entry · '+dayText(adding)} onClose={()=>setAdding('')}>
      <div className="cf-form">
        <label>Date<input type="date" value={adding} min={data.startingDate} onChange={e=>{if(e.target.value)setAdding(e.target.value)}}/></label>
        {(['income-once','expense-once','record'] as const).map((action,i)=>
          <button key={action} className="plain" disabled={adding<data.startingDate || action==='record' && adding>today}
            onClick={()=>{setAdding('');add(adding,action)}}>{['Add income','Add expense',canClear?'Record balance':'Record real balance'][i]}</button>)}
        {adding>today && <div className="muted">Record a balance on or before today.</div>}
      </div>
    </Modal>}
  </div>;
}

interface MoveProps {
  event:DayEvent; data:CashFlowData; plan:EntryPlan; today:string; scope:string;
  close:()=>void; save:(patch:EntryPatch,date:string)=>void;
}

export function MoveEntry({event,data,plan,today,scope,close,save}:MoveProps) {
  const from=event.instanceDate;
  const [to,setTo]=useState(from<today?today:from);
  const [month,setMonth]=useState(()=>monthOf(to));
  const key=keyOf(month);
  const last=keyOf(moveMonth(monthOf(today),179));
  const expense=event.type==='expense'?plan.expenses.find(e=>e.id===event.id):undefined;
  const goal=expense?.goalId && (expense.goalRole??'contribution')==='contribution'
    ? plan.goals?.find(g=>g.id===expense.goalId):undefined;
  const earliest=goal && goal.savedAsOfDate>=data.startingDate?offsetDay(goal.savedAsOfDate,1):data.startingDate;
  const old=from.slice(0,7)<keyOf(moveMonth(monthOf(today),-3));
  const patch=useMemo(()=>movePosting(plan,event,to,today),[plan,event,to,today]);
  const valid=to.startsWith(key) && to>=earliest?patch:undefined;
  return <Modal title={'Move '+event.name} onClose={close}>
    <div className="cf-move-body">
      <div className="between">
        <div><b>{money(event.amount)} · {dayText(from)}{from.slice(0,4)!==today.slice(0,4) && ', '+from.slice(0,4)}</b>
          <p className="muted">Just this entry · {scope}</p></div>
        <button className="link" disabled={today<earliest || today===from} onClick={()=>{setTo(today);setMonth(monthOf(today))}}>Today</button>
      </div>
      {old && <p className="caution">Moving this entry changes balances more than three months back.</p>}
      {goal && key<=goal.savedAsOfDate.slice(0,7) && <p className="small">Choose a date after the saved balance on {shortDate(goal.savedAsOfDate)}.</p>}
      <div className="cf-month-choice">
        <button aria-label="Previous month" disabled={key<=earliest.slice(0,7)} onClick={()=>setMonth(moveMonth(month,-1))}><Icon name="right"/></button>
        <strong>{monthLabel(month)}</strong>
        <button aria-label="Next month" disabled={key>=last} onClick={()=>setMonth(moveMonth(month,1))}><Icon name="right"/></button>
      </div>
      <div className="calgrid">
        {Array.from('SMTWTFS',(letter,i)=><span key={i} className="muted">{letter}</span>)}
        {Array.from({length:getDaysInMonth(month.year,month.month)},(_,i)=>{
          const date=key+'-'+String(i+1).padStart(2,'0');
          return <button key={date} aria-label={dayText(date)} aria-pressed={date===to}
            disabled={date<earliest || date===from} aria-current={date===today?'date':undefined}
            style={!i?{gridColumnStart:parseDate(date).getDay()+1}:undefined} onClick={()=>setTo(date)}>{i+1}</button>;
        })}
      </div>
      {valid ? <MoveImpact data={data} plan={plan} after={{...plan,...valid}} today={today} from={from} to={to}/> :
        <p className="small">{to===from || !to.startsWith(key)?'Choose a new date.':'This entry falls outside its schedule on that date. Choose another date.'}</p>}
      {cleared(data.clearances,event) && <p className="small">Moving this entry removes its cleared checkmark.</p>}
    </div>
    <div className="actions cf-instance-actions">
      <button className="plain" onClick={close}>Cancel</button>
      <button className="plain solid" disabled={!valid} onClick={()=>valid && save(valid,to)}>
        {valid?'Move to '+shortDate(to):'Move entry'}
      </button>
    </div>
  </Modal>;
}

export function MoveImpact({data,plan,after,today,from,to}:{data:CashFlowData;plan:Budget;after:Budget;today:string;from:string;to:string}) {
  if (from===to||!to||!/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  if (parseDate(to)>addMonthsClamped(parseDate(today),180)) return <p className="muted">This date is beyond the 15-year range in Daily.</p>;
  const result=paymentImpact(data,plan,after,today,from,to);
  const show=(a?:number,b?:number)=>a==null||b==null?'—':a===b?money(a)+' unchanged':money(a)+' → '+money(b);
  return <section className="cf-move" aria-live="polite">
    <h3>Move from {shortDate(from)} to {shortDate(to)}</h3>
    <div>3-month low <b className={result.newLow?tone(result.newLow.balance,data):''}>{show(result.oldLow?.balance,result.newLow?.balance)}</b></div>
    {result.newLow && result.newLow.balance<data.warningThreshold &&
      <div className={tone(result.newLow.balance,data)}>Below your {result.newLow.balance<data.floorThreshold?money(data.floorThreshold)+' floor':money(data.warningThreshold)+' warning'} on {shortDate(result.newLow.date)}</div>}
    {result.monthEnds.map(m=><div key={m.date}>{shortDate(m.date)} close <b>{show(m.before,m.after)}</b></div>)}
    <div>In 3 months · {shortDate(result.target)} <b>{show(result.oldEnd,result.newEnd)}</b></div>
  </section>;
}
