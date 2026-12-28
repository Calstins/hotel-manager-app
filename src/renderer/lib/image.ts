/** Shrinks a picked picture to a small JPEG data URL so it stores and syncs cheaply. */
export async function shrinkImage(file: File, max = 480, quality = 0.82): Promise<string> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) throw new Error('Use a PNG, JPEG or WebP picture.');
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d')!; ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, 0, 0, w, h);
  let q = quality, out = c.toDataURL('image/jpeg', q);
  while (out.length > 330_000 && q > 0.4) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
  if (out.length > 330_000) throw new Error('That picture is too large. Try a smaller one.');
  return out;
}
