/** The browser has no file system: the few places the desktop kernel touches files become no-ops (the database lives in the browser's private storage). */
const none = () => undefined;
const fs = { mkdirSync: none, existsSync: () => false, readdirSync: () => [] as string[], statSync: () => ({ size: 0, mtime: new Date(0) }), unlinkSync: none, writeFileSync: none, readFileSync: () => new Uint8Array(0), copyFileSync: none, renameSync: none };
export default fs;
export const { mkdirSync, existsSync, readdirSync, statSync, unlinkSync, writeFileSync, readFileSync, copyFileSync, renameSync } = fs;
