import path from 'node:path';
import fs from 'node:fs';
import { ZodError } from 'zod';
import { Db } from './db/connection';
import { migrate } from './db/schema';
import { Store } from './db/store';
import type { Ctx } from './core/context';
import { AppError } from './core/errors';
import { NAV, type Permission } from '@shared/permissions';
import { DEVELOPER, APP_NAME } from '@shared/branding';
import * as auth from './services/auth';
import * as settings from './services/settings';
import * as rooms from './services/rooms';
import * as guests from './services/guests';
import * as reservations from './services/reservations';
import * as stays from './services/stays';
import * as billing from './services/billing';
import * as expenses from './services/expenses';
import * as housekeeping from './services/housekeeping';
import * as pos from './services/pos';
import * as pricing from './services/pricing';
import * as sheets from './services/sheets';
import * as exportsSvc from './services/exports';
import * as catalog from './services/catalog';
import * as svc from './services/services';
import * as corr from './services/corrections';
import * as desk from './services/audit-desk';
import * as users from './services/users';
import * as reports from './services/reports';
import * as dashboard from './services/dashboard';
import * as documents from './services/documents';
import * as loyalty from './services/loyalty';
import * as shorttime from './services/shorttime';
import * as inventory from './services/inventory';
import * as transfers from './services/transfers';
import * as purchasing from './services/purchasing';
import * as recipes from './services/recipes';
import * as attendance from './services/attendance';
import * as finance from './services/finance';
import * as backup from './services/backup';
import * as demo from './services/demo';
import { audit } from './services/audit';
import { requirePerm, authorize } from './core/guard';
import { SyncEngine } from './sync/engine';
import { createCloud, type Cloud } from './sync/cloud';

export interface SecretStore { get(): string | null; set(v: string | null): void }
export interface KernelOptions { dataDir: string; dbFile?: string; cloud?: Cloud | null; secret?: SecretStore; log?: (...a: unknown[]) => void }
type Handler = (ctx: Ctx, ...args: any[]) => unknown | Promise<unknown>;

const needsAfter = (store: Store) => auth.needsSetup(store);

export class Kernel {
  db!: Db; store!: Store; engine!: SyncEngine;
  ctx: Ctx | null = null;
  private lastActive = Date.now();
  private cloudCache: { key: string; cloud: Cloud } | null = null;
  private handlers = new Map<string, Handler>();
  private publicHandlers = new Map<string, (...args: any[]) => unknown>();
  readonly dbFile: string; readonly backupDir: string;

  constructor(public opts: KernelOptions) {
    fs.mkdirSync(opts.dataDir, { recursive: true });
    this.dbFile = opts.dbFile ?? path.join(opts.dataDir, 'hotel.db');
    this.backupDir = path.join(opts.dataDir, 'backups');
    this.open();
    this.register();
  }

  private open() {
    this.db = new Db(this.dbFile);
    migrate(this.db);
    this.store = new Store(this.db);
    auth.seedReference(this.store);
    this.engine = new SyncEngine(this.store, () => this.getCloud());
  }
  private async getCloud(): Promise<Cloud | null> {
    if (this.opts.cloud !== undefined) return this.opts.cloud;
    const conn = this.opts.secret?.get();
    if (!conn) return null;
    if (this.cloudCache?.key !== conn) { await this.cloudCache?.cloud.close?.(); this.cloudCache = { key: conn, cloud: await createCloud(conn) }; }
    return this.cloudCache.cloud;
  }
  close() { this.db.close(); }

