import type { Ctx } from '../core/context';
import type { Permission } from '@shared/permissions';
import { AppError } from '../core/errors';
import { audit } from './audit';
import { localDate } from '@shared/dates';
import { csvParse, csvStringify, excelDateToIso, xlsxBuild, xlsxParse, type Cell } from '../core/sheet-codec';
import { createGuest, normPhone } from './guests';
import { saveRoom, listRooms, listCategories as listRoomCategories } from './rooms';
import { saveMenuCategory, saveMenuItem, listMenu } from './pos';
import { setItemPrice, priceMatrix } from './pricing';
import { saveProduct, listProducts, listUnits, listProductCategories } from './inventory';
import { saveSupplier, listSuppliers } from './purchasing';
import { recordExpense, listExpenses, listCategories as listExpenseCategories } from './expenses';

/** Spreadsheet import / export. Import: only roles that may add that kind of record by hand (the manage permission). Export: owner only. */
export interface FileOut { filename: string; mime: string; base64: string }
export const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const toFile = (filename: string, buf: Buffer | string, mime: string): FileOut => ({ filename, mime, base64: Buffer.from(buf).toString('base64') });

type ColType = 'text' | 'money' | 'int' | 'num' | 'date' | 'bool' | 'phone';
interface Col { key: string; label: string; type?: ColType; required?: boolean; example?: string; hint?: string; aliases?: string[] }
interface ImportState { [k: string]: any }
interface Entity {
  key: string; label: string; file: string; viewPerm: Permission | null; // null = every signed-in role
  managePerm: Permission; // needed to import: importing adds records, so the role must be allowed to add them by hand
  columns(ctx: Ctx): Col[];
  rows(ctx: Ctx): Record<string, any>[];                      // for export (values already display-ready; money in kobo)
  add(ctx: Ctx, r: Record<string, any>, st: ImportState): 'created' | 'skipped';
}
const elevate = (ctx: Ctx, ...p: Permission[]): Ctx => ({ ...ctx, perms: new Set([...ctx.perms, ...p]) });
const lc = (v: unknown) => String(v ?? '').trim().toLowerCase();
const yesno = (v: unknown) => (v ? 'Yes' : 'No');
const skip = (why: string): never => { throw Object.assign(new AppError('SKIPPED', why), { skip: true }); };

// ---------------------------------------------------------------------------------------------------- entities
const GUESTS: Entity = {
  key: 'guests', label: 'Guests', file: 'Guests', viewPerm: null, managePerm: 'guests.manage',
  columns: () => [
    { key: 'full_name', label: 'Full name', required: true, example: 'Example Guest (delete this row)', aliases: ['name', 'guest name', 'guest'] },
    { key: 'phone', label: 'Phone', type: 'phone', example: '08012345678', aliases: ['phone number', 'mobile', 'telephone', 'tel'] },
    { key: 'email', label: 'Email', example: 'guest@example.com', aliases: ['e-mail'] },
    { key: 'address', label: 'Address', example: '12 Allen Avenue, Ikeja' },
    { key: 'nationality', label: 'Nationality', example: 'Nigerian' },
    { key: 'id_type', label: 'ID type', example: 'National ID', hint: 'Passport, National ID, Driver licence…', aliases: ['id'] },
    { key: 'id_number', label: 'ID number', example: 'A1234567', aliases: ['id no'] },
    { key: 'notes', label: 'Notes', example: 'Prefers a quiet room' },
  ],
  rows: (ctx) => ctx.store.db.all('SELECT * FROM guests ORDER BY full_name COLLATE NOCASE'),
  add(ctx, r) {
    if (r.email) { const dup = ctx.store.db.all('SELECT full_name, email FROM guests').find((g) => lc(g.email) === lc(r.email)); if (dup) skip(`Same email as ${dup.full_name}`); }
    try { createGuest(elevate(ctx, 'guests.manage'), r); return 'created'; }
    catch (e: any) { if (e?.code === 'DUPLICATE_GUEST') skip(`Same phone as ${e.details?.existing?.full_name ?? 'an existing guest'}`); throw e; }
  },
};

