export function linkTarget(href: string): { kind: 'web' | 'file'; value: string } | null {
  if (!href || /[\u0000-\u001f\u007f]/.test(href) || href.startsWith('#') || href.startsWith('//')) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(href)) {
    try {
      const url = new URL(href);
      if (url.protocol === 'http:' || url.protocol === 'https:') return { kind: 'web', value: url.href };
      if (url.protocol === 'file:' && (!url.hostname || url.hostname === 'localhost')) return { kind: 'file', value: href };
    } catch { /* Invalid links remain selectable text. */ }
    return null;
  }
  return { kind: 'file', value: href };
}
