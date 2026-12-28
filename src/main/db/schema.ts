import type { Db } from './connection';

/** Tables replicated to the cloud, in dependency order (parents first). */
export const SYNC_TABLES = [
  'users', 'role_permissions', 'settings', 'room_categories', 'rooms', 'guests', 'reservations',
  'menu_categories', 'menu_items', 'pos_tables', 'invoices', 'orders', 'invoice_items', 'order_items',
  'payments', 'check_ins', 'check_outs', 'expense_categories', 'expenses', 'housekeeping_records', 'audit_logs',
  // Professional edition (migration 3)
  'product_categories', 'units', 'suppliers', 'locations', 'products', 'unit_conversions', 'user_locations', 'supplier_products',
  'recipes', 'recipe_ingredients', 'stock_movements', 'stock_transfers', 'stock_transfer_items', 'stock_receipts', 'stock_receipt_items', 'stock_adjustments',
  'purchase_orders', 'purchase_order_items', 'goods_receipts', 'goods_receipt_items', 'supplier_invoices', 'supplier_payments',
  'shifts', 'shift_assignments', 'attendance',
  // Price categories (migration 4)
  'price_categories', 'menu_item_prices',
  // Loyalty campaigns (migration 6)
  'loyalty_campaigns', 'loyalty_redemptions',
  // Short-time stays (migration 7)
  'short_time_packages',
  // Services, stock divisions & plate yield, audit counts (migration 8)
  'hotel_services', 'service_sales', 'audit_counts', 'audit_count_items',
  // Refunds (migration 11)
  'refunds',
] as const;
export type SyncTable = (typeof SYNC_TABLES)[number];

const COMMON = `
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  device_id TEXT NOT NULL`;

