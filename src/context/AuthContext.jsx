import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { resumeCheckin, watchUnlocked } from '../lib/autoUpdate';

const AuthContext = createContext({});

/* Check-in reloaded by itself for a new build, open when it went: it opens again (lib/autoUpdate). Read once, as the app loads. */
let resumed = resumeCheckin();

export function AuthProvider({ children }) {
  const [user, setUser]           = useState(null);
  const [profile, setProfile]     = useState(null);
  const [pinVerified, setPinVerified] = useState(false);
  const [loading, setLoading]     = useState(true);
  const userId = useRef(null);
  const unlocked = useRef(false);

  useEffect(() => { unlocked.current = pinVerified; }, [pinVerified]);
  useEffect(() => { watchUnlocked(() => unlocked.current); }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      userId.current = session?.user?.id ?? userId.current;
      setUser(session?.user ?? null);
      if (session?.user && resumed) setPinVerified(true);
      resumed = false;
      if (session?.user) fetchProfile(session.user.id);
      else setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      const same = !!session?.user && session.user.id === userId.current;
      userId.current = session?.user?.id ?? null;
      setUser(session?.user ?? null);
      /* The church iPad's dinner check-in stays open through the evening: the
         same person's session waking or refreshing doesn't ask for the PIN
         there, nor on the kitchen's to-go screen (leaving them does — App.jsx).
         Everywhere else, as before. */
      if (!(same && /^\/checkin(\/kitchen)?\/?$/i.test(window.location.pathname))) setPinVerified(false);
      if (session?.user) fetchProfile(session.user.id);
      else { setProfile(null); setLoading(false); }
    });

    return () => subscription.unsubscribe();
  }, []);

  async function fetchProfile(userId) {
    const { data } = await supabase
      .from('staff')
      .select('*')
      .eq('id', userId)
      .single();
    setProfile(data);
    setLoading(false);
  }

  async function signInWithEmail(email, password) {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return { error };
  }

  async function signInWithGoogle() {
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google' });
    return { error };
  }

  // PIN is verified server-side against a bcrypt hash; the hash never leaves the DB.
  /*
   * `holdMs` lets the caller play an unlock animation before the PIN screen
   * disappears. Flipping the flag immediately unmounts the screen mid-frame,
   * so the lock never gets to open. The answer is returned straight away
   * either way — only the state change waits.
   */
  async function verifyPin(pin, holdMs = 0) {
    if (!(await checkPin(pin))) return false;
    unlock(holdMs);
    return true;
  }

  /* The PIN's answer alone, without opening the lock — turning Touch ID on
     asks for the PIN first, and opens the lock only once that is done. */
  async function checkPin(pin) {
    if (!user) return false;
    const { data, error } = await supabase.rpc('verify_pin', { input: pin });
    if (error) { console.error('verify_pin', error.message); return false; }
    return data === true;
  }

  /*
   * Open the lock. Called after a right PIN, or after Touch ID (lib/touchId.js)
   * has read a finger the system accepts for the signed-in person's computer.
   */
  function unlock(holdMs = 0) {
    if (!user) return;
    if (holdMs > 0) setTimeout(() => setPinVerified(true), holdMs);
    else setPinVerified(true);
  }

  // Set (or change) the current user's PIN — hashed server-side.
  async function setPin(pin) {
    if (!user) return false;
    const { error } = await supabase.rpc('set_pin', { input: pin });
    if (error) { console.error('set_pin', error.message); return false; }
    return true;
  }

  // Finish first-login onboarding: refresh the profile and unlock the app.
  async function completeOnboarding() {
    if (user) await fetchProfile(user.id);
    setPinVerified(true);
  }

  /* Ask for the PIN again without signing out — as the church iPad leaves dinner check-in. */
  function lock() {
    setPinVerified(false);
  }

  async function signOut() {
    setPinVerified(false);
    setProfile(null);
    await supabase.auth.signOut();
  }

  return (
    <AuthContext.Provider value={{
      user, profile, pinVerified, loading,
      signInWithEmail, signInWithGoogle, verifyPin, checkPin, unlock, setPin, completeOnboarding, signOut, lock,
    }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
