'use client';

import { useMemo, useRef, useState } from 'react';
import type { CashFlowData, DayEvent } from '@/lib/types';
import { checkbookTotals, cleared, occurrenceKey, outstandingForDay, paymentImpact } from '@/lib/checkbook';
import { Budget, formatCurrency as money, monthEnd, projectDays, ranges, shortDate } from '@/lib/projection';
import { keyOf, Month, monthLabel, monthOf, moveMonth } from '@/lib/entries';
import { parseDate } from '@/lib/schedule';
import { addMonthsClamped } from '@/lib/goals';
import { Icon } from './Planner';
import Modal from './Modal';

const signed=(n:number)=>(n<0?'−':n>0?'+':'')+money(Math.abs(n));
const tone=(value:number,data:CashFlowData)=>value<data.floorThreshold?'negative':value<data.warningThreshold?'caution':'';
const dayText=(date:string)=>parseDate(date).toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'});
type Action='income-once'|'expense-once'|'record';
interface BookProps {
  data:CashFlowData; plan:Budget; today:string; selected:Month; choose:(m:Month)=>void;
  timeRange:keyof typeof ranges; setRange:(r:keyof typeof ranges)=>void;
  edit:(e:DayEvent)=>void; mark:(e:DayEvent)=>void; canClear:boolean;
  add:(date:string,action:Action)=>void; trial:boolean;
}

export function Checkbook({data,plan,today,selected,choose,timeRange,setRange,edit,mark,canClear,add,trial}:BookProps) {
  const [calendar,setCalendar]=useState(false);
  const [focused,setFocused]=useState('');
  const [earlier,setEarlier]=useState(false);
  const [outstanding,setOutstanding]=useState(false);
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
  const outstandingEntry=(e:DayEvent)=>!e.isSkipped && !cleared(data.clearances,e);
  const count=days.reduce((n,d)=>n+d.events.filter(outstandingEntry).length,0);
  function select(m:Month) {
    choose(m);setEarlier(false);setFocused('');
    window.scrollTo(0,0);
  }
  function step(n:number) {
    const month=moveMonth(selected,n);
    if (keyOf(month)>=firstKey && keyOf(month)<=lastKey) select(month);
  }
  function jump(date:string) {
    setOutstanding(false);setFocused(date);
    if (date<today) setEarlier(true);
    requestAnimationFrame(()=>{
      const target=ledger.current?.querySelector<HTMLElement>('[data-date="'+date+'"]');
      if (target) target.scrollIntoView({block:'nearest'});
    });
  }
  const pastHidden=!calendar && thisMonth && !earlier && !outstanding;
  const matches=days.filter(d=>{
    if (calendar) return d.date===(focused||initial);
    if (outstanding) return d.events.some(outstandingEntry);
    if (pastHidden && d.date<today) return false;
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
      <h2>Checkbook</h2>
      <button className="plain" onClick={()=>{setCalendar(!calendar);setOutstanding(false);setFocused('');setEarlier(false)}}>{calendar?'List':'Calendar'}</button>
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
            <small>{shortDate(day.date)}{label==='Month low' && thisMonth && day.date<today?' · Past':''}</small>
          </button>)}
      </div>}
    </section>
    <div className="between cf-book-tools">
      {thisMonth?<button className="link" onClick={()=>{setEarlier(!earlier);setOutstanding(false);setCalendar(false);setFocused('')}}>
        {earlier?'From today':'Earlier this month'}</button>:<button className="link" onClick={()=>select(current)}>Today</button>}
      <select aria-label="Projection range" value={range} onChange={e=>{
        const value=e.target.value as keyof typeof ranges;
        if (key>keyOf(moveMonth(current,ranges[value]-1))) select(current);
        setRange(value);
      }}>
        {Object.keys(ranges).map(k=><option value={k} key={k}>{k==='6m'?'6 months':k==='1y'?'1 year':k.slice(0,-1)+' years'}</option>)}
      </select>
      {!trial && initial && <button className="link" onClick={()=>setAdding(focused||initial)}>+ Entry</button>}
    </div>
    {calendar ? <div className="cf-calendar">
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
    </div>:<>
      <div className="group picker">
        <button aria-pressed={!outstanding} onClick={()=>setOutstanding(false)}>All entries</button>
        <button aria-pressed={outstanding} onClick={()=>setOutstanding(true)}>Outstanding ({count})</button>
      </div>
      {outstanding && <p className="muted">Showing uncleared entries for the full month. Closing balances include cleared entries.</p>}
    </>}
    {!canClear && <p className="muted">Mark entries as cleared in Reality.</p>}
    <div ref={ledger} className="space-y-3">
      {matches.map(d=>{
        const filtered=outstanding?outstandingForDay(d.events,data.clearances):null;
        return <section className="panel cf-day-card" key={d.date} data-date={d.date} data-highlight={focused===d.date}>
        <div className="between">
          <h3>{d.date===today?'Today · '+shortDate(today):dayText(d.date)}</h3>
          <b className={(filtered?.pendingNet??d.change)>0?'green':''}>
            {filtered && <small className="muted block">Outstanding</small>}{signed(filtered?.pendingNet??d.change)}
          </b>
          {!trial && <button aria-label={'Add entry on '+shortDate(d.date)} className="link" onClick={()=>setAdding(d.date)}>+</button>}
        </div>
        <div className="between muted"><span>{d.recordedOpening!=null?'Recorded opening':d.recordedPartial!=null?'Adjusted opening':'Opening'}</span>{money(d.opening)}</div>
        {d.recordedPartial!=null && <div className="between muted"><span>Partial balance check</span>{money(d.recordedPartial)}</div>}
        {(filtered?.pending??d.events).map(e=>{
          const checked=cleared(data.clearances,e);
          const moved=e.originalDate && e.originalDate!==e.instanceDate;
          return <div className="cf-posting" key={e.type+e.id+occurrenceKey(e)}>
            <button className="cf-mark" disabled={!canClear || e.isSkipped} aria-pressed={checked}
              aria-label={(checked?'Mark outstanding ':'Mark cleared ')+e.name+' '+shortDate(d.date)}
              onClick={()=>mark(e)}><span>{e.isSkipped?'–':checked?'✓':''}</span></button>
            <button className="event" onClick={()=>edit(e)}>
              <span>{e.name}<small>{[e.isSkipped?'Skipped':checked?'Cleared':d.date<today?'Uncleared':'Scheduled',moved?'Moved from '+shortDate(e.originalDate!):e.isOverride&&!e.isSkipped?'Edited':''].filter(Boolean).join(' · ')}</small></span>
              <b className={e.type==='income'?'green':''}>{e.isSkipped?'—':signed(e.type==='income'?e.amount:-e.amount)}</b>
            </button>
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
        <div className="between cf-close"><span>{d.recorded!=null?'Recorded close':'Closing'}</span>
          <strong className={tone(d.balance,data)}>{money(d.balance)}</strong></div>
      </section>})}
      {!matches.length && <p className="small py-6 text-center">{outstanding?'No outstanding entries this month.':'No entries for this period.'}</p>}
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

export function MoveImpact({data,plan,after,today,from,to}:{data:CashFlowData;plan:Budget;after:Budget;today:string;from:string;to:string}) {
  if (from===to||!to||!/^\d{4}-\d{2}-\d{2}$/.test(to)) return null;
  if (parseDate(to)>addMonthsClamped(parseDate(today),180)) return <p className="muted">This date is beyond the 15-year Checkbook range.</p>;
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
