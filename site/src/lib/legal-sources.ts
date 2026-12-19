/** Allow-list for the legal download importer. Only public-domain or owner-supplied sources. */
export const LEGAL_HOSTS = ['gutenberg.org', 'www.gutenberg.org', 'standardebooks.org', 'archive.org'] as const;

export type ImportSource = 'gutenberg' | 'standardebooks' | 'archive' | 'user';

export function gutenbergEpubUrl(id: number): string { return `https://www.gutenberg.org/ebooks/${id}.epub3.images`; }
/** Standard Ebooks slug like "jane-austen/pride-and-prejudice". */
export function standardEbooksEpubUrl(slug: string): string {
  if (!/^[a-z0-9-]+(\/[a-z0-9-]+)+$/.test(slug)) throw new Error('bad Standard Ebooks slug');
  const file = slug.replace(/\//g, '_');
  return `https://standardebooks.org/ebooks/${slug}/downloads/${file}.epub`;
}

export function classifyUrl(raw: string): ImportSource {
  const u = new URL(raw);
  if (u.protocol !== 'https:') throw new Error('only https URLs');
  const h = u.hostname.toLowerCase();
  if (h === 'gutenberg.org' || h.endsWith('.gutenberg.org')) return 'gutenberg';
  if (h === 'standardebooks.org') return 'standardebooks';
  if (h === 'archive.org' || h.endsWith('.archive.org')) return 'archive';
  return 'user';
}

/** Internet Archive items count only when the metadata marks them public domain or open license. */
export function isArchivePublicDomain(meta: { licenseurl?: string; rights?: string; possible_copyright_status?: string }): boolean {
  const l = `${meta.licenseurl ?? ''} ${meta.rights ?? ''} ${meta.possible_copyright_status ?? ''}`.toLowerCase();
  return /publicdomain|public domain|creativecommons\.org\/(licenses\/by|publicdomain)|not_in_copyright|no known copyright/.test(l);
}

export function formatFromName(name: string): 'epub' | 'pdf' | null {
  const n = name.toLowerCase().split('?')[0]!;
  if (n.endsWith('.epub') || n.includes('.epub')) return 'epub';
  if (n.endsWith('.pdf')) return 'pdf';
  return null;
}