const ROOMS: Entity = {
  key: 'rooms', label: 'Rooms', file: 'Rooms', viewPerm: 'rooms.view', managePerm: 'rooms.manage',
  columns: () => [
    { key: 'number', label: 'Room number', required: true, example: '101', aliases: ['room', 'room no', 'number'] },
    { key: 'category', label: 'Category', required: true, example: 'Standard', hint: 'Must match an existing room category', aliases: ['room category', 'type'] },
    { key: 'floor', label: 'Floor', example: '1' }, { key: 'description', label: 'Description', example: 'Garden view' },
    { key: 'rate', label: 'Own rate per night', type: 'money', example: '', hint: 'Leave empty to use the category rate', aliases: ['rate', 'price'] }, { key: 'notes', label: 'Notes' },
  ],
  rows: (ctx) => listRooms(ctx).map((r: any) => ({ number: r.number, category: r.category_name, floor: r.floor, description: r.description, rate: r.rate_kobo, notes: r.notes })),
  add(ctx, r, st) {
    st.roomCats ??= new Map(listRoomCategories(ctx).map((c: any) => [lc(c.name), c.id]));
    const cat = st.roomCats.get(lc(r.category)); if (!cat) throw new AppError('VALIDATION', `Room category "${r.category}" does not exist. Create it first or use: ${[...st.roomCats.keys()].join(', ')}`);
    if (ctx.store.db.get('SELECT 1 x FROM rooms WHERE lower(number)=lower(?)', r.number)) skip(`Room ${r.number} already exists`);
    saveRoom(elevate(ctx, 'rooms.manage'), { number: r.number, category_id: cat, floor: r.floor ?? null, description: r.description ?? null, rate_kobo: r.rate ?? null, notes: r.notes ?? null }); return 'created';
  },
};

const MENU: Entity = {
  key: 'menu', label: 'Restaurant & bar menu', file: 'Menu', viewPerm: 'pos.view', managePerm: 'pos.menu_manage',
  columns: (ctx) => [
    { key: 'name', label: 'Item name', required: true, example: 'Pepsi 50cl', aliases: ['name', 'item'] },
    { key: 'category', label: 'Menu category', required: true, example: 'Soft drinks', hint: 'A new category is created if it does not exist', aliases: ['category'] },
    { key: 'price', label: 'Normal price', type: 'money', required: true, example: '1200', aliases: ['price', 'selling price'] },
    { key: 'station', label: 'Prepared at', example: 'bar', hint: 'kitchen or bar (default kitchen)', aliases: ['station'] },
    { key: 'description', label: 'Description' }, { key: 'available', label: 'Available', type: 'bool', example: 'Yes', hint: 'Yes or No (default Yes)' },
    ...ctx.store.db.all<any>('SELECT * FROM price_categories WHERE is_active=1 ORDER BY sort_order, name COLLATE NOCASE').map((c) => ({ key: `price:${c.id}`, label: `Price: ${c.name}`, type: 'money' as const, example: '', hint: `Price for ${c.name} guests; empty = normal price`, aliases: [`${c.name} price`, c.name] })),
  ],
  rows(ctx) {
    const { items } = priceMatrix(elevate(ctx, 'pricing.manage'));
    const cats = ctx.store.db.all<any>('SELECT * FROM menu_categories'); const by = new Map(cats.map((c) => [c.id, c.name]));
    const full = listMenu(ctx, true).items; const meta = new Map(full.map((i: any) => [i.id, i]));
    return items.map((i: any) => { const m: any = meta.get(i.id); const out: Record<string, any> = { name: i.name, category: i.category ?? by.get(m?.category_id), price: i.price_kobo, station: i.station, description: m?.description ?? '', available: m?.is_available ? 1 : 0 }; for (const [k, v] of Object.entries(i.prices)) out[`price:${k}`] = v; return out; });
  },
  add(ctx, r, st) {
    const el = elevate(ctx, 'pos.menu_manage', 'pricing.manage');
    st.menuCats ??= new Map(ctx.store.db.all<any>('SELECT * FROM menu_categories').map((c) => [lc(c.name), c.id]));
    const station = lc(r.station) === 'bar' ? 'bar' : 'kitchen'; if (r.station && !['bar', 'kitchen'].includes(lc(r.station))) throw new AppError('VALIDATION', 'Prepared at must be kitchen or bar.');
    let cat = st.menuCats.get(lc(r.category));
    if (cat && ctx.store.db.get('SELECT 1 x FROM menu_items WHERE category_id=? AND lower(name)=lower(?)', cat, r.name)) skip(`${r.name} is already on the menu`);
    if (!cat) { cat = saveMenuCategory(el, { name: r.category, kind: station === 'bar' ? 'drink' : 'food' }).id as string; st.menuCats.set(lc(r.category), cat); }
    const item = saveMenuItem(el, { category_id: cat, name: r.name, description: r.description || null, price_kobo: r.price, station, is_available: r.available ?? true });
    for (const [k, v] of Object.entries(r)) if (k.startsWith('price:') && v != null) setItemPrice(el, { menu_item_id: item.id, price_category_id: k.slice(6), price_kobo: v });
    return 'created';
  },
};

