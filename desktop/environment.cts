import { dirname, delimiter } from 'node:path';

/** Finder does not inherit the shell PATH needed by npm's Codex wrapper. */
export function codexEnvironment(executable: string): NodeJS.ProcessEnv {
  const paths = [dirname(executable), ...(process.env.PATH ?? '').split(delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return { ...process.env, PATH: [...new Set(paths.filter(Boolean))].join(delimiter) };
}
