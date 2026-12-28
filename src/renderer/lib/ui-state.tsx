import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api } from './api';

export type TouchMode = 'auto' | 'on' | 'off';
interface UIState { focus: boolean; setFocus: (v: boolean) => void; touch: TouchMode; touchActive: boolean; setTouch: (m: TouchMode) => void }
const Ctx = createContext<UIState>({ focus: false, setFocus: () => {}, touch: 'auto', touchActive: false, setTouch: () => {} });
export const useUI = () => useContext(Ctx);

const read = (k: string, d: string) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const write = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

/** Focus mode hides the sidebar and fills the screen (real full screen in the desktop app); touch mode enlarges every control. */
export function UIProvider({ children }: { children: ReactNode }) {
  const [focus, setFocusState] = useState(false);
  const [touch, setTouchState] = useState<TouchMode>(() => read('touch-mode', 'auto') as TouchMode);
  const [coarse, setCoarse] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  useEffect(() => { const m = window.matchMedia('(pointer: coarse)'); const h = () => setCoarse(m.matches); m.addEventListener('change', h); return () => m.removeEventListener('change', h); }, []);
  const touchActive = touch === 'on' || (touch === 'auto' && coarse);
  useEffect(() => { document.documentElement.classList.toggle('touch-ui', touchActive); }, [touchActive]);
  const setTouch = useCallback((m: TouchMode) => { write('touch-mode', m); setTouchState(m); }, []);
  const setFocus = useCallback((v: boolean) => { setFocusState(v); void api('app.setFullscreen', v).catch(() => undefined); }, []);
  useEffect(() => {
    if (!focus) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocus(false); };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [focus, setFocus]);
  useEffect(() => { const h = (e: KeyboardEvent) => { if (e.key === 'F11') { e.preventDefault(); setFocus(!focus); } }; window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h); }, [focus, setFocus]);
  const value = useMemo(() => ({ focus, setFocus, touch, touchActive, setTouch }), [focus, setFocus, touch, touchActive, setTouch]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