const PRODUCTS: Entity = {
  key: 'products', label: 'Products (inventory)', file: 'Products', viewPerm: 'products.view', managePerm: 'products.manage',
  columns: () => [
    { key: 'name', label: 'Product name', required: true, example: 'Basmati rice', aliases: ['name', 'product'] }, { key: 'sku', label: 'SKU', example: 'RICE-001', hint: 'Generated if empty', aliases: ['code'] },
    { key: 'barcode', label: 'Barcode' }, { key: 'category', label: 'Category', required: true, example: 'Food Ingredients', hint: 'Must match an existing product category' },
    { key: 'unit', label: 'Unit', required: true, example: 'kg', hint: 'Unit name or short name, e.g. kg, pcs, ctn', aliases: ['uom'] },
    { key: 'purchase_price', label: 'Buying price per unit', type: 'money', example: '1400', aliases: ['cost', 'purchase price', 'cost price'] }, { key: 'selling_price', label: 'Selling price', type: 'money' },
    { key: 'min_stock', label: 'Minimum stock', type: 'num', example: '5' }, { key: 'reorder_level', label: 'Reorder level', type: 'num', example: '10' }, { key: 'max_stock', label: 'Maximum stock', type: 'num' },
    { key: 'track_expiry', label: 'Track expiry', type: 'bool', example: 'No', hint: 'Yes or No' }, { key: 'description', label: 'Description' },
  ],
  rows: (ctx) => listProducts(ctx, { include_inactive: true } as any).map((p: any) => ({ name: p.name, sku: p.sku, barcode: p.barcode, category: p.category_name, unit: p.unit_abbr, purchase_price: p.purchase_price_kobo, selling_price: p.selling_price_kobo, min_stock: p.min_stock_milli / 1000, reorder_level: p.reorder_milli / 1000, max_stock: p.max_stock_milli / 1000, track_expiry: p.track_expiry ? 1 : 0, description: p.description })),
  add(ctx, r, st) {
    st.pcats ??= new Map(listProductCategories(ctx).map((c: any) => [lc(c.name), c.id])); st.units ??= new Map(listUnits(ctx).flatMap((u: any) => [[lc(u.name), u.id], [lc(u.abbr), u.id]]));
    const category_id = st.pcats.get(lc(r.category)); if (!category_id) throw new AppError('VALIDATION', `Product category "${r.category}" does not exist.`);
    const unit_id = st.units.get(lc(r.unit)); if (!unit_id) throw new AppError('VALIDATION', `Unit "${r.unit}" does not exist.`);
    if (r.sku && ctx.store.db.get('SELECT 1 x FROM products WHERE sku=?', String(r.sku).toUpperCase())) skip(`SKU ${r.sku} already exists`);
    if (ctx.store.db.get('SELECT 1 x FROM products WHERE lower(name)=lower(?) AND is_active=1', r.name)) skip(`${r.name} already exists`);
    saveProduct(elevate(ctx, 'products.manage'), { name: r.name, sku: r.sku ?? null, barcode: r.barcode ?? null, category_id, unit_id, description: r.description ?? null, purchase_price_kobo: r.purchase_price ?? 0, selling_price_kobo: r.selling_price ?? null,
      min_stock: r.min_stock ?? 0, reorder_level: r.reorder_level ?? 0, max_stock: r.max_stock ?? 0, track_expiry: !!r.track_expiry }); return 'created';
  },
};

