import type { SyncTable } from '../db/schema';

/** SQLite table → Prisma model (the cloud schema is generated from the SQLite migrations, so they cannot drift). */
export const MODEL_NAMES: Record<SyncTable, string> = {
  users: 'User', role_permissions: 'RolePermission', settings: 'Setting', room_categories: 'RoomCategory', rooms: 'Room', guests: 'Guest',
  reservations: 'Reservation', menu_categories: 'MenuCategory', menu_items: 'MenuItem', pos_tables: 'PosTable', invoices: 'Invoice', orders: 'Order',
  invoice_items: 'InvoiceItem', order_items: 'OrderItem', payments: 'Payment', check_ins: 'CheckIn', check_outs: 'CheckOut',
  expense_categories: 'ExpenseCategory', expenses: 'Expense', housekeeping_records: 'HousekeepingRecord', audit_logs: 'AuditLog',
  product_categories: 'ProductCategory', units: 'Unit', suppliers: 'Supplier', locations: 'Location', products: 'Product', unit_conversions: 'UnitConversion',
  user_locations: 'UserLocation', supplier_products: 'SupplierProduct', recipes: 'Recipe', recipe_ingredients: 'RecipeIngredient', stock_movements: 'StockMovement',
  stock_transfers: 'StockTransfer', stock_transfer_items: 'StockTransferItem', stock_receipts: 'StockReceipt', stock_receipt_items: 'StockReceiptItem',
  stock_adjustments: 'StockAdjustment', purchase_orders: 'PurchaseOrder', purchase_order_items: 'PurchaseOrderItem', goods_receipts: 'GoodsReceipt',
  goods_receipt_items: 'GoodsReceiptItem', supplier_invoices: 'SupplierInvoice', supplier_payments: 'SupplierPayment',
  shifts: 'Shift', shift_assignments: 'ShiftAssignment', attendance: 'Attendance',
  price_categories: 'PriceCategory', menu_item_prices: 'MenuItemPrice',
  loyalty_campaigns: 'LoyaltyCampaign', loyalty_redemptions: 'LoyaltyRedemption',
  short_time_packages: 'ShortTimePackage',
  hotel_services: 'HotelService', service_sales: 'ServiceSale', audit_counts: 'AuditCount', audit_count_items: 'AuditCountItem', refunds: 'Refund',
};
export const accessor = (t: SyncTable) => MODEL_NAMES[t][0].toLowerCase() + MODEL_NAMES[t].slice(1);
