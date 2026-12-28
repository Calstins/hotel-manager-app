# Hotel Manager web app (Vite + React, Cloudflare Pages)

The same screens as the desktop app. It stores a working copy of the hotel's data in the browser, so it keeps working with no internet, and syncs through the server (the `server` folder, hosted on Vercel).

## Folders

- `src/renderer` : the screens (identical to the desktop app)
- `src/main` : the hotel engine (rooms, billing, stock, POS and so on). It runs inside the browser, in a background worker
- `src/shared` : types shared by both
- `src/web` : the glue that makes it run in a browser: worker start-up, offline database (`worker/`), sync client (`worker/gateway-cloud.ts`), service worker (`sw.template.js`), phone styles (`web.css`)
- `public` : icons and the install manifest

## Deploy on Cloudflare Pages

1. Push this folder to its own GitHub repository.
2. Cloudflare, Workers & Pages, create a Pages project from the repository.
3. Framework preset: None. Build command: `npm run build`. Build output directory: `dist`.
4. Environment variable (build time): `VITE_API_URL` = the Vercel address, no trailing slash, for example `https://hotel-gateway.vercel.app`
5. Deploy, then add your domain. Put that same address in the Vercel variable `ALLOWED_ORIGIN`.

Change `VITE_API_URL` and the app must be rebuilt (redeploy).

## Using it

- First time on a device: open the address while online and sign in. The hotel's data downloads once.
- After that it works offline. Saves while offline are kept on the device and upload by themselves when the internet returns.
- One browser tab per device. Do not clear the browser's site data while changes are waiting (the sync indicator in the menu shows how many).
- Install it to the home screen or desktop from the browser menu for an app-style window.

## Run locally

```
npm install
echo "VITE_API_URL=http://localhost:8787" > .env.local
npm run dev        # http://localhost:5174
```