const SUPPLIERS: Entity = {
  key: 'suppliers', label: 'Suppliers', file: 'Suppliers', viewPerm: 'suppliers.view', managePerm: 'suppliers.manage',
  columns: () => [
    { key: 'name', label: 'Supplier name', required: true, example: 'Mama Put Foods Ltd', aliases: ['name', 'supplier'] }, { key: 'contact_person', label: 'Contact person', example: 'Mrs Bola' },
    { key: 'phone', label: 'Phone', type: 'phone', example: '08011112222' }, { key: 'email', label: 'Email' }, { key: 'address', label: 'Address' },
    { key: 'category', label: 'Supplies', example: 'Food', hint: 'What they supply' }, { key: 'tax_id', label: 'Tax ID' }, { key: 'notes', label: 'Notes' },
  ],
  rows: (ctx) => listSuppliers(ctx, { include_inactive: true }),
  add(ctx, r) { if (ctx.store.db.get('SELECT 1 x FROM suppliers WHERE lower(name)=lower(?)', r.name)) skip(`${r.name} already exists`); saveSupplier(elevate(ctx, 'suppliers.manage'), { name: r.name, contact_person: r.contact_person, phone: r.phone, email: r.email, address: r.address, category: r.category, tax_id: r.tax_id, notes: r.notes }); return 'created'; },
};

const EXPENSES: Entity = {
  key: 'expenses', label: 'Expenses', file: 'Expenses', viewPerm: 'expenses.view', managePerm: 'expenses.manage',
  columns: () => [
    { key: 'date', label: 'Date', type: 'date', required: true, example: localDate(), hint: 'YYYY-MM-DD or DD/MM/YYYY', aliases: ['expense date'] },
    { key: 'category', label: 'Category', required: true, example: 'Utilities', hint: 'Must match an existing expense category' },
    { key: 'description', label: 'Description', required: true, example: 'Diesel for generator' }, { key: 'amount', label: 'Amount', type: 'money', required: true, example: '45000' },
    { key: 'method', label: 'Paid by', example: 'cash', hint: 'cash, transfer, pos or other (default cash)', aliases: ['method', 'payment method'] }, { key: 'notes', label: 'Notes' },
  ],
  rows: (ctx) => listExpenses(ctx).filter((e: any) => e.status === 'active').map((e: any) => ({ date: e.expense_date, category: e.category_name, description: e.description, amount: e.amount_kobo, method: e.method, notes: e.notes })),
  add(ctx, r, st) {
    st.ecats ??= new Map(listExpenseCategories(ctx).map((c: any) => [lc(c.name), c.id])); const category_id = st.ecats.get(lc(r.category)); if (!category_id) throw new AppError('VALIDATION', `Expense category "${r.category}" does not exist.`);
    const method = lc(r.method) || 'cash'; if (!['cash', 'transfer', 'pos', 'other'].includes(method)) throw new AppError('VALIDATION', 'Paid by must be cash, transfer, pos or other.');
    if (ctx.store.db.get("SELECT 1 x FROM expenses WHERE status='active' AND expense_date=? AND lower(description)=lower(?) AND amount_kobo=? AND method=?", r.date, r.description, r.amount, method)) skip('Same expense already recorded');
    recordExpense(elevate(ctx, 'expenses.manage'), { category_id, description: r.description, amount_kobo: r.amount, method, expense_date: r.date, notes: r.notes ?? null }); return 'created';
  },
};

export const ENTITIES: Record<string, Entity> = Object.fromEntries([GUESTS, ROOMS, MENU, PRODUCTS, SUPPLIERS, EXPENSES].map((e) => [e.key, e]));
function entity(key: string): Entity { const e = ENTITIES[key]; if (!e) throw new AppError('NOT_FOUND', 'Unknown spreadsheet type.'); return e; }
const canImport = (ctx: Ctx, e: Entity) => ctx.perms.has(e.managePerm) && (!e.viewPerm || ctx.perms.has(e.viewPerm));
const mustImport = (ctx: Ctx, e: Entity) => { if (!canImport(ctx, e)) throw new AppError('FORBIDDEN', `Your role cannot add ${e.label.toLowerCase()}, so it cannot import them.`); };
const isOwner = (ctx: Ctx) => ctx.user.role === 'owner';

/** What this user may do with spreadsheets (drives the buttons). */
export function capabilities(ctx: Ctx) { return { can_export: isOwner(ctx), entities: Object.values(ENTITIES).map((e) => ({ key: e.key, label: e.label, can_import: canImport(ctx, e) })) }; }