export const MIGRATIONS: Record<number, string> = {
  1: `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  role TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,${COMMON}
);
CREATE TABLE role_permissions (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  permission TEXT NOT NULL,
  allowed INTEGER NOT NULL DEFAULT 0,${COMMON},
  UNIQUE (role, permission)
);
CREATE TABLE settings (
  id TEXT PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  value TEXT,${COMMON}
);
CREATE TABLE room_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  base_rate_kobo INTEGER NOT NULL CHECK (base_rate_kobo >= 0),
  capacity INTEGER NOT NULL DEFAULT 2,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE rooms (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL UNIQUE,
  category_id TEXT NOT NULL REFERENCES room_categories(id),
  floor TEXT,
  description TEXT,
  rate_kobo INTEGER CHECK (rate_kobo IS NULL OR rate_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','occupied','reserved','dirty','maintenance')),
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE INDEX idx_rooms_status ON rooms(status);
CREATE TABLE guests (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  address TEXT,
  id_type TEXT,
  id_number TEXT,
  nationality TEXT,
  notes TEXT,
  created_by TEXT,${COMMON}
);
CREATE INDEX idx_guests_name ON guests(full_name);
CREATE INDEX idx_guests_phone ON guests(phone);
CREATE TABLE reservations (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  guest_id TEXT NOT NULL REFERENCES guests(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  check_in_date TEXT NOT NULL,
  check_out_date TEXT NOT NULL,
  nights INTEGER NOT NULL CHECK (nights >= 1),
  rate_kobo INTEGER NOT NULL CHECK (rate_kobo >= 0),
  expected_total_kobo INTEGER NOT NULL CHECK (expected_total_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','confirmed','checked_in','checked_out','cancelled','no_show')),
  source TEXT NOT NULL DEFAULT 'advance' CHECK (source IN ('advance','walk_in')),
  adults INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  cancel_reason TEXT,
  created_by TEXT,${COMMON},
  CHECK (check_out_date > check_in_date)
);
CREATE INDEX idx_res_room ON reservations(room_id, check_in_date, check_out_date);
CREATE INDEX idx_res_guest ON reservations(guest_id);
CREATE INDEX idx_res_status ON reservations(status);
CREATE TABLE menu_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'food' CHECK (kind IN ('food','drink')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE menu_items (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES menu_categories(id),
  name TEXT NOT NULL,
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 0),
  station TEXT NOT NULL DEFAULT 'kitchen' CHECK (station IN ('kitchen','bar')),
  is_available INTEGER NOT NULL DEFAULT 1,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE INDEX idx_menu_cat ON menu_items(category_id);
CREATE TABLE pos_tables (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  seats INTEGER NOT NULL DEFAULT 4,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  guest_id TEXT NOT NULL REFERENCES guests(id),
  reservation_id TEXT REFERENCES reservations(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','void')),
  notes TEXT,
  closed_at TEXT,
  created_by TEXT,${COMMON}
);
CREATE INDEX idx_inv_res ON invoices(reservation_id);
CREATE INDEX idx_inv_guest ON invoices(guest_id);
CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  table_id TEXT REFERENCES pos_tables(id),
  kind TEXT NOT NULL DEFAULT 'dine_in' CHECK (kind IN ('dine_in','takeaway','room')),
  guest_id TEXT REFERENCES guests(id),
  invoice_id TEXT REFERENCES invoices(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','room_charged','void')),
  discount_kobo INTEGER NOT NULL DEFAULT 0 CHECK (discount_kobo >= 0),
  note TEXT,
  void_reason TEXT,
  closed_at TEXT,
  created_by TEXT,${COMMON}
);
CREATE INDEX idx_orders_status ON orders(status);
CREATE TABLE invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  kind TEXT NOT NULL CHECK (kind IN ('room','charge','pos','discount')),
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_kobo INTEGER NOT NULL,
  amount_kobo INTEGER NOT NULL,
  order_id TEXT REFERENCES orders(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','void')),
  void_reason TEXT,
  created_by TEXT,${COMMON}
);
CREATE INDEX idx_invitems_inv ON invoice_items(invoice_id);
CREATE TABLE order_items (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL REFERENCES orders(id),
  menu_item_id TEXT REFERENCES menu_items(id),
  name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity >= 1),
  unit_kobo INTEGER NOT NULL CHECK (unit_kobo >= 0),
  station TEXT NOT NULL DEFAULT 'kitchen',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','sent','preparing','ready','served','void')),
  note TEXT,
  void_reason TEXT,${COMMON}
);
CREATE INDEX idx_orderitems_order ON order_items(order_id);
CREATE TABLE payments (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  invoice_id TEXT REFERENCES invoices(id),
  order_id TEXT REFERENCES orders(id),
  guest_id TEXT REFERENCES guests(id),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','pos','other')),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','reversed')),
  paid_at TEXT NOT NULL,
  paid_date TEXT NOT NULL,
  received_by TEXT NOT NULL REFERENCES users(id),
  note TEXT,
  reversal_reason TEXT,
  reversed_by TEXT,
  reversed_at TEXT,${COMMON}
);
CREATE INDEX idx_pay_inv ON payments(invoice_id);
CREATE INDEX idx_pay_date ON payments(paid_date);
CREATE TABLE check_ins (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id),
  room_id TEXT NOT NULL REFERENCES rooms(id),
  guest_id TEXT NOT NULL REFERENCES guests(id),
  checked_in_at TEXT NOT NULL,
  checkin_date TEXT NOT NULL,
  checked_in_by TEXT NOT NULL,
  notes TEXT,${COMMON}
);
CREATE INDEX idx_ci_date ON check_ins(checkin_date);
CREATE TABLE check_outs (
  id TEXT PRIMARY KEY,
  reservation_id TEXT NOT NULL REFERENCES reservations(id),
  check_in_id TEXT REFERENCES check_ins(id),
  checked_out_at TEXT NOT NULL,
  checkout_date TEXT NOT NULL,
  checked_out_by TEXT NOT NULL,
  balance_kobo INTEGER NOT NULL DEFAULT 0,
  exception_by TEXT,
  exception_reason TEXT,${COMMON}
);
CREATE INDEX idx_co_date ON check_outs(checkout_date);
CREATE TABLE expense_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE expenses (
  id TEXT PRIMARY KEY,
  category_id TEXT NOT NULL REFERENCES expense_categories(id),
  description TEXT NOT NULL,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','pos','other')),
  expense_date TEXT NOT NULL,
  notes TEXT,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','void')),
  void_reason TEXT,${COMMON}
);
CREATE INDEX idx_exp_date ON expenses(expense_date);
CREATE TABLE housekeeping_records (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL REFERENCES rooms(id),
  kind TEXT NOT NULL CHECK (kind IN ('status_change','issue','task')),
  from_status TEXT,
  to_status TEXT,
  note TEXT,
  assigned_to TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('open','done')),
  created_by TEXT NOT NULL,${COMMON}
);
CREATE INDEX idx_hk_room ON housekeeping_records(room_id);
CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  username TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  details TEXT,
  at TEXT NOT NULL,${COMMON}
);
CREATE INDEX idx_audit_at ON audit_logs(at);
CREATE INDEX idx_audit_user ON audit_logs(user_id);

-- Local-only tables (never replicated)
CREATE TABLE sync_queue (
  id TEXT PRIMARY KEY,
  table_name TEXT NOT NULL,
  record_id TEXT NOT NULL,
  op TEXT NOT NULL CHECK (op IN ('insert','update')),
  payload TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','syncing','synced','failed','requires_review')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  conflict TEXT,
  created_at TEXT NOT NULL,
  synced_at TEXT
);
CREATE INDEX idx_queue_status ON sync_queue(status, created_at);
CREATE INDEX idx_queue_rec ON sync_queue(table_name, record_id);
CREATE TABLE counters (name TEXT PRIMARY KEY, value INTEGER NOT NULL);
CREATE TABLE sync_state (key TEXT PRIMARY KEY, value TEXT);
`,
};

