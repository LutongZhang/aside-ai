import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

type Namespaces = Record<string, Record<string, string>>;
const rootTag = /<(?![!?])[^>]+>/;
function declarations(tag: string) {
  return Object.fromEntries([...tag.matchAll(/\bxmlns:([\w.-]+)\s*=\s*(["'])(.*?)\2/g)].map(match => [match[1], match[3]]));
}
export async function officeNamespaces(path: string): Promise<Namespaces | undefined> {
  const bytes = await readFile(path);
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return undefined;
  const files = unzipSync(bytes);
  return Object.fromEntries(Object.entries(files).filter(([name]) => name.endsWith('.xml')).map(([name, bytes]) =>
    [name, declarations(strFromU8(bytes).match(rootTag)?.[0] ?? '')]));
}
/** ElementTree can drop declarations still referenced by mc:Ignorable/Requires values.
 * Restore only missing original prefix bindings; never reserialize XML or change content. */
export async function restoreOfficeNamespaces(path: string, original?: Namespaces) {
  if (!original) return;
  const files = unzipSync(await readFile(path));
  let changed = false;
  for (const [name, bindings] of Object.entries(original)) {
    if (!files[name]) continue;
    const source = strFromU8(files[name]), root = source.match(rootTag);
    if (!root) continue;
    const current = declarations(root[0]);
    const missing = Object.entries(bindings).filter(([prefix]) => !(prefix in current));
    if (!missing.length) continue;
    const extra = missing.map(([prefix, uri]) => ` xmlns:${prefix}="${uri.replace(/"/g, '&quot;')}"`).join('');
    files[name] = strToU8(source.replace(rootTag, tag => tag.replace(/\/?>$/, ending => extra + ending)));
    changed = true;
  }
  if (!changed) return;
  const temporary = `${path}.aside-${randomUUID()}.tmp`;
  try { await writeFile(temporary, zipSync(files)); await rename(temporary, path); }
  finally { await rm(temporary, { force: true }); }
}