// ---------------------------------------------------------------------------------------------------- template + export
const money = (k: unknown) => (k == null || k === '' ? '' : Number(k) / 100);
const bundle = (rows: Cell[][], name: string, fmt: 'xlsx' | 'csv', filename: string, extra: { name: string; rows: Cell[][] }[] = []) =>
  fmt === 'csv' ? toFile(filename + '.csv', csvStringify(rows), 'text/csv') : toFile(filename + '.xlsx', xlsxBuild([{ name, rows }, ...extra]), XLSX_MIME);

/** A blank file with the right headings, one example row and an instructions sheet. Anyone who may import may download it. */
export function template(ctx: Ctx, key: string, fmt: 'xlsx' | 'csv' = 'xlsx'): FileOut {
  const e = entity(key); mustImport(ctx, e); const cols = e.columns(ctx);
  const head = cols.map((c) => c.label); const example = cols.map((c) => c.example ?? '');
  const help: Cell[][] = [['Column', 'Required?', 'What to type'], ...cols.map((c) => [c.label, c.required ? 'Yes' : 'No', [c.hint, c.type === 'money' ? 'Amount in naira, e.g. 1200 or 1,200.50' : c.type === 'bool' ? 'Yes or No' : c.type === 'date' ? 'YYYY-MM-DD' : '', c.example ? `e.g. ${c.example}` : ''].filter(Boolean).join('. ')]),
    [], ['How to import'], ['1. Fill in one row per record under the headings. Delete the example row.'], ['2. Keep the first row (the headings) as it is. Columns can be in any order; unknown columns are ignored.'], ['3. Save as Excel or CSV, then use Import in the app. You will see a check of every row before anything is saved.'], ['Records that already exist are skipped, never overwritten.']];
  return bundle([head, example], e.label, fmt, `${e.file}-template`, [{ name: 'Instructions', rows: help }]);
}

/** Everything in the list as a spreadsheet. Owner only. */
export function exportData(ctx: Ctx, key: string, fmt: 'xlsx' | 'csv' = 'xlsx'): FileOut {
  if (!isOwner(ctx)) throw new AppError('FORBIDDEN', 'Only the owner can export data to a spreadsheet.');
  const e = entity(key); const cols = e.columns(ctx); const data = e.rows(ctx);
  const body: Cell[][] = [cols.map((c) => (c.type === 'money' ? `${c.label} (₦)` : c.label)), ...data.map((r) => cols.map((c) => { const v = r[c.key]; return c.type === 'money' ? money(v) : c.type === 'bool' ? yesno(v) : v ?? ''; }))];
  audit(ctx, 'data.export', e.key, undefined, { rows: data.length, format: fmt });
  return bundle(body, e.label, fmt, `${e.file}-${localDate()}`);
}

// ---------------------------------------------------------------------------------------------------- import
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const stripNote = (s: string) => s.replace(/\(₦\)/g, '').replace(/\(required\)|\*/gi, '');
function readFile(file: { name: string; data: string }): Cell[][] {
  if (!file?.data) throw new AppError('VALIDATION', 'No file was chosen.');
  const buf = Buffer.from(file.data, 'base64'); if (buf.length > 6_000_000) throw new AppError('VALIDATION', 'That file is too large (6 MB maximum).');
  const isXlsx = buf.length > 3 && buf[0] === 0x50 && buf[1] === 0x4b; // PK zip signature
  if (/\.xls$/i.test(file.name) && !isXlsx) throw new AppError('VALIDATION', 'Old .xls files are not supported. In Excel choose Save As → Excel Workbook (.xlsx) or CSV.');
  const rows = isXlsx ? xlsxParse(buf).rows : csvParse(buf.toString('utf8'));
  if (rows.length < 2) throw new AppError('VALIDATION', 'The file has no data rows. Download the template and fill it in.');
  return rows;
}
function parseValue(col: Col, raw: Cell): any {
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return undefined;
  const t = col.type ?? 'text';
  if (t === 'text') return typeof raw === 'number' ? String(raw) : String(raw).trim();
  if (t === 'phone') { const s = typeof raw === 'number' ? String(raw) : String(raw).trim(); return /^[789]\d{9}$/.test(s) ? '0' + s : s; } // Excel drops the leading 0 of Nigerian numbers
  if (t === 'money') { const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/[₦,\s]|NGN/gi, '')); if (!Number.isFinite(n) || n < 0) throw new AppError('VALIDATION', `${col.label}: "${raw}" is not a valid amount.`); return Math.round(n * 100); }
  if (t === 'int' || t === 'num') { const n = typeof raw === 'number' ? raw : Number(String(raw).replace(/,/g, '')); if (!Number.isFinite(n) || n < 0 || (t === 'int' && !Number.isInteger(n))) throw new AppError('VALIDATION', `${col.label}: "${raw}" is not a valid number.`); return n; }
  if (t === 'bool') { const s = lc(raw); if (['yes', 'y', 'true', '1'].includes(s)) return true; if (['no', 'n', 'false', '0'].includes(s)) return false; throw new AppError('VALIDATION', `${col.label}: use Yes or No.`); }
  // date
  if (typeof raw === 'number') return excelDateToIso(raw);
  const s = String(raw).trim(); let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s); let y: string, mo: string, d: string;
  if (m) [, y, mo, d] = m; else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, d, mo, y] = m; else throw new AppError('VALIDATION', `${col.label}: "${s}" is not a date (use YYYY-MM-DD or DD/MM/YYYY).`);
  const iso = `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`; if (isNaN(+new Date(iso + 'T00:00:00Z'))) throw new AppError('VALIDATION', `${col.label}: "${s}" is not a real date.`); return iso;
}
export interface ImportResult { dry: boolean; total: number; created: number; skipped: number; failed: number; issues: { row: number; status: 'skipped' | 'failed'; message: string }[]; ignored_columns: string[] }
class DryRun extends Error {}

