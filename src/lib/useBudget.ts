import { useEffect, useRef, useState } from 'react';
import { createClient } from './supabase';
import type { CashFlowData } from './types';
import { packClearances, unpackClearances } from './checkbook';
import { getPreviewData } from './preview';
import { formatDateStr } from './schedule';

export type SaveStatus = 'loading' | 'load-error' | 'ready' | 'saving' | 'saved' | 'unsaved' | 'conflict';

function blank(): CashFlowData {
  return {startingBalance: 0, startingDate: formatDateStr(new Date()), warningThreshold: 500,
    floorThreshold: 50, incomes: [], expenses: [], categoryColors: {}};
}

export function decodeBudget(row: Record<string, unknown>): CashFlowData {
  // Do not silently replace inaccessible or malformed columns with empty lists.
  for (const key of ['expenses','incomes','checkpoints','scenarios','goals']) {
    if (!Array.isArray(row[key])) throw new Error('Missing budget data');
  }
  if (!row.updated_at || !row.starting_date || !row.id || !row.user_id) throw new Error('Incomplete row');
  const number = (key: string) => {
    const v = row[key];
    if (v == null || !Number.isFinite(Number(v))) throw new Error('Invalid amount');
    return Number(v);
  };
  const goals = row.goals as CashFlowData['goals'];
  return {
    id: String(row.id), user_id: String(row.user_id), startingBalance: number('starting_balance'),
    startingDate: String(row.starting_date), warningThreshold: number('warning_threshold'),
    floorThreshold: number('floor_threshold'),
    ...unpackClearances(row.incomes as CashFlowData['incomes'],row.expenses as CashFlowData['expenses']), categoryColors: (row.category_colors ?? {}) as Record<string,string>,
    checkpoints: row.checkpoints as CashFlowData['checkpoints'], goals,
    scenarios: (row.scenarios as NonNullable<CashFlowData['scenarios']>).map(s => ({ ...s, goals: s.goals ?? goals }))
  };
}

function payload(data: CashFlowData) {
  return {starting_balance: data.startingBalance, starting_date: data.startingDate,
    warning_threshold: data.warningThreshold, floor_threshold: data.floorThreshold,
    ...packClearances(data), category_colors: data.categoryColors ?? {},
    checkpoints: data.checkpoints ?? [], scenarios: data.scenarios ?? [], goals: data.goals ?? []};
}

export function useBudget(userId?: string) {
  const [data, setData] = useState(userId ? blank : getPreviewData);
  const [status, setStatus] = useState<SaveStatus>(userId ? 'loading' : 'ready');
  const [attempt, setAttempt] = useState(0);
  const ready = useRef(!userId);
  const latest = useRef(data);
  const pending = useRef<CashFlowData | null>(null);
  const writing = useRef(false);
  const version = useRef<string | null>(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    setStatus('loading');
    async function load(id: string) {
      try {
        const {data: row, error} = await createClient().from('cashflow_data').select('*').eq('user_id', id).maybeSingle();
        if (!active) return;
        if (error || (row && row.user_id !== id)) throw new Error('Read failed');
        latest.current = row ? decodeBudget(row) : blank();
        version.current = row?.updated_at ?? null;
        setData(latest.current);
        ready.current = true;
        setStatus('ready');
      } catch {
        if (active) setStatus('load-error');
      }
    }
    void load(userId);
    const warn = (e: BeforeUnloadEvent) => {
      if (writing.current || pending.current) { e.preventDefault(); e.returnValue = true; }
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      active = false;
      ready.current = false;
      window.removeEventListener('beforeunload', warn);
    };
  }, [userId, attempt]);

  async function flush() {
    if (!userId || !ready.current || writing.current || !pending.current) return;
    writing.current = true;
    setStatus('saving');
    try {
      const db = createClient();
      while (pending.current && ready.current) {
        const snapshot: CashFlowData = pending.current;
        const body = payload(snapshot);
        const query = version.current
          ? db.from('cashflow_data').update(body).eq('user_id', userId).eq('updated_at', version.current)
          : db.from('cashflow_data').insert({ ...body, user_id: userId });
        const {data: row, error} = await query.select('updated_at').maybeSingle();
        if (!ready.current) return;
        if (error?.code === '23505' || (!error && !row?.updated_at)) {
          ready.current = false;
          setStatus('conflict');
          return;
        }
        if (error) throw error;
        version.current = row!.updated_at;
        if (snapshot === pending.current) pending.current = null;
      }
      if (ready.current) setStatus('saved');
    } catch {
      if (ready.current) setStatus('unsaved');
    } finally {
      writing.current = false;
    }
  }

  function updateData(updates: Partial<CashFlowData>) {
    if (!ready.current) return;
    latest.current = { ...latest.current, ...updates };
    setData(latest.current);
    if (userId) {
      pending.current = latest.current;
      void flush();
    }
  }

  function reload() {
    if (pending.current && !window.confirm('Discard unsaved edits on this device and load the saved budget?')) return;
    pending.current = null;
    window.location.reload();
  }
  return {data, status, updateData, reload, retry: () => status === 'load-error' ? setAttempt(n=>n+1) : void flush()};
}
