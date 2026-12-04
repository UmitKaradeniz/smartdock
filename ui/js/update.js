// Updates: once a day asks GitHub (public API, no account) whether a newer release exists and
// offers it in a small card that closes with ×; nothing installs unless the user says so.
// "Update now" downloads the release installer and runs it passively (progress bar only,
// settings kept), and the dock comes back on its own. After an update, the card shows what's new.
import { invoke, listen, cfg, set, bus, toast, esc, h } from './core.js';
import { $t } from './i18n.js';
import { icon } from './icons.js';
import { openPanel, isOpen } from './panels.js';

export const REPO = 'UmitKaradeniz/smartdock';
export const update = { current: '', latest: null }; // latest: { tag, url, notes, asset: {url, size} } when newer
const DAY = 24 * 3600e3;

const parse = (v) => String(v).replace(/^v/i, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
const newer = (a, b) => { // a > b
  const x = parse(a), y = parse(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};

// release body (markdown) -> a few plain lines: bullets first, else the first sentences
function notesOf(body) {
  const clean = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]+/g, '').replace(/\s+by @\S+ in \S+$/, '').trim();
  const lines = String(body || '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/full changelog/i.test(l));
  let out = lines.filter((l) => /^[-*•]\s+/.test(l)).map((l) => clean(l.replace(/^[-*•]\s+/, '')));
  if (!out.length) out = lines.filter((l) => !l.startsWith('#')).map(clean);
  return out.filter(Boolean).slice(0, 8);
}
const safeGhUrl = (u) => typeof u === 'string' && u.startsWith(`https://github.com/${REPO}/`);
const gh = (path) => fetch(`https://api.github.com/repos/${REPO}/${path}`, { headers: { Accept: 'application/vnd.github+json' } }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });

async function check(manual = false) {
  if (!cfg.updateCheck && !manual) return;
  try {
    update.current ||= await window.__TAURI__.app.getVersion();
    // an install left this older dock running: the newer exe is already on disk, start it instead
    if (await invoke('restart_if_replaced')) return;
    const j = await gh('releases/latest');
    set('updLast', Date.now());
    const had = update.latest?.tag;
    const a = (j.assets || []).find((x) => /-setup\.exe$/i.test(x.name) && safeGhUrl(x.browser_download_url));
    update.latest = j.tag_name && newer(j.tag_name, update.current) && safeGhUrl(j.html_url)
      ? { tag: j.tag_name, url: j.html_url, notes: notesOf(j.body), asset: a ? { url: a.browser_download_url, size: a.size } : null }
      : null;
    bus.emit('update', update.latest);
    if (update.latest && (manual || update.latest.tag !== had)) showCard('new', null, manual);
    else if (manual && !update.latest) toast(`${$t('Güncelsin (v')}${update.current})`);
  } catch (e) {
    if (manual) toast($t('Güncelleme denetlenemedi'), 'err');
  }
}
export const checkUpdate = () => check(true);
export const openUpdate = async () => update.latest && !(await invoke('restart_if_replaced')) && showCard('new', null, true);

