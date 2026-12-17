'use client';

import { formatDateStr } from '@/lib/schedule';
import { useState } from 'react';
import { Income } from '@/lib/types';

interface IncomeFormProps {
  review?: boolean;
  income: Income | null;
  onSave: (data: Omit<Income, 'id'>) => void;
  onClose: () => void;
  defaultMonth?: string; // YYYY-MM format
}

export default function IncomeForm({ review, income, onSave, onClose, defaultMonth }: IncomeFormProps) {
  // For new income, use defaultMonth with day 1; for existing, use stored date
  const getInitialStartDate = () => {
    if (income?.startDate) return income.startDate;
    if (defaultMonth) return `${defaultMonth}-01`;
    return formatDateStr(new Date());
  };

  const [form, setForm] = useState({
    name: income?.name || '',
    amount: income?.amount?.toString() || '',
    frequency: income?.frequency || 'biweekly',
    variable: income?.variable ?? false,
    startDate: getInitialStartDate(),
    endDate: income?.endDate??''
  });

  const invalidEnd=!!form.endDate && form.endDate<form.startDate;
  const isValid = form.name.trim() && form.startDate && !invalidEnd && Number(form.amount) > 0 && Number.isFinite(Number(form.amount));

  const handleSave = () => {
    if (!isValid) return;
    onSave({ name: form.name, amount: parseFloat(form.amount), frequency: form.frequency as Income['frequency'], startDate: form.startDate, endDate:form.endDate||undefined, variable: form.variable || undefined });
  };

  return (
    <div>
      <div className="p-4 space-y-4">
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Name</label>
          <input type="text" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white" placeholder="e.g., Main Paycheck" />
        </div>
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Amount</label>
          <input type="number" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value })} className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" placeholder="0.00" step="0.01" min="0" />
        </div>
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Frequency</label>
          <select value={form.frequency} onChange={e => setForm({ ...form, frequency: e.target.value as 'weekly' | 'biweekly' | 'semimonthly' | 'monthly' })} className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white">
            <option value="weekly">Weekly</option>
            <option value="biweekly">Every 2 weeks</option>
            <option value="semimonthly">Twice a month</option>
            <option value="monthly">Monthly</option>
          </select>
        </div>
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Start/Next Date</label>
          <input type="date" value={form.startDate} onChange={e => setForm({ ...form, startDate: e.target.value })} className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white" />
        </div>
        <label className="block text-xs text-gray-500">Ends on (optional)
          <input type="date" value={form.endDate} min={form.startDate} onChange={e=>setForm({...form,endDate:e.target.value})}
            className="block w-full mt-1 p-3 text-base bg-gray-800 border border-gray-700 rounded-lg text-white"/>
          {invalidEnd && <span className="negative">Choose the start date or a later day.</span>}
        </label>
        <label className="flex items-center gap-3">
          <input type="checkbox" className="w-5 accent-blue-500" checked={form.variable}
            onChange={e=>setForm({...form,variable:e.target.checked})}/>
          <span>Temporary or irregular income<small className="muted block">Included in the forecast and listed separately from regular paychecks.</small></span>
        </label>
      </div>
      <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
        <button type="button" onClick={onClose} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Cancel</button>
        <button type="button" onClick={handleSave} disabled={!isValid} className="px-4 py-2 bg-blue-600 text-white rounded-lg font-medium disabled:opacity-50">{review ? 'Review impact' : 'Save'}</button>
      </div>
    </div>
  );
}