  // ---------- session ----------
  private timeoutMs() { return Math.max(1, parseFloat(settings.getSetting(this.store, 'session_timeout_minutes') || '30')) * 60_000; }
  private touch() { this.lastActive = Date.now(); }
  private current(): Ctx {
    if (!this.ctx) throw new AppError('SESSION', 'Please sign in.');
    if (Date.now() - this.lastActive > this.timeoutMs()) { const c = this.ctx; this.ctx = null; audit({ store: this.store, user: c.user }, 'session.timeout'); throw new AppError('SESSION_TIMEOUT', 'You were signed out due to inactivity.'); }
    // always evaluate against the freshest permissions / active flag
    this.ctx = auth.buildCtx(this.store, this.ctx.user.id);
    return this.ctx;
  }
  sessionInfo() {
    if (!this.ctx) return null;
    const c = this.ctx;
    return { user: c.user, perms: [...c.perms], nav: NAV.filter((n) => n.perm.split('|').some((p) => c.perms.has(p as Permission))), timeout_minutes: this.timeoutMs() / 60_000 };
  }

  // ---------- dispatch ----------
  async call(channel: string, ...args: unknown[]): Promise<{ ok: true; data: unknown } | { ok: false; error: { code: string; message: string; details?: unknown } }> {
    try {
      const pub = this.publicHandlers.get(channel);
      if (pub) return { ok: true, data: await pub(...args) };
      const h = this.handlers.get(channel);
      if (!h) throw new AppError('NOT_FOUND', `Unknown action: ${channel}`);
      const ctx = this.current();
      this.touch();
      return { ok: true, data: await h(ctx, ...args) };
    } catch (e) { return { ok: false, error: this.toError(e) }; }
  }
  toError(e: unknown) {
    if (e instanceof AppError) return { code: e.code, message: e.message, details: e.details };
    if (e instanceof ZodError) return { code: 'VALIDATION', message: e.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
    const msg = String((e as any)?.message ?? e);
    if (/UNIQUE constraint failed/i.test(msg)) return { code: 'CONFLICT', message: 'That record already exists.' };
    if (/FOREIGN KEY/i.test(msg)) return { code: 'CONFLICT', message: 'This record is linked to other data.' };
    this.opts.log?.('internal error', e); if (process.env.HOTEL_DEBUG) console.error(e);
    return { code: 'INTERNAL', message: 'Something went wrong. Nothing was lost; please try again.' };
  }

  // ---------- backup helpers ----------
  async autoBackup() {
    if (settings.getSetting(this.store, 'auto_backup') !== '1') return null;
    const r = await backup.createBackup(this.db, this.backupDir, 'auto'); backup.pruneBackups(this.backupDir, 20); return r;
  }
  async restoreFrom(file: string, ctx: Ctx) {
    backup.validateBackup(file);
    const safety = await backup.createBackup(this.db, this.backupDir, 'before-restore');
    audit(ctx, 'backup.restore', 'backup', undefined, { file: path.basename(file), safety: path.basename(safety.file) });
    this.db.close(); this.ctx = null;
    backup.swapInDatabase(this.dbFile, file);
    this.open();
    return { restored: path.basename(file), safety_copy: safety.file };
  }

  private register() {
    const s = this.store;
    const pub = this.publicHandlers;
    pub.set('app.bootstrap', () => ({ needs_setup: auth.needsSetup(this.store), branding: settings.branding(this.store), session: this.sessionInfo(), app: { name: APP_NAME, developer: DEVELOPER, version: '1.0.0' } }));
    pub.set('branding.get', () => settings.branding(this.store));
    pub.set('auth.setup', (input: unknown) => { const u = auth.setupOwner(this.store, input); this.ctx = auth.buildCtx(this.store, u.id); this.touch(); return this.sessionInfo(); });
    pub.set('auth.login', (input: unknown) => { this.ctx = auth.login(this.store, input); this.touch(); return this.sessionInfo(); });
    pub.set('auth.logout', () => { if (this.ctx) audit(this.ctx, 'logout', 'users', this.ctx.user.id); this.ctx = null; return { ok: true }; });
    // A brand-new terminal (no owner yet) joins an existing hotel: optionally store the Neon connection string, then download everything.
    pub.set('sync.connect', async (conn?: string) => {
      if (!auth.needsSetup(this.store)) throw new AppError('FORBIDDEN', 'This terminal is already set up. Use Settings → Cloud sync.');
      if (conn) {
        if (!/^postgres(ql)?:\/\//i.test(conn)) throw new AppError('VALIDATION', 'Paste the full Neon connection string (it starts with postgresql://).');
        if (!this.opts.secret) throw new AppError('UNSUPPORTED', 'Secure storage is not available on this system.');
        let test: Cloud | null = null;
        try { test = await createCloud(conn); await test.ping(); } catch (e: any) { throw new AppError('CLOUD', `Could not connect: ${String(e?.message ?? e).split('\n').pop()}`); } finally { await test?.close?.(); }
        this.opts.secret.set(conn); this.store.setState('cloud_configured', '1');
      }
      const st = await this.engine.bootstrap();
      if (needsAfter(this.store)) throw new AppError('EMPTY_CLOUD', st.last_error ?? 'No hotel data was found in the cloud database yet. Set up the first terminal first.');
      return { status: st, branding: settings.branding(this.store) };
    });
    pub.set('auth.session', () => this.sessionInfo());

    const h = (name: string, fn: Handler) => this.handlers.set(name, fn);
    h('auth.changePassword', (c, i) => { const r = auth.changePassword(c, i); this.ctx = auth.buildCtx(this.store, c.user.id); return r; });
    h('auth.ping', () => ({ ok: true }));

    h('settings.get', (c) => { requirePerm(c, 'settings.manage'); return settings.getSettings(s); });
    h('settings.update', (c, i) => settings.updateSettings(c, i));
    h('settings.setLogo', (c, d) => settings.setLogo(c, d));

    h('categories.list', (c) => rooms.listCategories(c)); h('categories.save', (c, i) => rooms.saveCategory(c, i)); h('categories.archive', (c, id) => rooms.archiveCategory(c, id));
    h('rooms.list', (c, f) => rooms.listRooms(c, f)); h('rooms.save', (c, i) => rooms.saveRoom(c, i)); h('rooms.archive', (c, id) => rooms.archiveRoom(c, id)); h('rooms.availability', (c, i) => rooms.availability(c, i));

    h('guests.search', (c, q, l) => guests.searchGuests(c, q, l)); h('guests.create', (c, i, o) => guests.createGuest(c, i, o)); h('guests.update', (c, id, i) => guests.updateGuest(c, id, i)); h('guests.history', (c, id) => guests.guestHistory(c, id));

    h('reservations.list', (c, f) => reservations.listReservations(c, f)); h('reservations.get', (c, id) => reservations.getReservation(c, id)); h('reservations.quote', (c, i) => reservations.quote(c, i));
    h('reservations.create', (c, i) => reservations.createReservation(c, i)); h('reservations.update', (c, id, i) => reservations.updateReservation(c, id, i));
    h('reservations.cancel', (c, id, r, st) => reservations.cancelReservation(c, id, r, st));

    h('stays.checkIn', (c, i) => stays.checkIn(c, i)); h('stays.walkIn', (c, i) => stays.walkIn(c, i)); h('stays.checkoutPreview', (c, id) => stays.checkoutPreview(c, id));
    h('stays.checkOut', (c, i) => stays.checkOut(c, i)); h('stays.extend', (c, i) => stays.extendStay(c, i)); h('stays.extendPreview', (c, i) => stays.extendPreview(c, i)); h('stays.current', (c) => stays.currentStays(c)); h('stays.board', (c) => stays.arrivalsAndDepartures(c));

    h('billing.invoices', (c, f) => billing.listInvoices(c, f)); h('billing.invoice', (c, id) => billing.getInvoice(c, id)); h('billing.invoiceForReservation', (c, id) => billing.invoiceForReservation(c, id));
    h('guests.stats', (c, id) => loyalty.guestStats(c, id)); h('guests.insights', (c, i) => loyalty.guestInsights(c, i)); h('loyalty.campaigns', (c, all) => loyalty.listCampaigns(c, all)); h('loyalty.save', (c, i) => loyalty.saveCampaign(c, i)); h('loyalty.eligible', (c, id) => loyalty.eligibleCampaigns(c, id)); h('loyalty.apply', (c, i) => loyalty.applyCampaign(c, i));
    h('shorttime.packages', (c, all) => shorttime.listPackages(c, all)); h('shorttime.save', (c, i) => shorttime.savePackage(c, i)); h('shorttime.options', (c) => shorttime.options(c)); h('shorttime.checkIn', (c, i) => shorttime.shortCheckIn(c, i));
    h('billing.addCharge', (c, i) => billing.addCharge(c, i)); h('billing.discount', (c, i) => billing.applyDiscount(c, i)); h('billing.voidItem', (c, i) => billing.voidItem(c, i));
    h('billing.pay', (c, i) => billing.recordPayment(c, i)); h('billing.reverse', (c, i) => billing.reversePayment(c, i)); h('billing.refund', (c, i) => billing.refundGuest(c, i)); h('billing.payments', (c, f) => billing.listPayments(c, f));

    h('expenses.list', (c, f) => expenses.listExpenses(c, f)); h('expenses.categories', (c) => expenses.listCategories(c)); h('expenses.saveCategory', (c, i) => expenses.saveCategory(c, i));
    h('expenses.record', (c, i) => expenses.recordExpense(c, i)); h('expenses.void', (c, id, r) => expenses.voidExpense(c, id, r));

    h('housekeeping.board', (c) => housekeeping.board(c)); h('housekeeping.setStatus', (c, i) => housekeeping.setStatus(c, i)); h('housekeeping.reportIssue', (c, i) => housekeeping.reportIssue(c, i));
    h('housekeeping.resolve', (c, id) => housekeeping.resolveIssue(c, id)); h('housekeeping.assign', (c, i) => housekeeping.assignTask(c, i)); h('housekeeping.history', (c, id) => housekeeping.history(c, id));

    h('pos.menu', (c, all) => pos.listMenu(c, all)); h('pos.saveCategory', (c, i) => pos.saveMenuCategory(c, i)); h('pos.saveItem', (c, i) => pos.saveMenuItem(c, i));
    h('catalog.template', (c) => catalog.templateOverview(c)); h('catalog.import', (c, i) => catalog.importTemplate(c, i)); h('catalog.drafts', (c) => catalog.listDrafts(c)); h('catalog.price', (c, i) => catalog.priceDrafts(c, i));
    h('pos.tables', (c) => pos.listTables(c)); h('pos.saveTable', (c, i) => pos.saveTable(c, i));
    h('pos.orders', (c, f) => pos.listOrders(c, f)); h('pos.order', (c, id) => pos.getOrder(c, id)); h('pos.open', (c, i) => pos.openOrder(c, i)); h('pos.addItem', (c, i) => pos.addItem(c, i));
    h('sheet.caps', (c) => sheets.capabilities(c)); h('sheet.template', (c, k, f) => sheets.template(c, k, f)); h('sheet.export', (c, k, f) => sheets.exportData(c, k, f)); h('sheet.import', (c, k, file, o) => sheets.importData(c, k, file, o));
    h('reports.pdfDoc', (c, i) => exportsSvc.reportsPdf(c, i)); h('reports.sheet', (c, i, f) => exportsSvc.reportsSpreadsheet(c, i, f)); h('att.report', (c, i, f) => exportsSvc.attendanceReport(c, i, f));
    h('price.categories', (c, all) => pricing.listPriceCategories(c, all)); h('price.saveCategory', (c, i) => pricing.savePriceCategory(c, i)); h('price.matrix', (c) => pricing.priceMatrix(c)); h('price.itemPrices', (c, id) => pricing.itemPrices(c, id)); h('price.setPrice', (c, i) => pricing.setItemPrice(c, i)); h('pos.setPriceCategory', (c, i) => pos.setOrderPriceCategory(c, i));
    h('pos.setQty', (c, id, q) => pos.setItemQty(c, id, q)); h('pos.removeItem', (c, id) => pos.removeNewItem(c, id)); h('pos.send', (c, id) => pos.sendOrder(c, id));
    h('pos.kitchen', (c, st) => pos.kitchenQueue(c, st)); h('pos.itemStatus', (c, id, st) => pos.setItemStatus(c, id, st)); h('pos.voidItem', (c, i) => pos.voidOrderItem(c, i));
    h('svc.list', (c, f) => svc.listServices(c, f)); h('svc.save', (c, i) => svc.saveService(c, i)); h('svc.sell', (c, i) => svc.sellService(c, i)); h('svc.void', (c, i) => svc.voidServiceSale(c, i)); h('svc.sales', (c, f) => svc.listServiceSales(c, f)); h('svc.inhouse', (c) => svc.inhouseGuests(c));
    h('owner.tables', (c) => corr.editableTables(c)); h('owner.search', (c, i) => corr.searchRecords(c, i)); h('owner.history', (c, i) => corr.recordHistory(c, i)); h('owner.edit', (c, i) => corr.editRecord(c, i));
    h('audit.overview', (c, i) => desk.auditOverview(c, i)); h('audit.countSheet', (c, i) => desk.countSheet(c, i)); h('audit.saveCount', (c, i) => desk.saveCount(c, i)); h('audit.getCount', (c, id) => desk.getCount(c, id)); h('audit.counts', (c, f) => desk.listCounts(c, f));
    h('pos.refundPart', (c, i) => pos.refundOrder(c, i)); h('pos.cancelOrder', (c, i) => pos.cancelUnsentOrder(c, i)); h('pos.cancelEmpty', (c) => pos.cancelEmptyOrders(c)); h('pos.discardEmpty', (c, i) => pos.discardEmptyOrder(c, i)); h('pos.voidOrder', (c, i) => pos.voidOrder(c, i)); h('pos.discount', (c, i) => pos.discountOrder(c, i)); h('pos.pay', (c, i) => pos.payOrder(c, i)); h('pos.chargeToRoom', (c, i) => pos.chargeToRoom(c, i));

    // ---- Professional edition: inventory, transfers, suppliers, purchasing, recipes
    h('inv.locations', (c, o) => inventory.listLocations(c, o)); h('inv.saveLocation', (c, i) => inventory.saveLocation(c, i));
    h('inv.userLocations', (c, id) => inventory.userLocations(c, id)); h('inv.setUserLocations', (c, id, ids) => inventory.setUserLocations(c, id, ids));
    h('inv.units', (c) => inventory.listUnits(c)); h('inv.saveUnit', (c, i) => inventory.saveUnit(c, i));
    h('inv.categories', (c) => inventory.listProductCategories(c)); h('inv.saveCategory', (c, i) => inventory.saveProductCategory(c, i));
    h('inv.products', (c, f) => inventory.listProducts(c, f)); h('inv.product', (c, id) => inventory.getProduct(c, id)); h('inv.saveProduct', (c, i) => inventory.saveProduct(c, i));
    h('inv.opening', (c, i) => inventory.recordOpeningStock(c, i)); h('inv.levels', (c, f) => inventory.stockLevels(c, f)); h('inv.movements', (c, f) => inventory.listMovements(c, f));
    h('inv.alerts', (c, f) => inventory.stockAlerts(c, f)); h('inv.valuation', (c) => inventory.valuation(c));
    h('inv.adjust', (c, i) => inventory.recordAdjustment(c, i)); h('inv.decideAdjustment', (c, i) => inventory.decideAdjustment(c, i)); h('inv.adjustments', (c, f) => inventory.listAdjustments(c, f));
    h('tr.list', (c, f) => transfers.listTransfers(c, f)); h('tr.mine', (c, f) => transfers.myTransfers(c, f)); h('tr.get', (c, id) => transfers.getTransfer(c, id));
    h('tr.save', (c, i) => transfers.saveRequest(c, i)); h('tr.submit', (c, id) => transfers.submitRequest(c, id)); h('tr.review', (c, i) => transfers.reviewRequest(c, i));
    h('tr.issue', (c, i) => transfers.issueTransfer(c, i)); h('tr.receive', (c, i) => transfers.receiveTransfer(c, i)); h('tr.cancel', (c, i) => transfers.cancelTransfer(c, i));
    h('tr.return', (c, i) => transfers.returnRemaining(c, i)); h('tr.inTransit', (c) => transfers.inTransit(c));
    h('sup.list', (c, f) => purchasing.listSuppliers(c, f)); h('sup.get', (c, id) => purchasing.getSupplier(c, id)); h('sup.save', (c, i) => purchasing.saveSupplier(c, i));
    h('sup.link', (c, i) => purchasing.saveSupplierProduct(c, i)); h('sup.balances', (c) => purchasing.supplierBalances(c));
    h('sup.pay', (c, i) => purchasing.paySupplier(c, i)); h('sup.reversePayment', (c, i) => purchasing.reverseSupplierPayment(c, i));
    h('sup.payments', (c, f) => purchasing.listSupplierPayments(c, f)); h('sup.invoices', (c, f) => purchasing.listSupplierInvoices(c, f));
    h('po.list', (c, f) => purchasing.listPOs(c, f)); h('po.get', (c, id) => purchasing.getPO(c, id)); h('po.save', (c, i) => purchasing.savePO(c, i));
    h('po.submit', (c, id) => purchasing.submitPO(c, id)); h('po.decide', (c, i) => purchasing.decidePO(c, i)); h('po.send', (c, id) => purchasing.markPOSent(c, id));
    h('po.cancel', (c, i) => purchasing.cancelPO(c, i)); h('po.closeShort', (c, i) => purchasing.closeShort(c, i)); h('po.receive', (c, i) => purchasing.receiveGoods(c, i));
    h('recipe.get', (c, id) => recipes.getRecipe(c, id)); h('recipe.save', (c, i) => recipes.saveRecipe(c, i)); h('recipe.menuStock', (c) => recipes.menuStock(c)); h('pos.refund', (c, i) => recipes.refundOrder(c, i));

    h('att.shifts', (c, all) => attendance.listShifts(c, all)); h('att.saveShift', (c, i) => attendance.saveShift(c, i)); h('att.roster', (c, f) => attendance.roster(c, f)); h('att.assign', (c, i) => attendance.assignShift(c, i)); h('att.assignSpan', (c, i) => attendance.assignShiftSpan(c, i)); h('att.unassign', (c, id) => attendance.unassignShift(c, id));
    h('att.me', (c) => attendance.myStatus(c)); h('att.clockIn', (c, i) => attendance.clockIn(c, i)); h('att.clockOut', (c, i) => attendance.clockOut(c, i));
    h('att.list', (c, f) => attendance.listAttendance(c, f)); h('att.today', (c) => attendance.todayBoard(c)); h('att.summary', (c, f) => attendance.summary(c, f)); h('att.correct', (c, i) => attendance.correctAttendance(c, i));
    h('finance.pnl', (c, i) => finance.profitAndLoss(c, i));
    h('dashboard.overview', (c, r) => dashboard.overview(c, r)); h('reports.types', (c) => reports.listTypes(c)); h('reports.run', (c, i) => reports.runReport(c, i));

    h('documents.invoice', (c, id, p) => documents.invoice(c, id, p)); h('documents.receipt', (c, id, p) => documents.receipt(c, id, p)); h('documents.reservation', (c, id, p) => documents.reservation(c, id, p));
    h('documents.report', (c, i) => documents.report(c, i)); h('documents.posReceipt', (c, id, p) => documents.posReceipt(c, id, p)); h('documents.ticket', (c, id, st, p) => documents.ticket(c, id, st, p));

    h('staff.list', (c) => users.listStaff(c)); h('staff.create', (c, i) => users.createStaff(c, i)); h('staff.update', (c, id, i) => users.updateStaff(c, id, i));
    h('staff.setAvatar', (c, id, a) => { const r = users.setAvatar(c, id, a); if (id === c.user.id) c.user.avatar = r.avatar ?? null; return r; }); h('staff.setActive', (c, id, a) => users.setActive(c, id, a)); h('staff.resetPassword', (c, id, p) => users.resetPassword(c, id, p)); h('audit.list', (c, f) => users.activity(c, f));
    h('permissions.matrix', (c) => users.permissionMatrix(c)); h('permissions.set', (c, i) => users.setRolePermission(c, i));

    h('backup.create', async (c) => { requirePerm(c, 'backup.manage'); const r = await backup.createBackup(this.db, this.backupDir, 'manual'); audit(c, 'backup.create', 'backup', undefined, { file: path.basename(r.file) }); return r; });
    h('backup.list', (c) => { requirePerm(c, 'backup.manage'); return backup.listBackups(this.backupDir); });
    h('backup.validate', (c, f) => { requirePerm(c, 'backup.manage'); return backup.validateBackup(f); });
    h('backup.restore', async (c, f, o) => { requirePerm(c, 'backup.manage'); authorize(c, 'backup.manage', o); return this.restoreFrom(f, c); });

    h('demo.load', (c) => demo.loadDemo(c));

    // Open to every signed-in role: a sync is harmless (push own work, pull the cloud copy) and each terminal must be able to catch up without Settings access.
    const mini = () => {
      const n = (t: string) => this.store.db.get<{ n: number }>(`SELECT COUNT(*) n FROM ${t}`)!.n;
      return { ...this.engine.status(), has_connection: this.opts.cloud !== undefined || !!this.opts.secret?.get(), device_id: this.store.deviceId,
        counts: { users: n('users'), rooms: n('rooms'), menu_items: n('menu_items'), guests: n('guests'), reservations: n('reservations'), payments: n('payments'), orders: n('orders') } };
    };
    h('sync.mini', () => mini());
    h('sync.now', async (c) => { await this.engine.run(); audit(c, 'sync.manual', 'settings'); return mini(); });
    h('sync.download', async (c) => { await this.engine.bootstrap(); audit(c, 'sync.download', 'settings'); return mini(); });
    h('sync.status', (c) => { requirePerm(c, 'sync.view'); return this.engine.status(); });
    h('sync.run', async (c) => { requirePerm(c, 'sync.run'); return this.engine.run(); });
    h('sync.bootstrap', async (c) => { requirePerm(c, 'settings.manage'); return this.engine.bootstrap(); });
    h('sync.queue', (c) => { requirePerm(c, 'sync.view'); return this.engine.listQueue(); });
    h('sync.review', (c) => { requirePerm(c, 'sync.view'); return this.engine.listReview(); });
    h('sync.resolve', (c, id, choice) => { requirePerm(c, 'settings.manage'); this.engine.resolve(id, choice, c.user); return this.engine.status(); });
    h('sync.configure', async (c, conn: string) => {
      requirePerm(c, 'settings.manage');
      if (!/^postgres(ql)?:\/\//i.test(conn ?? '')) throw new AppError('VALIDATION', 'Paste the full Neon connection string (it starts with postgresql://).');
      if (!this.opts.secret) throw new AppError('UNSUPPORTED', 'Secure storage is not available on this system.');
      let test: Cloud | null = null;
      try { test = await createCloud(conn); await test.ping(); } catch (e: any) { throw new AppError('CLOUD', `Could not connect: ${String(e?.message ?? e).split('\n').pop()}`); } finally { await test?.close?.(); }
      this.opts.secret.set(conn); this.store.setState('cloud_configured', '1'); audit(c, 'sync.configure', 'settings');
      return this.engine.run();
    });
    h('sync.disconnect', (c) => { requirePerm(c, 'settings.manage'); this.opts.secret?.set(null); this.store.setState('cloud_configured', null); this.cloudCache = null; audit(c, 'sync.disconnect', 'settings'); return this.engine.status(); });
  }
}
