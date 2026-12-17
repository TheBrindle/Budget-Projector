'use client';

import { useMemo, useState } from 'react';
import type { BalanceCheckpoint, CashFlowData } from '@/lib/types';
import { cents, formatCurrency as money, netCents, postingId, projectDays, shortDate } from '@/lib/projection';
import Modal from './Modal';

type Props = {
  data:CashFlowData;
  today:string;
  initialDate?:string;
  close:()=>void;
  save:(checks:BalanceCheckpoint[])=>void;
};

const signed=(n:number)=>(n<0?'−':n>0?'+':'')+money(Math.abs(n));

export default function RecordBalance({data,today,initialDate=today,close,save}:Props) {
  const [date,setDate]=useState(initialDate);
  const checks=data.checkpoints??[];
  const existing=checks.find(c=>c.date===date);
  const [input,setInput]=useState(existing?.actualBalance.toString()??'');
  const [note,setNote]=useState(existing?.note??'');
  const [selection,setSelection]=useState<string[]|null>(null);
  const day=useMemo(()=>date>=data.startingDate && date<=today
    ? projectDays({...data,checkpoints:data.checkpoints?.filter(c=>c.date!==date)},data,date,date)[0]
    : undefined,[data,date,today]);
  const events=day?.events.filter(e=>!e.isSkipped)??[];
  const keys=events.map(postingId);
  const saved=existing?.timing==='closing'?keys:existing?.timing==='partial'
    ? keys.filter(k=>existing.includedEntries?.includes(k)):[];
  // Require a conscious choice on a new, active day. A checkmark in Checkbook
  // alone cannot establish what was included in this particular bank figure.
  const included=selection??(existing?saved:events.length?null:[]);
  const timing=existing && !selection ? existing.timing??'opening' : !included?.length?'opening':
    included.length===keys.length?'closing':'partial';
  const validAmount=input!=='' && Number.isFinite(Number(input));
  const actual=cents(Number(input));
  const posted=netCents(events,included??[]);
  const expected=cents(day?.opening??0)+posted;
  const projectedClose=(actual+netCents(events)-posted)/100;
  const difference=(value:number)=>signed((actual-cents(value))/100);

  return <Modal title="Record balance" onClose={close}>
    <form className="cf-form cf-record" onSubmit={e=>{
      e.preventDefault();
      if (!day || !validAmount || !included) return;
      if (existing && !window.confirm('Replace the existing balance check for '+date+'?')) return;
      const check:BalanceCheckpoint={date,timing,actualBalance:actual/100,note,id:existing?.id??Date.now().toString(),
        includedEntries:timing==='partial'?(selection??existing?.includedEntries):undefined};
      save([...checks.filter(c=>c.date!==date),check]);
      close();
    }}>
      <label>Date<input type="date" min={data.startingDate} max={today} value={date} required onChange={e=>{
        const match=checks.find(c=>c.date===e.target.value);
        setDate(e.target.value);
        setInput(match?.actualBalance.toString()??'');
        setNote(match?.note??'');
        setSelection(null);
      }}/></label>
      <label>Bank balance ($)<input type="number" step="0.01" required value={input} placeholder="0.00"
        onChange={e=>setInput(e.target.value)}/></label>
      {!day ? <p className="negative">Pick a date from the starting date through today.</p> :
        events.length ? <>
          <div>
            <h3>What’s included in this balance?</h3>
            <div className="cf-timing">
              {(['opening','closing'] as const).map(t=><button key={t} type="button"
                aria-pressed={included!==null && timing===t}
                onClick={()=>setSelection(t==='opening'?[]:keys)}>
                {t==='opening'?'Before entries':'After entries'}
                <strong>{money(t==='opening'?day.opening:day.balance)}</strong>
                <small>{validAmount?difference(t==='opening'?day.opening:day.balance)+' gap':'Expected'}</small>
              </button>)}
            </div>
          </div>
          <div>
            <p className="muted">Partway through the day? Select only the entries your bank has posted.</p>
            {events.map((event,i)=>{
              const key=keys[i], checked=!!included?.includes(key);
              return <button type="button" className="up cf-posted" key={key} aria-pressed={checked}
                onClick={()=>setSelection(checked?included!.filter(k=>k!==key):[...(included??[]),key])}>
                <span aria-hidden="true">{checked?'✓':''}</span>{event.name}
                <strong>{signed(event.type==='income'?event.amount:-event.amount)}</strong>
              </button>;
            })}
          </div>
        </> : <p className="muted">No entries on {shortDate(date)}. Expected balance {money(day.opening)}.</p>}
      {day && <div aria-live="polite" className="cf-record-result">
        {included===null ? 'Choose before, after or individual entries to continue.' : <>
          <div className="between"><span>Included · {included.length} of {keys.length}</span>
            {validAmount && <span>{difference(expected/100)} vs. expected</span>}</div>
          {validAmount && <div className="between"><b>Projected close · {shortDate(date)}</b>
            <strong className={projectedClose<data.floorThreshold?'negative':projectedClose<data.warningThreshold?'caution':''}>{money(projectedClose)}</strong></div>}
        </>}
      </div>}
      <label>Note (optional)<input value={note} onChange={e=>setNote(e.target.value)}/></label>
      <div className="cf-record-footer">
        <p className="muted">Updates <b>Reality and all scenarios</b>. Checkmarks stay unchanged.</p>
        <div className="actions"><button type="button" className="plain" onClick={close}>Cancel</button>
          <button className="plain solid" disabled={!day || !validAmount || included===null}>Record balance</button></div>
      </div>
    </form>
  </Modal>;
}
