import { useEffect, useMemo, useState } from 'react';
import { Printer, FileDown, FileSpreadsheet, Play, Check } from 'lucide-react';
import { api } from '@/lib/api';
import { saveFile } from '@/lib/files';
import { useQuery } from '@/lib/hooks';
import { naira, dOnly } from '@/lib/format';
import { useAction, useAuth, useDialogs, useToast } from '@/lib/providers';
import { Button, Card, Empty, ErrorBox, Field, Input, PageHeader, Spinner, Stat, cn } from '@/components/ui';
import { addDays, localDate, startOfMonth } from '@shared/dates';

/** Pick one or several reports for one period; view them on screen, or download them together as a single PDF. */
export function ReportsPage() {
  const { can, session } = useAuth(); const dialogs = useDialogs(); const toast = useToast(); const { run, busy } = useAction(); const types = useQuery(() => api('reports.types'), []);
  const owner = session?.user.role === 'owner'; const [sel, setSel] = useState<string[]>(['daily_revenue']); const [from, setFrom] = useState(startOfMonth(localDate())); const [to, setTo] = useState(localDate());
  const [reps, setReps] = useState<any[] | null>(null); const [err, setErr] = useState<string | null>(null);
  // Only keep reports this role can open (the default pick, "daily_revenue", is not available to every role).
  useEffect(() => { const av = (types.data ?? []).map((t: any) => t.type); if (!av.length) return; setSel((s) => { const keep = s.filter((x) => av.includes(x)); return keep.length === s.length && keep.length ? s : keep.length ? keep : [av[0]]; }); }, [types.data]);
  const groups = useMemo(() => { const m = new Map<string, any[]>(); for (const t of types.data ?? []) { const g = t.group ?? 'Reports'; m.set(g, [...(m.get(g) ?? []), t]); } return [...m.entries()]; }, [types.data]);
  const input = { types: sel, from, to }; const toggle = (t: string) => { setSel((s) => (s.includes(t) ? s.filter((x) => x !== t) : [...s, t])); setReps(null); };
  const gen = async () => { setErr(null); const out: any[] = []; for (const t of sel) { try { out.push(await api('reports.run', { type: t, from, to })); } catch (e: any) { setErr(e.message); setReps(null); return; } } setReps(out); };
  const pdf = async () => { const d: any = await run(() => api('reports.pdfDoc', input)); if (!d) return;
    const r: any = await run(async () => { try { return await api('print.pdf', d.html, d.filename, d.paper, { pageNumbers: true }); } catch (e: any) { if (e?.code === 'NOT_FOUND') return { fallback: true }; throw e; } });
    if (r?.ok) toast.ok('PDF saved.'); else if (r?.fallback) dialogs.showDoc(d); };
  const print = async () => { const d: any = await run(() => api('reports.pdfDoc', input)); if (d) dialogs.showDoc(d); };
  const sheet = async (fmt: 'xlsx' | 'csv') => { const f = await run(() => api('reports.sheet', input, fmt)); if (f && (await saveFile(f))) toast.ok(fmt === 'csv' ? 'CSV saved.' : 'Excel file saved.'); };
  const cell = (c: any, v: any) => (v == null || v === '' ? '—' : c.type === 'money' ? naira(v) : c.type === 'date' ? dOnly(v) : String(v));
  const preset = (k: string) => { const t = localDate(); if (k === 'today') { setFrom(t); setTo(t); } else if (k === 'week') { setFrom(addDays(t, -6)); setTo(t); } else if (k === 'month') { setFrom(startOfMonth(t)); setTo(t); } else { setFrom(addDays(t, -89)); setTo(t); } setReps(null); };
  return (<div><PageHeader title="Reports" sub="Choose one or more reports, then view them or download one PDF with your company details" />
    <Card className="mb-4 p-4"><div className="mb-3 flex items-center justify-between"><div className="text-sm font-medium text-ink-700">1. Choose reports <span className="font-normal text-ink-400">({sel.length} selected)</span></div>
      <div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => { setSel((types.data ?? []).map((t: any) => t.type)); setReps(null); }}>Select all</Button><Button size="sm" variant="ghost" onClick={() => { setSel([]); setReps(null); }}>Clear</Button></div></div>
      {types.loading && !types.data ? <Spinner /> : <div className="space-y-3">{groups.map(([g, list]) => <div key={g}>{groups.length > 1 && <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-400">{g}</div>}<div className="flex flex-wrap gap-2">{list.map((t: any) => { const on = sel.includes(t.type); return (
        <button key={t.type} type="button" onClick={() => toggle(t.type)} aria-pressed={on} className={cn('flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm transition', on ? 'border-lagoon-600 bg-lagoon-700 text-white' : 'border-ink-200 bg-white text-ink-700 hover:border-lagoon-400')}>{on && <Check className="h-3.5 w-3.5" />}{t.label}</button>); })}</div></div>)}</div>}
      <div className="mb-2 mt-4 text-sm font-medium text-ink-700">2. Choose the period</div>
      <div className="flex flex-wrap items-end gap-3"><Field label="From"><Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setReps(null); }} /></Field><Field label="To"><Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setReps(null); }} /></Field>
        <div className="flex gap-1 pb-0.5">{[['today', 'Today'], ['week', '7 days'], ['month', 'This month'], ['q', '90 days']].map(([k, l]) => <Button key={k} size="sm" variant="ghost" onClick={() => preset(k)}>{l}</Button>)}</div>
        <div className="ml-auto flex flex-wrap gap-2"><Button loading={busy && !reps} disabled={!sel.length} onClick={gen}><Play className="h-4 w-4" />View on screen</Button>
          {can('reports.pdf') && <Button variant="secondary" disabled={!sel.length || busy} onClick={pdf}><FileDown className="h-4 w-4" />Download PDF</Button>}{can('reports.pdf') && <Button variant="ghost" disabled={!sel.length || busy} onClick={print}><Printer className="h-4 w-4" />Print</Button>}
          {owner && <><Button variant="secondary" disabled={!sel.length || busy} onClick={() => sheet('xlsx')}><FileSpreadsheet className="h-4 w-4" />Excel</Button><Button variant="ghost" disabled={!sel.length || busy} onClick={() => sheet('csv')}>CSV</Button></>}</div></div>
      {can('reports.pdf') && <p className="mt-2 text-xs text-ink-400">The PDF carries your company details, the date, and the name of the person who downloaded it. Spreadsheet export is for the owner only.</p>}</Card>
    {err && <ErrorBox message={err} />}{busy && !reps && !err && <Spinner />}
    {!reps ? (!err && <Card><Empty title="Pick reports and a period" hint="Tick as many reports as you need, then press View on screen or Download PDF." /></Card>) : <div className="space-y-6">{reps.map((rep) => <div key={rep.type} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{rep.title}</h2><span className="text-sm text-ink-500">{dOnly(rep.from)} – {dOnly(rep.to)}</span></div>
      {rep.summary.length > 0 && <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{rep.summary.map((s: any) => <Stat key={s.label} label={s.label} value={s.value} />)}</div>}
      <Card className="overflow-x-auto">{!rep.rows.length ? <Empty title="No data in this period" /> : <table className="w-full text-sm"><thead><tr className="border-b border-ink-200 bg-ink-50 text-left text-xs uppercase tracking-wide text-ink-500">{rep.columns.map((c: any) => <th key={c.key} className={`px-3 py-2 ${['money', 'int'].includes(c.type) ? 'text-right' : ''}`}>{c.label}</th>)}</tr></thead>
        <tbody>{rep.rows.map((r: any, i: number) => <tr key={i} className="border-b border-ink-100 last:border-0">{rep.columns.map((c: any) => <td key={c.key} className={`px-3 py-2 ${['money', 'int'].includes(c.type) ? 'text-right tabular-nums' : ''}`}>{cell(c, r[c.key])}</td>)}</tr>)}</tbody></table>}</Card></div>)}</div>}</div>);
}
