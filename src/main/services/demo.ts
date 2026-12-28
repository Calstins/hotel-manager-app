import type { Ctx } from '../core/context';
import { requirePerm } from '../core/guard';
import { AppError } from '../core/errors';
import { saveCategory, saveRoom } from './rooms';
import { createGuest } from './guests';
import { createReservation } from './reservations';
import { checkIn, walkIn } from './stays';
import { recordPayment, ensureInvoice } from './billing';
import { recordExpense, listCategories } from './expenses';
import { saveMenuCategory, saveMenuItem, saveTable } from './pos';
import { createStaff } from './users';
import { addDays, localDate } from '@shared/dates';
import { uuid } from '../core/ids';

export const DEMO_PASSWORD = 'Demo1234';

/** Loads sample data into an empty hotel so staff can practise. Refuses if real data exists. */
export function loadDemo(ctx: Ctx) {
  requirePerm(ctx, 'settings.manage');
  const has = ctx.store.db.get('SELECT 1 x FROM rooms LIMIT 1') || ctx.store.db.get('SELECT 1 x FROM guests LIMIT 1');
  if (has) throw new AppError('CONFLICT', 'Demo data can only be loaded into an empty hotel (no rooms or guests yet).');
  return ctx.store.db.tx(() => {
    const cats = [['Standard', 1500000, 2], ['Deluxe', 2500000, 2], ['Executive Suite', 4500000, 3]].map(([name, base, cap]) => saveCategory(ctx, { name, base_rate_kobo: base, capacity: cap, description: `${name} room` }));
    const rooms: any[] = [];
    ['101', '102', '103', '104', '201', '202', '203', '301'].forEach((n, i) => rooms.push(saveRoom(ctx, { number: n, category_id: cats[i < 4 ? 0 : i < 7 ? 1 : 2].id, floor: n[0] })));
    const guests = [['Chinedu Okafor', '08031234567'], ['Amina Bello', '08059876543'], ['Tunde Adeyemi', '07012345678']].map(([full_name, phone]) => createGuest(ctx, { full_name, phone }));
    const today = localDate();
    const r1 = createReservation(ctx, { guest_id: guests[0].id, room_id: rooms[0].id, check_in_date: today, check_out_date: addDays(today, 2) });
    checkIn(ctx, { reservation_id: r1.id, deposit: { method: 'cash', amount_kobo: 1500000, idempotency_key: uuid() } });
    createReservation(ctx, { guest_id: guests[1].id, room_id: rooms[4].id, check_in_date: addDays(today, 3), check_out_date: addDays(today, 5) });
    walkIn(ctx, { guest_id: guests[2].id, room_id: rooms[5].id, nights: 1, deposit: { method: 'transfer', amount_kobo: 2500000, idempotency_key: uuid() } });
    void ensureInvoice; void recordPayment;
    const exp = listCategories(ctx);
    recordExpense(ctx, { category_id: exp[0].id, description: 'Electricity (generator diesel)', amount_kobo: 4500000, method: 'cash' });
    const mc = [['Meals', 'food'], ['Drinks', 'drink']].map(([name, kind]) => saveMenuCategory(ctx, { name, kind, sort_order: 0, is_active: true }));
    [['Jollof Rice & Chicken', 350000, 'kitchen', 0], ['Pounded Yam & Egusi', 450000, 'kitchen', 0], ['Grilled Fish', 650000, 'kitchen', 0], ['Chapman', 200000, 'bar', 1], ['Bottled Water', 50000, 'bar', 1], ['Star Lager', 100000, 'bar', 1]]
      .forEach(([name, price, station, c]) => saveMenuItem(ctx, { category_id: mc[c as number].id, name, price_kobo: price, station, is_available: true, is_active: true }));
    ['T1', 'T2', 'T3', 'Bar 1'].forEach((name) => saveTable(ctx, { name, seats: 4, is_active: true }));
    for (const [username, full_name, role] of [['manager', 'Demo Manager', 'manager'], ['reception', 'Demo Receptionist', 'receptionist'], ['cashier', 'Demo Cashier', 'cashier'], ['housekeeper', 'Demo Housekeeper', 'housekeeping'], ['waiter', 'Demo Waiter', 'waiter'], ['kitchen', 'Demo Kitchen', 'kitchen_bar']])
      createStaff(ctx, { username, full_name, role, password: DEMO_PASSWORD });
    return { rooms: rooms.length, guests: guests.length, staff_password: DEMO_PASSWORD };
  });
}
