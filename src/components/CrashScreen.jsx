import { Component } from 'react';

/*
 * When something on a page breaks, Pillar says so and offers a way back,
 * instead of a blank white screen (user, 2026-10-26: "barbara only sees a
 * white screen on pillar"). What broke is printed small underneath, so a
 * picture of the screen says exactly what happened.
 *
 * A page left open across a deploy can find its code files gone; that kind of
 * break reloads by itself, once a minute at most.
 */
const STALE = /dynamically imported module|Importing a module script failed|ChunkLoadError|Loading chunk/i;
const RELOADED = 'pillar.crashReload';

export default class CrashScreen extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    console.error('Pillar crashed:', error, info?.componentStack);
    if (!STALE.test(String(error?.message || error))) return;
    let last = 0;
    try { last = Number(sessionStorage.getItem(RELOADED)) || 0; } catch { /* private mode */ }
    if (Date.now() - last < 60_000) return;
    try { sessionStorage.setItem(RELOADED, String(Date.now())); } catch { /* private mode */ }
    window.location.reload();
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const what = String(error?.message || error || 'Unknown error').slice(0, 300);
    return (
      <div style={{
        minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
        boxSizing: 'border-box', background: 'var(--page, #F4F6F9)', fontFamily: "'Inter', system-ui, sans-serif",
      }}>
        <div role="alert" style={{
          width: '100%', maxWidth: 440, padding: '36px 32px 32px', boxSizing: 'border-box', borderRadius: 28,
          background: '#fff', boxShadow: '0 24px 60px rgba(11, 53, 88, 0.12)', display: 'flex', flexDirection: 'column', gap: 14,
        }}>
          <h1 style={{
            margin: 0, fontFamily: "'Inter Tight', 'Inter', sans-serif", fontSize: 30, fontWeight: 500,
            letterSpacing: '-0.03em', lineHeight: 1.1, color: '#0B3558',
          }}>
            Pillar hit a problem
          </h1>
          <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, color: '#4A6178' }}>Reloading usually clears it.</p>
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <button type="button" onClick={() => window.location.reload()} style={{
              height: 46, padding: '0 22px', border: 'none', borderRadius: 999, background: '#0B3558', color: '#fff',
              fontSize: 15, fontWeight: 600, cursor: 'pointer',
            }}>
              Reload Pillar
            </button>
            <button type="button" onClick={() => { window.location.href = '/'; }} style={{
              height: 46, padding: '0 20px', border: 'none', borderRadius: 999, background: '#E8ECF1', color: '#0B3558',
              fontSize: 15, fontWeight: 600, cursor: 'pointer',
            }}>
              Home
            </button>
          </div>
          <code style={{
            marginTop: 8, padding: '10px 12px', borderRadius: 12, background: '#F5F6F8', color: '#5F7690',
            fontSize: 12, lineHeight: 1.45, overflowWrap: 'anywhere', whiteSpace: 'pre-wrap',
          }}>
            {window.location.pathname} · {what}
          </code>
        </div>
      </div>
    );
  }
}