/** Reads a spreadsheet and adds the new records. With `dry` it checks every row and saves nothing. Existing records are skipped; bad rows are reported, good rows still go in. */
export function importData(ctx: Ctx, key: string, file: { name: string; data: string }, opts: { dry?: boolean } = {}): ImportResult {
  const e = entity(key); mustImport(ctx, e);
  const rows = readFile(file); const cols = e.columns(ctx);
  const byHeader = new Map<string, Col>(); for (const c of cols) for (const n of [c.key, c.label, ...(c.aliases ?? [])]) byHeader.set(norm(stripNote(n)), c);
  const map: (Col | null)[] = rows[0].map((h) => byHeader.get(norm(stripNote(String(h ?? '')))) ?? null);
  const ignored = rows[0].map((h, i) => (map[i] ? null : String(h ?? '').trim())).filter((x): x is string => !!x);
  const missing = cols.filter((c) => c.required && !map.includes(c)).map((c) => c.label);
  if (missing.length) throw new AppError('VALIDATION', `The file is missing the column${missing.length > 1 ? 's' : ''}: ${missing.join(', ')}. Download the template to see the headings.`);
  const res: ImportResult = { dry: !!opts.dry, total: 0, created: 0, skipped: 0, failed: 0, issues: [], ignored_columns: ignored };
  const st: ImportState = {}; const issue = (row: number, status: 'skipped' | 'failed', message: string) => { if (res.issues.length < 300) res.issues.push({ row, status, message }); };
  const run = () => ctx.store.db.tx(() => {
    for (let i = 1; i < rows.length; i++) {
      const line = i + 1; const r: Record<string, any> = {};
      const cells = rows[i]; if (cells.every((c) => c == null || String(c).trim() === '')) continue;
      if (cells.some((c) => typeof c === 'string' && /\(delete this row\)/i.test(c))) continue; // the template's example row
      res.total++;
      try {
        for (let c = 0; c < map.length; c++) if (map[c]) { const v = parseValue(map[c]!, cells[c]); if (v !== undefined) r[map[c]!.key] = v; }
        for (const c of cols) if (c.required && r[c.key] === undefined) throw new AppError('VALIDATION', `${c.label} is required.`);
        const outcome = ctx.store.db.tx(() => e.add(ctx, r, st));
        if (outcome === 'created') res.created++; else res.skipped++;
      } catch (err: any) {
        if (err?.skip) { res.skipped++; issue(line, 'skipped', err.message); }
        else { res.failed++; issue(line, 'failed', err instanceof AppError ? err.message : String(err?.message ?? err)); }
      }
    }
    if (!res.total) throw new AppError('VALIDATION', 'The file has no data rows. Delete the example row only after adding your own.');
    if (opts.dry) throw new DryRun();
    audit(ctx, 'data.import', e.key, undefined, { file: file.name, created: res.created, skipped: res.skipped, failed: res.failed });
  });
  try { run(); } catch (err) { if (!(err instanceof DryRun)) throw err; }
  return res;
}
