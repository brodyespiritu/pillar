import { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Routes, Route, Navigate, useLocation, matchPath } from 'react-router-dom';
import { useAuth } from './context/AuthContext';
import LoginPage from './pages/auth/LoginPage';
import RsvpPage from './pages/rsvp/RsvpPage';
import RsvpHome from './pages/rsvp/RsvpHome';
import PublicForm from './pages/rsvp/PublicForm';
import InfoUpdatePage from './pages/rsvp/InfoUpdatePage';
import RsvpFormsPage from './pages/rsvp/RsvpFormsPage';
import MobileNav from './components/MobileNav';
import PINPage   from './pages/auth/PINPage';
import HomePage  from './pages/home/HomePage';
import CaresPage from './pages/care/CaresPage';
import CareTextsPage from './pages/care/CareTextsPage';
import GuestsPage from './pages/guests/GuestsPage';
import CalendarPage from './pages/calendar/CalendarPage';
import PlaybooksPage from './pages/playbooks/PlaybooksPage';
import PlaybookDetail from './pages/playbooks/PlaybookDetail';
import CalendarWidget from './pages/calendar/CalendarWidget';
import EmailPage from './pages/email/EmailPage';
import AdminPage from './pages/admin/AdminPage';
import SmsPage from './pages/sms/SmsPage';
import MembersPage from './pages/members/MembersPage';
import ChurchGroupsPage from './pages/groups/ChurchGroupsPage';
import ReportsPage from './pages/reports/ReportsPage';
import TimecardPage from './pages/timecard/TimecardPage';
import ProfilePage from './pages/profile/ProfilePage';
import MaintenancePage from './pages/timecard/MaintenancePage';
import CheckInPage from './pages/checkin/CheckInPage';
import KitchenPage from './pages/checkin/KitchenPage';
import FinancialsPage from './pages/financials/FinancialsPage';
import PayPage from './pages/pay/PayPage';
import ServicePlanner from './pages/services/ServicePlanner';
import OnboardingWizard from './pages/onboarding/OnboardingWizard';
import AppHomePage from './pages/app/HomePage';
import BulletinPage from './pages/app/BulletinPage';
import GroupsPage from './pages/app/GroupsPage';
import WatchPage from './pages/app/WatchPage';
import LivePage from './pages/app/LivePage';
import NotificationsPage from './pages/app/NotificationsPage';
import AppSettingsPage from './pages/app/SettingsPage';
import WebsiteHomePage from './pages/website/WebsiteHomePage';
import WebsiteCalendarPage from './pages/website/WebsiteCalendarPage';
import { SettingsProvider } from './context/SettingsContext';
import { ControlProvider } from './context/ControlContext';
import { normalizeRole, isMaintenance } from './lib/admin';
import './context/control.css';

/*
 * bethesda.rsvp is the congregation's front door, not the staff app's. Its root
 * is the reservation form, so a link posted as just the domain opens straight
 * onto it — no path, no token, no sign-in.
 *
 * This is decided in the app rather than by a Vercel rewrite: a rewrite changes
 * the path the server resolves but leaves the address bar alone, and the router
 * reads the address bar, so the root would still resolve to the staff home.
 */
const isRsvpHost = typeof window !== 'undefined'
  && /(^|\.)bethesda\.rsvp$/i.test(window.location.hostname);

