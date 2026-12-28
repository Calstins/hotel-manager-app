import { useSearchParams } from 'react-router-dom';
/** Page tab kept in the address (?tab=…) so the sidebar sub-menu can open a page on a given tab. */
export function useTab(def: string, valid: string[]): [string, (t: string) => void] {
  const [sp, setSp] = useSearchParams(); const t = sp.get('tab'); const cur = t && valid.includes(t) ? t : def;
  return [cur, (v: string) => setSp({ tab: v }, { replace: true })];
}
