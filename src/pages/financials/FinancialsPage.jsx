import { lazy, Suspense, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import TopNav from '../../components/TopNav';
import Segmented from '../../components/Segmented';
import { fetchFunds, thisYear } from '../../lib/financials';
import './Financials.css';

/*
 * Financials, for admins (user, 2026-10-22: "create a financials tab on the
 * main menu. When clicked, there are several tabs like 'Giving', 'Dinner',
 * 'Accounts', etc. Similar to Realm Accounting"). Giving is entered in Pillar
 * in weekly batches; Accounts are the church's funds; Expenses, Budget,
 * Deposits and Statements beside them.
 *
 * The page is the Admin page's: a large title, the sections as a sliding
 * segmented row, and white cards. The tab is kept in the address (?tab=), so a
 * reload or a link lands on the same one. Each tab is its own file, loaded
 * when first opened, and reads the funds and the year from here.
 */

const TABS = [
  { key: 'giving',     label: 'Giving',     load: () => import('./tabs/GivingTab') },
  { key: 'dinner',     label: 'Dinner',     load: () => import('./tabs/DinnerTab') },
  { key: 'accounts',   label: 'Accounts',   load: () => import('./tabs/AccountsTab') },
  { key: 'expenses',   label: 'Expenses',   load: () => import('./tabs/ExpensesTab') },
  { key: 'budget',     label: 'Budget',     load: () => import('./tabs/BudgetTab') },
  { key: 'deposits',   label: 'Deposits',   load: () => import('./tabs/DepositsTab') },
  { key: 'statements', label: 'Statements', load: () => import('./tabs/StatementsTab') },
];
const VIEWS = Object.fromEntries(TABS.map(t => [t.key, lazy(t.load)]));

export default function FinancialsPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(t => t.key === params.get('tab')) ? params.get('tab') : 'giving';
  const [year, setYear] = useState(thisYear());
  const [funds, setFunds] = useState({ rows: [], missing: false, loaded: false });

  const reloadFunds = () => fetchFunds().then(r => setFunds({ ...r, loaded: true }));
  useEffect(() => { reloadFunds(); }, []);

  const View = VIEWS[tab];
  const years = Array.from({ length: 6 }, (_, i) => thisYear() - i);

  return (
    <div className="fn-wrap">
      <TopNav />
      <main className="fn-scroll">
        <div className="fn-container">
          <header className="fn-hero">
            <div className="fn-hero-l">
              <span className="fn-pill">Admins only</span>
              <h1 className="fn-title">Church <em>financials</em></h1>
            </div>
            <label className="fn-year">
              <span>Year</span>
              <select value={year} onChange={e => setYear(Number(e.target.value))} aria-label="Year">
                {years.map(y => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          </header>

          <Segmented role="tablist" label="Financials sections" className="fn-tabs" value={tab}
            onChange={k => setParams(p => { const n = new URLSearchParams(p); n.set('tab', k); return n; }, { replace: true })}
            options={TABS.map(t => ({ key: t.key, label: t.label }))} />

          {funds.missing ? (
            <div className="fn-card fn-setup">
              <h2 className="fn-card-title">Set up <em>financials</em></h2>
              <p>An admin needs to run supabase/financials.sql once. Then giving, funds, expenses, the budget and deposits are kept here.</p>
            </div>
          ) : (
            <div className="fn-content" key={tab}>
              <Suspense fallback={<div className="fn-card fn-loading"><span className="fn-spin" />Loading…</div>}>
                <View year={year} funds={funds.rows} fundsLoaded={funds.loaded} reloadFunds={reloadFunds} />
              </Suspense>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
