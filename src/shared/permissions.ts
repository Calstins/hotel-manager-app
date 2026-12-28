export const PERMISSIONS = {
  'dashboard.view': 'View owner dashboard',
  'reservations.view': 'View reservations',
  'reservations.create': 'Create reservations',
  'reservations.edit': 'Edit reservations',
  'reservations.cancel': 'Cancel reservations / mark no-show',
  'rooms.view': 'View rooms',
  'rooms.manage': 'Create and edit rooms, categories and prices',
  'guests.view': 'View guests',
  'guests.manage': 'Register and edit guests',
  'stays.checkin': 'Check guests in',
  'stays.checkout': 'Check guests out',
  'stays.extend': 'Extend a guest\'s stay (more nights, or more hours for a short-time stay)',
  'stays.balance_exception': 'Authorise check-out with an outstanding balance',
  'billing.view': 'View invoices and payments',
  'billing.record_payment': 'Record payments',
  'billing.invoice': 'Add charges and print invoices / receipts',
  'billing.reverse': 'Reverse payments (owner authorisation)',
  'billing.discount': 'Apply discounts',
  'billing.refund': 'Refund money to a guest (owner or manager approval)',
  'expenses.view': 'View expenses',
  'expenses.manage': 'Record expenses',
  'housekeeping.view': 'View housekeeping status',
  'housekeeping.update': 'Update room cleaning status and report issues',
  'housekeeping.assign': 'Assign housekeeping tasks',
  'reports.view': 'View and export reports',
  'staff.view': 'View staff and activity history',
  'staff.manage': 'Create and manage staff accounts',
  'attendance.clock': 'Clock in and out (own attendance)',
  'attendance.view': 'View everyone\'s shifts and attendance',
  'attendance.manage': 'Manage shifts, rosters and correct attendance',
  'permissions.manage': 'Manage role permissions',
  'settings.manage': 'Manage hotel settings',
  'audit.view': 'View audit history',
  'backup.manage': 'Back up and restore database',
  'sync.view': 'View synchronisation status',
  'sync.run': 'Run synchronisation',
  'pos.view': 'View restaurant & bar POS',
  'pos.order': 'Take and edit POS orders',
  'pos.pay': 'Take POS payments and charge to room',
  'pos.void': 'Void POS items and orders',
  'pos.discount': 'Apply POS discounts',
  'pos.kitchen': 'Use kitchen / bar display',
  'pos.menu_manage': 'Manage menu, prices and tables',
  'recipes.manage': 'Manage recipes (ingredients used by each menu item)',
  'products.view': 'View the item catalogue',
  'products.manage': 'Create and edit items, categories and unit conversions',
  'inventory.view': 'View stock balances and movements',
  'inventory.all_locations': 'See stock at every warehouse and outlet (otherwise only assigned locations)',
  'inventory.opening': 'Record opening stock',
  'inventory.adjust': 'Record consumption, damage, expiry, wastage and corrections',
  'inventory.approve': 'Approve large adjustments and allow stock overrides',
  'stock.request': 'Create stock requests for an outlet',
  'stock.approve': 'Approve, reject and issue stock requests from the warehouse',
  'stock.receive': 'Confirm receipt of transferred stock',
  'suppliers.view': 'View suppliers and their balances',
  'suppliers.manage': 'Create and edit suppliers',
  'purchasing.view': 'View purchase orders',
  'purchasing.create': 'Create purchase orders',
  'purchasing.approve': 'Approve or reject purchase orders',
  'purchasing.receive': 'Receive goods against purchase orders',
  'purchasing.pay': 'Record supplier payments',
  'finance.view': 'View profit & loss and the full financial overview',
  'pricing.manage': 'Create price categories (VIP, Club, Open bar…) and set the price of each menu item in them',
  'guests.stats': 'See guest statistics (number of check-ins, nights, spend, last stay, top guests)',
  'loyalty.manage': 'Create and edit loyalty campaigns',
  'loyalty.apply': 'Apply a loyalty campaign to a guest bill (staff without discount authority need owner/manager approval)',
  'shorttime.manage': 'Create and edit short-time packages (hours, room category, price)',
  'shorttime.checkin': 'Check walk-in guests in for a short time (fixed price, by the hour)',
  'reports.pdf': 'Download reports as PDF',
  'attendance.export': 'Export staff attendance and shift reports',
  'services.manage': 'Create and price other services (gym, laundry, spa…) - owner only',
  'services.sell': 'Sell other services (charge to a guest bill or take payment at the counter)',
  'audit.review': 'Audit desk: exceptions by date, outlet listings and activity review (read-only)',
  'audit.count': 'Record a physical stock count and compare it with the system (never changes stock)',
  'owner.edit': 'Correct or edit any record at any level, with a recorded reason - owner only',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const ROLES = {
  owner: 'Owner',
  manager: 'Manager',
  receptionist: 'Receptionist',
  cashier: 'Cashier',
  housekeeping: 'Housekeeping',
  waiter: 'Restaurant Staff / Waiter',
  kitchen_bar: 'Kitchen / Bar',
  restaurant_manager: 'Restaurant Manager',
  warehouse_manager: 'Warehouse Manager / Storekeeper',
  store_manager: 'Outlet / Store Manager',
  accountant: 'Accountant',
  auditor: 'Supervisor / Auditor',
} as const;
export type Role = keyof typeof ROLES;
export const ROLE_KEYS = Object.keys(ROLES) as Role[];

/** Things only the owner can ever do. A manager can never hold these, whatever the permission table says. */
export const MANAGER_FORBIDDEN: Permission[] = ['permissions.manage', 'settings.manage', 'backup.manage', 'services.manage', 'owner.edit'];
/** The auditor only ever watches: view, report and count permissions. Nothing here can create, edit, approve, pay, void or manage, whatever the permission table says (never above a manager). */
export const AUDITOR_ALLOWED: Permission[] = ['dashboard.view', 'reservations.view', 'rooms.view', 'guests.view', 'guests.stats', 'billing.view', 'expenses.view', 'housekeeping.view', 'reports.view', 'reports.pdf', 'staff.view', 'attendance.clock', 'attendance.view', 'attendance.export', 'audit.view', 'audit.review', 'audit.count', 'sync.view', 'pos.view', 'products.view', 'inventory.view', 'inventory.all_locations', 'suppliers.view', 'purchasing.view', 'finance.view'];
/** Roles that may authorise sensitive actions (discounts, voids, reversals, balance exceptions) and manage other staff. */
export const AUTHORISING_ROLES: Role[] = ['owner', 'manager'];

export const DEFAULT_ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: ALL_PERMISSIONS,
  manager: ALL_PERMISSIONS.filter((p) => !MANAGER_FORBIDDEN.includes(p)),
  receptionist: ['attendance.clock', 
    'reservations.view', 'reservations.create', 'reservations.edit', 'reservations.cancel',
    'rooms.view', 'guests.view', 'guests.manage', 'stays.checkin', 'stays.checkout', 'stays.extend',
    'billing.view', 'billing.record_payment', 'billing.invoice', 'housekeeping.view', 'pos.view', 'pos.order', 'pos.pay', 'loyalty.apply', 'shorttime.checkin', 'services.sell',
  ],
  cashier: ['attendance.clock', 'billing.view', 'billing.record_payment', 'billing.invoice', 'guests.view', 'reservations.view', 'expenses.view', 'pos.view', 'pos.pay'],
  housekeeping: ['attendance.clock', 'rooms.view', 'housekeeping.view', 'housekeeping.update'],
  waiter: ['attendance.clock', 'pos.view', 'pos.order', 'rooms.view'],
  kitchen_bar: ['attendance.clock', 'pos.view', 'pos.kitchen'],
  restaurant_manager: ['attendance.clock', 
    'pos.view', 'pos.order', 'pos.pay', 'pos.void', 'pos.discount', 'pos.kitchen', 'pos.menu_manage', 'recipes.manage', 'rooms.view', 'reports.view',
    'products.view', 'inventory.view', 'inventory.adjust', 'stock.request', 'stock.receive',
  ],
  warehouse_manager: ['attendance.clock', 
    'products.view', 'products.manage', 'inventory.view', 'inventory.all_locations', 'inventory.opening', 'inventory.adjust',
    'stock.request', 'stock.approve', 'stock.receive', 'suppliers.view', 'suppliers.manage', 'purchasing.view', 'purchasing.create', 'purchasing.receive',
  ],
  store_manager: ['attendance.clock', 'products.view', 'inventory.view', 'inventory.adjust', 'stock.request', 'stock.receive'],
  auditor: AUDITOR_ALLOWED,
  accountant: ['attendance.clock', 
    'dashboard.view', 'billing.view', 'expenses.view', 'expenses.manage', 'reports.view', 'finance.view', 'guests.view', 'reservations.view',
    'suppliers.view', 'purchasing.view', 'purchasing.pay', 'inventory.view', 'inventory.all_locations', 'products.view', 'audit.view',
  ],
};

