'use client';

import { useMemo, useState } from 'react';
import type { CashFlowData, DayEvent } from '@/lib/types';
import { monthKey, parseDate } from '@/lib/schedule';
import { cents, forecast, formatCurrency as money, offsetDay, shortDate } from '@/lib/projection';
import type { Trial } from '@/lib/trials';

const paths = {
  dashboard:'M3 17l6-7 4 4 8-9m-6 0h6v6M3 21h18',
  ledger:'M4 3h16v18H4zM8 8h8m-8 4h8m-8 4h4',
  check:'M4 12l5 5L20 6',
  goals:'M21 12a9 9 0 1 1-9-9m4 9a4 4 0 1 1-4-4m0 4 9-9m-4 0v4h4',
  income:'M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  expenses:'M12 15V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4',
  settings:'M10 2h4l.6 2.3 2.2 1.2 2.3-.6 2 3.5-1.7 1.7v3.8l1.7 1.7-2 3.5-2.3-.6-2.2 1.2L14 22h-4l-.6-2.3-2.2-1.2-2.3.6-2-3.5 1.7-1.7v-3.8L2.9 8.4l2-3.5 2.3.6 2.2-1.2L10 2ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0Z',
  pencil:'m15 5 4 4m-15 11 4-1L21 6l-3-3L5 16l-1 4Zm9 0h7',
  branch:'M6 4v12m3-2c5 0 9-2 9-6m-9 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12-12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  arrow:'M4 12h15m-6-6 6 6-6 6', right:'M9 5l7 7-7 7', down:'m6 9 6 6 6-6',
};
export function Icon({name, size=18}: {name: keyof typeof paths; size?: number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}
export function Brand() {
  return <span className="cf-brand"><span><Icon name="dashboard" size={22}/></span>CashFlow</span>;
}
const tabs = {dashboard:'Forecast',ledger:'Daily',income:'Income',expenses:'Expenses',goals:'Goals'} as const;
export type AppTab = keyof typeof tabs | 'settings';

export function SettingsButton({active,open,disabled}:{active:boolean;open:()=>void;disabled:boolean}) {
  return <button className="cf-settings" aria-label="Settings" title="Settings" disabled={disabled}
    aria-current={active?'page':undefined} onClick={open}><Icon name="settings" size={21}/></button>;
}

export function AppNav({active,go}:{active:AppTab;go:(tab:AppTab)=>void}) {
  return <nav className="cf-nav" aria-label="CashFlow">{(Object.keys(tabs) as (keyof typeof tabs)[]).map(key =>
    <button key={key} aria-current={active===key?'page':undefined} onClick={()=>go(key)}><Icon name={key} size={21}/>{tabs[key]}</button>
  )}</nav>;
}
type Summary = ReturnType<typeof forecast>;
type Month = {year:number;month:number};
const signed = (n:number) => (cents(n)<0?'−':cents(n)>0?'+':'') + money(Math.abs(n));
const status = (n:number, data:CashFlowData) => n < data.floorThreshold ? 'negative' : n < data.warningThreshold ? 'caution' : '';
const monthName = (m:Month) => new Date(m.year,m.month,1).toLocaleDateString('en-US',{month:'short'});
const keyOf = (m:Month) => monthKey(m.year,m.month);
const monthOf = (date:string):Month => ({year:Number(date.slice(0,4)),month:Number(date.slice(5,7))-1});
const amount = (e:DayEvent) => signed(e.type === 'income'?e.amount:-e.amount);
type TrialProps = {trial:Trial|null;setTrial:(t:Trial|null)=>void;summary:Summary;today:string};

function Purchase({trial,setTrial,today,base,summary}: TrialProps & {base:Summary}) {
  if (!trial || trial.kind!=='purchase') return null;
  const earliest = base.today?.recorded !== undefined ? offsetDay(today,1) : today;
  const payday = base.days.find(d=>d.date>earliest && d.date<base.target && d.events.some(e=>e.type==='income' && e.amount>0))?.date;
  const before = payday ? offsetDay(payday,-1) : earliest;
  const after = payday ? offsetDay(payday,1) : offsetDay(earliest,7);
  const update = (patch:Partial<typeof trial>)=>setTrial({...trial,...patch});
  const low = summary.low;
  return <div className="panel section cf-trial">
    <div className="between"><h3>Try a purchase</h3><button className="link" onClick={()=>setTrial(null)}>Cancel</button></div>
    <div className="cf-fields">
      <label>Purchase<input value={trial.name} onChange={e=>update({name:e.target.value})} placeholder="e.g. Tires" maxLength={80}/></label>
      <label>Amount ($)<input type="number" min="0.01" max="99999999" step="0.01" inputMode="decimal" value={trial.amount} onChange={e=>update({amount:e.target.value})}/></label>
    </div>
    <div className="group mt-3">
      {[before,after].map((date,i)=><button key={date} aria-pressed={trial.date===date} onClick={()=>update({date})}>{shortDate(date)}<small>{payday?(i?'After payday':'Before payday'):(i?'In a week':'Earliest')}</small></button>)}
    </div>
    <label className="mt-3">Payment date<input type="date" min={earliest} max={base.target} value={trial.date} onChange={e=>update({date:e.target.value})}/></label>
    <div role="status" className="small">{low && base.low && <>Lowest balance {money(base.low.balance)} → {money(low.balance)}</>}</div>
  </div>;
}

export function Forecast({data,base,summary,today,trial,setTrial,showMonth,edit,record,go,saveTrial,valid,scope,scenario}:TrialProps & {
  data:CashFlowData;base:Summary;showMonth:(m:Month)=>void;edit:(e:DayEvent)=>void;record:()=>void;
  go:(tab: AppTab)=>void;saveTrial:()=>void;valid:boolean;scope:string;scenario:boolean;
}) {
  const {low,end,target}=summary;
  const reality=useMemo(()=>scenario?forecast(data,data,today):base,[scenario,data,today,base]);
  const comparison=trial?base:reality;
  const buffer = low ? (cents(low.balance)-cents(data.floorThreshold))/100 : 0;
  const upcoming = summary.days.flatMap(d=>d.events).filter(e=>!e.isSkipped && e.instanceDate>today).slice(0,2);
  const startTrial = () => {
    const earliest = summary.today?.recorded !== undefined ? offsetDay(today,1) : today;
    const payday = base.days.find(d=>d.date>earliest && d.date<base.target && d.events.some(e=>e.type==='income' && e.amount>0))?.date;
    setTrial({kind:'purchase',date:payday?offsetDay(payday,-1):earliest,amount:'350',name:''});
  };
  return <>
    <section className="panel cover">
      <div className="between">
        <div><div className="muted">{summary.today?.recorded!=null?'Recorded':'Projected'} today · {shortDate(today)}</div>
          <div className="balance">{summary.today?money(summary.today.balance):'—'}</div></div>
        <button className="link" onClick={record}><Icon name="pencil" size={16}/>{scenario||trial?'Record real balance':'Record balance'}</button>
      </div>
      {!summary.today && <div className="small">Tracking starts {data.startingDate}.</div>}
      <div className="stats" aria-live="polite">
        <div><div className="muted">3-month low {low && '· '+shortDate(low.date)}</div>
          <strong className={low?status(low.balance,data):''}>{low?money(low.balance):'—'}</strong>
          <div className="sub">{low && (buffer===0?'At floor':money(Math.abs(buffer))+(buffer<0?' below floor':' above floor'))}</div>
        </div>
        <div><div className="muted">In 3 months · {shortDate(target)}</div>
          <strong>{end!=null?money(end):'—'}</strong>
          <div className="sub">{(trial||scenario) && end!=null && comparison.end!=null?signed(end-comparison.end)+' vs '+(trial?scope:'Reality'):'Projected balance'}</div>
        </div>
      </div>
      <button className="whatif" onClick={()=>trial?setTrial(null):startTrial()}><Icon name="branch" size={17}/>{trial?'Back to '+scope:'Try a purchase'}</button>
    </section>
    <Purchase {...{trial,setTrial,summary,base,today}}/>
    {trial && <div className="cf-save">
      {valid?<><span className="muted">Trial only · {trial.kind==='purchase'?shortDate(trial.date):money(Number(trial.amount))+'/mo'}</span>
        <button className="plain solid" onClick={saveTrial}>{scenario?'Apply to scenario':'Save as scenario'}</button></>
        :<span role="alert" className="negative">Enter a positive amount and a date in the next three months. The forecast is unchanged.</span>}
    </div>}
    <div className="forecast-title"><h3>Monthly forecast</h3><span className="muted">From today</span></div>
    <div className="panel ledger">
      <div className="tablehead"><span>Month</span><span>Low</span><span>Month end</span></div>
      {summary.months.map(m=><button className="month" key={keyOf(m)} onClick={()=>showMonth(m)}>
        <span>{monthName(m)} <small className="muted">’{String(m.year).slice(-2)}</small></span>
        <span className={status(m.lowest,data)}>{money(m.lowest)}<span className="muted">{monthName(m)} {m.lowestDay}</span></span>
        <span>{money(m.monthEnd)}</span><Icon name="right" size={15}/>
      </button>)}
    </div>
    <div className="next">
      <div className="between"><h3>Coming up</h3><button className="link" onClick={()=>showMonth(monthOf(today))}>All entries <Icon name="arrow" size={16}/></button></div>
      {upcoming.map((e,i)=><button className="up" key={i} onClick={()=>edit(e)}>
        <span className="tag">{monthName(monthOf(e.instanceDate))}<b>{parseDate(e.instanceDate).getDate()}</b></span>
        <b>{e.name}</b><strong className={e.type==='income'?'green':''}>{amount(e)}</strong>
      </button>)}
      {!upcoming.length && <div className="cf-fields">
        <button className="plain" onClick={()=>go('income')}>Add income</button>
        <button className="plain" onClick={()=>go('expenses')}>Add expense</button>
      </div>}
    </div>
  </>;
}

export function BudgetSettings({data,onSave}:{data:CashFlowData;onSave:(patch:Partial<CashFlowData>)=>void}) {
  const [error,setError]=useState('');
  return <form className="panel cf-form" onSubmit={e=>{
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    const startingBalance=Number(fields.get('startingBalance')),startingDate=String(fields.get('startingDate'));
    const warningThreshold=Number(fields.get('warningThreshold')),floorThreshold=Number(fields.get('floorThreshold'));
    if(floorThreshold>warningThreshold){setError('The floor cannot exceed the warning amount.');return}
    if(data.checkpoints?.some(c=>c.date<startingDate)){setError('The starting date must be on or before the first balance check.');return}
    onSave({startingBalance,startingDate,warningThreshold,floorThreshold});setError('');
  }}>
    <h3>Balance alerts</h3>
    <div className="cf-fields">
      <label>Warn below ($)<input type="number" step="0.01" required name="warningThreshold" defaultValue={data.warningThreshold}/></label>
      <label>Keep at least ($)<input type="number" step="0.01" required name="floorThreshold" defaultValue={data.floorThreshold}/></label>
    </div>
    <h3>Starting point</h3>
    <p className="muted">Shared by all scenarios. This opening balance comes before the first day’s entries.</p>
    <label>Starting balance ($)<input type="number" step="0.01" required name="startingBalance" defaultValue={data.startingBalance}/></label>
    <label>As of date<input type="date" required name="startingDate" defaultValue={data.startingDate}/></label>
    {error && <div className="negative" role="alert">{error}</div>}
    <button className="plain solid">Save settings</button>
  </form>;
}