// ---------- the card ----------
let installing = false;
function showCard(kind, notes, asked = false) {
  // never on top of something the user is doing: try again a little later
  // (unless the user asked for it, e.g. from the settings panel: then it replaces that panel)
  if (isOpen('update')) return;
  // (by then an install may already have replaced the exe under this dock)
  if (isOpen() && !asked) return setTimeout(async () => { if (kind !== 'new' || !(await invoke('restart_if_replaced'))) showCard(kind, notes); }, 5 * 60e3);
  const l = update.latest;
  if (kind === 'new' && !l) return;
  const items = kind === 'new' ? l.notes : notes;
  const title = kind === 'new' ? $t('Yeni sürüm hazır') : $t('smartdock güncellendi');
  const sub = kind === 'new' ? `${l.tag} · ${$t('şu an')} v${update.current}` : `v${update.current}`;
  const html = `<div class="ph-head"><span class="upd-ic">${icon(kind === 'new' ? 'bolt' : 'check', 16)}</span><div class="stack grow"><div class="title">${esc(title)}</div><span class="sub faint">${esc(sub)}</span></div><button class="ibtn x" title="${$t('Kapat')}">${icon('close', 15)}</button></div>
      <div class="ph-body fill">${items.length ? `<div class="sect-h">${$t('Yenilikler')}</div><ul class="upd-notes">${items.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}</div>
      <div class="pft">${kind === 'new' ? `<button class="tbtn quiet later">${$t('Sonra')}</button><button class="tbtn quiet notes">${$t('Sürüm notları')}</button><div class="grow"></div><button class="btn pri go">${$t('Şimdi güncelle')}</button>` : `<button class="tbtn quiet notes">${$t('Sürüm notları')}</button><div class="grow"></div><button class="btn pri ok">${$t('Tamam')}</button>`}</div>`;
  // notes wrap to two or three lines: measure the real card instead of guessing its height
  const probe = h('div', { class: 'panel flat upd', style: { width: '340px', height: 'auto', position: 'fixed', left: '-9999px', top: '0', visibility: 'hidden' }, html });
  document.body.append(probe);
  // the notes area is a flex item that shrinks below its content: sum the parts' own heights
  const [hd, bd, ft] = probe.children;
  const H = Math.min(Math.ceil(hd.getBoundingClientRect().height + bd.scrollHeight + ft.getBoundingClientRect().height) + 8, 460);
  probe.remove();
  openPanel('update', null, { w: 340, h: H, cls: 'flat upd' }, (root, close) => {
    root.innerHTML = html;
    root.querySelector('.x').onclick = close;
    root.querySelector('.later')?.addEventListener('click', close);
    root.querySelector('.ok')?.addEventListener('click', close);
    root.querySelector('.notes').onclick = () => invoke('open_url', { url: kind === 'new' ? l.url : `https://github.com/${REPO}/releases/tag/v${update.current}` });
    const go = root.querySelector('.go');
    if (!go) return;
    let off = null;
    const draw = (p) => { if (!go.isConnected) return; go.disabled = true; go.style.setProperty('--p', p + '%'); go.classList.add('busy'); go.textContent = p < 100 ? `${$t('İndiriliyor')} %${p}` : $t('Kuruluyor…'); };
    if (installing) draw(0);
    go.onclick = async () => {
      // no installer in the release (or an unusual one): the release page instead
      if (!l.asset) { invoke('open_url', { url: l.url }); return close(); }
      installing = true;
      draw(0);
      off = await listen('update-progress', draw);
      try { await invoke('update_install', { url: l.asset.url, size: l.asset.size }); }
      catch (e) {
        installing = false;
        if (go.isConnected) {
          go.disabled = false; go.classList.remove('busy'); go.textContent = $t('Şimdi güncelle');
        }
        toast($t('Güncelleme indirilemedi; sürüm sayfası açılıyor'), 'err');
        invoke('open_url', { url: l.url });
      } finally {
        off?.(); off = null;
      }
    };
    return () => { off?.(); off = null; };
  });
}

// After an update: once per version, what changed (from that version's release notes).
async function whatsNew(first) {
  update.current ||= await window.__TAURI__.app.getVersion();
  const prev = cfg.lastVer;
  if (prev === update.current) return;
  set('lastVer', update.current);
  // a fresh install has nothing to compare against; the first-run hints greet it instead
  if (first || !newer(update.current, prev || '0')) return;
  try {
    const j = await gh(`releases/tags/v${update.current}`);
    const notes = notesOf(j.body);
    if (notes.length) showCard('done', notes);
  } catch {}
}

export function initUpdate(first = false) {
  setTimeout(() => {
    whatsNew(first);
    // once a day, counted across restarts
    if (Date.now() - (cfg.updLast || 0) > DAY) check();
  }, 15000); // after start-up settles
  setInterval(() => { if (Date.now() - (cfg.updLast || 0) > DAY) check(); }, 3600e3);
}
