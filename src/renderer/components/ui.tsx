import * as Dialog from '@radix-ui/react-dialog';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Loader2, X, Inbox, Eye, EyeOff, Maximize2, Minimize2 } from 'lucide-react';
import { useUI } from '@/lib/ui-state';
import React from 'react';
import { titleCase, naira, nairaShort } from '@/lib/format';

export const cn = (...i: ClassValue[]) => twMerge(clsx(i));

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'brass'; size?: 'sm' | 'md' | 'lg'; loading?: boolean };
export const Button = React.forwardRef<HTMLButtonElement, BtnProps>(({ className, variant = 'primary', size = 'md', loading, disabled, children, ...p }, ref) => (
  <button ref={ref} disabled={disabled || loading} className={cn('inline-flex items-center justify-center gap-2 rounded-md font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-lagoon-400 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap',
    size === 'sm' ? 'h-8 px-3 text-xs' : size === 'lg' ? 'h-11 px-5 text-base' : 'h-9 px-4 text-sm',
    variant === 'primary' && 'bg-lagoon-700 text-white hover:bg-lagoon-800', variant === 'secondary' && 'bg-white text-ink-800 border border-ink-200 hover:bg-ink-50',
    variant === 'danger' && 'bg-danger text-white hover:bg-red-800', variant === 'ghost' && 'text-ink-600 hover:bg-ink-100', variant === 'brass' && 'bg-brass-500 text-white hover:bg-brass-600', className)} {...p}>
    {loading && <Loader2 className="h-4 w-4 animate-spin" />}{children}
  </button>));
Button.displayName = 'Button';

const field = 'w-full rounded-md border border-ink-200 bg-white px-3 text-sm text-ink-900 placeholder:text-ink-400 focus:border-lagoon-500 focus:outline-none focus:ring-2 focus:ring-lagoon-100 disabled:bg-ink-50 disabled:text-ink-500';
export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(({ className, ...p }, ref) => {
  const [show, setShow] = React.useState(false);
  if (p.type !== 'password') return <input ref={ref} className={cn(field, 'h-9', className)} {...p} />;
  // Password boxes get an eye button to reveal what was typed.
  return (<div className={cn('relative', className)}><input ref={ref} className={cn(field, 'h-9 w-full pr-11')} {...p} type={show ? 'text' : 'password'} />
    <button type="button" tabIndex={-1} aria-label={show ? 'Hide password' : 'Show password'} title={show ? 'Hide password' : 'Show password'} onMouseDown={(e) => e.preventDefault()} onClick={() => setShow((v) => !v)} className="touch-target absolute inset-y-0 right-0 flex w-10 items-center justify-center text-ink-400 hover:text-ink-700">{show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}</button></div>);
});
Input.displayName = 'Input';
export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement>>(({ className, ...p }, ref) => <textarea ref={ref} className={cn(field, 'py-2 min-h-[72px]', className)} {...p} />);
Textarea.displayName = 'Textarea';
export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(({ className, children, ...p }, ref) => <select ref={ref} className={cn(field, 'h-9 pr-8', className)} {...p}>{children}</select>);
Select.displayName = 'Select';

export function Field({ label, hint, error, children, className }: { label: string; hint?: string; error?: string | null; children: React.ReactNode; className?: string }) {
  // A <label> forwards a click to its first control AFTER the click was handled. When a picker inside it (guest list, room grid...)
  // swaps its own buttons, that stray click lands on the replacement button and undoes the choice. Clicks that start on a button or link
  // inside the field therefore must not be forwarded.
  const stop = (e: React.MouseEvent<HTMLLabelElement>) => { const b = (e.target as HTMLElement).closest('button, a, [role="button"]'); if (b && e.currentTarget.contains(b)) e.preventDefault(); };
  return (<label onClick={stop} className={cn('block', className)}><span className="mb-1 block text-xs font-medium text-ink-600">{label}</span>{children}
    {hint && !error && <span className="mt-1 block text-xs text-ink-400">{hint}</span>}{error && <span className="mt-1 block text-xs text-danger">{error}</span>}</label>);
}
export const Card = ({ className, children }: { className?: string; children: React.ReactNode }) => <div className={cn('rounded-lg border border-ink-200 bg-white shadow-sm', className)}>{children}</div>;
export const CardHeader = ({ title, action, sub }: { title: React.ReactNode; action?: React.ReactNode; sub?: string }) => (
  <div className="flex items-center justify-between gap-3 border-b border-ink-100 px-4 py-3"><div><h3 className="text-sm font-semibold text-ink-800">{title}</h3>{sub && <p className="text-xs text-ink-500">{sub}</p>}</div>{action}</div>);