/** 2: product pictures and staff photos (small JPEG/PNG/WebP data URLs, resized in the UI). */
MIGRATIONS[2] = `
ALTER TABLE menu_items ADD COLUMN image TEXT;
ALTER TABLE users ADD COLUMN avatar TEXT;
`;


/**
 * 3: PROFESSIONAL EDITION – warehouse & outlet stock, suppliers, purchase orders, recipes. Additive only: no Basic data is touched.
 * Stock is a LEDGER: `stock_movements` rows are append-only and signed; a balance is SUM(qty_milli) per product + location.
 * Quantities are integers in thousandths of the product's base unit (1.5 kg = 1500) so nothing ever rounds. Money is integer kobo.
 * Document numbers (PO-…, TR-…) carry a short device tag so two offline computers can never produce the same number.
 */
MIGRATIONS[3] = `
ALTER TABLE menu_items ADD COLUMN description TEXT;
ALTER TABLE users ADD COLUMN job_title TEXT;
ALTER TABLE users ADD COLUMN department TEXT;
ALTER TABLE users ADD COLUMN address TEXT;
ALTER TABLE users ADD COLUMN emergency_name TEXT;
ALTER TABLE users ADD COLUMN emergency_phone TEXT;
ALTER TABLE users ADD COLUMN hire_date TEXT;

CREATE TABLE product_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE units (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  abbr TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE suppliers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  contact_person TEXT,
  phone TEXT,
  email TEXT,
  address TEXT,
  category TEXT,
  tax_id TEXT,
  bank_info TEXT,
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE locations (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('warehouse','outlet')),
  notes TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE products (
  id TEXT PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  barcode TEXT,
  name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES product_categories(id),
  description TEXT,
  unit_id TEXT NOT NULL REFERENCES units(id),
  purchase_price_kobo INTEGER NOT NULL DEFAULT 0 CHECK (purchase_price_kobo >= 0),
  selling_price_kobo INTEGER CHECK (selling_price_kobo IS NULL OR selling_price_kobo >= 0),
  min_stock_milli INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli >= 0),
  reorder_milli INTEGER NOT NULL DEFAULT 0 CHECK (reorder_milli >= 0),
  max_stock_milli INTEGER NOT NULL DEFAULT 0 CHECK (max_stock_milli >= 0),
  track_expiry INTEGER NOT NULL DEFAULT 0,
  preferred_supplier_id TEXT REFERENCES suppliers(id),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE INDEX idx_products_cat ON products(category_id);
CREATE INDEX idx_products_name ON products(name);
CREATE TABLE unit_conversions (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  unit_id TEXT NOT NULL REFERENCES units(id),
  factor INTEGER NOT NULL CHECK (factor >= 1),${COMMON},
  UNIQUE (product_id, unit_id)
);
CREATE TABLE user_locations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON},
  UNIQUE (user_id, location_id)
);
CREATE TABLE supplier_products (
  id TEXT PRIMARY KEY,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  last_price_kobo INTEGER NOT NULL DEFAULT 0,
  is_preferred INTEGER NOT NULL DEFAULT 0,${COMMON},
  UNIQUE (supplier_id, product_id)
);
CREATE TABLE recipes (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL UNIQUE REFERENCES menu_items(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  note TEXT,${COMMON}
);
CREATE TABLE recipe_ingredients (
  id TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL REFERENCES recipes(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON},
  UNIQUE (recipe_id, product_id)
);
CREATE TABLE stock_movements (
  id TEXT PRIMARY KEY,
  product_id TEXT NOT NULL REFERENCES products(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli <> 0),
  movement_type TEXT NOT NULL CHECK (movement_type IN ('opening','purchase','transfer_out','transfer_in','transfer_return','sale','sale_reversal','consumption','damaged','expired','missing','wastage','internal_use','correction_in','correction_out','reversal')),
  unit_cost_kobo INTEGER NOT NULL DEFAULT 0,
  other_location_id TEXT REFERENCES locations(id),
  ref_type TEXT,
  ref_id TEXT,
  reference_no TEXT,
  reason TEXT,
  expiry_date TEXT,
  reverses_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,
  moved_by TEXT NOT NULL REFERENCES users(id),
  moved_at TEXT NOT NULL,
  moved_date TEXT NOT NULL,${COMMON}
);
CREATE INDEX idx_mov_pl ON stock_movements(product_id, location_id);
CREATE INDEX idx_mov_date ON stock_movements(moved_date);
CREATE INDEX idx_mov_ref ON stock_movements(ref_type, ref_id);
CREATE TABLE stock_transfers (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  source_id TEXT NOT NULL REFERENCES locations(id),
  dest_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','partially_approved','rejected','issued','partially_received','received','cancelled')),
  note TEXT,
  requested_by TEXT NOT NULL REFERENCES users(id),
  requested_at TEXT,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  issued_by TEXT,
  issued_at TEXT,
  cancelled_by TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT,${COMMON},
  CHECK (source_id <> dest_id)
);
CREATE INDEX idx_tr_status ON stock_transfers(status);
CREATE INDEX idx_tr_number ON stock_transfers(number);
CREATE TABLE stock_transfer_items (
  id TEXT PRIMARY KEY,
  transfer_id TEXT NOT NULL REFERENCES stock_transfers(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  requested_milli INTEGER NOT NULL CHECK (requested_milli > 0),
  approved_milli INTEGER NOT NULL DEFAULT 0 CHECK (approved_milli >= 0),
  issued_milli INTEGER NOT NULL DEFAULT 0 CHECK (issued_milli >= 0),
  received_milli INTEGER NOT NULL DEFAULT 0 CHECK (received_milli >= 0),
  discrepancy_milli INTEGER NOT NULL DEFAULT 0 CHECK (discrepancy_milli >= 0),
  returned_milli INTEGER NOT NULL DEFAULT 0 CHECK (returned_milli >= 0),
  unit_cost_kobo INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  is_removed INTEGER NOT NULL DEFAULT 0,${COMMON}
);
CREATE INDEX idx_tri_tr ON stock_transfer_items(transfer_id);
CREATE TABLE stock_receipts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  transfer_id TEXT NOT NULL REFERENCES stock_transfers(id),
  received_by TEXT NOT NULL REFERENCES users(id),
  receipt_at TEXT NOT NULL,
  note TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,${COMMON}
);
CREATE TABLE stock_receipt_items (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES stock_receipts(id),
  transfer_item_id TEXT NOT NULL REFERENCES stock_transfer_items(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  received_milli INTEGER NOT NULL DEFAULT 0 CHECK (received_milli >= 0),
  discrepancy_milli INTEGER NOT NULL DEFAULT 0 CHECK (discrepancy_milli >= 0),
  discrepancy_note TEXT,${COMMON}
);
CREATE TABLE stock_adjustments (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  kind TEXT NOT NULL CHECK (kind IN ('consumption','damaged','expired','missing','wastage','internal_use','correction_in','correction_out')),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
  unit_cost_kobo INTEGER NOT NULL DEFAULT 0,
  value_kobo INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','pending_approval','rejected')),
  requested_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT,
  decided_at TEXT,
  decision_note TEXT,
  movement_id TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,${COMMON}
);
CREATE INDEX idx_adj_status ON stock_adjustments(status);
CREATE TABLE purchase_orders (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  warehouse_id TEXT NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','sent','partially_received','fully_received','cancelled','rejected')),
  expected_date TEXT,
  notes TEXT,
  subtotal_kobo INTEGER NOT NULL DEFAULT 0,
  charges_kobo INTEGER NOT NULL DEFAULT 0 CHECK (charges_kobo >= 0),
  charges_note TEXT,
  total_kobo INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT,
  approved_at TEXT,
  sent_at TEXT,
  decision_note TEXT,
  cancel_reason TEXT,
  closed_at TEXT,${COMMON}
);
CREATE INDEX idx_po_status ON purchase_orders(status);
CREATE INDEX idx_po_supplier ON purchase_orders(supplier_id);
CREATE TABLE purchase_order_items (
  id TEXT PRIMARY KEY,
  po_id TEXT NOT NULL REFERENCES purchase_orders(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  unit_id TEXT NOT NULL REFERENCES units(id),
  qty_milli INTEGER NOT NULL CHECK (qty_milli > 0),
  factor INTEGER NOT NULL DEFAULT 1 CHECK (factor >= 1),
  unit_cost_kobo INTEGER NOT NULL CHECK (unit_cost_kobo >= 0),
  line_kobo INTEGER NOT NULL DEFAULT 0,
  received_milli INTEGER NOT NULL DEFAULT 0,
  damaged_milli INTEGER NOT NULL DEFAULT 0,
  missing_milli INTEGER NOT NULL DEFAULT 0,
  is_removed INTEGER NOT NULL DEFAULT 0,${COMMON}
);
CREATE INDEX idx_poi_po ON purchase_order_items(po_id);
CREATE TABLE goods_receipts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  po_id TEXT NOT NULL REFERENCES purchase_orders(id),
  received_by TEXT NOT NULL REFERENCES users(id),
  receipt_at TEXT NOT NULL,
  received_date TEXT NOT NULL,
  delivery_note_ref TEXT,
  invoice_ref TEXT,
  note TEXT,
  idempotency_key TEXT NOT NULL UNIQUE,${COMMON}
);
CREATE INDEX idx_grn_po ON goods_receipts(po_id);
CREATE TABLE goods_receipt_items (
  id TEXT PRIMARY KEY,
  receipt_id TEXT NOT NULL REFERENCES goods_receipts(id),
  po_item_id TEXT NOT NULL REFERENCES purchase_order_items(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  received_milli INTEGER NOT NULL DEFAULT 0 CHECK (received_milli >= 0),
  damaged_milli INTEGER NOT NULL DEFAULT 0 CHECK (damaged_milli >= 0),
  missing_milli INTEGER NOT NULL DEFAULT 0 CHECK (missing_milli >= 0),
  expiry_date TEXT,
  note TEXT,${COMMON}
);
CREATE TABLE supplier_invoices (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  po_id TEXT REFERENCES purchase_orders(id),
  receipt_id TEXT REFERENCES goods_receipts(id),
  invoice_ref TEXT,
  invoice_date TEXT NOT NULL,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','void')),
  notes TEXT,${COMMON}
);
CREATE INDEX idx_sinv_sup ON supplier_invoices(supplier_id);
CREATE TABLE supplier_payments (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  supplier_id TEXT NOT NULL REFERENCES suppliers(id),
  invoice_id TEXT REFERENCES supplier_invoices(id),
  po_id TEXT REFERENCES purchase_orders(id),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','pos','other')),
  paid_date TEXT NOT NULL,
  reference TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','reversed')),
  reversal_reason TEXT,
  reversed_by TEXT,
  recorded_by TEXT NOT NULL REFERENCES users(id),
  idempotency_key TEXT NOT NULL UNIQUE,${COMMON}
);
CREATE INDEX idx_spay_sup ON supplier_payments(supplier_id);

-- Staff shifts & attendance
CREATE TABLE shifts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  grace_minutes INTEGER NOT NULL DEFAULT 10 CHECK (grace_minutes >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE shift_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  shift_id TEXT NOT NULL REFERENCES shifts(id),
  work_date TEXT NOT NULL,
  note TEXT,
  is_cancelled INTEGER NOT NULL DEFAULT 0,${COMMON}
);
CREATE INDEX idx_sa_date ON shift_assignments(work_date);
CREATE INDEX idx_sa_user ON shift_assignments(user_id);
CREATE TABLE attendance (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  work_date TEXT NOT NULL,
  assignment_id TEXT REFERENCES shift_assignments(id),
  shift_name TEXT,
  scheduled_start TEXT,
  scheduled_end TEXT,
  clock_in_at TEXT NOT NULL,
  clock_out_at TEXT,
  late_minutes INTEGER NOT NULL DEFAULT 0,
  worked_minutes INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed')),
  note TEXT,
  adjusted_by TEXT,
  adjust_reason TEXT,
  idempotency_key TEXT UNIQUE,${COMMON}
);
CREATE INDEX idx_att_user ON attendance(user_id, work_date);
CREATE INDEX idx_att_date ON attendance(work_date);
`;

