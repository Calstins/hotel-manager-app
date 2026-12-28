import { randomUUID, randomBytes } from 'node:crypto';
export const uuid = () => randomUUID();
const B32 = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function shortCode(len = 6): string {
  const b = randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += B32[b[i] % B32.length];
  return s;
}