const TONES: Record<string, string> = {
  available: 'bg-emerald-50 text-emerald-700 border-emerald-200', occupied: 'bg-lagoon-50 text-lagoon-800 border-lagoon-200', reserved: 'bg-brass-50 text-brass-600 border-brass-100',
  dirty: 'bg-orange-50 text-orange-700 border-orange-200', maintenance: 'bg-red-50 text-red-700 border-red-200',
  pending: 'bg-ink-100 text-ink-600 border-ink-200', confirmed: 'bg-lagoon-50 text-lagoon-800 border-lagoon-200', checked_in: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  checked_out: 'bg-ink-100 text-ink-600 border-ink-200', cancelled: 'bg-red-50 text-red-700 border-red-200', no_show: 'bg-orange-50 text-orange-700 border-orange-200',
  open: 'bg-brass-50 text-brass-600 border-brass-100', closed: 'bg-emerald-50 text-emerald-700 border-emerald-200', completed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  reversed: 'bg-red-50 text-red-700 border-red-200', paid: 'bg-emerald-50 text-emerald-700 border-emerald-200', room_charged: 'bg-lagoon-50 text-lagoon-800 border-lagoon-200', void: 'bg-red-50 text-red-700 border-red-200',
  active: 'bg-emerald-50 text-emerald-700 border-emerald-200', inactive: 'bg-ink-100 text-ink-500 border-ink-200', synced: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  failed: 'bg-red-50 text-red-700 border-red-200', requires_review: 'bg-orange-50 text-orange-700 border-orange-200', syncing: 'bg-lagoon-50 text-lagoon-800 border-lagoon-200',
  new: 'bg-ink-100 text-ink-600 border-ink-200', sent: 'bg-brass-50 text-brass-600 border-brass-100', preparing: 'bg-lagoon-50 text-lagoon-800 border-lagoon-200', ready: 'bg-emerald-50 text-emerald-700 border-emerald-200', served: 'bg-ink-100 text-ink-600 border-ink-200',
};
export const Badge = ({ tone, children, className }: { tone?: string; children: React.ReactNode; className?: string }) => (
  <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide', TONES[tone ?? ''] ?? 'bg-ink-100 text-ink-600 border-ink-200', className)}>{children}</span>);
export const StatusBadge = ({ status }: { status: string }) => <Badge tone={status}>{titleCase(status)}</Badge>;

export function Modal({ open, onClose, title, children, footer, width = 'max-w-xl', description }: { open: boolean; onClose: () => void; title: string; children: React.ReactNode; footer?: React.ReactNode; width?: string; description?: string }) {
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-ink-900/50 backdrop-blur-[1px]" />
        <Dialog.Content aria-describedby={undefined} className={cn('fixed left-1/2 top-1/2 z-50 flex max-h-[90vh] w-[94vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-xl bg-white shadow-2xl focus:outline-none', width)}>
          <div className="flex items-start justify-between gap-4 border-b border-ink-100 px-5 py-4">
            <div><Dialog.Title className="text-base font-semibold text-ink-900">{title}</Dialog.Title>{description && <Dialog.Description className="mt-0.5 text-xs text-ink-500">{description}</Dialog.Description>}</div>
            <Dialog.Close className="rounded p-1 text-ink-400 hover:bg-ink-100 hover:text-ink-700" aria-label="Close"><X className="h-4 w-4" /></Dialog.Close>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-ink-100 bg-ink-50/60 px-5 py-3 rounded-b-xl">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>);
}

export function PageHeader({ title, sub, actions }: { title: string; sub?: string; actions?: React.ReactNode }) {
  const { focus, setFocus } = useUI();
  return (<div className="mb-4 flex flex-wrap items-end justify-between gap-3"><div><h1 className="text-xl font-semibold tracking-tight text-ink-900">{title}</h1>{sub && <p className="text-sm text-ink-500">{sub}</p>}</div>
    <div className="flex flex-wrap items-center gap-2">{actions}<button type="button" onClick={() => setFocus(!focus)} title={focus ? 'Exit full screen (Esc)' : 'Full screen without the menu (F11)'} className="flex h-9 items-center gap-1.5 rounded-md border border-ink-200 bg-white px-3 text-sm font-medium text-ink-700 hover:bg-ink-100">{focus ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}<span className="hidden md:inline">{focus ? 'Exit full screen' : 'Full screen'}</span></button></div></div>);
}
export const Spinner = ({ label = 'Loading…' }: { label?: string }) => <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-500"><Loader2 className="h-4 w-4 animate-spin" />{label}</div>;
export const Empty = ({ title, hint, action }: { title: string; hint?: string; action?: React.ReactNode }) => (
  <div className="flex flex-col items-center gap-2 py-12 text-center"><Inbox className="h-8 w-8 text-ink-300" /><p className="font-medium text-ink-700">{title}</p>{hint && <p className="max-w-sm text-sm text-ink-500">{hint}</p>}{action}</div>);
export const ErrorBox = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{message}{onRetry && <button className="ml-3 underline" onClick={onRetry}>Retry</button>}</div>);