MIGRATIONS[4] = `
-- Shifts can run for a number of days or months (all new columns are optional so older PCs keep syncing)
ALTER TABLE shifts ADD COLUMN valid_from TEXT;
ALTER TABLE shifts ADD COLUMN span_unit TEXT;
ALTER TABLE shifts ADD COLUMN span_count INTEGER;
ALTER TABLE shifts ADD COLUMN valid_to TEXT;

-- Price categories for the restaurant & bar (e.g. VIP, Club, Open bar): one price per menu item per category
CREATE TABLE price_categories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE UNIQUE INDEX idx_pricecat_name ON price_categories(name);
CREATE TABLE menu_item_prices (
  id TEXT PRIMARY KEY,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  price_category_id TEXT NOT NULL REFERENCES price_categories(id),
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 0 AND price_kobo <= 2000000000),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE UNIQUE INDEX idx_mip_pair ON menu_item_prices(menu_item_id, price_category_id);
ALTER TABLE orders ADD COLUMN price_category_id TEXT;
ALTER TABLE orders ADD COLUMN price_category_name TEXT;
`;

MIGRATIONS[5] = `
-- A shift can be one continuous stretch (e.g. 48 hours, 3 days, 1 month) instead of a daily time window
ALTER TABLE shifts ADD COLUMN duration_unit TEXT;
ALTER TABLE shifts ADD COLUMN duration_count INTEGER;
ALTER TABLE shift_assignments ADD COLUMN ends_at TEXT;
`;

