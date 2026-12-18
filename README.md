# CashFlow

CashFlow is a mobile-first checkbook for manually planning income, bills, debt payments and savings.

## Run the demo

Tested with Node.js 22 and npm. Install with `npm ci` and start with `npm run dev`. Open [CashFlow](http://localhost:3000) and choose **Try Preview Mode**. With no Supabase configuration, [the demo link](http://localhost:3000/?demo) opens the sample budget directly. Demo changes stay in memory and clear on reload.

## Using the forecast

- Forecast shows today's closing balance, the lowest projected daily close through the same date three months ahead, and the balance on that date. Short months use their final day. The table includes the rest of the final month.
- Select a month to inspect individual entries in **Daily**. Open Income or Expenses from the bottom bar to add and edit entries. Tap the budget name for debt payoff and scenarios, or the gear for settings.
- Swipe the Income or Expenses screen, or use its arrows to change months. The same month carries over to **Daily**. Monthly net uses that month’s scheduled income less its expenses. It excludes the starting balance and adjustments from balance checks.
- Income shows temporary and irregular deposits when they apply to the selected month. The paycheck preview lists pay dates and counts by source for the next two calendar months.
- On either screen, tap a row to manage a schedule or individual payment. **Review impact** compares the selected month and the next three months before you save. **Try in scenario** creates a separate copy. Edits inside that scenario save there until you explicitly use **Make real**. A change to a schedule with earlier rates is reviewed and applied as one schedule.
- Try a purchase or a monthly savings transfer. Save a trial in a scenario, then review and confirm **Make real** to apply an individual change to Reality.
- **Record balance** updates Reality and every scenario. Compare the bank figure against the opening and closing estimates, then choose **Before entries**, **After entries**, or select the entries the bank has already posted. For a partial check only the remaining activity changes the projected close. Older checks remain opening balances. Recording a balance leaves the manual checkmarks alone.
- The scenario review shows the payment date for one-time entries and previews the three-month low for each change applied alone to Reality. The confirmation repeats this preview before saving.

## Daily and Goals

- **Daily** opens in **Every day**, including dates without transactions. Switch to **Activity** for a shorter list or **Calendar** to select a date. Use **+** to enter income, an expense or a balance check.
- Swipe between months or use the month picker. Tap **Full month low** to see the lowest daily close, including earlier days. Forecast's **3-month low** looks forward from today.
- Mark entries cleared in Reality. Choose **Full** to see the complete list or **Compact** to see only uncleared entries and their daily totals. Balances still include cleared entries. The check belongs to that occurrence, date and amount. Moving a payment previews the affected month ends and three-month forecast. Use **Edit schedule** to change the whole series, including its end date.
- Use **+ Wish** for a purchase idea. **Explore options** compares monthly amounts, a target date and **Max at floor**. The table compares daily lows starting on the first transfer date through the end of the 12-month projection. The maximum still checks the full 12 months from today, including days before transfers start.
- **Start saving** schedules transfers. **Try in forecast** previews them in a trial. Transfers kept in **Daily** count toward the goal through today. Moving a goal back to the wish list keeps past entries and removes future transfers. **Update saved balance** records how much is already set aside without taking it out of checking a second time.

## Accounts and storage

Set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` in the build environment or in an untracked `.env.local` for development. Use the project's public client key. Never put a service-role key in the client.

Account mode expects the [existing schema](supabase-schema.sql), including owner-only row policies, a unique row per user, the JSON columns for checkpoints, scenarios and goals, and the trigger that advances `updated_at`. Check an existing installation against that schema before rollout. Checkpoint timing, cleared entries, savings confirmations and scenario goal snapshots use the existing JSON columns.

A failed read pauses editing. Failed writes retain pending changes in memory for retry. Concurrent changes to the saved version pause editing and prompt a reload. Reloading discards pending local changes.

## Checks

Run `npm test` for projection, scenario and data-loading regressions, `npm run typecheck` for TypeScript and `npm run build` for the optimized Next.js app.
