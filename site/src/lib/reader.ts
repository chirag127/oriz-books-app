/** Browser reader: foliate-js for EPUB (vendored at /vendor/foliate-js), pdf.js for PDF. */
import { authHeaders } from './auth-client';

const B = import.meta.env.BASE_URL.replace(/\/+$/, '');
const FOLIATE = B + '/vendor/foliate-js/view.js';

async function saveProgress(id: string, percent: number, locator: string | null, page?: number) {
  await fetch(`${B}/api/books/${id}/progress`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(await authHeaders()) },
    body: JSON.stringify({ percent: Math.min(100, Math.max(0, percent)), locator, page, device: 'web' }),
  }).catch(() => undefined);
}

export async function startReader() {
  const id = new URLSearchParams(location.search).get('id');
  const status = document.getElementById('reader-status')!;
  const view = document.getElementById('reader-view')!;
  if (!id || !/^\d+$/.test(id)) return;
  status.textContent = 'Loading book...';
  const auth = await authHeaders();
  const res = await fetch(`${B}/api/books/${id}/file`, { headers: auth });
  if (res.status === 401 || res.status === 403) { status.innerHTML = `Only the owner can read here. <a class="underline" href="${B}/sign-in/">Sign in</a>.`; return; }
  if (!res.ok) { status.textContent = `Could not load the book (HTTP ${res.status}).`; return; }
  const blob = await res.blob();
  const last = (await fetch(`${B}/api/books/${id}/progress`, { headers: auth }).then((r) => r.json()).catch(() => null)) as { locator?: string; page?: number } | null;
  let timer = 0;
  const later = (f: () => void) => { clearTimeout(timer); timer = window.setTimeout(f, 1500); };

  if (blob.type.includes('pdf')) {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
    const doc = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
    let page = last?.page ?? 1;
    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-label', 'PDF page');
    view.replaceChildren(canvas);
    const render = async () => {
      const p = await doc.getPage(page);
      const vp = p.getViewport({ scale: 1.5 });
      canvas.width = vp.width; canvas.height = vp.height;
      await p.render({ canvas, canvasContext: canvas.getContext('2d')!, viewport: vp }).promise;
      status.textContent = `Page ${page} of ${doc.numPages}`;
      later(() => saveProgress(id, (page / doc.numPages) * 100, null, page));
    };
    document.getElementById('prev')!.onclick = () => { if (page > 1) { page--; void render(); } };
    document.getElementById('next')!.onclick = () => { if (page < doc.numPages) { page++; void render(); } };
    await render();
    return;
  }

  await import(/* @vite-ignore */ FOLIATE);
  const el = document.createElement('foliate-view') as HTMLElement & {
    open(b: Blob): Promise<void>; init(o: { lastLocation?: string }): Promise<void>; prev(): void; next(): void;
  };
  el.style.height = '100%';
  view.replaceChildren(el);
  el.addEventListener('relocate', (e) => {
    const d = (e as CustomEvent<{ fraction: number; cfi: string }>).detail;
    status.textContent = `${Math.round(d.fraction * 100)}% read`;
    later(() => saveProgress(id, d.fraction * 100, d.cfi));
  });
  await el.open(new File([blob], 'book.epub', { type: 'application/epub+zip' }));
  await el.init({ lastLocation: last?.locator ?? undefined });
  document.getElementById('prev')!.onclick = () => el.prev();
  document.getElementById('next')!.onclick = () => el.next();
}