MIGRATIONS[6] = `
-- Loyalty campaigns (e.g. "10% for guests with 5+ past stays") and a record of every time one was used on a bill
CREATE TABLE loyalty_campaigns (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('percent','fixed')),
  value INTEGER NOT NULL CHECK (value >= 1),
  applies_to TEXT NOT NULL DEFAULT 'all' CHECK (applies_to IN ('all','room')),
  min_stays INTEGER NOT NULL DEFAULT 0,
  min_nights INTEGER NOT NULL DEFAULT 0,
  min_spend_kobo INTEGER NOT NULL DEFAULT 0,
  max_discount_kobo INTEGER,
  max_uses_per_guest INTEGER,
  starts_on TEXT,
  ends_on TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE UNIQUE INDEX idx_loyalty_name ON loyalty_campaigns(name);
CREATE TABLE loyalty_redemptions (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES loyalty_campaigns(id),
  guest_id TEXT NOT NULL REFERENCES guests(id),
  invoice_id TEXT NOT NULL REFERENCES invoices(id),
  invoice_item_id TEXT,
  campaign_name TEXT NOT NULL,
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo >= 0),
  applied_by TEXT,
  approved_by TEXT,${COMMON}
);
CREATE INDEX idx_redeem_campaign ON loyalty_redemptions(campaign_id);
CREATE INDEX idx_redeem_guest ON loyalty_redemptions(guest_id);
CREATE INDEX idx_redeem_invoice ON loyalty_redemptions(invoice_id);
`;

