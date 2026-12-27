import type { State } from './types';
import { compact, merge, same } from './merge';
import { dateOf } from './time';
import { S, adopt, onChange } from './store';

/**
 * Sync through a private GitHub repo: one state.json, merged record by record.
 * The access token stays on this device (localStorage) and is only ever sent to api.github.com.
 */
export interface SyncCfg { repo: string; token: string }
export interface SyncStatus { state: 'off' | 'idle' | 'syncing' | 'error'; at?: number; error?: string }

const CFG = 'limit-break-sync';
const FILE = 'state.json';
declare const __BUILD__: number;
/** This copy's app version (build time). */
const BUILD: number = typeof __BUILD__ === 'number' ? __BUILD__ : 0;
let status: SyncStatus = { state: 'off' };
const subs = new Set<() => void>();
export const syncStatus = () => status;
/** Safe to act on what's here (e.g. call something missed)? Only right after a good sync, or with sync off. */
export const isFresh = () => !outdated && (!getCfg() || (status.state === 'idle' && !!status.at && Date.now() - status.at < 90000));
/** OK to let him tap things? Not until this copy has pulled the latest since it was opened (or sync is off / unreachable). */
const syncReady = () => !getCfg() || status.state === 'error' || !!status.at;
export const onSyncStatus = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const set = (s: SyncStatus) => { status = s; try { document.body.classList.toggle('wait', !syncReady()); } catch {} subs.forEach((f) => f()); };

export function getCfg(): SyncCfg | null {
  try { const c = JSON.parse(localStorage.getItem(CFG) || 'null'); return c && c.repo && c.token ? c : null; } catch { return null; }
}
export function setCfg(c: SyncCfg | null) {
  if (c) localStorage.setItem(CFG, JSON.stringify({ repo: c.repo.trim().replace(/^https:\/\/github\.com\//, '').replace(/\/$/, ''), token: c.token.trim() }));
  else localStorage.removeItem(CFG);
  seen = null;
  set({ state: c ? 'idle' : 'off' });
}

/** Text to base64 (UTF-8), as the GitHub API wants file contents. */
export const enc = (s: string) => { const b = new TextEncoder().encode(s); let o = ''; for (let i = 0; i < b.length; i += 0x8000) o += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(o); };
const dec = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\s/g, '')), (c) => c.charCodeAt(0)));

/** The repo's copy as last read. Asked for again with its tag, GitHub sends it only if it changed. */
let tagsWork = true;
let seen: { tag: string; sha: string; remote: State } | null = null;