/** A money figure for a dashboard card: short when large (N898K, N1.25M), with the full amount shown on hover. */
export function Money({ kobo }: { kobo: number | null | undefined }) {
  const full = naira(kobo), short = nairaShort(kobo);
  return <span title={short !== full ? full : undefined}>{short}</span>;
}
export function Stat({ label, value, sub, tone, icon }: { label: string; value: React.ReactNode; sub?: string; tone?: 'default' | 'good' | 'warn' | 'bad'; icon?: React.ReactNode }) {
  return (<Card className="p-4"><div className="flex items-start justify-between"><span className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</span>{icon && <span className="text-lagoon-600">{icon}</span>}</div>
    <div className={cn('mt-1 text-2xl font-semibold tabular-nums', tone === 'good' && 'text-ok', tone === 'warn' && 'text-warn', tone === 'bad' && 'text-danger')}>{value}</div>{sub && <div className="text-xs text-ink-500">{sub}</div>}</Card>);
}

export type Column<T> = { key: string; header: string; cell: (row: T) => React.ReactNode; align?: 'right' | 'center'; className?: string };
const PAGE_SIZES = [10, 25, 50, 100];
function readPageSize(): number { try { const v = Number(localStorage.getItem('hm.pageSize')); return PAGE_SIZES.includes(v) ? v : 25; } catch { return 25; } }