/** Permissions that can never be removed from the owner role. */
export const OWNER_LOCKED: Permission[] = ['staff.manage', 'permissions.manage', 'settings.manage', 'backup.manage', 'services.manage', 'owner.edit'];

/** Sidebar entries with the permission(s) required to see them ("a|b" = any of). */
export const NAV = [
  { key: 'dashboard', label: 'Dashboard', path: '/dashboard', perm: 'dashboard.view' },
  { key: 'reservations', label: 'Reservations', path: '/reservations', perm: 'reservations.view' },
  { key: 'rooms', label: 'Rooms', path: '/rooms', perm: 'rooms.view' },
  { key: 'guests', label: 'Guests', path: '/guests', perm: 'guests.view' },
  { key: 'stays', label: 'Check-in / Check-out', path: '/stays', perm: 'stays.checkin|stays.checkout' },
  { key: 'billing', label: 'Billing & Payments', path: '/billing', perm: 'billing.view' },
  { key: 'pos', label: 'Restaurant & Bar', path: '/pos', perm: 'pos.view' },
  { key: 'inventory', label: 'Inventory & Warehouse', path: '/inventory', perm: 'inventory.view|products.view' },
  { key: 'transfers', label: 'Stock Transfers', path: '/transfers', perm: 'stock.request|stock.approve|stock.receive|inventory.view' },
  { key: 'suppliers', label: 'Suppliers', path: '/suppliers', perm: 'suppliers.view' },
  { key: 'purchasing', label: 'Purchase Orders', path: '/purchasing', perm: 'purchasing.view' },
  { key: 'expenses', label: 'Expenses', path: '/expenses', perm: 'expenses.view' },
  { key: 'housekeeping', label: 'Housekeeping', path: '/housekeeping', perm: 'housekeeping.view' },
  { key: 'reports', label: 'Reports', path: '/reports', perm: 'reports.view|inventory.view|suppliers.view|purchasing.view|finance.view' },
  { key: 'services', label: 'Other Services', path: '/services', perm: 'services.sell|services.manage' },
  { key: 'audit', label: 'Audit Desk', path: '/audit', perm: 'audit.review|audit.count' },
  { key: 'corrections', label: 'Owner Corrections', path: '/corrections', perm: 'owner.edit' },
  { key: 'staff', label: 'Staff Management', path: '/staff', perm: 'staff.view' },
  { key: 'attendance', label: 'Shifts & Attendance', path: '/attendance', perm: 'attendance.clock|attendance.view|attendance.manage' },
  { key: 'settings', label: 'Settings', path: '/settings', perm: 'settings.manage|backup.manage|sync.view|permissions.manage|audit.view' },
] as const;

