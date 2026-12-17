'use client';

import { formatDateStr } from '@/lib/schedule';
import { useState, useMemo } from 'react';
import { Expense } from '@/lib/types';
import { projectPayoff, resolveInterestMethod } from '@/lib/payoff';

const formatCurrency = (amount: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(amount);

interface CreditCardFormProps {
  review?: boolean;
  expense: Expense | null;
  onSave: (data: Omit<Expense, 'id'>) => void;
  onClose: () => void;
  defaultMonth?: string; // YYYY-MM format
}

export default function CreditCardForm({ review, expense, onSave, onClose, defaultMonth }: CreditCardFormProps) {
  const [form, setForm] = useState({
    name: expense?.name || '',
    amount: expense?.amount?.toString() || '',
    dayOfMonth: expense?.startDate ? parseInt(expense.startDate.split('-')[2], 10) : 1,
    startMonth: expense?.startDate?.substring(0, 7) || defaultMonth || formatDateStr(new Date()).substring(0, 7),
    currentBalance: expense?.creditCard?.currentBalance?.toString() || expense?.creditCard?.totalDebt?.toString() || '',
    balanceAsOfDate: expense?.creditCard?.balanceAsOfDate || formatDateStr(new Date()),
    originalDebt: expense?.creditCard?.totalDebt?.toString() || '',
    apr: expense?.creditCard?.apr?.toString() || '0',
    minimumPayment: expense?.creditCard?.minimumPayment?.toString() || ''
  });

  // Optional end date — lets this card stop on a specific date (e.g., if you move or transfer the balance)
  const [endDate, setEndDate] = useState(expense?.endDate || '');
  const startDateStr = `${form.startMonth}-${String(form.dayOfMonth).padStart(2, '0')}`;
  const endBeforeStart = endDate !== '' && endDate < startDateStr;

  // Payoff outlook, from the same engine the projection uses — a card compounds
  // daily unless the balance dialog says otherwise, so a local monthly loop here
  // would quietly disagree with the numbers on the dashboard.
  const payoffCalc = useMemo(() => {
    const payment = parseFloat(form.amount);
    const debt = parseFloat(form.currentBalance);
    if (!(payment > 0) || !(debt > 0)) return null;
    return projectPayoff(debt, [payment], parseFloat(form.apr) || 0, 'monthly', {
      method: resolveInterestMethod(expense?.creditCard?.interestMethod, 'credit_card'),
      escrow: expense?.creditCard?.escrowPortion
    });
  }, [form.amount, form.currentBalance, form.apr, expense]);

  const handleSave = () => {
    if (!isValid) return;

    const currentBalance = parseFloat(form.currentBalance);

    onSave({
      name: form.name,
      amount: parseFloat(form.amount),
      frequency: 'monthly',
      startDate: startDateStr,
      endDate: endDate || undefined,
      category: 'credit_card',
      creditCard: {
        totalDebt: parseFloat(form.originalDebt) || currentBalance,
        currentBalance: currentBalance,
        balanceAsOfDate: form.balanceAsOfDate,
        apr: parseFloat(form.apr) || 0,
        minimumPayment: parseFloat(form.minimumPayment || form.amount),
        // Set in the balance dialog, not here — carry them through so saving this
        // form doesn't silently reset how interest accrues or drop the escrow split.
        interestMethod: expense?.creditCard?.interestMethod,
        escrowPortion: expense?.creditCard?.escrowPortion
      }
    });
  };

  // A card whose payment barely covers the interest still needs to be tracked —
  // that's exactly the situation worth seeing in a projection. Warn, don't block.
  const isValid = form.name.trim() && form.startMonth && form.balanceAsOfDate && Number(form.amount) > 0 && Number.isFinite(Number(form.amount)) && parseFloat(form.currentBalance) > 0 && !endBeforeStart;

  const dayOptions = Array.from({ length: 31 }, (_, i) => i + 1);
  
  const getOrdinal = (n: number) => {
    if (n === 1) return '1st';
    if (n === 2) return '2nd';
    if (n === 3) return '3rd';
    return n + 'th';
  };

  return (
    <div>
      <div className="p-4 space-y-4">
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Card Name</label>
          <input 
            type="text" 
            value={form.name} 
            onChange={e => setForm({ ...form, name: e.target.value })} 
            className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white" 
            placeholder="e.g., Chase Freedom" 
          />
        </div>
        
        <div className="p-3 bg-purple-500/5 border border-purple-500/20 rounded-lg space-y-3">
          <div className="text-xs text-purple-400 uppercase font-semibold">Current Balance</div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs text-gray-500 block mb-1">Balance Amount</label>
              <input 
                type="number" 
                value={form.currentBalance} 
                onChange={e => setForm({ ...form, currentBalance: e.target.value })} 
                className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" 
                step="0.01" 
                min="0" 
              />
            </div>
            <div>
              <label className="text-xs text-gray-500 block mb-1">As of Date</label>
              <input 
                type="date" 
                value={form.balanceAsOfDate} 
                onChange={e => setForm({ ...form, balanceAsOfDate: e.target.value })} 
                className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white" 
              />
            </div>
          </div>
          <div className="text-xs text-gray-500">Enter the balance shown on your statement or app as of this date. Projections calculate forward from here.</div>
        </div>
        
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">APR % (0 if none)</label>
            <input 
              type="number" 
              value={form.apr} 
              onChange={e => setForm({ ...form, apr: e.target.value })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" 
              step="0.01" 
              min="0" 
            />
          </div>
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">Original Debt (optional)</label>
            <input 
              type="number" 
              value={form.originalDebt} 
              onChange={e => setForm({ ...form, originalDebt: e.target.value })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" 
              step="0.01" 
              min="0"
              placeholder="For tracking progress"
            />
          </div>
        </div>
        
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">Monthly Payment</label>
            <input 
              type="number" 
              value={form.amount} 
              onChange={e => setForm({ ...form, amount: e.target.value })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" 
              step="0.01" 
              min="0" 
            />
          </div>
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">Minimum Payment</label>
            <input 
              type="number" 
              value={form.minimumPayment} 
              onChange={e => setForm({ ...form, minimumPayment: e.target.value })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white font-mono" 
              step="0.01" 
              min="0" 
              placeholder="Optional"
            />
          </div>
        </div>
        
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">First Payment Month</label>
            <input 
              type="month" 
              value={form.startMonth} 
              onChange={e => setForm({ ...form, startMonth: e.target.value })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white" 
            />
          </div>
          <div>
            <label className="text-xs text-gray-500 uppercase block mb-1">Due Day</label>
            <select 
              value={form.dayOfMonth} 
              onChange={e => setForm({ ...form, dayOfMonth: parseInt(e.target.value) })} 
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white"
            >
              {dayOptions.map(day => (
                <option key={day} value={day}>{getOrdinal(day)}</option>
              ))}
            </select>
          </div>
        </div>

        {/* Optional end date — lets this card stop on a specific date (e.g., if you move or transfer the balance) */}
        <div>
          <label className="text-xs text-gray-500 uppercase block mb-1">Ends On (optional)</label>
          <div className="flex gap-2">
            <input
              type="date"
              value={endDate}
              min={startDateStr}
              onChange={e => setEndDate(e.target.value)}
              className="w-full p-3 bg-gray-800 border border-gray-700 rounded-lg text-white"
            />
            {endDate && (
              <button
                type="button"
                onClick={() => setEndDate('')}
                className="px-3 py-2 bg-gray-800 hover:bg-gray-700 text-gray-300 border border-gray-700 rounded-lg text-sm whitespace-nowrap"
              >
                Clear
              </button>
            )}
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {endDate ? 'Nothing projects after this date; past entries stay visible.' : 'Leave blank to continue until the balance is paid off.'}
          </p>
          {endBeforeStart && (
            <p className="text-xs text-red-400 mt-1">End date can&apos;t be before the first payment.</p>
          )}
        </div>

        {payoffCalc && (
          <div className={`p-4 rounded-lg border ${payoffCalc.months < 0 ? 'bg-yellow-500/10 border-yellow-500/30' : 'bg-purple-500/10 border-purple-500/30'}`}>
            {payoffCalc.months < 0 ? (
              <div className="text-yellow-300">
                <div className="font-semibold">Payment doesn&apos;t cover the interest</div>
                <div className="text-xs text-yellow-400/70 mt-1">
                  The balance will grow instead of shrink. You can still save this — the projection
                  will show the payment every month with no payoff date.
                </div>
              </div>
            ) : (
              <>
                <div className="flex justify-between items-start mb-3">
                  <div>
                    <div className="text-xs text-purple-400 uppercase">Payoff Time</div>
                    <div className="font-mono text-2xl font-bold text-purple-300">
                      {payoffCalc.months} months
                    </div>
                    <div className="text-xs text-purple-400/70">
                      ({Math.floor(payoffCalc.months / 12)} years {payoffCalc.months % 12} months)
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-purple-400 uppercase">Total Cost</div>
                    <div className="font-mono text-lg font-semibold text-purple-300">
                      {formatCurrency(payoffCalc.totalPaid)}
                    </div>
                  </div>
                </div>
                {payoffCalc.totalInterest > 0 && (
                  <div className="pt-3 border-t border-purple-500/20 flex justify-between text-sm">
                    <span className="text-purple-400/70">Interest paid:</span>
                    <span className="font-mono text-purple-300">{formatCurrency(payoffCalc.totalInterest)}</span>
                  </div>
                )}
                <div className="text-xs text-purple-400/50 mt-2">
                  Payments stop automatically when balance reaches $0.
                </div>
              </>
            )}
          </div>
        )}
      </div>
      
      <div className="flex justify-end gap-3 p-4 border-t border-gray-800">
        <button type="button" onClick={onClose} className="px-4 py-2 bg-gray-800 text-white rounded-lg">Cancel</button>
        <button type="button" onClick={handleSave} disabled={!isValid} className="px-4 py-2 bg-purple-600 text-white rounded-lg font-medium disabled:opacity-50">{review ? 'Review impact' : 'Save'}</button>
      </div>
    </div>
  );
}