/** Every list in the app. Long lists are split into pages (10 / 25 / 50 / 100 per page); short ones show no pager. */
export function DataTable<T>({ rows, columns, rowKey, onRowClick, empty, dense, paginate = true }: { rows: T[]; columns: Column<T>[]; rowKey: (r: T) => string; onRowClick?: (r: T) => void; empty?: React.ReactNode; dense?: boolean; paginate?: boolean }) {
  const [size, setSize] = React.useState<number>(readPageSize);
  const [page, setPage] = React.useState(0);
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  // Go back to the first page when the list itself changes (a new search or filter), and never sit past the last page.
  const firstKey = total ? rowKey(rows[0]) : '';
  React.useEffect(() => { setPage(0); }, [total, firstKey]);
  const cur = Math.min(page, pages - 1);
  if (!total) return <>{empty ?? <Empty title="Nothing to show yet" />}</>;
  const paged = paginate && total > PAGE_SIZES[0];
  const view = paged ? rows.slice(cur * size, cur * size + size) : rows;
  const from = cur * size + 1, to = Math.min(total, cur * size + size);
  const pick = (n: number) => { setSize(n); setPage(0); try { localStorage.setItem('hm.pageSize', String(n)); } catch { /* ignore */ } };
  const nums: (number | '...')[] = [];
  for (let i = 0; i < pages; i++) if (i === 0 || i === pages - 1 || Math.abs(i - cur) <= 1) nums.push(i); else if (nums[nums.length - 1] !== '...') nums.push('...');
  const btn = 'rounded-md border border-ink-200 px-2.5 py-1 text-xs font-medium text-ink-700 hover:bg-ink-50 disabled:cursor-not-allowed disabled:opacity-40';
  return (
    <div>
      <div className="overflow-x-auto"><table className="w-full text-sm">
        <thead><tr className="border-b border-ink-200 bg-ink-50 text-left text-[11px] uppercase tracking-wide text-ink-500">{columns.map((c) => <th key={c.key} className={cn('px-3 py-2 font-semibold', c.align === 'right' && 'text-right', c.align === 'center' && 'text-center')}>{c.header}</th>)}</tr></thead>
        <tbody>{view.map((r) => (<tr key={rowKey(r)} onClick={onRowClick ? () => onRowClick(r) : undefined} className={cn('border-b border-ink-100 last:border-0', onRowClick && 'cursor-pointer hover:bg-lagoon-50/50')}>
          {columns.map((c) => <td key={c.key} className={cn(dense ? 'px-3 py-1.5' : 'px-3 py-2.5', c.align === 'right' && 'text-right tabular-nums', c.align === 'center' && 'text-center', c.className)}>{c.cell(r)}</td>)}</tr>))}</tbody>
      </table></div>
      {paged && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-3 py-2 text-xs text-ink-500" data-testid="pager">
          <div className="flex items-center gap-2">
            <span>Showing {from}-{to} of {total}</span>
            <label className="flex items-center gap-1">Rows per page
              <select value={size} onChange={(e) => pick(Number(e.target.value))} className="rounded-md border border-ink-200 bg-white px-1 py-0.5 text-xs">{PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}</select></label>
          </div>
          {pages > 1 && (
            <div className="flex items-center gap-1">
              <button className={btn} disabled={cur === 0} onClick={() => setPage(cur - 1)}>Previous</button>
              {nums.map((n, i) => n === '...' ? <span key={'e' + i} className="px-1">...</span> : <button key={n} onClick={() => setPage(n)} className={cn(btn, n === cur && 'border-lagoon-600 bg-lagoon-600 text-white hover:bg-lagoon-600')}>{n + 1}</button>)}
              <button className={btn} disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>Next</button>
            </div>)}
        </div>)}
    </div>);
}

export function Tabs({ tabs, value, onChange }: { tabs: { id: string; label: string; count?: number }[]; value: string; onChange: (id: string) => void }) {
  return (<div className="flex gap-1 border-b border-ink-200">{tabs.map((t) => (
    <button key={t.id} onClick={() => onChange(t.id)} className={cn('-mb-px border-b-2 px-3 py-2 text-sm font-medium', value === t.id ? 'border-lagoon-600 text-lagoon-800' : 'border-transparent text-ink-500 hover:text-ink-800')}>
      {t.label}{t.count != null && <span className="ml-1.5 rounded-full bg-ink-100 px-1.5 text-[11px]">{t.count}</span>}</button>))}</div>);
}
export const Toolbar = ({ children }: { children: React.ReactNode }) => <div className="flex flex-wrap items-center gap-2 border-b border-ink-100 px-4 py-3">{children}</div>;