async function api(cfg: SyncCfg, method: string, { body, raw = false, tag }: { body?: unknown; raw?: boolean; tag?: string } = {}) {
  return fetch(`https://api.github.com/repos/${cfg.repo}/contents/${FILE}`, {
    method, cache: 'no-store', signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(12000) : undefined,
    headers: { Authorization: `Bearer ${cfg.token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(tag ? { 'If-None-Match': tag } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
}

/** No connection? Each browser words it its own way. */
export const isOffline = (e: any) => /Failed to fetch|Load failed|NetworkError/i.test(e?.message || '') || e?.name === 'TimeoutError' || e?.name === 'AbortError';
const explain = (code: number) =>
  code === 401 ? 'GitHub did not accept the token.' :
  code === 403 ? 'The token is not allowed to write to that repo.' :
  code === 404 ? 'Repo not found, or the token cannot see it.' : `GitHub answered ${code}.`;

let busy = false, again = false, outdated = false;
/** Pull, merge, push. Safe to call any time; calls made while one is running are folded into one more pass. */
export async function syncNow(): Promise<void> {
  const cfg = getCfg();
  if (!cfg || outdated) return;
  if (busy) { again = true; return; }
  busy = true;
  set({ ...status, state: 'syncing' });
  try {
    let sent = false;
    for (let attempt = 0; attempt < 4 && !sent; attempt++) {
      const known = seen; seen = null; // set again below: anything going wrong means a full read next time
      const meta = await api(cfg, 'GET', { tag: known?.tag }).catch(async (e) => {
        if (!known) throw e;
        const full = await api(cfg, 'GET'); // it works without the tag: do without from now on
        tagsWork = false;
        return full;
      });
      let sha: string | undefined, remote: State | null = null;
      if (meta.status === 304 && known) { ({ sha, remote } = known); seen = known; }
      else if (meta.ok) {
        const j = await meta.json();
        sha = j.sha;
        // files over 1 MB come back without inline content
        const text = j.content ? dec(j.content) : await (await api(cfg, 'GET', { raw: true })).text();
        const got = JSON.parse(text);
        if (got?.v === 1 && Array.isArray(got.missions)) {
          remote = got;
          const tag = meta.headers.get('etag');
          if (tag && tagsWork) seen = { tag, sha: j.sha, remote: got };
        }
      } else if (meta.status !== 404 || (await meta.clone().json().catch(() => ({}))).message !== 'Not Found') throw new Error(explain(meta.status));
      else {
        // 404 is either "no file yet" (fine) or "no such repo": check the repo itself
        const repo = await fetch(`https://api.github.com/repos/${cfg.repo}`, { headers: { Authorization: `Bearer ${cfg.token}` } });
        if (!repo.ok) throw new Error(explain(repo.status));
      }
      // Version lock: data written by a newer version of the app means this copy is out of date.
      // It writes nothing and reloads to the new version.
      if (remote && (remote.build || 0) > BUILD) {
        set({ state: 'syncing', at: 0 });
        let last = 0; try { last = Number(sessionStorage.getItem('lb-reload') || 0); } catch {}
        if (Date.now() - last > 60000) { try { sessionStorage.setItem('lb-reload', String(Date.now())); } catch {} location.reload(); }
        else set({ state: 'error', at: 0, error: 'This copy of the app is out of date. Close it and open it again.' });
        outdated = true;
        return;
      }
      const local = S();
      const merged = compact(remote ? merge(local, remote) : structuredClone(local), dateOf(Date.now()));
      merged.build = BUILD;
      if (!same(merged, local)) adopt(merged);
      if (remote && same(merged, remote)) { sent = true; break; }
      const put = await api(cfg, 'PUT', { body: { message: 'Limit Break sync', content: enc(JSON.stringify(merged)), sha } });
      if (put.ok) { sent = true; break; }
      if (put.status !== 409 && put.status !== 422) throw new Error(explain(put.status));
      // someone else wrote in between: go round again
    }
    if (!sent) throw new Error('Sync failed.'); // the next pass (within a minute) tries again
    set({ state: 'idle', at: Date.now() });
  } catch (e: any) {
    set({ state: 'error', at: status.at, error: isOffline(e) ? 'Offline. It will sync when you are back.' : e?.message || 'Sync failed.' });
  } finally {
    busy = false;
    if (again) { again = false; syncNow(); }
  }
}

let timer: any;
export function startSync() {
  set({ state: getCfg() ? 'idle' : 'off' });
  onChange(() => { clearTimeout(timer); timer = setTimeout(syncNow, 2500); });
  // coming back to the app: what's here may be old until the next pull
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { set({ state: 'syncing', at: 0 }); syncNow(); setTimeout(() => { if (!syncReady() && !outdated) set({ state: 'error', at: 0, error: 'Offline. It will sync when you are back.' }); }, 15000); } else if (timer) { clearTimeout(timer); syncNow(); } });
  // while open, pull every minute so another device's changes show up (and this one never acts on old data)
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 60000);
  window.addEventListener('online', () => syncNow());
  syncNow();
  setTimeout(() => { if (!syncReady() && !outdated) set({ state: 'error', at: 0, error: 'Offline. It will sync when you are back.' }); }, 15000);
}