export default function App() {
  const { user, profile, pinVerified, loading, lock } = useAuth();
  const isAdmin = normalizeRole(profile?.role) === 'Admin';
  const [everVerified, setEverVerified] = useState(false);
  const { pathname } = useLocation();
  /* "/checkin", "/checkin/", "/CheckIn" — whatever the router itself treats as the check-in page —
     and the kitchen's to-go screen under it, which is part of check-in. */
  const onCheckin = !!matchPath('/checkin/*', pathname);
  const wasCheckin = useRef(onCheckin);
  const [leftCheckin, setLeftCheckin] = useState(false);

  useEffect(() => { if (pinVerified) setEverVerified(true); }, [pinVerified]);
  useEffect(() => { if (!user) setEverVerified(false); }, [user]);

  /* Dinner check-in sits on a shared iPad in the line, signed in. Leaving it
     any way at all — its ×, a back swipe, a menu — asks for the PIN before
     the rest of Pillar shows (review, 2026-10-22). Watched here rather than
     in the page itself, so every way out is covered; in a layout effect, so
     it happens before the next page is ever painted; and with the full PIN
     screen rather than the see-through one, so nothing shows behind it. */
  useLayoutEffect(() => {
    if (wasCheckin.current && !onCheckin && pinVerified) { setLeftCheckin(true); lock(); }
    wasCheckin.current = onCheckin;
  }, [onCheckin, pinVerified, lock]);
  useEffect(() => { if (pinVerified) setLeftCheckin(false); }, [pinVerified]);

  if (loading) {
    return (
      <div style={{
        height: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg)',
      }}>
        <div style={{
          width: 32,
          height: 32,
          border: '2px solid var(--border)',
          borderTopColor: 'var(--accent)',
          borderRadius: '50%',
          animation: 'spin 0.7s linear infinite',
        }} />
        <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      </div>
    );
  }

  /*
   * Signed out, the only thing the congregation can reach is the RSVP page —
   * it is the target of a link the church posts publicly, so it must render
   * before the sign-in gate. Everything else is still the login screen.
   */
  if (!user) return (
    <Routes>
      <Route path="/rsvp" element={<RsvpHome />} />
      <Route path="/rsvp/:token" element={<RsvpPage />} />
      <Route path="/dinner" element={<RsvpPage />} />
      <Route path="/form/:slug" element={<PublicForm />} />
      {/* members check and correct their own record (user, 2026-12-08) */}
      <Route path="/update" element={<InfoUpdatePage />} />
      <Route path="/"     element={isRsvpHost ? <RsvpHome /> : <LoginPage />} />
      <Route path="*"     element={<LoginPage />} />
    </Routes>
  );

  // First login → walk the user through account setup before anything else.
  if (profile && profile.onboarded === false) return <OnboardingWizard />;

  /* The maintenance team see their timecard and nothing else (user, 2026-10-21:
     "For our maintenance team, just show a clock in/out button, their
     timecard, and their previous hours worked in a month view"). */
  const routes = isMaintenance(profile) ? (
    <Routes>
      <Route path="/"  element={isRsvpHost ? <RsvpHome /> : <MaintenancePage />} />
      {/* the public pages stay reachable, as they are signed out */}
      <Route path="/rsvp" element={<RsvpHome />} />
      <Route path="/rsvp/:token" element={<RsvpPage />} />
      <Route path="/dinner" element={<RsvpPage />} />
      <Route path="/form/:slug" element={<PublicForm />} />
      <Route path="*"  element={<Navigate to="/" replace />} />
    </Routes>
  ) : (
    <SettingsProvider>
      <ControlProvider>
      {/* Phones get a bottom tab bar; it hides itself above 767px. Not on dinner check-in, which stands alone. */}
      {/* Check-in and Payments are screens of their own, with their own way out. */}
      {!onCheckin && !matchPath('/pay', pathname) && <MobileNav />}
      <Routes>
        <Route path="/"       element={isRsvpHost ? <RsvpHome /> : <HomePage />} />
        <Route path="/cares"  element={<CaresPage />} />
        <Route path="/cares/texts" element={<CareTextsPage />} />
        <Route path="/guests"   element={<GuestsPage />} />
        <Route path="/calendar" element={<CalendarPage />} />
        <Route path="/playbooks"     element={<PlaybooksPage />} />
        <Route path="/playbooks/:id" element={<PlaybookDetail />} />
        <Route path="/widget/calendar" element={<CalendarWidget />} />
        <Route path="/rsvp" element={<RsvpHome />} />
        <Route path="/rsvp/:token" element={<RsvpPage />} />
        <Route path="/dinner" element={<RsvpPage />} />
        <Route path="/form/:slug" element={<PublicForm />} />
        <Route path="/rsvps" element={<RsvpFormsPage />} />
        <Route path="/email"    element={<EmailPage />} />
        <Route path="/admin"    element={<AdminPage />} />
        <Route path="/sms"      element={<SmsPage />} />
        <Route path="/members"  element={<MembersPage />} />
        {/* Groups, a page of its own and the only place to make one (user, 2026-10-26). */}
        <Route path="/groups"   element={<ChurchGroupsPage />} />
        <Route path="/reports"  element={<ReportsPage />} />
        <Route path="/timecard" element={<TimecardPage />} />
        <Route path="/profile"  element={<ProfilePage />} />
        {/* The maintenance team's screen, for anyone else to open too — to try it (user, 2026-10-21: "Show the timeclock on my phone, Brody so I can test it"). */}
        <Route path="/timeclock" element={<MaintenancePage />} />
        {/* Dinner check-in on the church iPad: the page alone, no menu (user, 2026-10-22). */}
        <Route path="/checkin" element={<CheckInPage />} />
        {/* The kitchen's iPad: tonight's plates to go, as they're checked in (user, 2026-10-22). */}
        <Route path="/checkin/kitchen" element={<KitchenPage />} />
        {/* Financials: giving, funds, dinner money, expenses, budget, deposits, statements — admins only (user, 2026-10-22). */}
        <Route path="/financials" element={isAdmin ? <FinancialsPage /> : <Navigate to="/" replace />} />
        {/* Payments: tap to pay, for Stripe later (user, 2026-10-29) — admins only while nothing is connected. */}
        <Route path="/pay" element={isAdmin ? <PayPage /> : <Navigate to="/" replace />} />
        <Route path="/services" element={<ServicePlanner />} />

        {/* Bethesda App admin — gated to admins only */}
        <Route path="/app"               element={isAdmin ? <Navigate to="/app/home" replace /> : <Navigate to="/" replace />} />
        <Route path="/app/home"          element={isAdmin ? <AppHomePage />       : <Navigate to="/" replace />} />
        <Route path="/app/bulletin"      element={isAdmin ? <BulletinPage />      : <Navigate to="/" replace />} />
        <Route path="/app/groups"        element={isAdmin ? <GroupsPage />        : <Navigate to="/" replace />} />
        <Route path="/app/watch"         element={isAdmin ? <WatchPage />         : <Navigate to="/" replace />} />
        <Route path="/app/live"          element={isAdmin ? <LivePage />          : <Navigate to="/" replace />} />
        <Route path="/app/notifications" element={isAdmin ? <NotificationsPage /> : <Navigate to="/" replace />} />
        <Route path="/app/settings"      element={isAdmin ? <AppSettingsPage />   : <Navigate to="/" replace />} />
        {/* the App section's older addresses */}
        <Route path="/app/announcements" element={<Navigate to="/app/bulletin" replace />} />
        <Route path="/app/sermons"       element={<Navigate to="/app/watch" replace />} />
        <Route path="/app/media"         element={<Navigate to="/app/watch?tab=featured" replace />} />

        {/* Website — page-by-page editors for the public site. Admin-gated like /app. */}
        <Route path="/website"           element={isAdmin ? <WebsiteHomePage />   : <Navigate to="/" replace />} />
        <Route path="/website/calendar"  element={isAdmin ? <WebsiteCalendarPage /> : <Navigate to="/" replace />} />

        <Route path="*"      element={<Navigate to="/" replace />} />
      </Routes>
      </ControlProvider>
    </SettingsProvider>
  );

  if (!pinVerified) {
    // First PIN after login → full blue screen.
    // Re-lock while already in the app → blur the page they were on, card on top.
    return everVerified && !leftCheckin
      ? (<>{routes}<PINPage overlay /></>)
      : <PINPage />;
  }

  return routes;
}
