/** node:crypto → Web Crypto (only what the app uses). */
export const randomUUID = () => crypto.randomUUID();
export const randomBytes = (n: number) => crypto.getRandomValues(new Uint8Array(n));