/** Roles that see stock at every location without being assigned to one. Everyone else only sees their assigned locations. */
export const ALL_LOCATION_PERM: Permission = 'inventory.all_locations';

/** Sidebar sub-menus: parent nav key → entries (shown under the parent; `tab` is the page tab opened). */
export const SUBMENUS: Record<string, { label: string; tab: string }[]> = {
  inventory: [
    { label: 'Items', tab: 'products' }, { label: 'Categories', tab: 'categories' }, { label: 'Warehouse Stock', tab: 'warehouse' }, { label: 'Outlet Stock', tab: 'outlets' },
    { label: 'Stock Movements', tab: 'movements' }, { label: 'Stock Adjustments', tab: 'adjustments' }, { label: 'Alerts', tab: 'alerts' },
  ],
  transfers: [{ label: 'All requests', tab: 'all' }, { label: 'New request', tab: 'new' }, { label: 'Awaiting approval', tab: 'pending' }, { label: 'To receive', tab: 'receive' }],
  suppliers: [{ label: 'All Suppliers', tab: 'all' }, { label: 'Supplier History', tab: 'history' }, { label: 'Outstanding Balances', tab: 'balances' }],
  purchasing: [{ label: 'All Purchase Orders', tab: 'all' }, { label: 'Create Purchase Order', tab: 'new' }, { label: 'Pending Approval', tab: 'pending' }, { label: 'Goods Receiving', tab: 'receiving' }],
};
