import { Buffer } from 'buffer';
// The shared services build spreadsheets and read uploads with Node's Buffer.
(globalThis as any).Buffer = (globalThis as any).Buffer ?? Buffer;
export {};