MIGRATIONS[7] = `
-- Short-time stays: a walk-in guest takes a room for a fixed number of hours (at least 1) at a price set by the owner/manager
CREATE TABLE short_time_packages (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category_id TEXT NOT NULL REFERENCES room_categories(id),
  room_id TEXT REFERENCES rooms(id),
  minutes INTEGER NOT NULL CHECK (minutes >= 60 AND minutes <= 720),
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 1 AND price_kobo <= 2000000000),
  extra_hour_kobo INTEGER NOT NULL DEFAULT 0 CHECK (extra_hour_kobo >= 0),
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE INDEX idx_stp_category ON short_time_packages(category_id);
ALTER TABLE reservations ADD COLUMN stay_type TEXT;
ALTER TABLE reservations ADD COLUMN short_package_id TEXT;
ALTER TABLE reservations ADD COLUMN short_label TEXT;
ALTER TABLE reservations ADD COLUMN short_minutes INTEGER;
ALTER TABLE reservations ADD COLUMN short_extra_kobo INTEGER;
ALTER TABLE reservations ADD COLUMN starts_at TEXT;
ALTER TABLE reservations ADD COLUMN ends_at TEXT;
`;

MIGRATIONS[8] = `
-- Other services the owner sells (gym, laundry, spa…): price list + every sale (charged to a guest bill or paid at the counter)
CREATE TABLE hotel_services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  category TEXT,
  unit_label TEXT,
  price_kobo INTEGER NOT NULL CHECK (price_kobo >= 1 AND price_kobo <= 2000000000),
  description TEXT,
  is_active INTEGER NOT NULL DEFAULT 1,${COMMON}
);
CREATE TABLE service_sales (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  service_id TEXT NOT NULL REFERENCES hotel_services(id),
  service_name TEXT NOT NULL,
  guest_id TEXT REFERENCES guests(id),
  customer_name TEXT,
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity >= 1),
  unit_kobo INTEGER NOT NULL,
  total_kobo INTEGER NOT NULL,
  invoice_id TEXT REFERENCES invoices(id),
  invoice_item_id TEXT,
  method TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','void')),
  void_reason TEXT,
  sold_by TEXT NOT NULL REFERENCES users(id),
  sold_at TEXT NOT NULL,
  sold_date TEXT NOT NULL,${COMMON}
);
CREATE INDEX idx_svcsales_date ON service_sales(sold_date);
ALTER TABLE payments ADD COLUMN service_sale_id TEXT;
ALTER TABLE invoice_items ADD COLUMN service_id TEXT;
-- Warehouse divisions (kitchen / operations / bar) and kitchen items bought by weight that produce a varying number of plates
ALTER TABLE product_categories ADD COLUMN division TEXT;
ALTER TABLE products ADD COLUMN variable_yield INTEGER;
ALTER TABLE purchase_order_items ADD COLUMN yield_milli INTEGER;
ALTER TABLE purchase_orders ADD COLUMN market_purchase INTEGER;
-- which outlet store a price category sells from (VIP bar, Club…); no value = the recipe's own outlet
ALTER TABLE price_categories ADD COLUMN location_id TEXT;
-- Auditor stock counts (never change stock; they record what was found against what the system says)
CREATE TABLE audit_counts (
  id TEXT PRIMARY KEY,
  number TEXT NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  count_date TEXT NOT NULL,
  note TEXT,
  counted_by TEXT NOT NULL REFERENCES users(id),
  lines INTEGER NOT NULL DEFAULT 0,
  variance_lines INTEGER NOT NULL DEFAULT 0,${COMMON}
);
CREATE TABLE audit_count_items (
  id TEXT PRIMARY KEY,
  count_id TEXT NOT NULL REFERENCES audit_counts(id),
  product_id TEXT NOT NULL REFERENCES products(id),
  system_milli INTEGER NOT NULL,
  counted_milli INTEGER NOT NULL,${COMMON}
);
CREATE INDEX idx_auditcount_items ON audit_count_items(count_id);
`;

