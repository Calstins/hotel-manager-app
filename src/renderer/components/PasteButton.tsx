import { ClipboardPaste } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui';

/** Reads the clipboard through the app, so pasting works even where Ctrl+V or right-click does not. */
export function PasteButton({ onText }: { onText: (t: string) => void }) {
  return <Button type="button" size="sm" variant="secondary" onClick={async () => { try { const t = await api('app.readClipboard'); if (typeof t === 'string' && t.trim()) onText(t.trim()); } catch { /* ignore */ } }}><ClipboardPaste className="h-4 w-4" />Paste from clipboard</Button>;
}
