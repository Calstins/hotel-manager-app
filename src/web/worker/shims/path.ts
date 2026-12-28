const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/');
const path = {
  join: (...p: string[]) => norm(p.filter(Boolean).join('/')),
  resolve: (...p: string[]) => norm(p.filter(Boolean).join('/')),
  dirname: (p: string) => { const n = norm(p); const i = n.lastIndexOf('/'); return i <= 0 ? '/' : n.slice(0, i); },
  basename: (p: string) => norm(p).split('/').pop() ?? '',
  extname: (p: string) => { const b = norm(p).split('/').pop() ?? ''; const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i) : ''; },
};
export default path;
export const { join, resolve, dirname, basename, extname } = path;