/** 9: a picture per inventory product (small data URL, resized in the UI). */
MIGRATIONS[9] = `
ALTER TABLE products ADD COLUMN image TEXT;
`;

/** 10: a discount (fixed amount or percent) set when the booking is made. Nullable columns only. */
MIGRATIONS[10] = `
ALTER TABLE reservations ADD COLUMN discount_kind TEXT;
ALTER TABLE reservations ADD COLUMN discount_value INTEGER;
ALTER TABLE reservations ADD COLUMN discount_kobo INTEGER;
ALTER TABLE reservations ADD COLUMN discount_reason TEXT;
ALTER TABLE reservations ADD COLUMN discount_by TEXT;
`;

/** 11: money handed back to a guest (refunds). Kept apart from payments so the original payment stays as it was. */
MIGRATIONS[11] = `
CREATE TABLE refunds (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  invoice_id TEXT REFERENCES invoices(id),
  order_id TEXT REFERENCES orders(id),
  guest_id TEXT REFERENCES guests(id),
  method TEXT NOT NULL CHECK (method IN ('cash','transfer','pos','other')),
  amount_kobo INTEGER NOT NULL CHECK (amount_kobo > 0),
  reason TEXT NOT NULL,
  refunded_at TEXT NOT NULL,
  refunded_date TEXT NOT NULL,
  refunded_by TEXT NOT NULL REFERENCES users(id),
  approved_by TEXT REFERENCES users(id),
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed','void')),${COMMON}
);
CREATE INDEX idx_refunds_inv ON refunds(invoice_id);
CREATE INDEX idx_refunds_date ON refunds(refunded_date);
`;

export function migrate(db: Db, upTo = Infinity) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const done = new Set(db.all<{ version: number }>('SELECT version FROM schema_migrations').map((r) => r.version));
  for (const v of Object.keys(MIGRATIONS).map(Number).sort((a, b) => a - b)) {
    if (done.has(v) || v > upTo) continue;
    db.tx(() => {
      db.exec(MIGRATIONS[v]);
      db.run('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)', v, new Date().toISOString());
    });
  }
}
