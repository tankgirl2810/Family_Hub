/* Family Hub web interface. Plain JavaScript, no build step. */
'use strict';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const COVER_COLORS = ['#6E2B2B', '#2F5D62', '#3F3A6B', '#6A4A1F', '#22506B', '#5E2F4A', '#3D4B2A', '#7A3B2E', '#40405A', '#2B5A45', '#5A3A6B', '#1F4F5E'];
const KIND_LABEL = { 'Fiction': 'Fiction', 'Non-fiction': 'Non-fiction', 'Graphic novel': 'Graphic novels', 'Tabletop': 'Tabletop', 'Unsorted': 'Unsorted' };
let appState = null; // last /api/state

// ---------------------------------------------------------------- helpers

function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.cssText = value;
    else if (key === 'value') node.value = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

// Each move to another screen gets a new number. A page still loading for an earlier screen must not
// draw over the new one, so a GET that finishes after the move throws Stale and that page stops.
let routeGen = 0;
class Stale extends Error {}
async function api(method, url, body) {
  const gen = routeGen;
  const opts = { method, headers: {}, credentials: 'same-origin' };
  if (body instanceof FormData) opts.body = body;
  else if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  let res;
  try { res = await fetch(url, opts); } catch (err) {
    if (gen !== routeGen) throw new Stale('moved on');
    throw new Error('Family Hub could not be reached. Check this device is on the home network, then try again.');
  }
  let data = null;
  try { data = await res.json(); } catch (err) { /* no body */ }
  // Moved to another page meanwhile: a save still happened, but nothing may redraw the old page over the new one.
  if (gen !== routeGen) throw new Stale('moved on');
  if (!res.ok && !(data && data.error) && res.status >= 502 && res.status <= 504) throw new Error('Family Hub is not answering (' + res.status + '). It may be restarting; try again in a minute.');
  if (!res.ok) throw new Error((data && data.error) || 'Something went wrong (' + res.status + '). Try again, or reload the page.');
  return data;
}

// replaceChildren would print a missing (null) part as the word "null"; this leaves it out.
const fill = (node, ...kids) => redraw(node, kids.flat().filter((kid) => kid !== null && kid !== undefined && kid !== false));

// A table whose rows fold into cards on a phone (table.fold in app.css): each cell is labelled with its column.
function foldTable(table) {
  const heads = [...table.querySelectorAll('thead th')].map((cell) => cell.textContent.trim());
  table.querySelectorAll('tbody tr').forEach((row) => [...row.children].forEach((cell, index) => {
    if (cell.tagName === 'TD' && heads[index]) cell.dataset.label = heads[index];
  }));
  table.classList.add('fold');
  return table;
}

// Redrawing a page or a panel throws away the button that was pressed, and focus fell back to the top of the
// document, so a keyboard or screen reader user started again from the sidebar after every star or "Mark read".
// Before a redraw note what had focus (its words, and which of the same words it was); afterwards focus the
// new copy. A button whose words change when pressed ("Follow" to "Stop following") is found by its place instead.
let focusWanted = null;
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';
const focusWords = (node) => (node.getAttribute('aria-label') || node.textContent || node.name || '').trim().slice(0, 120);
function rememberFocus(node) {
  const active = document.activeElement;
  if (!active || active === document.body || active === node || !node.contains(active)) return;
  const all = [...main().querySelectorAll(FOCUSABLE)];
  const words = focusWords(active);
  const same = all.filter((candidate) => candidate.tagName === active.tagName && focusWords(candidate) === words);
  focusWanted = { tag: active.tagName, words, nth: same.indexOf(active), place: all.indexOf(active), at: Date.now() };
}
function restoreFocus() {
  const wanted = focusWanted;
  if (!wanted || (document.activeElement && document.activeElement !== document.body)) return;
  if (Date.now() - wanted.at > 15000) { focusWanted = null; return; }
  const all = [...main().querySelectorAll(FOCUSABLE)];
  if (!all.length) return;  // still "Loading…": try again when the page is drawn
  const same = all.filter((candidate) => candidate.tagName === wanted.tag && focusWords(candidate) === wanted.words);
  const pick = same[Math.max(0, Math.min(wanted.nth, same.length - 1))] || all[Math.min(wanted.place, all.length - 1)];
  focusWanted = null;
  if (pick) pick.focus({ preventScroll: true });
}
function redraw(node, kids) {
  rememberFocus(node);
  node.replaceChildren(...kids);
  restoreFocus();
}

// A notice goes by itself after a few seconds (held while the pointer or focus is on it). A problem stays until
// it is closed or the next notice replaces it: an error that vanished before it was read was no help.
let toastTimer = null;
// action: { text, run } adds a button to the notice (Undo), which closes it.
function toast(message, isError, ms, action) {
  const box = document.getElementById('toast');
  const hide = () => { box.className = ''; box.replaceChildren(); };
  const close = isError ? el('button', { class: 'toast-x', type: 'button', 'aria-label': 'Close this message', text: '×', onclick: hide })
    : action ? el('button', { class: 'toast-do', type: 'button', text: action.text, onclick: () => { hide(); action.run(); } }) : null;
  box.replaceChildren(el('span', { text: message }), ...(close ? [close] : []));
  box.className = 'show' + (isError ? ' err' : '');
  box.setAttribute('role', isError ? 'alert' : 'status');  // an error is read out straight away, a notice waits its turn
  clearTimeout(toastTimer);
  box.onpointerenter = box.onfocusin = box.onpointerleave = box.onfocusout = null;
  if (isError && !ms) return;
  const later = () => { toastTimer = setTimeout(hide, ms || Math.min(9000, Math.max(3000, String(message).length * 70))); };  // long notices stay long enough to read
  box.onpointerenter = box.onfocusin = () => clearTimeout(toastTimer);
  box.onpointerleave = box.onfocusout = later;
  later();
}
const oops = (err) => { if (!(err instanceof Stale)) toast(err.message, true); };
// A problem said on one screen is not carried to the next.
function clearErrorToast() { const box = document.getElementById('toast'); if (box.classList.contains('err')) { box.className = ''; box.replaceChildren(); } }

// Asking before something that cannot be taken back, in the hub's own look rather than the browser's grey box.
// A <dialog> shown as modal keeps focus inside it, closes on Esc, and puts focus back on the button that opened it.
// ask(text, { yes: 'Delete book', danger: true }) -> true when the action is chosen. On a dangerous one Cancel
// has the focus, so Enter alone never deletes. With passcode: {...} it resolves to { set: '…' }, { remove: true } or null.
function ask(text, opts) {
  const { yes = 'Yes', no = 'Cancel', danger = false, title = '', passcode = null } = opts || {};
  return new Promise((resolve) => {
    let answer = passcode ? null : false;
    const box = el('dialog', { class: 'ask', 'aria-labelledby': 'ask-title', 'aria-describedby': 'ask-text' });
    const done = (value) => { answer = value; box.close(); };
    const yesBtn = el('button', { class: 'btn ' + (danger ? 'danger' : 'pri'), type: 'button', text: yes });
    const noBtn = el('button', { class: 'btn', type: 'button', text: no, onclick: () => box.close() });
    let field = null;
    if (passcode) {
      field = el('input', { type: 'password', id: 'ask-pass', autocomplete: 'new-password', inputmode: 'numeric' });
      yesBtn.disabled = true;
      field.addEventListener('input', () => { yesBtn.disabled = !field.value; });
      field.addEventListener('keydown', (event) => { if (event.key === 'Enter' && field.value) done({ set: field.value }); });
      yesBtn.addEventListener('click', () => done({ set: field.value }));
    } else {
      yesBtn.addEventListener('click', () => done(true));
    }
    box.append(...[
      el('h2', { id: 'ask-title', text: title || (danger ? 'Are you sure?' : 'Check before going on') }),
      el('p', { id: 'ask-text', text }),
      field ? el('div', { class: 'field' }, el('label', { class: 'lab', for: 'ask-pass', text: 'New passcode' }), field) : null,
      el('div', { class: 'row ask-buttons' },
        passcode && passcode.removable ? el('button', { class: 'btn danger ask-remove', type: 'button', text: 'Remove passcode',
          onclick: () => done({ remove: true }) }) : null,
        noBtn, yesBtn)].filter(Boolean));
    box.addEventListener('close', () => { box.remove(); resolve(answer); });
    document.body.append(box);
    box.showModal();
    (field || (danger ? noBtn : yesBtn)).focus();
  });
}
// "1st", "2nd", "3rd", "11th", "22nd"
const ordinal = (n) => n + ([, 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || [, 'st', 'nd', 'rd'][n % 100] || 'th');
// A book just finished: where it comes in the year. The first, and every tenth, get a word more.
function finishedToast(done, title) {
  if (!done) return toast('Finished. Back on the shelf.');
  const whose = done.name ? done.name + "'s" : 'your';
  const extra = done.count === 1 ? ' The first of the year.' : done.count % 10 === 0 ? ' A shelf of ' + done.count + ' now.' : '';
  toast((title ? title + ': ' : 'Finished: ') + whose + ' ' + ordinal(done.count) + ' book of ' + done.year + '.' + extra, false, 5000);
}
const qs = (params) => Object.entries(params).filter(([, value]) => value !== '' && value !== null && value !== undefined)
  .map(([key, value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&');
// waits until you STOP typing for ms before calling fn, so the search box doesn't fire on every keystroke
const debounce = (fn, ms) => { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); }; };
const plural = (count, word, many) => count + ' ' + (count === 1 ? word : (many || word + 's'));
const niceDate = (iso) => { if (!iso) return ''; const date = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso); return isNaN(date) ? iso : date.toLocaleDateString('en-AU',
    { day: 'numeric', month: 'short', year: 'numeric' }); };
function ago(iso) {
  if (!iso) return 'Never';
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (mins < 2) return 'Just now';
  if (mins < 60) return mins + ' minutes ago';
  if (mins < 1440) return plural(Math.round(mins / 60), 'hour') + ' ago';
  return plural(Math.round(mins / 1440), 'day') + ' ago';
}
// Long titles get smaller type on a cover, so every cover keeps the same shape.
function titleSize(title) { const length = (title || '').length; return length > 70 ? ' t-xlong' : length > 38 ? ' t-long' : ''; }
// same title, same colour, every time: a tiny string hash (>>> 0 keeps it a positive 32-bit number)
function coverColor(title) { let hash = 0; for (const char of title) hash = (hash * 31 + char.charCodeAt(0)) >>> 0; return COVER_COLORS[hash % COVER_COLORS.length]; }
function field(labelText, input, cls) {
  const id = 'f' + Math.random().toString(36).slice(2, 9);
  input.id = id;
  return el('div', { class: 'field ' + (cls || '') }, el('label', { class: 'lab', for: id, text: labelText }), input);
}
// One of a few choices, as the browser's own menu: a small label and a select. options: [[value, label], ...]
function pick(labelText, options, value, onPick) {
  const select = el('select', { onchange: (event) => onPick(event.target.value) }, options.map(([key, label]) => el('option', { value: key, text: label })));
  select.value = value;
  return el('label', { class: 'pick' }, el('span', { class: 'lab', text: labelText }), select);
}
// A radiogroup the keyboard reaches once: Tab lands on the chosen one, the arrow keys move and choose.
function roving(row) {
  const radios = [...row.querySelectorAll('[role="radio"]')];
  radios.forEach((radio) => { radio.tabIndex = radio.getAttribute('aria-checked') === 'true' ? 0 : -1; });
  if (radios.length && !radios.some((radio) => radio.tabIndex === 0)) radios[0].tabIndex = 0;
  if (row.dataset.roving) return;
  row.dataset.roving = '1';
  row.addEventListener('keydown', (event) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    const now = [...row.querySelectorAll('[role="radio"]')];
    const next = now[(now.indexOf(document.activeElement) + step + now.length) % now.length];
    if (!next) return;
    event.preventDefault();
    next.click();
    // choosing redraws the row: the focus goes to whichever button is now the chosen one
    (row.querySelector('[role="radio"][aria-checked="true"]') || next).focus();
  });
}
// A panel heading: the title, the design's hatch, then anything that sits on the right.
function head(title, ...right) {
  return el('div', { class: 'ph' }, el('h2', { text: title }), el('span', { class: 'hatch' }), ...right);
}
// The top of a page: its title, and the plain words under it (text, or text with links).
// A long admin page: a row of its panels' names under the title, each scrolling to its panel. Buttons, not #links,
// which would change the page. notes: { 'Connections': '9 not set up' } adds a word to a name.
function jumpBar(notes) {
  const panels = [...main().querySelectorAll(':scope > section.panel, :scope > .cols > section.panel, :scope > .cols2 > section.panel')]
    .map((panel) => [panel, panel.querySelector(':scope > .ph h2')]).filter(([, h2]) => h2);
  if (panels.length < 4) return;
  const bar = el('nav', { class: 'jump', 'aria-label': 'On this page' }, panels.map(([panel, h2]) => {
    const name = h2.textContent;
    return el('button', { type: 'button', class: 'chip', onclick: () => {
      panel.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      panel.setAttribute('tabindex', '-1'); panel.focus({ preventScroll: true });
    } }, name, notes && notes[name] ? el('span', { class: 'src', text: notes[name] }) : null);
  }));
  main().children[0].after(bar);
}

function pageHead(title, ...intro) {
  return el('div', { class: 'col gap8' }, el('h1', { class: 'glow', text: title }), intro.length ? el('p', { class: 'dim' }, ...intro) : null);
}
// A progress bar in the design's style. pct is 0 to 100.
function bar(pct, label) {
  return el('div', { class: 'bar', role: 'img', 'aria-label': label }, el('i', { style: 'width:' + Math.max(0, Math.min(100, pct)) + '%' }));
}
const back = (href, text) => el('a', { class: 'back', href }, icon('M15 5l-7 7 7 7'), text);
function icon(path, size) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', size || 20); svg.setAttribute('height', size || 20);
  svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
  const shape = document.createElementNS('http://www.w3.org/2000/svg', 'path'); shape.setAttribute('d', path); svg.append(shape);
  return svg;
}
const isGuest = () => appState.me && appState.me.guest;
const isAdmin = () => appState.me && appState.me.role === 'admin';
// Films and TV, and Downloads, are for the people who can use them. Admins always see them (that is where they get
// set up); a member sees Films and TV once something is connected, and Downloads once there is a download client
// (or a series server fetching chapters) and they may ask for books or films. Nobody else is shown server plumbing
// they cannot do anything about.
const seesFilms = () => !!appState.me && !isGuest() && (isAdmin() || !!(appState.media.films || appState.media.shows || appState.media.jellyfin));
const seesDownloads = () => !!appState.me && !isGuest() && (isAdmin() || ((!!appState.media.downloads || !!appState.series) && !!(appState.me.can_request || appState.me.can_request_media)));
// Passwords is the household's vault (guide 22). Admins always see it (that is where it gets set up); full members once
// it has an address. The server leaves the address out for guests and restricted profiles.
const seesVault = () => !!appState.me && !isGuest() && (isAdmin() || !!appState.vault);
// The 3D printer's page: the household's own profiles once it is set up, and admins before that (to set it up).
const seesPrinter = () => !!appState.me && !isGuest() && (isAdmin() || !!appState.printer);
const canSort = () => appState.me && !appState.me.guest && (appState.me.role === 'admin' || appState.me.can_tag);
// Add a book to someone's "My list" or take it off, then say what happened. profile is for admins acting for someone else.
async function setShelf(bookId, on, profile) {
  const result = await api('POST', '/api/books/' + bookId + '/shelf', { on, profile_id: profile ? profile.id : undefined });
  const whose = profile ? profile.name + "'s list" : 'your list';
  if (on) toast('Added to ' + whose + '.' + (result.sending.length ? ' Sending to ' + result.sending.join(' and ') + '.' : ''));
  else if (result.still_on.length) toast('Removed from ' + whose + '. Reading history is kept. The copy on ' + result.still_on.join(' and ') + ' stays there until it is deleted on the device itself.',
      false, 10000);
  else toast('Removed from ' + whose + '. Reading history is kept.');
  return result;
}
const canRequest = () => appState.me && !appState.me.guest && (appState.me.role === 'admin' || appState.me.can_request);

/// ----------------------------------------------------------------- shell

const main = () => document.getElementById('main');
function setMain(...kids) { redraw(main(), kids.flat().filter(Boolean)); }

// The sections in the sidebar, with the design's line icons.
// [key, name, link, icon, short name for the phone's bottom bar]. The first four sit in the phone's bottom bar;
// the rest open from its More button.
const PHONE_BAR = ['home', 'movies', 'books', 'downloads'];
const SHORT = { movies: 'Films & TV' };
const SECTIONS = [
  ['home', 'Home', '#/home', 'M3 11l9-7 9 7v9h-6v-6H9v6H3z'],
  ['movies', 'Films and TV', '#/movies', 'M3 5h18v14H3zM7 5v14M17 5v14M3 9h4M3 15h4M17 9h4M17 15h4'],
  ['books', 'Books', '#/library', 'M4 4h7a2 2 0 0 1 1 1 2 2 0 0 1 1-1h7v15h-7a2 2 0 0 0-1 1 2 2 0 0 0-1-1H4zM12 5v15'],
  ['downloads', 'Downloads', '#/downloads', 'M12 4v11M7 10l5 5 5-5M5 20h14'],
  ['watchlist', 'Watchlist', '#/watchlist', 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6'],
  ['passwords', 'Passwords', '#/passwords', 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.5v2.5'],
  ['photos', 'Photos', '#/photos', 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M16 7.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 1 0 0-3'],
  ['files', 'Files', '#/files', 'M3 6h7l2 2h9v11H3z'],
  ['printer', 'Printer', '#/printer', 'M4 4h16v16H4zM4 8h16M9.5 8v4h5V8M12 12v2M8 17h8'],
  ['admin', 'Admin', '#/admin', 'M4 7h10M18 7h2M4 12h3M11 12h9M4 17h12M14 5h4v4h-4zM7 10h4v4H7zM16 15h4v4h-4z'],
];
function sectionIcon(pathData) {
  const svg = icon(pathData, 18); svg.setAttribute('stroke-width', '1.5'); svg.setAttribute('stroke-linecap', 'square'); svg.setAttribute('stroke-linejoin', 'miter');
  return svg;
}
function starMark() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use'); use.setAttribute('href', '#star'); svg.append(use);
  return svg;
}
// Which section each page belongs to, and the tabs along the top of that section.
const PAGE_SECTION = { home: 'home', movies: 'movies', watch: 'movies', downloads: 'downloads', passwords: 'passwords', photos: 'photos', files: 'files', printer: 'printer', admin: 'admin',
    sort: 'admin', tags: 'admin', copies: 'admin', details: 'admin', rules: 'admin', fix: 'admin', watchlist: 'watchlist' };
function sectionTabs(section) {
  if (section === 'books') {
    const tabs = [['library', 'Library', '#/library']];
    if (!isGuest()) tabs.push(['dashboard', 'Dashboard', '#/dashboard'], ['discover', 'Discover', '#/discover']);
    if (seesDownloads()) tabs.push(['downloads', 'Downloads', '#/downloads']);
    return tabs;
  }
  if (section === 'admin') return [['hub', 'Hub', '#/admin'], ['books', 'Books', '#/admin/books'], ['details', 'Book details', '#/details'],
    ['copies', 'Copies', '#/copies'], ['sort', 'Sort', '#/sort'], ['tags', 'Tags', '#/tags']];
  if (section === 'movies') return mediaTabs();
  return [];
}
// The step-by-step guides live in the repository's docs folder.
const GUIDES = 'https://github.com/tankgirl2810/Family_Hub/blob/master/docs/';
const guide = (file, words) => el('a', { href: GUIDES + file, target: '_blank', rel: 'noopener', text: words });
const SECTION_LOGO = { home: 'Home', movies: 'Films and TV', downloads: 'Downloads', watchlist: 'Watchlist', books: 'Books',
    passwords: 'Passwords', photos: 'Photos', files: 'Files', printer: 'Printer', admin: 'Admin', profiles: 'Family Hub' };

// Put the household's chosen colour scheme and accent in place, if the page is not showing them already.
function applyLook(look) {
  const root = document.documentElement;
  if (root.dataset.design !== look.design) {
    document.getElementById('ds-fonts').href = look.fonts;
    document.getElementById('ds-tokens').href = '/static/looks/' + look.design + '/tokens.css';
    document.getElementById('ds-bundle').href = '/static/looks/' + look.design + '/bundle.css';
    root.dataset.design = look.design;
  }
  root.dataset.theme = look.theme;
  setAccent(ownHue() ?? look.accent);
}
// This person's own colour, when an admin lets each person have one and they picked one; otherwise null.
function ownHue() {
  const me = appState.me;
  if (!appState.look || !appState.look.personal || !me || me.guest || !appState.hues) return null;
  const hue = appState.hues[me.id];
  return hue === undefined ? null : hue;
}

// The visuals at the top of Home run in sandboxed frames (visuals.py), which cannot read this page's
// colours. Each is sent them, with the home town, when it is ready and whenever the look changes.
const visualFrames = new Set();
const VISUAL_TOKENS = ['--bg', '--panel', '--grid', '--line', '--line2', '--ink', '--dim', '--accent', '--font-label'];
function sendLook(frame) {
  if (!frame.contentWindow) return;
  const cs = getComputedStyle(document.documentElement);
  const tokens = Object.fromEntries(VISUAL_TOKENS.map((name) => [name, cs.getPropertyValue(name).trim()]));
  frame.contentWindow.postMessage({ type: 'hub-look', tokens, place: (appState.visuals && appState.visuals.place) || null }, '*');
}
function sendLookToVisuals() {
  for (const frame of visualFrames) { if (frame.isConnected) sendLook(frame); else visualFrames.delete(frame); }
}
addEventListener('message', (event) => {
  const frame = [...visualFrames].find((candidate) => candidate.contentWindow === event.source);
  if (!frame || !event.data || typeof event.data !== 'object') return;
  if (event.data.type === 'hub-visual-ready') sendLook(frame);
  else if (event.data.type === 'hub-visual' && frame.onVisual) frame.onVisual(event.data);
});

// One visual in its frame: pin is a visual's id, or '' for today's. onVisual hears its name, modes and the list.
function visualFrame(pin, onVisual) {
  const ver = (appState.visuals && appState.visuals.version) || 'builtin';
  const frame = el('iframe', { class: 'visual-frame', title: "Today's visual", loading: 'lazy', referrerpolicy: 'no-referrer',
    sandbox: 'allow-scripts', src: '/visuals/' + encodeURIComponent(ver) + '/frame.html' + (pin ? '?pin=' + encodeURIComponent(pin) : '') });
  frame.onVisual = onVisual;
  frame.addEventListener('load', () => sendLook(frame));
  visualFrames.add(frame);
  return frame;
}

// The accent hue on the page: none means the design's own (purple, or blue in Blueprint).
function setAccent(hue) {
  const root = document.documentElement;
  if (hue === null || hue === undefined) { delete root.dataset.accent; root.style.removeProperty('--accent-h'); }
  else { root.dataset.accent = 'custom'; root.style.setProperty('--accent-h', hue); }
  sendLookToVisuals();
}

// The phone's More sheet: the sections that do not fit in the bottom bar.
function toggleMore() {
  const side = document.getElementById('side');
  const open = !side.classList.contains('open');
  side.classList.toggle('open', open);
  side.querySelector('.more-tab').setAttribute('aria-expanded', String(open));
}
function closeMore() {
  const side = document.getElementById('side');
  side.classList.remove('open');
  const more = side.querySelector('.more-tab');
  if (more) more.setAttribute('aria-expanded', 'false');
}
addEventListener('keydown', (event) => { if (event.key === 'Escape') closeMore(); });
addEventListener('click', (event) => { if (!event.target.closest('#side')) closeMore(); });
// A click on the Home visual lands in its frame and never reaches the page, but it takes focus from the page.
addEventListener('blur', closeMore);

let pageTitle = 'Family Hub';  // the tab title for the current screen, put back after a "ready" notice
// A page about one thing (a book, an admin tool) names it: "Dracula · Books · Family Hub".
let sectionTitle = 'Family Hub';  // "Books · Family Hub", set with the section; a page redrawn in place is named afresh, not twice
function nameThePage(name) { document.title = pageTitle = name + ' · ' + sectionTitle; }

function shell(section, tab) {
  applyLook(appState.look);
  const signedIn = !!appState.me;
  document.getElementById('shell').classList.toggle('signed-out', !signedIn);
  const sectionLink = ([key, label, href, iconPath]) => el('a', { href, 'aria-current': section === key ? 'page' : null, onclick: closeMore },
    sectionIcon(iconPath), el('span', { class: 'long', text: label }), el('span', { class: 'short', text: SHORT[key] || label }));
  const sections = SECTIONS.filter(([key]) => (key !== 'admin' || isAdmin()) && (key !== 'movies' || seesFilms())
    && (key !== 'downloads' || seesDownloads()) && (key !== 'watchlist' || !isGuest()) && (key !== 'passwords' || seesVault()) && (key !== 'printer' || seesPrinter()));
  fill(document.getElementById('side'),
    el('div', { class: 'hub glow' }, starMark(), 'Family Hub'),
    el('nav', { 'aria-label': 'Family Hub sections' }, sections.filter(([key]) => PHONE_BAR.includes(key)).map(sectionLink),
      // On a computer these follow the others in the list; on a phone they open from More.
      el('div', { class: 'extras' }, sections.filter(([key]) => !PHONE_BAR.includes(key)).map(sectionLink)),
      sections.some(([key]) => !PHONE_BAR.includes(key)) ? el('button', { class: 'more-tab', type: 'button', 'aria-expanded': 'false',
        'aria-current': sections.some(([key]) => key === section && !PHONE_BAR.includes(key)) ? 'page' : null, onclick: toggleMore },
        sectionIcon('M5 12h.01M12 12h.01M19 12h.01'), el('span', { text: 'More' })) : null),
    signedIn ? el('div', { class: 'sidefoot lab' }, isGuest() ? 'Guest · nothing is tracked' : appState.me.name + ' · ' + (isAdmin() ? 'Admin' : 'Member'),
      appState.me.via_admin ? el('br') : null, appState.me.via_admin ? 'Opened by an admin' : null) : null);
  const tabs = sectionTabs(section);
  fill(document.getElementById('top'),
    el('div', { class: 'logo glow' }, section === 'profiles' ? starMark() : null, SECTION_LOGO[section] || 'Family Hub'),
    el('nav', { class: 'nav', 'aria-label': SECTION_LOGO[section] || 'Family Hub' }, tabs.map(([key, label, href]) =>
      el('a', { href, 'aria-current': tab === key ? 'page' : null, text: label }))),
    signedIn ? el('a', { class: 'who', href: '#/profiles', 'aria-label': 'Switch profile (now ' + appState.me.name + ')' },
      el('span', { class: 'arch', 'aria-hidden': 'true', text: appState.me.name[0].toUpperCase() }),
      el('span', { class: 'who-text', 'aria-hidden': 'true' }, el('span', { text: appState.me.name }), el('span', { class: 'small dim', text: 'Switch profile' }))) : null);
  const where = section === 'profiles' ? 'Profiles' : (SECTIONS.find((entry) => entry[0] === section) || [0, 'Home'])[1];
  document.getElementById('strip').replaceChildren(el('span', { text: 'Family Hub' + appState.look.sep + where }));
  // The browser tab and screen readers name the section too.
  document.title = pageTitle = sectionTitle = where + ' · Family Hub';
  closeMore();
  // On a phone the section's tabs are one sideways row; keep the current tab in view rather than off the edge.
  const nav = document.querySelector('#top .nav');
  const current = nav && nav.querySelector('a[aria-current]');
  // Only scrolled when the tab would otherwise be off the edge, so a tab already in view does not cut off the first one.
  if (nav) {
    nav.scrollLeft = 0;
    if (current && nav.scrollWidth > nav.clientWidth) {
      const tabBox = current.getBoundingClientRect(), navBox = nav.getBoundingClientRect();
      if (tabBox.right > navBox.right - 16) nav.scrollLeft = tabBox.left - navBox.left - 16;
    }
    // Tabs past the edge fade out on that side, so a cut-off row reads as "there is more this way".
    const edges = () => {
      const more = nav.scrollWidth - nav.clientWidth;
      nav.dataset.more = more <= 1 ? '' : (nav.scrollLeft > 1 ? 'left ' : '') + (nav.scrollLeft < more - 1 ? 'right' : '');
    };
    nav.addEventListener('scroll', edges, { passive: true });
    edges();
  }
}

// A page that could not load says why, with a way to try again and a way home.
function pageFailed(err) {
  setMain(el('section', { class: 'panel cut stack', role: 'alert' }, head('This page could not load'),
    el('p', { class: 'bad', text: err.message }),
    el('div', { class: 'row' }, el('button', { class: 'btn pri', type: 'button', text: 'Try again', onclick: () => route() }),
      location.hash === '#/home' ? null : el('a', { class: 'btn', href: '#/home', text: 'Go to Home' }))));
}

let lastHash = null;
async function route() {
  routeGen++;
  try { appState = await api('GET', '/api/state'); } catch (err) { if (err instanceof Stale) return; pageFailed(err); return; }
  const parts = location.hash.replace(/^#\/?/, '').split('/');
  let page = parts[0] || (appState.me ? 'home' : 'profiles');
  if (appState.setup_needed) { shell('profiles'); return pageSetup(); }
  if (!appState.me) page = 'profiles';
  if (isGuest() && ['dashboard', 'mybooks', 'mylist', 'add', 'admin', 'sort', 'tags', 'copies', 'discover', 'devices', 'series', 'read', 'movies', 'watch', 'downloads', 'watchlist'].includes(page)) page = 'library';
  if (!appState.series && (page === 'series' || page === 'read')) page = 'library';
  if (['admin', 'sort', 'tags', 'copies', 'details', 'rules', 'fix'].includes(page) && !isAdmin()) page = 'home';
  // a link or bookmark to a section this person does not see goes home rather than to a page of set-up notes
  if (((page === 'movies' || page === 'watch') && !seesFilms()) || (page === 'downloads' && !seesDownloads()) || (page === 'printer' && !seesPrinter())) page = 'home';
  if (page === 'movies' && parts[1] === 'search' && !isAdmin() && !canRequestMedia()) parts[1] = '';
  const section = page === 'profiles' ? 'profiles' : (PAGE_SECTION[page] || 'books');
  document.body.dataset.page = page;  // the stylesheet keeps some decoration for Home only
  let tab = { library: 'library', book: 'library', shelf: 'library', series: 'library', read: 'library', dashboard: 'dashboard',
      mybooks: 'dashboard', mylist: 'dashboard', devices: 'dashboard', discover: 'discover', tabletop: 'library', add: 'library' }[page];
  if (section === 'admin') tab = { sort: 'sort', tags: 'tags', copies: 'copies', details: 'details', rules: 'details', fix: 'details' }[page]
    || (parts[1] === 'books' ? 'books' : 'hub');
  if (section === 'movies') tab = parts[1] === 'search' ? 'search' : parts[1] === 'foryou' ? 'foryou' : 'watch';
  shell(section, tab);
  Tracker.kick();
  // The design's screen-change effect, when moving to a different screen. Its stylesheet keeps it still for reduced motion.
  const moved = lastHash !== null && lastHash !== location.hash;
  if (appState.look.transition && moved && !bookOpening) SetPieces.transition();
  lastHash = location.hash;
  // A new screen starts at the top, not wherever the last one was scrolled to.
  if (moved) { window.scrollTo(0, 0); clearErrorToast(); flushRemoval(); }
  setMain(el('p', { class: 'small dim', role: 'status', text: 'Loading…' }));
  if (moved) focusWanted = null;  // a new screen: the link pressed on the last one is not looked for on this one
  const pages = { home: pageHome, movies: pageMovies, watch: pageWatch, downloads: pageDownloads, shelf: pageShelf, passwords: pagePasswords, printer: pagePrinter, photos: pageSoon, files: pageSoon, profiles: pageProfiles, library: pageLibrary, book: pageBook,
    dashboard: pageDashboard, admin: parts[1] === 'books' ? pageBooksAdmin : pageHubAdmin, sort: pageSort, tags: pageTags, copies: pageCopies, details: pageDetails, rules: pageRules, fix: pageFix, watchlist: pageWatchlist,
    discover: pageDiscover, devices: pageDevices, series: pageSeries, read: pageRead, mybooks: pageMyBooks, mylist: pageMyBooks, tabletop: pageTabletop, add: pageAddBook };
  const gen = routeGen;
  try { await (pages[page] || pageLibrary)(page === 'admin' ? parts[2] : parts[1], parts[2]); } catch (err) { if (!(err instanceof Stale)) pageFailed(err); }
  // The link that was used has been redrawn, so keyboard and screen reader users would be left at the top of
  // the document. Start them at the new page instead, unless the page put focus somewhere itself (a search box, say).
  if (moved && gen === routeGen && (!document.activeElement || document.activeElement === document.body)) main().focus({ preventScroll: true });
}
window.addEventListener('hashchange', route);
// The book page's top is washed in its cover's colour: the colour made from the title for a plain jacket, or the
// average colour of the real cover art, read from a 1-pixel drawing of it once the picture has loaded.
function coverWash(detail, book) {
  detail.style.setProperty('--wash', coverColor(book.title));
  if (book.has_cover) {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d'); ctx.drawImage(img, 0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        detail.style.setProperty('--wash', 'rgb(' + r + ' ' + g + ' ' + b + ')');
      } catch (err) { /* a picture the page may not read keeps the title colour */ }
    };
    img.src = coverUrl(book);
  }
  return detail;
}

// Opening a book: the cover (or the spine, on a shelf) grows into the book's own cover on its page. A View Transition
// does the drawing; where the browser has none, or motion is turned down, the page simply changes as before.
let bookOpening = false;
document.addEventListener('click', (event) => {
  const link = event.target.closest && event.target.closest('a.cover[href^="#/book/"], a.spine[href^="#/book/"]');
  if (!link || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  event.preventDefault();
  link.style.viewTransitionName = 'book-cover';
  bookOpening = true;
  document.startViewTransition(async () => {
    history.pushState(null, '', link.getAttribute('href'));  // no hashchange: route() runs here, inside the transition
    await route();
  }).finished.finally(() => { bookOpening = false; });
});
// "/" goes to the page's search box (Library, Discover, Films and TV), as on most sites; not while typing somewhere.
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  if (event.target.closest && event.target.closest('input, textarea, select, [contenteditable], dialog')) return;
  const box = main().querySelector('input[type="search"]:not(:disabled)');
  if (box) { event.preventDefault(); box.focus(); }
});
// The mouse wheel over a number box that has focus changes the number in Chrome and stops the page scrolling, so
// scrolling past a speed box could both alter a setting and seem stuck. Let go of the box; the page scrolls.
document.addEventListener('wheel', (event) => {
  const box = event.target;
  if (box instanceof HTMLInputElement && box.type === 'number' && box === document.activeElement) box.blur();
}, { passive: true });
window.addEventListener('hashchange', () => checkMaking());
window.addEventListener('DOMContentLoaded', route);
// After signing in: changing the address draws Home by itself; only an address already on Home needs a redraw.
const goHome = () => { if (location.hash === '#/home') route(); else location.hash = '#/home'; };
// The skip link moves focus to the page without changing the address (which would change page).
document.addEventListener('click', (event) => {
  if (!event.target.closest || !event.target.closest('a.skip')) return;
  event.preventDefault();
  main().focus();
});

// --------------------------------------------------------- films and TV

const canRequestMedia = () => appState.me && !appState.me.guest && appState.me.can_request_media;
const KIND_WORD = { film: 'Film', show: 'TV show' };
function gb(bytes) { return bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1e6)) + ' MB'; }

// A poster card in the shelf. Posters keep their own colours, like book covers.
function posterCard(item, extra) {
  const href = item.id ? '#/movies/' + item.kind + '/' + item.id : null;
  const props = { class: 'cover' + (item.poster ? ' has-img' : '') + titleSize(item.title),
      style: '--cv:' + coverColor(item.title) + (item.poster ? ';background-image:url(' + item.poster + ')' : '') };
  const inner = [el('span', { class: 'fmt', text: item.kind === 'film' ? 'Film' : 'TV' }), el('span', { class: 't', text: item.title })];
  return el('div', { class: 'book' }, href ? el('a', Object.assign({ href }, props), inner) : el('div', props, inner),
    el('div', { class: 'small dim', text: [item.year, KIND_WORD[item.kind]].filter(Boolean).join(' · ') }), extra || null);
}
function mediaState(item) {
  // A version found and coming in says so, rather than "being looked for".
  const incoming = item.downloading;
  if (incoming && !item.downloaded) {
    const episodeCounts = item.episodes;
    if (incoming.stuck) return el('div', { class: 'small warn', text: 'Downloaded · could not be filed yet' });
    if (incoming.progress >= 100) return el('div', { class: 'small ok', text: 'Downloaded' });
    return el('div', { class: 'small ok', text: 'Downloading' + (item.kind === 'show' && incoming.episodes > 1 ? ' ' + plural(incoming.episodes, 'episode') : '') + ' · ' + incoming.progress + '%'
      + (item.kind === 'show' && episodeCounts && episodeCounts.have ? ' · ' + episodeCounts.have + ' of ' + plural(episodeCounts.want, 'episode') + ' on the server' : '') });
  }
  if (!item.monitored && !item.downloaded && item.id) return el('div', { class: 'small dim', text: 'Not being looked for' });
  if (item.kind === 'film') return item.downloaded ? el('div', { class: 'small ok', text: 'Downloaded · ready to watch' }) : el('div', { class: 'small warn', text: 'Being looked for' });
  const episodes = item.episodes || { have: 0, want: 0 };
  if (!episodes.want) return el('div', { class: 'small warn', text: 'Being looked for' });
  return el('div', { class: 'small ' + (item.downloaded ? 'ok' : 'warn'),
      text: item.downloaded ? 'Every episode downloaded · ready to watch' : episodes.have + ' of ' + plural(episodes.want,
      'episode') + ' on the server' });
}

function mediaTabs() {
  return [['watch', 'Watch', '#/movies'], ['foryou', 'For you', '#/movies/foryou'], isAdmin() || canRequestMedia() ? ['search', 'Search', '#/movies/search'] : null,
    seesDownloads() ? ['downloads', 'Downloads', '#/downloads'] : null].filter(Boolean);
}

async function pageMovies(sub, id) {
  if (sub === 'film' || sub === 'show') return pageMediaItem(sub, Number(id));
  if (sub === 'downloads') { location.replace('#/downloads'); return; }  // where Downloads used to be
  if (sub === 'search') return pageMediaSearch();
  if (sub === 'foryou') return pageForYou();
  const view = { show: 'all', q: '' };
  const shelf = el('div', { class: 'shelf' });
  const count = el('p', { class: 'small dim', role: 'status' });
  const chips = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Filter films and shows' });
  let items = [], problems = [];
  const sets = await Promise.all(['film', 'show'].filter((kind) => (kind === 'film' ? appState.media.films : appState.media.shows))
    .map((kind) => api('GET', '/api/media/library?kind=' + kind).then((data) => data.items).catch((err) => { if (err instanceof Stale) throw err; problems.push(err.message); return []; })));
  items = sets.flat().sort((left, right) => (right.added || '').localeCompare(left.added || ''));
  function draw() {
    chips.replaceChildren(...[['all', 'Everything'], ['film', 'Films'], ['show', 'TV shows'], ['waiting', 'Not on the server yet']].map(([key, label]) =>
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(view.show === key), text: label, onclick: () => { view.show = key; draw(); } })));
    const needle = view.q.toLowerCase();
    const shown = items.filter((item) => (view.show === 'all' || item.kind === view.show || (view.show === 'waiting' && !item.downloaded)) && (!needle || item.title.toLowerCase().includes(needle)));
    shelf.replaceChildren(...shown.map((item) => posterCard(item, mediaState(item))));
    count.textContent = shown.length ? plural(shown.length, 'title') : (items.length ? 'Nothing matches. Try fewer words.' : 'Nothing here yet.');
  }
  const search = el('input', { type: 'search', placeholder: 'Search', oninput: debounce((event) => { view.q = event.target.value; draw(); }, 200) });
  const latest = el('div');
  if (appState.media.jellyfin) {
    api('GET', '/api/media/latest').then((data) => fill(latest, data.items.length ? el('section', { class: 'panel cut', style: '--bd:var(--accent)' },
      head('New on the server', el('span', { class: 'small dim', text: 'From Jellyfin' })),
      el('div', { class: 'reel' }, data.items.map((item) => posterCard(Object.assign({}, item, { id: null }),
        item.watch ? el('a', { class: 'btn sm pri', href: item.watch, target: '_blank', rel: 'noopener', 'aria-label': 'Watch ' + item.title + ' in Jellyfin', text: 'Watch' }) : null)))) : null))
      .catch((err) => fill(latest, el('p', { class: 'small warn', text: 'Jellyfin: ' + err.message })));
  }
  const ideas = el('div');
  if (appState.media.films) {
    api('GET', '/api/media/ideas').then((data) => fill(ideas, data.items.length ? el('section', { class: 'panel cut' },
      head('Suggested for you', el('span', { class: 'small dim', text: 'Not on the server yet: liked by people who liked the films here' })),
      el('div', { class: 'reel' }, data.items.map((film) => ideaCard(film)))) : null))
      .catch((err) => { if (!(err instanceof Stale)) fill(ideas); });
  }
  const nothing = !appState.media.films && !appState.media.shows;
  setMain(
    el('div', { class: 'row between end' }, pageHead('Watch', 'Films and series on the family server.'),
      // Watch mode (watch.js): the same films and shows laid out for a big screen, with the player.
      nothing ? null : el('div', { class: 'row end' }, field('Search title', search), el('a', { class: 'btn pri', href: '#/watch', text: 'Watch mode' }))),
    nothing ? el('section', { class: 'panel cut' }, head('Not set up yet'),
      isAdmin() ? el('p', {}, 'Films and TV need Radarr and Sonarr. Start them with the media profile (',
          guide('14-films-tv-and-the-vpn.md', 'guide 14'), '), then press Connect everything under ', el('a', { href: '#/admin', text: 'Admin' }), '.')
        : el('p', { text: 'Films and TV are not set up on the server yet. Ask an admin to switch them on.' }),
      isAdmin() ? el('a', { class: 'btn pri', href: '#/admin', text: 'Open Admin' }) : null) : null,
    latest, ideas,
    problems.length ? el('p', { class: 'warn', role: 'status', text: problems.join(' ') }) : null,
    nothing ? null : chips, nothing ? null : count, shelf);
  if (!nothing) draw();
}

// For you: films and TV not on the server yet, liked by people who liked the ones here. From everything downloaded,
// or from a few picked by hand ("we loved these three, what next?").
const forYouPicks = new Set();  // 'film:12', 'show:7': kept while moving between pages
async function pageForYou() {
  const kinds = ['film', 'show'].filter((kind) => (kind === 'film' ? appState.media.films : appState.media.shows));
  if (!kinds.length) {
    setMain(pageHead('For you', 'Films and TV to try next.'), el('section', { class: 'panel cut' }, head('Not set up yet'),
      el('p', { text: 'Films and TV are not set up on the server yet.' })));
    return;
  }
  const view = { mode: forYouPicks.size ? 'pick' : 'all', q: '', kind: 'all' };
  const library = (await Promise.all(kinds.map((kind) => api('GET', '/api/media/library?kind=' + kind).then((data) => data.items)
    .catch((err) => { if (err instanceof Stale) throw err; return []; })))).flat()
    .filter((item) => item.downloaded || (item.episodes && item.episodes.have))
    .sort((left, right) => left.title.localeCompare(right.title));
  const modes = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Suggest from' });
  const picker = el('div', { class: 'stack' });
  const results = el('div', { class: 'stack' });
  const keyOf = (item) => item.kind + ':' + item.id;

  function drawModes() {
    modes.replaceChildren(...[['all', 'Whole library'], ['pick', 'Pick a few']].map(([key, label]) =>
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(view.mode === key), text: label, onclick: () => {
        if (view.mode === key) return;
        view.mode = key; drawModes(); drawPicker();
        if (key === 'all') suggest(); else fill(results);
      } })));
  }

  const go = el('button', { class: 'btn pri', type: 'button', text: 'Get suggestions', onclick: () => suggest() });
  const pickedLine = el('p', { class: 'small dim', role: 'status' });
  const chipBox = el('div', { class: 'row gap8 wrap', role: 'group', 'aria-label': 'Films and shows to suggest from' });
  const search = el('input', { type: 'search', placeholder: 'Find a title', oninput: debounce((event) => { view.q = event.target.value; drawChips(); }, 150) });
  const kindChips = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Show' });
  function drawChips() {
    kindChips.replaceChildren(...[['all', 'Both'], ['film', 'Films'], ['show', 'TV shows']].filter(([key]) => key === 'all' || kinds.includes(key)).map(([key, label]) =>
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(view.kind === key), text: label, onclick: () => { view.kind = key; drawChips(); } })));
    const needle = view.q.toLowerCase();
    const matching = library.filter((item) => (view.kind === 'all' || item.kind === view.kind) && (!needle || item.title.toLowerCase().includes(needle)));
    // The picked ones first, so they stay in reach; then the rest, up to a screenful.
    const shown = matching.filter((item) => forYouPicks.has(keyOf(item))).concat(matching.filter((item) => !forYouPicks.has(keyOf(item))).slice(0, 80));
    chipBox.replaceChildren(...shown.map((item) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(forYouPicks.has(keyOf(item))),
      title: [item.year, KIND_WORD[item.kind]].filter(Boolean).join(' · '),
      onclick: () => { forYouPicks.has(keyOf(item)) ? forYouPicks.delete(keyOf(item)) : forYouPicks.add(keyOf(item)); drawChips(); } },
      el('span', { class: 'src', text: item.kind === 'film' ? 'FILM' : 'TV' }), item.title)));
    const more = matching.length - shown.length;
    pickedLine.textContent = (forYouPicks.size ? plural(forYouPicks.size, 'title') + ' picked.' : 'Pick the ones you liked.')
      + (more > 0 ? ' ' + more + ' more not shown: search to find them.' : '') + (!matching.length ? ' Nothing matches.' : '');
    go.disabled = !forYouPicks.size;
    go.title = forYouPicks.size ? '' : 'Pick at least one title';
  }
  function drawPicker() {
    if (view.mode !== 'pick') { fill(picker); return; }
    if (!library.length) { fill(picker, el('p', { class: 'dim', text: 'Nothing downloaded yet to pick from.' })); return; }
    drawChips();
    fill(picker, el('section', { class: 'panel cut' },
      head('Pick the ones you liked', el('button', { class: 'btn sm', type: 'button', text: 'Clear', onclick: () => { forYouPicks.clear(); drawChips(); } })),
      el('div', { class: 'row between end gap8' }, field('Find a title', search), kindChips),
      chipBox, pickedLine, el('div', { class: 'row' }, go)));
  }

  let asked = 0;
  function suggest() {
    const mine = ++asked, gen = routeGen;
    const picks = { film: [], show: [] };
    forYouPicks.forEach((key) => { const [kind, id] = key.split(':'); picks[kind].push(id); });
    const wanted = view.mode === 'all' ? kinds : kinds.filter((kind) => picks[kind].length);
    const from = view.mode === 'all' ? 'everything downloaded' : 'the ' + plural(forYouPicks.size, 'title') + ' picked';
    const sections = wanted.map((kind) => {
      const box = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: 'Finding ' + (kind === 'film' ? 'films' : 'TV shows') + '… the first time can take a little while.' }));
      if (kind === 'show' && !appState.media.tv_ideas) {
        fill(box, el('p', { class: 'small dim' }, 'TV suggestions need a TMDB key. ',
          isAdmin() ? ['Add one under ', el('a', { href: '#/admin', text: 'Admin' }), ', Hub, Connections.'] : 'Ask an admin to add one.'));
      } else {
        api('GET', '/api/media/for-you?kind=' + kind + (view.mode === 'pick' ? '&picks=' + picks[kind].join(',') : '')).then((data) => {
          if (mine !== asked || gen !== routeGen) return;
          fill(box, data.items.length ? el('div', { class: 'reel' }, data.items.map((item) => ideaCard(item)))
            : el('p', { class: 'small dim', text: 'Nothing new to suggest from ' + from + '.' }));
        }).catch((err) => { if (!(err instanceof Stale) && mine === asked) fill(box, el('p', { class: 'small warn', text: err.message })); });
      }
      return el('section', { class: 'panel cut' }, head(kind === 'film' ? 'Films' : 'TV shows', el('span', { class: 'small dim', text: 'Not on the server yet · from ' + from })), box);
    });
    fill(results, sections);
    if (view.mode === 'pick') results.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  drawModes(); drawPicker();
  setMain(pageHead('For you', 'Films and TV not on the server yet, liked by people who liked the ones you have. From your whole library, or from a few you pick.'),
    modes, picker, results);
  if (view.mode === 'all') suggest();
}

// The live story of one film or show: which indexers were asked, what was picked, the download, the filing.
const STEP_MARK = { done: '✓', active: '…', bad: '✕', wait: '○' };
const STEP_CLASS = { done: 'ok', active: '', bad: 'bad', wait: 'dim' };
function activityPanel(kind, id) {
  const now = el('div', { class: 'stack gap8', 'aria-live': 'polite' }, el('p', { class: 'small dim', text: 'Asking what is happening…' }));
  const list = el('ol', { class: 'steps' });
  const gen = routeGen;
  async function load() {
    let data;
    try { data = await api('GET', '/api/media/activity/' + kind + '/' + id); } catch (err) {
      if (err instanceof Stale) return;
      // Radarr or Sonarr may only be restarting: say so, and try again a little later.
      fill(now, el('p', { class: 'small bad', text: err.message }), el('p', { class: 'small dim', text: 'Trying again shortly.' }));
      if (gen === routeGen) setTimeout(() => { if (gen === routeGen && document.body.contains(now)) load(); }, 20000);
      return;
    }
    const current = data.now;
    fill(now, bar(current.progress, current.progress + '% of the way'),
      el('div', { class: 'row between gap8' },
        el('span', { class: 'step-now ' + current.state, text: STEP_MARK[current.state] + ' ' + current.text }),
        el('span', { class: 'small dim', text: current.progress + '%' })),
      current.sites ? el('p', { class: 'small dim', text: current.sites }) : null);
    fill(list, data.steps.map((step) => el('li', { class: 'step ' + step.state },
      el('span', { class: 'mark ' + STEP_CLASS[step.state], 'aria-hidden': 'true', text: STEP_MARK[step.state] }),
      el('span', { class: step.state === 'bad' ? 'bad' : '', text: step.text }),
      el('span', { class: 'small dim when', text: step.at ? ago(step.at) : '' }))));
    // Keep watching while this page is open and the film or show is not on the server yet.
    if (!data.finished && gen === routeGen) setTimeout(() => { if (gen === routeGen && document.body.contains(now)) load(); }, 5000);
  }
  load();
  return el('section', { class: 'panel cut' }, head("What's happening", el('span', { class: 'small dim', text: 'Updates by itself' })), now,
    el('details', { class: 'small' }, el('summary', { text: 'Every step' }), list));
}

// While a search runs: a bar, a timer and, when the search goes through Prowlarr, how many sites have answered
// (Prowlarr logs each one as it replies). Returns a function that stops it. sites=false for quick title look-ups.
function searchProgress(box, query, opts) {
  const options = Object.assign({ sites: true, typical: 30, what: 'Searching' }, opts);
  const started = Date.now(), gen = routeGen;
  const fillBar = el('i', { style: 'width:2%' });
  const line = el('span', { class: 'small', text: options.what + '…' });
  const secs = el('span', { class: 'small dim', text: '0 s' });
  fill(box, el('div', { class: 'stack search-progress gap8', role: 'status', 'aria-live': 'polite' },
    el('div', { class: 'bar' + (options.sites ? '' : ' busy'), role: 'img', 'aria-label': 'Search in progress' }, fillBar),
    el('div', { class: 'row between gap8' }, line, secs),
    el('p', { class: 'small dim', text: 'Stay on this page until it finishes: the results appear here, and leaving throws them away.' })));
  let stopped = false, timer = null, answered = 0, sites = 0;
  function tick() {
    if (stopped || gen !== routeGen) return;
    const seconds = Math.round((Date.now() - started) / 1000);
    secs.textContent = seconds + ' s';
    if (options.sites) {
      // Real progress when sites have answered; otherwise creep along the usual time, never quite reaching the end.
      const byTime = Math.min(90, 100 * seconds / (options.typical * 1.3));
      const bySites = sites ? 100 * answered / sites : 0;
      fillBar.style.width = Math.max(2, Math.min(97, Math.max(bySites, byTime * 0.6))) + '%';
    }
  }
  async function poll() {
    if (stopped || gen !== routeGen) return;
    try {
      const res = await fetch('/api/search-progress?' + qs({ q: query, ago: (Date.now() - started) / 1000 }), { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (!stopped && data.sites) {
          answered = data.answered; sites = data.sites;
          line.textContent = 'Asked ' + plural(sites,
              'site') + ' · ' + answered + ' answered' + (data.names.length ? ' (latest: ' + data.names[0] + ')' : '') + (answered >= sites ? ' · putting the list together…' : '');
        }
      }
    } catch (err) { /* the bar keeps going on time alone */ }
    if (!stopped) timer = setTimeout(poll, 1500);
  }
  const clock = setInterval(() => { if (stopped || gen !== routeGen) clearInterval(clock); else tick(); }, 500);
  if (options.sites) poll();
  return () => { stopped = true; clearInterval(clock); clearTimeout(timer); };
}

// The corner pop-up: films and shows this browser asked for or opened, followed on every page until they are
// ready and dismissed. The list is a per-browser convenience, so it lives in localStorage.
const Tracker = (() => {
  const KEY = 'fh-tracking', MIN = 'fh-tracking-min';  // entries: {kind: film | show | book, id: number, or a book's release name}
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (err) { return fallback; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* private window: just not remembered */ } };
  let box = null, timer = null, shown = [], runs = 0;

  function follow(kind, id) {
    const list = read(KEY, []);
    if (!list.some((entry) => entry.kind === kind && entry.id === id)) { list.push({ kind, id, finished: false }); write(KEY, list.slice(-6)); }
    kick();
  }
  function forget(kind, id) {
    write(KEY, read(KEY, []).filter((entry) => !(entry.kind === kind && entry.id === id)));
    render(shown.filter((item) => !(item.kind === kind && item.id === id)));
  }
  function render(items) {
    shown = items;
    if (!box) {
      box = el('aside', { class: 'tracker', 'aria-label': 'Films, shows and books on their way' });
      document.body.append(box);
    }
    box.hidden = !items.length;
    if (!items.length) return;
    const small = read(MIN, false);
    // Downloaded but still being filed counts as done: nothing is coming in any more.
    const waiting = items.filter((item) => !item.finished && !item.downloaded).length;
    const fetched = items.filter((item) => !item.finished && item.downloaded).length;
    const ready = items.length - waiting - fetched;
    fill(box,
      el('div', { class: 'row between tracker-head' },
        el('strong', { class: 'small', text: [waiting ? plural(waiting, 'title') + ' being looked for' : '', fetched ? fetched + ' downloaded' : '', ready ? ready + ' ready' : ''].filter(Boolean).join(' · ') }),
        el('button', { class: 'btn sm', type: 'button', 'aria-expanded': String(!small), text: small ? 'Show list' : 'Hide list', onclick: () => { write(MIN, !small); render(shown); } })),
      small ? null : items.map((item) => el('div', { class: 'tracker-item stack' + (item.finished || item.downloaded ? ' ready' : '') },
        el('div', { class: 'row between', style: 'gap:8px;flex-wrap:nowrap' },
          el('a', { href: item.kind === 'book' ? (item.finished ? '#/library' : '#/downloads') : '#/movies/' + item.kind + '/' + item.id,
              class: 'tracker-title', text: item.title, title: item.title }),
          el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Stop showing ' + item.title + ' here', text: '✕', onclick: () => forget(item.kind, item.id) })),
        item.finished ? el('span', { class: 'small ok', text: item.kind === 'book' ? '✓ In the library' : '✓ Ready to watch' })
          : item.downloaded ? [
            el('span', { class: 'small ok', text: '✓ Downloaded' }),
            item.filing === 'stuck' ? el('span', { class: 'small warn', text: 'It could not be moved into the library by itself. Its page says why.' })
              : el('span', { class: 'small dim', text: item.kind === 'book' ? 'Being added to the library; it appears there in a minute or two.'
                : 'Being moved into the library; it can be watched in a few minutes.' })] : [
          bar(item.now.progress, item.now.progress + '% of the way'),
          el('span', { class: 'small ' + (item.now.state === 'bad' ? 'bad' : 'dim'), text: item.now.text })])));
  }
  async function refresh() {
    clearTimeout(timer);
    const list = read(KEY, []);
    if (!list.length || !appState || !appState.me || isGuest()) { render([]); return; }
    // Not api(): the pop-up outlives page changes, so its answers must not be thrown away as stale.
    const run = ++runs;
    let data = null;
    const media = list.filter((entry) => entry.kind !== 'book'), books = list.filter((entry) => entry.kind === 'book');
    const query = 'items=' + media.map((item) => item.kind + ':' + item.id).join(',') + books.map((book) => '&book=' + encodeURIComponent(book.id)).join('');
    try {
      const res = await fetch('/api/media/tracking?' + query, { credentials: 'same-origin' });
      if (res.ok) data = await res.json();
    } catch (err) { /* offline for a moment */ }
    if (run !== runs) return;  // a newer refresh has started
    if (!data) { timer = setTimeout(refresh, 60000); return; }  // the server may be busy; try again later without bothering anyone
    // One Radarr or Sonarr not answering keeps its last title and progress, with the reason as its line.
    const items = data.items.filter((item) => !item.gone).map((item) => {
      if (!item.unreachable) return item;
      const prev = shown.find((earlier) => earlier.kind === item.kind && earlier.id === item.id);
      if (prev && prev.finished) return prev;
      return Object.assign({}, item, { title: (prev && prev.title) || KIND_WORD[item.kind], now: Object.assign({}, item.now, { progress: prev && prev.now ? prev.now.progress : 0 }) });
    });
    // Say so once when something becomes ready, including in the browser tab's title when this tab is in the background.
    for (const item of items) {
      const was = list.find((entry) => entry.kind === item.kind && entry.id === item.id);
      if (item.finished && was && !was.finished) {
        toast(item.title + (item.kind === 'book' ? ' is in the library.' : ' is ready to watch.'), false, 6000);
        if (document.hidden) document.title = '✓ ' + item.title + ' is ready · ' + pageTitle;
      }
    }
    write(KEY, items.map((item) => ({ kind: item.kind, id: item.id, finished: item.finished })));
    render(items);
    if (items.some((item) => !item.finished)) timer = setTimeout(refresh, document.hidden ? 30000 : 15000);
  }
  function kick() { refresh(); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) document.title = pageTitle; });
  return { follow, kick };
})();

function lookingPanel(kind, id, item, again) {
  const what = kind === 'film' ? 'the film' : 'episodes';
  const press = (path, body) => async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try { const data = await api('POST', path, body); toast(data.message); again(); } catch (err) { btn.disabled = false; oops(err); }
  };
  const looking = item.monitored;
  return el('section', { class: 'panel cut' },
    head(item.downloaded ? 'Look for a better version' : 'Looking for it', item.quality ? el('span', { class: 'small dim', text: 'Now: ' + item.quality }) : null),
    el('p', { class: 'small dim', text: looking
      ? 'Heard there is a new or better release? Look again now instead of waiting for the next regular check. ' + (kind === 'film' ? 'The film' : 'An episode') + ' is only swapped for a higher quality or a fixed copy. Happy with what you have, or tired of waiting? Stop looking.'
      : 'Not looking for ' + what + ' at the moment. Nothing new will be downloaded until you start again.' }),
    el('div', { class: 'row' }, looking ? [
      el('button', { class: 'btn', type: 'button', text: 'Look again now', onclick: press('/api/media/look-again/' + kind + '/' + id) }),
      el('button', { class: 'btn', type: 'button', text: 'Stop looking', onclick: press('/api/media/looking/' + kind + '/' + id, { on: false }) }),
    ] : el('button', { class: 'btn pri', type: 'button', text: 'Start looking again', onclick: press('/api/media/looking/' + kind + '/' + id, { on: true }) })));
}

// A film not on the server, suggested: its poster, a line about it, and asking for it or "Not for us".
function ideaCard(film, gone) {
  const extra = el('div', { class: 'stack gap6' },
    film.because ? el('div', { class: 'small card-line', title: film.because, text: film.because }) : null,
    film.genres && film.genres.length ? el('div', { class: 'small dim card-line', text: film.genres.join(' · ') }) : null,
    film.overview ? el('div', { class: 'small dim', title: film.overview, text: film.overview.length > 110 ? film.overview.slice(0, 110) + '…' : film.overview }) : null,
    canRequestMedia() ? requestControls(film.kind === 'show' ? 'show' : 'film', film) : null,
    canRequestMedia() ? el('button', { class: 'btn sm', type: 'button', text: 'Not for us', 'aria-label': 'Not for us: ' + film.title,
      onclick: (event) => api('POST', '/api/media/ideas/dismiss', film.kind === 'show' ? { tvdb: film.tvdb } : { tmdb: film.tmdb }).then(() => {
        // Focus goes to the next card along (or the one before) rather than falling back to the top of the page,
        // and a row left with no cards goes too.
        const card = event.target.closest('.book'), reel = card.parentNode, section = card.closest('section');
        const next = card.nextElementSibling || card.previousElementSibling;
        card.remove();
        if (next) (next.querySelector('a[href], button') || next).focus({ preventScroll: true });
        else if (section && reel && !reel.children.length) section.remove();
        if (gone) gone();
      }).catch(oops) }) : null);
  return posterCard(Object.assign({}, film, { id: null }), extra);
}
// Films and TV like this one, at the foot of its page: on the server already (Jellyfin's "more like this", topped up
// with the ones sharing the most genres), and ones not on the server yet that people who liked it also liked, to ask
// for (for a show, only once a TMDB key is set under Admin, Hub, Connections).
function moreLikePanel(kind, id) {
  // Finding ones not on the server can take a few seconds the first time (TMDB is asked): say so meanwhile.
  const box = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: 'Finding ones like this…' }));
  api('GET', '/api/media/more-like/' + kind + '/' + id).then((data) => {
    fill(box, data.here.length ? el('section', { class: 'panel cut' }, head('More like this on the server'),
        el('div', { class: 'reel' }, data.here.map((item) => posterCard(item, mediaState(item))))) : null,
      data.elsewhere.length ? el('section', { class: 'panel cut' }, head('Not on the server yet', el('span', { class: 'small dim', text: 'Liked by people who liked this' })),
        el('div', { class: 'reel' }, data.elsewhere.map((film) => ideaCard(film)))) : null);
  }).catch((err) => { if (!(err instanceof Stale)) fill(box); });
  return box;
}

// The whole show in one download: for a finished or older show, one download holding several seasons (or all of
// them) instead of an episode at a time. Sonarr never picks these itself; Family Hub files every episode when it is done.
function seasonsWord(seasons) {
  if (!seasons.length) return '';
  const runs = [];
  seasons.forEach((number) => { const last = runs[runs.length - 1]; if (last && number === last[1] + 1) last[1] = number; else runs.push([number, number]); });
  return (seasons.length > 1 ? 'Seasons ' : 'Season ') + runs.map(([from, to]) => from === to ? from : from + '–' + to).join(', ');
}
function packPanel(id, item) {
  const now = el('div', { class: 'stack gap8' });
  const status = el('div', { class: 'stack gap8', role: 'status', 'aria-live': 'polite' });
  const list = el('div', { class: 'stack' });
  let polling = null, stopped = false;
  async function showNow() {
    let data;
    try { data = await api('GET', '/api/media/pack-status/' + id); } catch (err) { if (!(err instanceof Stale)) fill(now); return; }
    fill(now, data.packs.map((pack) => el('div', { class: 'stack gap6' },
      el('div', { class: 'row between gap8' }, el('strong', { class: 'card-line', text: pack.name }),
        el('span', { class: 'small dim', text: pack.filing ? 'Filing the episodes…' : pack.state })),
      pack.progress < 1 ? bar(Math.max(2, Math.round(pack.progress * 100)), Math.round(pack.progress * 100) + '% of ' + gb(pack.size)
          + (pack.seeds ? ' · ' + plural(pack.seeds, 'sharer') : '')) : null)));
    if (data.packs.length) now.append(el('p', { class: 'small dim', text: 'Sonarr waits while this downloads. When it is done every episode is filed by itself, then Sonarr looks for anything it lacked.' }));
  }
  function table(job, rows) {
    return el('div', { class: 'scroll' }, foldTable(el('table', {},
      el('thead', {}, el('tr', {}, ['Title', 'Holds', 'Quality', 'Size', 'Site', 'Seeders', ''].map((heading, index) => el('th',
          { scope: 'col', class: index === 3 || index === 5 ? 'num' : '', text: heading })))),
      el('tbody', {}, rows.map((row) => {
        const btn = el('button', { class: 'btn sm' + (row.whole ? ' pri' : ''), type: 'button', text: 'Use this', 'aria-label': 'Download ' + row.title });
        btn.onclick = async () => {
          if (!(await ask('Download "' + row.title + '" (' + gb(row.size) + ')? It goes first in line. Single episodes of '
              + seasonsWord(row.seasons).toLowerCase() + ' still on their way are cancelled.', { yes: 'Download it' }))) return;
          btn.disabled = true;
          try {
            const data = await api('POST', '/api/media/packs/' + job + '/grab', { guid: row.guid });
            btn.textContent = 'Sent'; stopped = true; clearTimeout(polling);
            toast('On its way, first in line.' + (data.cancelled ? ' ' + plural(data.cancelled, 'single-episode download') + ' it replaces were cancelled.' : ''), false, 7000);
            showNow();
          } catch (err) { btn.disabled = false; oops(err); }
        };
        return el('tr', {}, el('th', { scope: 'row', class: 'plain', text: row.title }),
          el('td', { class: row.whole ? 'ok' : '', text: row.whole ? 'The whole show' : seasonsWord(row.seasons) }),
          el('td', { class: row.quality === 'Cam' || row.quality === 'Remux' ? 'warn' : '', text: row.quality || '?' }),
          el('td', { class: 'num', text: gb(row.size) }), el('td', { text: row.indexer }),
          el('td', { class: 'num', text: row.seeders === null || row.seeders === undefined ? '–' : row.seeders }), el('td', {}, btn));
      })))));
  }
  async function look() {
    clearTimeout(polling); stopped = false;
    const gen = routeGen;
    fill(status, el('p', { class: 'small dim', text: 'Starting the search…' })); fill(list);
    let job;
    try { job = (await api('POST', '/api/media/packs/' + id)).job; } catch (err) { if (!(err instanceof Stale)) fill(status, el('p', { class: 'small bad', text: err.message })); return; }
    let shown = -1;
    async function poll() {
      if (stopped || gen !== routeGen || !document.body.contains(list)) return;
      let data;
      try { data = await api('GET', '/api/media/packs/' + job); } catch (err) { if (!(err instanceof Stale)) fill(status, el('p', { class: 'small bad', text: err.message })); return; }
      const pct = data.sites ? Math.round(100 * data.answered / data.sites) : 100;
      fill(status, data.done ? el('p', { class: data.found.length ? 'small ok' : 'small dim', text: data.found.length
          ? plural(data.found.length, 'download') + ' with several seasons (' + data.seconds + ' s). The whole show first, then the most seasons, the best quality and the most sharers.'
          : 'No site has the show in one download right now. Sonarr carries on getting it season by season.' })
        : bar(Math.max(3, pct), pct + '% of sites have answered · ' + plural(data.found.length, 'download') + ' so far'));
      if (data.found.length !== shown && !list.contains(document.activeElement)) { shown = data.found.length; fill(list, data.found.length ? table(job, data.found) : null); }
      if (!data.done) polling = setTimeout(poll, 1500);
    }
    poll();
  }
  showNow();
  return el('section', { class: 'panel cut' }, head('The whole show in one download', el('button', { class: 'btn sm', type: 'button', text: 'Find one', onclick: look })),
    el('p', { class: 'small dim', text: 'For a finished or older show: one download with every season (or several) instead of an episode at a time, usually far better shared. '
        + 'Sonarr never picks these itself. When it finishes, every episode is filed by itself.' }), now, status, list);
}

async function pageMediaItem(kind, id) {
  const item = await api('GET', '/api/media/item/' + kind + '/' + id);
  if (!item.downloaded && item.monitored) Tracker.follow(kind, id);
  const again = () => pageMediaItem(kind, id).catch(oops);
  const releases = el('div', { class: 'stack' });
  const seasonNums = kind === 'show' ? item.seasons.map((season) => season.number).filter((number) => number > 0) : [];
  const seasonSel = seasonNums.length ? el('select', { 'aria-label': 'Season' }, seasonNums.slice().reverse().map((number) => el('option', { value: number, text: 'Season ' + number }))) : null;
  // Versions appear as each site answers. Radarr or Sonarr check every one in the meantime; when they are done
  // their list (with what would not be picked, and why) takes over. Stop searching keeps what has been found.
  let polling = null;
  const sent = () => toast('On its way. Happy to keep this one? Press Stop looking once it is on the server, or it may be swapped for a better copy later.', false, 7000);
  function checkedTable(rows) {
    return rows.length ? el('div', { class: 'scroll' }, foldTable(el('table', {},
      el('thead', {}, el('tr', {}, ['Title', 'Quality', 'Size', 'Indexer', 'Seeders', ''].map((heading, index) => el('th', { scope: 'col',
          class: index === 2 || index === 4 ? 'num' : '', text: heading })))),
      el('tbody', {}, rows.map((row) => {
        const btn = el('button', { class: 'btn sm' + (row.rejected ? '' : ' pri'), type: 'button',
            text: row.rejected ? 'Use this anyway' : 'Use this', 'aria-label': 'Download ' + row.title, onclick: async () => {
          btn.disabled = true;
          try { await api('POST', '/api/media/grab', { kind, guid: row.guid, indexer_id: row.indexer_id }); btn.textContent = 'Sent'; sent(); } catch (err) { btn.disabled = false; oops(err); }
        } });
        return el('tr', {}, el('th', { scope: 'row', class: 'plain' }, row.title, row.rejected ? el('div', { class: 'small warn', text: 'Would not be picked: ' + row.why }) : null),
          el('td', { text: row.quality }), el('td', { class: 'num', text: gb(row.size) }), el('td', { text: row.indexer }),
          el('td', { class: 'num', text: row.seeders === null || row.seeders === undefined ? '–' : row.seeders }), el('td', {}, btn));
      }))))) : el('p', { class: 'small dim', text: 'The indexers have nothing for this right now.' });
  }
  function foundTable(job, rows) {
    return rows.length ? el('div', { class: 'scroll' }, foldTable(el('table', {},
      el('thead', {}, el('tr', {}, ['Title', 'Quality (from its name)', 'Size', 'Site', 'Seeders', ''].map((heading, index) => el('th',
          { scope: 'col', class: index === 2 || index === 4 ? 'num' : '', text: heading })))),
      el('tbody', {}, rows.map((row) => {
        const note = el('div', { class: 'small warn' });
        const btn = el('button', { class: 'btn sm pri', type: 'button', text: 'Use this', 'aria-label': 'Download ' + row.title });
        btn.onclick = async () => {
          const force = btn.dataset.force === '1';
          btn.disabled = true;
          try {
            const data = await api('POST', '/api/media/versions/' + job + '/grab', { guid: row.guid, force });
            if (data.ok) { btn.textContent = 'Sent'; note.textContent = data.pack ? 'Several seasons in one download: sent first in line, and every episode is filed by itself when it is done.'
              : data.direct ? 'Sent straight to qBittorrent. If ' + (kind === 'film' ? 'Radarr' : 'Sonarr') + ' cannot tell what it is, file it from its Activity page.' : ''; sent(); return; }
            note.textContent = (kind === 'film' ? 'Radarr' : 'Sonarr') + ' turned it down: ' + data.why;
            btn.textContent = 'Use this anyway'; btn.dataset.force = '1'; btn.classList.remove('pri'); btn.disabled = false;
          } catch (err) { btn.disabled = false; oops(err); }
        };
        return el('tr', {}, el('th', { scope: 'row', class: 'plain' }, row.title, note),
          el('td', { class: row.quality === 'Cam' || row.quality === 'Remux' ? 'warn' : '', text: row.quality || '?' }), el('td',
              { class: 'num', text: gb(row.size) }), el('td', { text: row.indexer }),
          el('td', { class: 'num', text: row.seeders === null || row.seeders === undefined ? '–' : row.seeders }), el('td', {}, btn));
      }))))) : null;
  }
  async function loadReleases() {
    clearTimeout(polling);
    const gen = routeGen;
    const status = el('div', { class: 'stack gap8', role: 'status', 'aria-live': 'polite' });
    const list = el('div', { class: 'stack' });
    let stopped = false, job = null;
    const stopBtn = el('button', { class: 'btn sm', type: 'button', text: 'Stop searching', onclick: () => {
      stopped = true; clearTimeout(polling); stopBtn.remove();
      status.lastChild && (status.lastChild.textContent = 'Stopped. These are the versions found so far; pick one, or press Show versions to look again.');
    } });
    fill(releases, status, list);
    fill(status, el('p', { class: 'small dim', text: 'Starting the search…' }));
    try { job = (await api('POST', '/api/media/versions/' + kind + '/' + id + (seasonSel ? '?season=' + seasonSel.value : ''))).job; } catch (err) {
      if (!(err instanceof Stale)) fill(releases, el('p', { class: 'small bad', text: err.message }));
      return;
    }
    let shownCount = -1;
    async function poll() {
      if (stopped || gen !== routeGen || !document.body.contains(list)) return;
      let data;
      try { data = await api('GET', '/api/media/versions/' + job); } catch (err) {
        if (!(err instanceof Stale)) fill(status, el('p', { class: 'small bad', text: err.message }));
        return;
      }
      if (stopped) return;
      if (data.checked !== null && (data.checked.length || data.answered >= data.sites)) {
        const who = kind === 'film' ? 'Radarr' : 'Sonarr';
        if (!data.checked.length && data.found.length) {
          // Radarr or Sonarr failed or came back empty-handed: keep what the sites offered rather than an empty list.
          fill(status, el('p', { class: 'small warn', text: data.checked_error ? who + ' could not check them: ' + data.checked_error : who + ' did not find these itself.' }),
            el('p', { class: 'small dim', text: 'These are the versions the sites offered, best first by the quality in each name. You can still pick one.' }));
          fill(list, foundTable(job, data.found));
          return;
        }
        // Radarr or Sonarr have checked everything: their list is the better one.
        fill(status, data.checked_error ? el('p', { class: 'small warn', text: who + ' could not check them: ' + data.checked_error })
          : el('p', { class: 'small ok', text: who + ' has checked every version (' + data.seconds + ' s). Versions marked "would not be picked" can still be used.' }));
        fill(list, checkedTable(data.checked));
        return;
      }
      const pct = data.sites ? Math.round(100 * data.answered / data.sites) : 0;
      fill(status, bar(Math.max(3, pct), pct + '% of sites have answered'),
        el('div', { class: 'row between gap8' },
          el('span', { class: 'small', text: (data.sites ? data.answered + ' of ' + plural(data.sites, 'site') + ' answered · ' : '') + plural(data.found.length, 'version') + ' so far' }),
          el('div', { class: 'row gap8' }, el('span', { class: 'small dim', text: data.seconds + ' s' }), stopBtn)),
        el('p', { class: 'small dim',
            text: data.answered >= data.sites && data.sites ? 'Every site has answered; ' + (kind === 'film' ? 'Radarr' : 'Sonarr') + ' is still checking them against the household rule. You can pick one now.'
          : 'Best first, by the quality in each name. Pick one now, or wait for the full list.' }));
      // Only redraw the table when something new arrived, and never under someone using its buttons.
      if (data.found.length !== shownCount && !list.contains(document.activeElement)) { shownCount = data.found.length; fill(list, foundTable(job, data.found)); }
      polling = setTimeout(poll, 1500);
    }
    poll();
  }
  const facts = [item.year, KIND_WORD[kind], item.runtime ? item.runtime + ' min' : '', item.network].filter(Boolean).join(' · ');
  nameThePage(item.title);
  setMain(back('#/movies', 'Back to watch'),
    el('div', { class: 'detail' },
      el('div', { class: 'bside' }, el('div', { class: 'cover' + (item.poster ? ' has-img' : '') + titleSize(item.title),
          style: '--cv:' + coverColor(item.title) + (item.poster ? ';background-image:url(' + item.poster + ')' : '') },
        el('span', { class: 'fmt', text: kind === 'film' ? 'Film' : 'TV' }), el('span', { class: 't', text: item.poster ? '' : item.title }))),
      el('div', { class: 'bbody' },
        el('div', { class: 'stack' }, el('h1', { class: 'glow', text: item.title }), el('p', { class: 'dim', text: facts }),
          item.genres.length ? el('p', { class: 'lab', text: item.genres.join(' · ') }) : null,
          mediaState(item),
          el('p', { class: 'small dim', text: [item.size ? gb(item.size) + ' on the server' : '',
              item.requested_by ? 'requested by ' + item.requested_by : '',
              item.added ? 'added ' + niceDate(item.added) : ''].filter(Boolean).join(' · ') })),
        item.downloaded || kind === 'show' ? null : activityPanel(kind, id),
        kind === 'film' && item.downloaded ? watchPanel(kind, id, item) : null,
        kind === 'show' ? watchPanel(kind, id, item) : null,
        kind === 'show' && !item.downloaded ? activityPanel(kind, id) : null,
        item.overview ? el('section', { class: 'stack' }, head('Story'), el('p', { class: 'synopsis', text: item.overview })) : null)),
    // The working panels use the whole width, so the list of versions fits without scrolling sideways.
    el('div', { class: 'bbody wide-panels' },
        canRequestMedia() ? lookingPanel(kind, id, item, again) : null,
        kind === 'show' && canRequestMedia() ? packPanel(id, item) : null,
        canRequestMedia() ? el('section', { class: 'panel cut' }, head('Pick a version yourself', seasonSel, el('button', { class: 'btn sm',
            type: 'button', text: 'Show versions', onclick: loadReleases })),
          el('p', { class: 'small dim',
              text: (kind === 'film' ? 'Radarr' : 'Sonarr') + ' picks the best version by itself. If it is taking too long, or you are happy with a smaller or lower-quality copy, see every version the indexers have and choose one. Versions marked "would not be picked" can still be used.' }),
              releases) : null,
        isAdmin() ? el('section', { class: 'panel cut', style: '--bd:var(--warn)' }, head('Remove from the server'),
          el('p', { class: 'small dim',
              text: 'Deletes ' + (kind === 'film' ? 'the film' : 'every episode') + ' and stops looking for ' + (kind === 'film' ? 'it' : 'new ones') + '. This cannot be undone.' }),
          el('div', { class: 'row' }, el('button', { class: 'btn danger', type: 'button', text: 'Remove ' + item.title, onclick: async () => {
            if (!(await ask('Remove "' + item.title + '" from the server and delete its files' + (item.size ? ' (' + gb(item.size) + ')' : '') + '? This cannot be undone.',
                { yes: 'Remove ' + (kind === 'film' ? 'film' : 'show'), danger: true }))) return;
            try { await api('DELETE', '/api/media/' + kind + '/' + id); toast(item.title + ' was removed.'); location.hash = '#/movies'; } catch (err) { oops(err); }
          } }))) : null,
        // Last on the page: what to watch after this one.
        moreLikePanel(kind, id)));
}

// The Advanced options under a film and TV search box: who directed it and who is in it, several names with commas
// between, and whether all of them have to match or any one. The names count only while the fold is open.
// Used by Search here and by Search and ask in Watch mode.
function peopleOptions() {
  const director = el('input', { type: 'search', placeholder: 'Such as Greta Gerwig', autocomplete: 'off' });
  const actor = el('input', { type: 'search', placeholder: 'Such as Olivia Colman, Emma Stone', autocomplete: 'off' });
  const match = el('select', {}, el('option', { value: 'all', text: 'All of the names' }), el('option', { value: 'any', text: 'Any of the names' }));
  const can = !!appState.media.people_search;
  const node = el('details', { class: 'search-more' }, el('summary', { text: 'Advanced options' }),
    can ? [el('div', { class: 'row end' }, field('Directed by', director, 'grow'), field('With the actors', actor, 'grow'), field('Match', match)),
      el('p', { class: 'small dim', text: 'Fill in either box or both, with commas between several names. "All of the names" finds what they made together; "Any of the names" finds what any one of them made. With a name, the title can stay empty, or narrow the list to titles with those words. For a TV show, its creator counts as the director.' })]
      : el('p', { class: 'small dim', text: 'Searching by director or actor needs a TMDB API key. ' + (isAdmin() ? 'Add one under Admin, Hub, Connections.' : 'Ask an admin to add one.') }));
  const list = (box) => box.value.split(',').map((name) => name.trim()).filter(Boolean);
  const short = (box) => list(box).some((name) => name.length < 2);
  // What to send with the search: { director, actor, match }, all '' when the fold is closed or empty.
  function names() {
    const by = can && node.open ? { director: list(director).join(','), actor: list(actor).join(',') } : { director: '', actor: '' };
    return Object.assign(by, { match: (by.director + by.actor).includes(',') || (by.director && by.actor) ? match.value : '' });
  }
  return { node, names,
    // What is wrong with what has been typed, or '' when it can be searched for.
    notYet(titleBox) {
      const by = names();
      if (by.director || by.actor) return short(director) || short(actor) ? 'Type at least two letters of each name.' : '';
      return titleBox.value.trim().length < 2 ? (can && node.open ? 'Type a title, a director or an actor: at least two letters.' : 'Type at least two letters.') : '';
    },
    focusWrong(titleBox) { const by = names(); (by.director && short(director) ? director : by.actor && short(actor) ? actor : titleBox).focus(); } };
}
// What to say about a search by people. who: a line over the results naming who each name was taken to be, so a
// wrong match shows ("Films directed by Greta Gerwig and with Margot Robbie"), or null. none: the words for no results.
function peopleWords(data, kind, words, any) {
  const what = kind === 'film' ? 'films' : 'TV shows';
  const who = (data.people || []).map((person) => (person.as === 'director' ? 'directed by ' : 'with ') + person.name).join(any ? ' or ' : ' and ');
  const unknown = (data.unknown || []).length ? 'Nobody called ' + data.unknown.map((name) => '"' + name + '"').join(' or ') + ' was found. Check the spelling.' : '';
  return { who: who ? el('p', { class: 'small dim', role: 'status', text: what[0].toUpperCase() + what.slice(1) + ' ' + who + ', best known first.' + (unknown ? ' ' + unknown : '') }) : null,
    none: unknown || (who ? 'No ' + what + ' found ' + who + (words ? ' with "' + words + '" in the title' : '') + '.' : 'Nothing found. Try fewer words.') };
}

async function pageMediaSearch() {
  const results = el('div', { class: 'stack' });
  const kindSel = el('select', {}, el('option', { value: 'film', text: 'Film' }), el('option', { value: 'show', text: 'TV show' }));
  const searchBox = el('input', { type: 'search' });
  const more = peopleOptions();
  async function search() {
    const words = searchBox.value.trim(), by = more.names(), wrong = more.notYet(searchBox);
    if (wrong) { fill(results, el('p', { class: 'small dim', role: 'status', text: wrong })); more.focusWrong(searchBox); return; }
    const kind = kindSel.value, run = ++searchRun;
    const stop = searchProgress(results, words, { sites: false, what: by.director || by.actor ? 'Looking up what they made' : 'Looking up titles' });
    try {
      const data = await api('GET', '/api/media/search?' + qs({ kind, q: words, director: by.director, actor: by.actor, match: by.match })).finally(stop);
      if (run !== searchRun) return;  // a newer search has started; its answer goes here instead
      const { who, none } = peopleWords(data, kind, words, by.match === 'any');
      fill(results, data.results.length ? [who, el('div', { class: 'shelf' }, data.results.map((result) => posterCard(Object.assign({ kind }, result, { id: null }),
        el('div', { class: 'stack gap6' }, result.overview ? el('div', { class: 'small dim', text: result.overview.length > 120 ? result.overview.slice(0, 120) + '…' : result.overview }) : null,
          result.in_library ? el('div', { class: 'small ok', text: 'Already on the list' }) : requestControls(kind, result)))))] : el('p',
              { class: 'small dim', role: 'status', text: none }));
    } catch (err) { if (!(err instanceof Stale) && run === searchRun) fill(results, el('p', { class: 'bad', role: 'status', text: err.message })); }
  }
  let searchRun = 0;
  setMain(
    pageHead('Search', 'Find a film or series and ask for it. Follow it in ', el('a', { href: '#/downloads', text: 'Downloads' }), '.'),
    canRequestMedia() ? el('section', { class: 'panel cut' }, head('Search for a film or show', el('span', { class: 'small dim', text: '2160p first, then 1080p' })),
      el('form', { class: 'stack', role: 'search', onsubmit: (event) => { event.preventDefault(); search(); } },
        el('div', { class: 'row end' }, field('What', kindSel), field('Title', searchBox), el('button', { class: 'btn pri', type: 'submit', text: 'Search' })),
        more.node),
      results) : el('p', { class: 'dim', text: 'This profile can watch but not request new films and shows. Ask an admin.' }));
  searchBox.focus();
}

// The watchlist: authors, films and TV shows someone is waiting for. Each is checked every few hours; what was
// found shows under it, and anything new since the last visit is marked. Films and shows can be got by
// themselves as soon as a match appears that is not out yet.
const WATCH_KINDS = [['author', 'Author (books)'], ['film', 'Film'], ['show', 'TV show']];
async function pageWatchlist() {
  const data = await api('GET', '/api/watchlist');
  const gen = routeGen;
  const list = el('div', { class: 'stack' });
  const kindSel = el('select', {}, WATCH_KINDS.filter(([key]) => key === 'author' || (key === 'film' ? data.films : data.shows)).map(([key, label]) => el('option', { value: key, text: label })));
  const name = el('input', { type: 'text', placeholder: 'Such as Brandon Sanderson or Dune' });
  const auto = el('input', { type: 'checkbox' });
  const autoRow = el('label', { class: 'check small' }, auto, 'Get it automatically as soon as it is announced (it downloads once it is out)');
  const showAuto = () => { autoRow.hidden = kindSel.value === 'author' || !data.can_request_media; };
  kindSel.addEventListener('change', showAuto);
  showAuto();
  let items = data.items.filter((item) => WATCH_KINDS.some(([key]) => key === item.kind));

  function found(watched, item) {
    const pic = item.poster || item.cover;
    const act = [];
    if (watched.kind === 'author') act.push(el('a', { class: 'btn sm', href: '#/discover/' + encodeURIComponent(item.title + ' ' + watched.value), text: 'Find it' }));
    else if (item.in_library && item.arr_id) act.push(el('a', { class: 'btn sm', href: '#/movies/' + watched.kind + '/' + item.arr_id,
        text: item.requested ? 'Open (got it for you)' : 'Open on the server' }));
    else if (data.can_request_media && item.external_id) act.push(el('button', { class: 'btn sm pri', type: 'button',
        text: item.coming ? 'Get it when it is out' : 'Get it', onclick: async (event) => {
      const button = event.currentTarget; button.disabled = true;
      try {
        const result = await api('POST', '/api/media/request', { kind: watched.kind, id: item.external_id });
        toast(result.title + (item.coming ? ' will download once it is out.' : ' is being looked for.'));
        if (result.id) Tracker.follow(watched.kind, result.id);
        refresh(watched.id);
      } catch (err) { button.disabled = false; oops(err); }
    } }));
    return el('div', { class: 'row', style: 'gap:12px;align-items:center' },
      pic ? el('img', { class: 'thumb', src: pic, alt: '', loading: 'lazy' }) : el('span', { class: 'thumb' }),
      el('div', { class: 'stack', style: 'gap:2px;flex:1;min-width:0' },
        el('div', { class: 'row gap8' }, el('strong', { class: 'book', text: item.title + (item.year && watched.kind !== 'author' ? ' (' + item.year + ')' : '') }),
          item.new ? el('span', { class: 'chip xs', text: 'New' }) : null),
        el('span', { class: 'small ' + (item.coming ? 'warn' : 'dim'), text: item.words }),
        item.request_error ? el('span', { class: 'small bad', text: item.request_error }) : null),
      act);
  }
  function row(watched) {
    const label = (WATCH_KINDS.find(([key]) => key === watched.kind) || [0, watched.kind])[1];
    const btn = (text, fn, cls) => el('button', { class: 'btn sm' + (cls ? ' ' + cls : ''), type: 'button', text, onclick: fn });
    return el('section', { class: 'panel cut' },
      head(watched.value, el('span', { class: 'small dim', text: label + (watched.new ? ' · ' + watched.new + ' new' : '') })),
      watched.found.length ? el('div', { class: 'list' }, watched.found.map((item) => found(watched, item)))
        : el('p', { class: 'small dim',
            text: watched.checked ? (watched.kind === 'author' ? 'Nothing new or coming that the library does not have.' : 'Nothing by that name yet. It is checked again every few hours.') : 'Not checked yet.' }),
      watched.error ? el('p', { class: 'small bad', text: 'The last check failed: ' + watched.error }) : null,
      el('div', { class: 'row', style: 'gap:8px;margin-top:8px' },
        el('span', { class: 'small dim', style: 'flex:1', text: watched.checked ? 'Checked ' + ago(watched.checked).toLowerCase() : '' }),
        watched.kind !== 'author' && data.can_request_media ? el('label', { class: 'check small' }, el('input', { type: 'checkbox', checked: watched.auto, onchange: async (event) => {
          try { replace(await api('POST', '/api/watchlist/' + watched.id + '/auto',
              { on: event.target.checked })); toast(event.target.checked ? 'It will be got as soon as it is announced.' : 'It will only be got when you press Get it.'); } catch (err) { event.target.checked = !event.target.checked; oops(err); }
        } }), 'Get automatically') : null,
        btn('Check now', async (event) => { event.currentTarget.disabled = true; try { replace(await api('POST', '/api/watchlist/' + watched.id + '/check')); } catch (err) { oops(err); } draw(); }),
        btn('Stop watching', async () => { try { await api('DELETE',
            '/api/watch/' + watched.id); items = items.filter((item) => item.id !== watched.id); draw(); } catch (err) { oops(err); } }, 'danger')));
  }
  function replace(updated) { items = items.map((item) => (item.id === updated.id ? updated : item)); draw(); }
  async function refresh(id) { try { replace(await api('POST', '/api/watchlist/' + id + '/check')); } catch (err) { oops(err); } }
  function draw() {
    if (gen !== routeGen) return;
    fill(list, items.length ? items.map(row) : el('p', { class: 'dim', text: 'Nothing on your watchlist yet. Add an author, a film or a show above.' }));
  }
  const add = el('form', { class: 'row end gap8', onsubmit: async (event) => {
    event.preventDefault();
    const button = event.target.querySelector('button[type=submit]');
    button.disabled = true; button.textContent = 'Adding…';
    try {
      const added = await api('POST', '/api/watchlist', { kind: kindSel.value, value: name.value, auto: auto.checked });
      items = items.filter((item) => item.id !== added.id).concat(added);
      name.value = ''; auto.checked = false;
      draw();
      toast('Watching for ' + added.value + '.');
    } catch (err) { oops(err); }
    button.disabled = false; button.textContent = 'Add to watchlist';
  } }, field('What', kindSel), field('Name', name), el('button', { class: 'btn pri', type: 'submit', text: 'Add to watchlist' }));
  draw();
  setMain(
    pageHead('Watchlist', 'Authors, films and shows you are waiting for. Each is checked every few hours; anything new is marked. Tags you follow for book suggestions stay on Books, Discover.'),
    el('section', { class: 'panel cut' }, head('Watch for something'), add, autoRow),
    list);
  if (data.news) api('POST', '/api/watchlist/seen').catch(() => {});  // looked at now: marked as seen for next time
}

// Every download in one place: films, TV and books, with pause, reorder and (for admins) delete, and the chapters
// of followed manga and manhwa the series server is fetching.
async function pageDownloads() {
  const hasClient = !!appState.media.downloads, hasSeries = !!appState.series;
  // Nothing to download with yet: one note saying so and where to add it, instead of a page of empty panels and errors.
  // (Only admins get here then; for members the section is hidden until it is set up.)
  if (!hasClient && !hasSeries) {
    setMain(pageHead('Downloads', 'Everything being downloaded for the hub, once there is something to download with.'),
      el('section', { class: 'panel cut' }, head('Not set up yet'),
        el('p', {}, 'Films, TV and books download through qBittorrent, behind the VPN. Add it under ',
          el('a', { href: '#/admin', text: 'Admin, Hub, Connections' }), ', then press Connect everything. Family members see Downloads once it works.')));
    return;
  }
  const vpnLine = el('span', { class: 'small dim', text: 'Checking the VPN…' });
  const list = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: hasClient ? 'Asking qBittorrent…' : 'Asking the series server…' }));
  const added = el('div', { class: 'list' });
  const addedBooks = el('div', { class: 'list' });
  const gen = routeGen;
  // last: qBittorrent's answer (lastError when it gave none). chapters: the series server's (chaptersError likewise).
  let show = hasClient ? 'all' : 'Chapter', last = null, lastError = null, chapters = null, chaptersError = '';
  const folds = { failed: false, waiting: false, missing: false, finished: false };  // which folded parts of the list are open, kept from one redraw to the next
  const types = [['all', 'Everything'], ['Film', 'Films'], ['TV', 'TV'], ['Book', 'Books']].concat(hasSeries ? [['Chapter', 'Manga and manhwa']] : []);
  const chips = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Show' });
  function drawChips() {
    fill(chips, types.map(([key, label]) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(show === key), text: label,
      onclick: () => { show = key; drawChips(); draw(true); } })));
  }
  // The chapters of followed series being downloaded, under the films, TV and books (or alone, under their own chip).
  function chapterParts() {
    if (chaptersError) return [el('p', { class: 'small bad', role: 'status', text: chaptersError })];
    if (!chapters) return hasClient ? [] : [el('p', { class: 'small dim', role: 'status', text: 'Asking the series server…' })];
    return chapterQueue(chapters, folds, show === 'Chapter');
  }
  function draw(force) {
    // leave it alone while its buttons are in use (opening or closing a fold of chapters is not that: it keeps its place)
    const active = document.activeElement;
    if (!force && list.contains(active) && !active.hasAttribute('data-fold')) return;
    // flat(Infinity): the two parts are lists that hold lists of rows, and fill() only opens one list inside another
    fill(list, [hasClient && show !== 'Chapter' ? torrentParts() : null, hasSeries && (show === 'all' || show === 'Chapter') ? chapterParts() : null].flat(Infinity));
  }
  // A fold opened by hand stays open when the list is redrawn every few seconds. Closing it each time shrank the
  // page under the reader and threw them back up it.
  function kept(key, box) {
    box.open = !!folds[key];
    box.addEventListener('toggle', () => { folds[key] = box.open; });
    return box;
  }
  function torrentParts() {
    if (lastError) return [el('p', { class: 'small bad', role: 'status', text: lastError.message }),
      el('p', { class: 'small dim', text: 'Asked at ' + lastError.at + '; asking again every 20 seconds.' })];
    if (!last) return [el('p', { class: 'small dim', role: 'status', text: 'Asking qBittorrent…' })];
    const shown = last.torrents.filter((torrent) => show === 'all' || torrent.type === show);
    const missing = shown.filter((item) => item.missing);
    const going = shown.filter((item) => !item.done && !item.waiting_seed && !item.missing), finished = shown.filter((item) => item.done && !item.missing);
    const waiting = shown.filter((item) => !item.done && item.waiting_seed && !item.missing);
    // Downloads whose files were moved by hand: qBittorrent cannot find them. Forgetting them leaves the files alone.
    const forgetAll = el('button', { class: 'btn sm', type: 'button', text: 'Forget all ' + missing.length + ' (files stay)', onclick: async () => {
      if (!(await ask('Take these ' + missing.length + ' downloads off qBittorrent\'s list? Their files are not touched, wherever they are. A film or show you do not have can be asked for again.', { yes: 'Forget ' + missing.length }))) return;
      forgetAll.disabled = true;
      try { const result = await api('POST', '/api/media/torrents/forget',
          { hashes: missing.map((torrent) => torrent.hash) }); toast(result.message); } catch (err) { if (!(err instanceof Stale)) oops(err); }
      forgetAll.blur();
      loadTorrents();
    } });
    return [missing.length ? el('section', { class: 'panel stack gap8' },
      el('div', { class: 'row between' }, el('h3', { class: 'small bad', style: 'margin:0', text: 'Files are missing (' + missing.length + ')' }), last.can_delete ? forgetAll : null),
      el('p', { class: 'small dim', style: 'margin:0',
          text: 'qBittorrent cannot find these downloads\' files, usually because they were moved by hand (or the downloads folder changed). If you already have them, Forget takes them off the list. Nothing is deleted.' }),
      kept('missing', el('details', {}, el('summary', { class: 'small', 'data-fold': 'missing', text: 'Show them' }), el('div', { class: 'stack', style: 'margin-top:12px' },
          missing.map((torrent) => torrentRow(torrent, last, loadTorrents)))))) : null,
      going.length ? going.map((torrent) => torrentRow(torrent, last, loadTorrents))
      : el('p', { class: 'small dim', text: waiting.length ? 'Nothing downloading: everything left is waiting for seed.' : 'Nothing downloading.' }),
      waiting.length ? [el('h3', { class: 'small warn', style: 'margin:8px 0 0', text: 'Waiting for seed (' + waiting.length + ')' }),
        ...waiting.map((torrent) => torrentRow(torrent, last, loadTorrents))] : null,
      finished.length ? kept('finished', el('details', {}, el('summary', { class: 'small', 'data-fold': 'finished', text: 'Finished (' + finished.length + ')' }),
        el('div', { class: 'stack', style: 'margin-top:12px' }, finished.map((torrent) => torrentRow(torrent, last, loadTorrents))))) : null];
  }
  async function loadTorrents() {
    clearTimeout(list.timer);
    const again = (ms) => { list.timer = setTimeout(() => { if (gen === routeGen && document.body.contains(list)) loadTorrents(); }, ms); };
    try { last = await api('GET', '/api/media/torrents'); lastError = null; } catch (err) {
      if (err instanceof Stale) return;
      // qBittorrent is often only away while the VPN restarts: keep asking, less often.
      last = null;
      lastError = { message: err.message, at: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
      draw(true);
      again(20000);
      return;
    }
    draw();
    again(5000);
  }
  // The series server is asked on its own, so chapters still show while qBittorrent is away (and the other way round).
  async function loadChapters() {
    const again = (ms) => setTimeout(() => { if (gen === routeGen && document.body.contains(list)) loadChapters(); }, ms);
    try { chapters = await api('GET', '/api/series/queue'); chaptersError = ''; } catch (err) {
      if (err instanceof Stale) return;
      chapters = null; chaptersError = err.message;
      draw();
      again(20000);
      return;
    }
    draw();
    again(5000);
  }
  const when = (at, by) => el('span', { class: 'small dim', text: [niceDate(at), by ? 'requested by ' + by : ''].filter(Boolean).join(' · ') });
  if (hasClient) api('GET', '/api/media/queue').then((data) => {
    vpnLine.textContent = data.vpn.message;
    vpnLine.className = 'small ' + (data.vpn.ok ? 'ok' : 'warn');
    fill(added, data.history.length ? data.history.map((entry) => el('div', { class: 'row between' }, el('span', { text: entry.title }), when(entry.at, entry.requested_by)))
      : el('p', { class: 'small dim', text: 'No films or TV added yet.' }));
  }).catch((err) => { if (!(err instanceof Stale)) fill(added, el('p', { class: 'small dim', text: err.message })); });
  if (hasClient) api('GET', '/api/discover/queue').then((data) => {
    fill(addedBooks, data.imported.length ? data.imported.slice(0, 8).map((file) => el('div', { class: 'row between' }, el('span', { text: file.name }), when(file.at)))
      : el('p', { class: 'small dim', text: 'No books added from downloads yet.' }));
  }).catch((err) => { if (!(err instanceof Stale)) fill(addedBooks, el('p', { class: 'small dim', text: err.message })); });
  drawChips();
  if (!hasClient) {
    // A series server but no qBittorrent: the chapters are the whole page.
    setMain(pageHead('Downloads', 'The chapters of followed manga and manhwa being fetched. Follow a series in ',
        el('a', { href: '#/library/graphic', text: 'Books, Graphic novels' }), '.'),
      el('section', { class: 'panel cut' }, head('Every download'),
        el('p', { class: 'small dim', text: 'In the order the series server works through them.' }), list));
    loadChapters();
    return;
  }
  setMain(
    pageHead('Downloads', 'Everything being downloaded for the hub. Ask for films and TV in ', el('a', { href: '#/movies/search', text: 'Films and TV, Search' }),
      ' and for books in ', el('a', { href: '#/discover', text: 'Books, Discover' }), '.'),
    speedPanel(),
    el('section', { class: 'panel cut' }, head('Every download', isAdmin() ? vpnLine : null),
      el('p', { class: 'small dim', text: (isAdmin() ? 'In the order qBittorrent works through them. Three download at once; the rest wait their turn. '
        + 'One nobody has shared for ten minutes goes to the back, paused, marked waiting for seed.' : 'Three download at once; the rest wait their turn.')
        + (hasSeries ? ' Chapters of followed manga and manhwa come after them, in the series server\'s own order.' : '') }), chips, list),
    isAdmin() ? sortPanel() : null,
    el('div', { class: 'cols2' },
      el('section', { class: 'panel cut' }, head('Films and TV added'), added),
      el('section', { class: 'panel cut' }, head('Books added'), addedBooks)));
  loadTorrents();
  if (hasSeries) loadChapters();
}

// One chapter in the series server's download queue, drawn like a film or book download: what it is, how it is
// going, and how far along. Its name opens the series.
function chapterRow(item) {
  const name = item.series + ' · ' + item.chapter;
  const failed = item.state === 'failed', going = item.state === 'downloading';
  const facts = [going || item.progress ? item.progress + '%' : '', item.position ? 'number ' + item.position + ' in line' : '',
    failed ? 'tried ' + plural(item.tries, 'time') : item.tries ? 'tried ' + plural(item.tries, 'time') + ' so far' : ''];
  return el('div', { class: 'line torrent', style: 'display:block' },
    el('div', { class: 'row between gap8' },
      el('div', { class: 'row', style: 'gap:8px;min-width:0;flex:1 1 240px' }, el('span', { class: 'chip xs', text: 'Chapter' }),
        el('a', { href: '#/series/' + item.series_id, class: 'torrent-title', text: name, title: name })),
      el('span', { class: 'small ' + (failed ? 'bad' : ''), text: failed ? 'Failed' : going ? 'Downloading' : 'Waiting its turn' })),
    going || item.progress ? el('div', { style: 'margin:8px 0' }, bar(item.progress, item.progress + ' percent downloaded')) : null,
    el('div', { class: 'small dim', text: facts.filter(Boolean).join(' · ') }));
}

// The chapters part of the Downloads list: the ones downloading now, then the ones the series server gave up on,
// then the line waiting. A queue can be a thousand chapters long, so the last two are folded away and only drawn
// while open. open says which folds are open; the page keeps it, so a fold stays as it was left when the list is
// drawn again every few seconds. alone: nothing else is listed with them (the "Manga and manhwa" chip).
function chapterQueue(data, open, alone) {
  const counts = data.counts, total = counts.downloading + counts.waiting + counts.failed;
  if (!total) return alone ? [el('p', { class: 'small dim', text: 'No chapters downloading.' })] : [];
  const rows = (state) => data.chapters.filter((item) => item.state === state).map(chapterRow);
  const fold = (key, cls, words, note) => {
    const body = el('div', { class: 'stack', style: 'margin-top:12px' });
    const box = el('details', { open: !!open[key] }, el('summary', { class: 'small ' + cls, 'data-fold': key, text: words }), body);
    const drawBody = () => fill(body, box.open ? note : null, box.open ? rows(key) : null);
    box.addEventListener('toggle', () => { open[key] = box.open; drawBody(); });
    drawBody();
    return box;
  };
  return [
    el('h3', { class: 'small', style: 'margin:8px 0 0', text: 'Manga and manhwa chapters (' + total + ')' }),
    !data.running && counts.waiting + counts.downloading ? el('p', { class: 'small warn', style: 'margin:0', role: 'status',
        text: 'The series server has stopped downloading, so these are not moving.' }) : null,
    ...rows('downloading'),
    !counts.downloading && data.running && counts.waiting ? el('p', { class: 'small dim', style: 'margin:0', text: 'None downloading this minute; the next one starts shortly.' }) : null,
    counts.failed ? fold('failed', 'bad', 'Failed (' + counts.failed + ')', el('p', { class: 'small dim', style: 'margin:0',
        text: 'The series server tried each of these chapters a few times and gave up. The reading site may have been away, or may not have the chapter any more. Family Hub puts them back in line by itself about once a day, and straight after a reading site\'s add-on is updated, so there is nothing to do here.' })) : null,
    counts.waiting ? fold('waiting', '', 'Waiting their turn (' + counts.waiting + ')', data.more_waiting ? el('p', { class: 'small dim', style: 'margin:0',
        text: 'The next ' + (counts.waiting - data.more_waiting) + ' in line; ' + data.more_waiting + ' more are behind them.' }) : null) : null,
  ];
}

const speed = (bytes) => bytes >= 1048576 ? (bytes / 1048576).toFixed(1) + ' MB/s' : Math.round(bytes / 1024) + ' KB/s';
function timeLeft(sec) {
  const hours = Math.floor(sec / 3600), minutes = Math.round((sec % 3600) / 60);
  return hours >= 48 ? Math.round(hours / 24) + ' days' : hours ? hours + ' h ' + minutes + ' min' : Math.max(minutes, 1) + ' min';
}

// Download speed, at the top of Downloads. Quiet hours (2am to 6am unless changed) have their own limits, none by
// default; the rest of the day downloads are held to a speed that leaves room for work calls and games. qBittorrent's
// own timetable switches between the two, so it carries on when the hub is away. The slider is the quick change
// for the speed outside quiet hours (or the only speed, with quiet hours off). Pause all stops every download that is
// going, and Resume starts only those again. Under it, the last five minutes of speed.
const SPEED_STEPS = [0, 100, 75, 50, 40, 30, 25, 20, 15, 12, 10, 8, 6, 5, 4, 3, 2.5, 2, 1.5, 1, 0.75, 0.5, 0.25, 0.1].map((mb) => Math.round(mb * 1048576));
const SPEED_HISTORY = 60;  // checks kept for the chart, five seconds apart
const toMb = (bytes) => bytes ? String(+(bytes / 1048576).toFixed(1)) : '';
const fromMb = (text) => { const mb = parseFloat(text); return String(text).trim() === '' || !(mb > 0) ? 0 : Math.max(16384, Math.round(mb * 1048576)); };
function speedPanel() {
  const box = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: 'Asking qBittorrent…' }));
  const now = el('span', { class: 'small dim', role: 'status' });
  const counts = el('p', { class: 'small' });
  const chart = el('div', { class: 'speed-chart' });
  const holdBox = el('div', { class: 'row gap8 wrap' });
  const history = [];
  const gen = routeGen;
  let info = null, canChange = false;
  const words = (limit) => limit ? 'Up to ' + speed(limit) : 'No limit: as fast as it goes';
  const send = (body, said) => api('POST', '/api/media/speed', body).then((data) => { info = data; draw(); if (said) toast(said); })
    .catch((err) => { if (!(err instanceof Stale)) { oops(err); draw(); } });
  // The speed outside quiet hours is qBittorrent's slow-mode limit; with quiet hours off it is the normal limit.
  const dayLimit = () => info.quiet.on ? info.slow_down : (info.slow_mode ? info.slow_down : info.down_limit);
  const dayUp = () => info.quiet.on ? info.slow_up : (info.slow_mode ? info.slow_up : info.up_limit);
  function saveDay(down, up) {
    const body = info.quiet.on ? { slow_down: down, slow_up: up } : { down_limit: down, up_limit: up, slow_mode: false };
    send(body, down ? 'Downloads ' + (info.quiet.on ? 'outside quiet hours ' : '') + 'go up to ' + speed(down) + (up ? ', uploads up to ' + speed(up) : '') + '.' : 'Downloads go as fast as they can.');
  }
  function inQuietNow() {
    if (!info.quiet.on) return false;
    const minutes = (text) => { const [hours, mins] = text.split(':').map(Number); return hours * 60 + mins; };
    const at = new Date().getHours() * 60 + new Date().getMinutes(), from = minutes(info.quiet.from), to = minutes(info.quiet.to);
    return from < to ? at >= from && at < to : at >= from || at < to;
  }
  function drawHold() {
    const held = info.held;
    fill(holdBox, held ? [
      el('span', { class: 'small warn', text: 'Paused ' + plural(held.count, 'download') + (held.by ? ' (' + held.by + ')' : '') + (held.since ? ' · ' + ago(held.since).toLowerCase() : '') + '. New ones wait too.' }),
      el('button', { class: 'btn pri', type: 'button', disabled: !canChange, text: 'Resume', onclick: (event) => {
        event.target.disabled = true;
        api('POST', '/api/media/torrents/resume-all').then((data) => { toast(plural(data.resumed, 'download') + ' started again.'); info.held = null; drawHold(); })
          .catch((err) => { event.target.disabled = false; if (!(err instanceof Stale)) oops(err); });
      } })]
      : el('button', { class: 'btn', type: 'button', disabled: !canChange, text: 'Pause all downloads', onclick: (event) => {
        event.target.disabled = true;
        api('POST', '/api/media/torrents/pause-all').then((data) => {
          toast(plural(data.paused, 'download') + ' paused. Resume starts only these again.'); info.held = { count: data.held, since: new Date().toISOString(), by: appState.me && appState.me.name }; drawHold();
        }).catch((err) => { event.target.disabled = false; if (!(err instanceof Stale)) oops(err); });
      } }));
  }
  function draw() {
    canChange = info.can_change !== false;
    const limit = dayLimit();
    let at = 0;  // the slider step closest to the limit (one typed in shows on the nearest step)
    SPEED_STEPS.forEach((step, index) => { if (Math.abs(Math.log((step || 1e12) / (limit || 1e12))) < Math.abs(Math.log((SPEED_STEPS[at] || 1e12) / (limit || 1e12)))) at = index; });
    const label = el('strong', { class: 'speed-now', text: words(limit) });
    const dayDown = el('input', { type: 'number', id: 'speed-day-down', min: '0', step: '0.1', inputmode: 'decimal', value: toMb(limit), placeholder: 'No limit', disabled: !canChange });
    const dayUpBox = el('input', { type: 'number', id: 'speed-day-up', min: '0', step: '0.1', inputmode: 'decimal', value: toMb(dayUp()), placeholder: 'No limit', disabled: !canChange });
    const slider = el('input', { type: 'range', min: '0', max: String(SPEED_STEPS.length - 1), step: '1', value: String(at), disabled: !canChange,
      'aria-label': 'Download speed ' + (info.quiet.on ? 'outside quiet hours' : 'limit'), 'aria-valuetext': words(limit),
      oninput: (event) => {
        const picked = SPEED_STEPS[+event.target.value];
        label.textContent = words(picked); dayDown.value = toMb(picked); dayUpBox.value = toMb(picked ? Math.max(65536, Math.round(picked / 10)) : 0);
        event.target.setAttribute('aria-valuetext', words(picked));
      },
      onchange: (event) => { const picked = SPEED_STEPS[+event.target.value]; saveDay(picked, picked ? Math.max(65536, Math.round(picked / 10)) : 0); } });
    const dayForm = el('form', { class: 'row gap8 wrap end', onsubmit: (event) => { event.preventDefault(); saveDay(fromMb(dayDown.value), fromMb(dayUpBox.value)); } },
      field('Download, MB/s', dayDown), field('Upload, MB/s', dayUpBox), el('button', { class: 'btn sm', type: 'submit', disabled: !canChange, text: 'Set' }));
    // quiet hours: on or off, when, and their own limits (none by default)
    const quietOn = el('input', { type: 'checkbox', id: 'quiet-on', checked: info.quiet.on, disabled: !canChange });
    const from = el('input', { type: 'time', id: 'quiet-from', value: info.quiet.from, disabled: !canChange, step: '900' });
    const to = el('input', { type: 'time', id: 'quiet-to', value: info.quiet.to, disabled: !canChange, step: '900' });
    const quietDown = el('input', { type: 'number', id: 'quiet-down', min: '0', step: '0.1', inputmode: 'decimal', value: toMb(info.down_limit), placeholder: 'No limit', disabled: !canChange });
    const quietUp = el('input', { type: 'number', id: 'quiet-up', min: '0', step: '0.1', inputmode: 'decimal', value: toMb(info.up_limit), placeholder: 'No limit', disabled: !canChange });
    const quietForm = el('form', { class: 'stack gap8', onsubmit: (event) => {
      event.preventDefault();
      const turningOn = quietOn.checked && !info.quiet.on;
      const body = { quiet_on: quietOn.checked, quiet_from: from.value, quiet_to: to.value, down_limit: fromMb(quietDown.value), up_limit: fromMb(quietUp.value) };
      // Switching quiet hours on: the speed set for the rest of the day moves to slow mode's limits, where it now lives.
      if (turningOn) Object.assign(body, { slow_down: dayLimit(), slow_up: dayUp() });
      // Switching them off: the speed outside quiet hours becomes the only speed.
      if (!quietOn.checked && info.quiet.on) Object.assign(body, { down_limit: info.slow_down, up_limit: info.slow_up, slow_mode: false });
      send(body, quietOn.checked ? 'Quiet hours: ' + from.value + ' to ' + to.value + ', ' + (fromMb(quietDown.value) ? 'up to ' + speed(fromMb(quietDown.value)) : 'no limit') + '.' : 'Quiet hours are off: one speed all day.');
    } },
      el('label', { class: 'row gap8', for: 'quiet-on' }, quietOn, el('strong', { text: 'Quiet hours' }), el('span', { class: 'small dim', text: 'when nobody needs the internet' })),
      el('div', { class: 'row gap8 wrap end' }, field('From', from), field('To', to), field('Download, MB/s', quietDown), field('Upload, MB/s', quietUp),
        el('button', { class: 'btn sm', type: 'submit', disabled: !canChange, text: 'Save' })));
    const quietNow = inQuietNow();
    fill(box,
      el('p', { class: quietNow ? 'small ok' : 'small', text: !info.quiet.on ? 'One speed all day.'
          : quietNow ? 'Quiet hours now (' + info.quiet.from + ' to ' + info.quiet.to + '): ' + (info.down_limit ? 'up to ' + speed(info.down_limit) : 'no limit') + '.'
          : 'Outside quiet hours now. From ' + info.quiet.from + ' to ' + info.quiet.to + ': ' + (info.down_limit ? 'up to ' + speed(info.down_limit) : 'no limit') + '.' }),
      holdBox,
      el('div', { class: 'stack gap8' }, el('h3', { text: info.quiet.on ? 'Outside quiet hours' : 'Speed' }), label,
        el('div', { class: 'speed-slider' }, el('span', { class: 'small dim', text: 'Fastest' }), slider, el('span', { class: 'small dim', text: 'Slowest' })),
        dayForm,
        el('p', { class: 'small dim', text: canChange ? 'Slide right when someone needs the internet; downloads keep going, just slower. About a third of the home line\'s '
          + 'download speed, and a tenth of that for uploads, leaves room for work calls and games without lag.' : 'This profile can see the speed but not change it.' })),
      quietForm,
      el('details', { class: 'speed-fold' }, el('summary', { class: 'small', text: 'Speed over the last five minutes' }), counts, chart));
    drawHold();
  }
  function tell(data) {
    const tally = data.counts || {};
    const bits = [[tally.downloading, 'downloading now'], [tally.waiting_turn, 'waiting their turn'], [tally.waiting_seed, 'waiting for seed'], [tally.paused, 'paused'], [tally.done, 'done']]
      .filter(([count]) => count).map(([count, what]) => count + ' ' + what);
    counts.textContent = bits.length ? bits.join(' · ') + (data.at_once ? ' · ' + data.at_once + ' download at once' : '') : 'Nothing is downloading.';
    history.push({ down: data.down_now, up: data.up_now, limit: data.slow_mode ? data.slow_down : data.down_limit });
    if (history.length > SPEED_HISTORY) history.shift();
    fill(chart, speedChart(history));
  }
  // The controls are drawn from the first answer (and redrawn after a change); every check updates the speeds.
  async function load() {
    try {
      const data = await api('GET', '/api/media/speed');
      now.textContent = 'Now ' + speed(data.down_now) + ' down, ' + speed(data.up_now) + ' up';
      if (!info) { info = data; draw(); } else if (!box.contains(document.activeElement)) { const changed = JSON.stringify(info.held) !== JSON.stringify(data.held); info = data; if (changed) drawHold(); }
      tell(data);
    } catch (err) {
      if (err instanceof Stale) return;
      now.textContent = '';
      if (!info) fill(box, el('p', { class: 'small bad', text: err.message }));
    }
    setTimeout(() => { if (gen === routeGen && document.body.contains(box)) load(); }, 5000);
  }
  load();
  return el('section', { class: 'panel cut' }, head('Download speed', now), box);
}

// Admins: films and TV on the disk that are not filed yet (finished downloads, or copied in from another disk).
// Radarr and Sonarr say what each file is; one they cannot place is searched for by hand. Spare copies of
// something already in the library can be deleted.
function sortPanel() {
  let kind = 'film';
  const out = el('div', { class: 'stack' });
  const where = el('p', { class: 'small dim' });
  const kinds = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Films or TV' });
  const gen = routeGen;
  const SECTIONS = [['ready', 'Ready to file'], ['better', 'Better than the copy you have'], ['unknown', 'Not recognised: say what it is'],
    ['have', 'Spare copies: already in the library'], ['problem', 'Cannot be filed']];
  function drawKinds() {
    fill(kinds, [['film', 'Films'], ['show', 'TV']].map(([key, label]) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(kind === key), text: label,
      onclick: () => { kind = key; drawKinds(); look(); } })));
  }
  async function send(btn, path, body, after) {
    btn.disabled = true;
    try { const result = await api('POST', path, Object.assign({ kind }, body)); toast(result.message); if (after) after(result); } catch (err) { if (!(err instanceof Stale)) oops(err); }
    btn.disabled = false;
  }
  function identify(item) {
    const searchBox = el('input', { type: 'search', value: item.guess || '', 'aria-label': 'What is ' + item.name + '?', style: 'flex:1 1 220px;min-width:0' });
    const results = el('div', { class: 'stack gap6' });
    const find = async (event) => {
      event.preventDefault();
      fill(results, el('p', { class: 'small dim', role: 'status', text: 'Searching…' }));
      try {
        const data = await api('GET', '/api/media/search?kind=' + kind + '&q=' + encodeURIComponent(searchBox.value.trim()));
        fill(results, data.results.length ? data.results.slice(0, 6).map((result) => el('div', { class: 'row between gap8' },
          el('span', { text: result.title + (result.year ? ' (' + result.year + ')' : '') }),
          el('button', { class: 'btn sm', type: 'button', text: "It's this one", onclick: (ev) => send(ev.currentTarget, '/api/admin/media/sort',
            { path: item.path, external_id: kind === 'film' ? result.tmdb : result.tvdb }, look) })))
          : el('p', { class: 'small dim', role: 'status', text: 'Nothing found. Try fewer words.' }));
      } catch (err) { if (!(err instanceof Stale)) fill(results, el('p', { class: 'small bad', role: 'status', text: err.message })); }
    };
    return el('div', { class: 'stack', style: 'gap:6px;margin-top:6px' },
      el('form', { class: 'row gap8', role: 'search', onsubmit: find }, searchBox, el('button', { class: 'btn sm', type: 'submit', text: 'Search' })), results);
  }
  function row(item) {
    const name = item.title ? item.title + (item.year ? ' (' + item.year + ')' : '') + (item.episodes ? ' · ' + item.episodes : '') : item.name;
    const facts = [item.quality, gb(item.size), item.unsorted ? 'from the unsorted folder' : 'a finished download',
      item.copies_here > 1 ? item.copies_here + ' copies here' + (item.biggest ? ', this is the biggest' : ', a bigger one is here too') : ''];
    return el('div', { class: 'line torrent', style: 'display:block' },
      el('div', { class: 'row between gap8' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 240px' }, el('strong', { class: 'torrent-title', text: name }),
          item.title ? el('span', { class: 'small dim torrent-title', text: item.name, title: item.name }) : null),
        el('div', { class: 'row gap6' },
          item.status === 'ready' || item.status === 'better' ? el('button', { class: 'btn sm pri', type: 'button', text: 'File it',
            onclick: (event) => send(event.currentTarget, '/api/admin/media/sort', { path: item.path }, look) }) : null,
          item.status === 'have' || /short sample/.test(item.reason) ? el('button', { class: 'btn sm danger', type: 'button', text: 'Delete spare',
            onclick: async (event) => { const button = event.currentTarget;
              if (await ask('Delete "' + item.name + '" for good? The copy in the library stays.', { yes: 'Delete spare', danger: true })) send(button,
                '/api/admin/media/sort/remove', { path: item.path }, look); } }) : null)),
      el('div', { class: 'small dim', text: facts.filter(Boolean).join(' · ') }),
      el('div', { class: 'small ' + (item.status === 'problem' ? 'bad' : item.status === 'have' ? 'warn' : ''), text: item.reason }),
      item.status === 'unknown' ? identify(item) : null);
  }
  async function look() {
    fill(out, el('p', { class: 'small dim', role: 'status', text: 'Asking ' + (kind === 'film' ? 'Radarr' : 'Sonarr') + ' what each file is…' }));
    try {
      const data = await api('GET', '/api/admin/media/sort?kind=' + kind);
      if (gen !== routeGen) return;
      where.textContent = 'Looks in ' + data.folders.downloads + ' and ' + data.folders.unsorted + '. Copy films and TV from another disk into the unsorted folder.';
      const ready = data.items.filter((item) => item.status === 'ready');
      const fileAll = ready.length > 1 ? el('button', { class: 'btn sm', type: 'button', text: 'File all ' + ready.length + ' ready', onclick: async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        for (const item of ready) {
          try { const result = await api('POST', '/api/admin/media/sort', { kind, path: item.path }); toast(result.message); } catch (err) { if (!(err instanceof Stale)) oops(err); }
        }
        look();
      } }) : null;
      fill(out, data.items.length ? SECTIONS.map(([state, label]) => {
        const items = data.items.filter((item) => item.status === state);
        return items.length ? [el('div', { class: 'row between', style: 'gap:8px;margin-top:8px' }, el('h3', { class: 'small',
            text: label + ' (' + items.length + ')' }), state === 'ready' ? fileAll : null),
          ...items.map(row)] : null;
      }).flat() : el('p', { class: 'small dim', text: 'Nothing to sort: every ' + (kind === 'film' ? 'film' : 'episode') + ' here is filed.' }));
    } catch (err) { if (!(err instanceof Stale)) fill(out, el('p', { class: 'small bad', role: 'status', text: err.message })); }
  }
  drawKinds();
  look();
  return el('section', { class: 'panel cut' }, head('Films and TV to sort', el('button', { class: 'btn sm', type: 'button', text: 'Look again', onclick: look })),
    el('p', { class: 'small dim', text: 'Videos on the disk that are not on the server yet. Filing one moves it into the media folder, named so Jellyfin finds it.' }),
    kinds, where, out);
}

// The last five minutes of download and upload speed, with the limit as a dashed line. Hovering (or tapping)
// shows the speeds at that moment.
function speedChart(points) {
  const WIDTH = 600, HEIGHT = 120, PAD = 4;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs) => { const node = document.createElementNS(ns, tag); Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value)); return node; };
  // the y axis tops out 10% above the busiest moment (never below 256 KB/s, or a quiet chart is all noise)
  const top = Math.max(1048576 / 4, ...points.map((point) => Math.max(point.down, point.up, point.limit || 0))) * 1.1;
  // x: the newest point is always at the right edge; with fewer points than the history holds, they bunch up on the right
  const xAt = (index) => PAD + (WIDTH - 2 * PAD) * (points.length < 2 ? 1 : index / (SPEED_HISTORY - 1)) + (WIDTH - 2 * PAD) * (SPEED_HISTORY - points.length) / (SPEED_HISTORY - 1);
  const yAt = (bytes) => HEIGHT - PAD - (HEIGHT - 2 * PAD) * Math.min(bytes, top) / top;
  const line = (key) => points.map((point, index) => xAt(index).toFixed(1) + ',' + yAt(point[key]).toFixed(1)).join(' ');
  const chart = svg('svg', { viewBox: '0 0 ' + WIDTH + ' ' + HEIGHT, preserveAspectRatio: 'none', class: 'speed-svg', role: 'img',
    'aria-label': 'Speed over the last five minutes. Now ' + speed(points[points.length - 1].down) + ' down, ' + speed(points[points.length - 1].up) + ' up.' });
  chart.append(svg('line', { x1: PAD, x2: WIDTH - PAD, y1: HEIGHT - PAD, y2: HEIGHT - PAD, class: 'sc-axis' }));
  const limit = points[points.length - 1].limit;
  if (limit && limit < top) chart.append(svg('line', { x1: PAD, x2: WIDTH - PAD, y1: yAt(limit), y2: yAt(limit), class: 'sc-limit' }));
  if (points.length > 1) {
    chart.append(svg('polyline', { points: line('up'), class: 'sc-up' }));
    chart.append(svg('polyline', { points: line('down'), class: 'sc-down' }));
  }
  const cross = svg('line', { y1: PAD, y2: HEIGHT - PAD, class: 'sc-cross', visibility: 'hidden' });
  chart.append(cross);
  const readout = el('span', { class: 'small dim', text: 'Top of the chart: ' + speed(top) });
  chart.addEventListener('pointermove', (event) => {
    const box = chart.getBoundingClientRect();
    const fx = (event.clientX - box.left) / box.width * WIDTH;
    let nearest = 0;
    points.forEach((point, index) => { if (Math.abs(xAt(index) - fx) < Math.abs(xAt(nearest) - fx)) nearest = index; });
    cross.setAttribute('x1', xAt(nearest)); cross.setAttribute('x2', xAt(nearest)); cross.setAttribute('visibility', 'visible');
    const ago = (points.length - 1 - nearest) * 5;
    readout.textContent = (ago ? ago + ' s ago: ' : 'Now: ') + speed(points[nearest].down) + ' down, ' + speed(points[nearest].up) + ' up';
  });
  chart.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); readout.textContent = 'Top of the chart: ' + speed(top); });
  return el('figure', { class: 'speed-fig' }, chart,
    el('figcaption', { class: 'row between gap8' },
      el('span', { class: 'row gap12' },
        el('span', { class: 'small key' }, el('i', { class: 'k-down' }), 'Download'),
        el('span', { class: 'small key' }, el('i', { class: 'k-up' }), 'Upload'),
        limit ? el('span', { class: 'small key' }, el('i', { class: 'k-limit' }), 'Limit') : null),
      readout));
}

// One download on the Downloads page, with its pause and move buttons.
// Other shared copies found for a stuck book download, by its hash; kept while the list redraws.
const otherCopies = new Map();
function otherCopiesBox(torrent, reload) {
  const got = otherCopies.get(torrent.hash);
  if (!got) return null;
  if (got.loading) return el('p', { class: 'small dim', role: 'status', text: 'Looking for other copies of this book that someone is sharing…' });
  if (got.error) return el('p', { class: 'small bad', role: 'status', text: got.error });
  const size = (bytes) => (bytes > 1073741824 ? (bytes / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(bytes / 1048576)) + ' MB');
  return el('div', { class: 'stack', style: 'gap:6px;margin-top:8px' },
    el('p', { class: 'small dim', style: 'margin:0', text: got.others.length ? 'Shared copies of "' + got.looked_for + '", the best first. Using one deletes this download and its unfinished files.'
      : 'Nobody is sharing another copy of "' + got.looked_for + '" right now. It is looked for again by itself half an hour after the sharers went.' }),
    got.others.map((other) => el('div', { class: 'row between gap8' },
      el('span', { class: 'small', style: 'min-width:0;flex:1 1 240px' }, el('strong', { text: other.title }),
        el('span', { class: 'dim', text: ' · ' + [other.format || '?', other.size ? size(other.size) : '',
            other.seeders + (other.seeders === 1 ? ' person' : ' people') + ' sharing', other.indexer].filter(Boolean).join(' · ') })),
      el('button', { class: 'btn sm pri', type: 'button', text: 'Use this copy', 'aria-label': 'Use this copy instead: ' + other.title, onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        try {
          await api('POST', '/api/media/torrents/' + torrent.hash + '/swap', other);
          otherCopies.delete(torrent.hash);
          toast('Downloading "' + other.title + '" instead.');
          Tracker.follow('book', other.title);
        } catch (err) { if (!(err instanceof Stale)) oops(err); }
        ev.currentTarget.blur();
        reload();
      } }))),
    el('div', {}, el('button', { class: 'btn sm', type: 'button', text: 'Close', onclick: (ev) => { otherCopies.delete(torrent.hash); ev.currentTarget.blur(); reload(); } })));
}

// Some indexers send names with HTML escapes in them ("Club&#039;s"); shown as the characters they stand for.
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
// &#039; (decimal), &#x27; (hex) or &amp; (named): one regex handles all three
const unescapeName = (text) => String(text || '').replace(/&(#x[0-9a-f]+|#[0-9]+|amp|lt|gt|quot|apos);/gi, (whole, code) =>
  code[0] === '#' ? String.fromCodePoint(code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)) : ENTITIES[code.toLowerCase()]);

function torrentRow(torrent, listing, reload) {
  torrent = Object.assign({}, torrent, { title: unescapeName(torrent.title), name: unescapeName(torrent.name) });
  const canChange = torrent.type === 'Book' ? listing.can_change_books : listing.can_change;
  const act = (action) => async (ev) => {
    const btn = ev.currentTarget;
    btn.disabled = true;
    try { await api('POST', '/api/media/torrents/' + torrent.hash + '/' + action); } catch (err) { if (!(err instanceof Stale)) oops(err); }
    btn.blur();
    reload();
  };
  const makeButton = (text, action, label) => el('button', { class: 'btn sm', type: 'button', text, 'aria-label': label + ' ' + torrent.title, title: label, onclick: act(action) });
  const mins = (at) => Math.max(0, Math.round((at * 1000 - Date.now()) / 60000));
  const facts = [torrent.progress + '%', gb(torrent.size), !torrent.done && !torrent.paused && torrent.speed ? speed(torrent.speed) : '',
      !torrent.done && !torrent.paused && torrent.up_speed ? speed(torrent.up_speed) + ' up' : '',
    !torrent.done && !torrent.paused && torrent.eta ? timeLeft(torrent.eta) + ' left' : '',
    !torrent.done ? torrent.seeds + (torrent.seeds === 1 ? ' person' : ' people') + ' sharing' : '', torrent.position ? 'number ' + torrent.position + ' in line' : '',
    torrent.waiting_seed && torrent.checked ? 'last checked ' + Math.max(0, -mins(torrent.checked)) + ' min ago' : '',
    torrent.waiting_seed && torrent.next_check ? 'next check in ' + mins(torrent.next_check) + ' min' : '',
    torrent.swap_at ? (mins(torrent.swap_at) >= 90 ? 'another version is looked for in about ' + Math.round(mins(torrent.swap_at) / 60) + ' hours if nobody shares it'
      : 'another version is looked for in ' + Math.max(1, mins(torrent.swap_at)) + ' min if nobody shares it') : '',
    torrent.requested_by ? 'requested by ' + torrent.requested_by : ''];
  return el('div', { class: 'line torrent', style: 'display:block' },
    el('div', { class: 'row between gap8' },
      el('div', { class: 'row', style: 'gap:8px;min-width:0;flex:1 1 240px' }, el('span', { class: 'chip xs', text: torrent.type }),
        torrent.kind && torrent.id ? el('a', { href: '#/movies/' + torrent.kind + '/' + torrent.id, class: 'torrent-title', text: torrent.title, title: torrent.name })
          : el('span', { class: 'torrent-title', text: torrent.title, title: torrent.name })),
      el('span',
          { class: 'small ' + (torrent.trouble ? 'bad' : torrent.paused || torrent.waiting_seed || /Waiting for someone/.test(torrent.state) ? 'warn' : torrent.done ? 'ok' : ''),
          text: torrent.state })),
    torrent.done ? null : el('div', { style: 'margin:8px 0' }, bar(torrent.progress, torrent.progress + ' percent downloaded')),
    el('div', { class: 'small dim', text: facts.filter(Boolean).join(' · ') }),
    torrent.waiting_seed ? el('p', { class: 'small dim', style: 'margin:4px 0 0', text: 'Nobody is sharing this right now, so it is paused at the back of the line and the rest go ahead. '
      + 'It is checked every half hour and carries on by itself when someone shares it. Continue starts it now; Find a new copy looks for another copy someone is sharing.' }) : null,
    torrent.gave_up ? el('p', { class: 'small warn', style: 'margin:4px 0 0',
        text: "Couldn't find another copy someone is sharing (looked after half an hour, an hour and three hours), so it is paused. Press Find a new copy to try again later, or Continue to start it again." }) : null,
    otherCopiesBox(torrent, reload),
    canChange || listing.can_delete ? el('div', { class: 'row', style: 'gap:6px;margin-top:8px' },
      !canChange ? null : torrent.paused ? makeButton('Continue', 'resume', 'Continue') : makeButton('Pause', 'pause', 'Pause'),
      torrent.done || !canChange || torrent.missing ? null : [makeButton('⤒ First', 'top', 'Move to the front of the line:'),
          makeButton('↑', 'up', 'Move up:'), makeButton('↓', 'down', 'Move down:'), makeButton('⤓ Last', 'bottom', 'Move to the back of the line:')],
      // Books and graphic novels: look for another copy of the same book that someone is sharing.
      torrent.type === 'Book' && !torrent.done && !torrent.missing && canChange ? el('button', { class: 'btn sm', type: 'button',
          text: 'Find a new copy', 'aria-label': 'Find a new copy of ' + torrent.title, onclick: async (ev) => {
        ev.currentTarget.blur();
        otherCopies.set(torrent.hash, { loading: true });
        reload();
        try { const result = await api('GET', '/api/media/torrents/' + torrent.hash + '/others'); otherCopies.set(torrent.hash,
            result); } catch (err) { if (!(err instanceof Stale)) otherCopies.set(torrent.hash, { error: err.message }); }
        reload();
      } }) : null,
      torrent.missing && listing.can_delete ? el('button', { class: 'btn sm', type: 'button', text: 'Forget (files stay)',
          'aria-label': 'Forget ' + torrent.title + ', leaving its files', onclick: async (ev) => {
        ev.currentTarget.disabled = true;
        try { const result = await api('POST', '/api/media/torrents/forget', { hashes: [torrent.hash] }); toast(result.message); } catch (err) { if (!(err instanceof Stale)) oops(err); }
        ev.currentTarget.blur();
        reload();
      } }) : null,
      listing.can_delete ? el('button', { class: 'btn sm danger', type: 'button', text: 'Delete', 'aria-label': 'Delete ' + torrent.title + ' everywhere', onclick: async (ev) => {
        const show = torrent.kind === 'show' ? torrent.title.split(' · ')[0] : '';
        const what = torrent.kind === 'film' ? 'Delete "' + torrent.title + '" everywhere: the download, its files, and the film from the server and Jellyfin.'
          : show ? 'Delete the whole show "' + show + '" everywhere: this download, every episode already on the server, and the show from Jellyfin. It will not be looked for again.'
          : torrent.type === 'Book' ? 'Delete the download "' + torrent.title + '" and its files. A book already added to the library stays there; delete it from its page in Books.'
          : 'Delete "' + torrent.title + '" and its downloaded files.';
        const btn = ev.currentTarget;
        if (!(await ask(what + ' This cannot be undone.', { yes: 'Delete download', danger: true }))) return;
        btn.disabled = true;
        try { const result = await api('DELETE', '/api/media/torrents/' + torrent.hash); toast(result.message); } catch (err) { if (!(err instanceof Stale)) oops(err); }
        btn.blur();  // the list is left alone while focus is in it
        reload();
      } }) : null) : null);
}

// The Request button, and for a show, which seasons to get.
function requestControls(kind, result) {
  const box = el('div', { class: 'stack gap6' });
  let mode = 'all';
  const picked = new Set();
  const seasons = el('div', { class: 'row gap6', hidden: true }, (result.seasons || []).map((season) =>
    el('button', { class: 'chip xs', type: 'button', 'aria-pressed': 'false', text: 'S' + season.number, 'aria-label': 'Season ' + season.number, onclick: (event) => {
      if (picked.has(season.number)) picked.delete(season.number); else picked.add(season.number);
      event.target.setAttribute('aria-pressed', String(picked.has(season.number)));
      ready();
    } })));
  // "Pick seasons" with none picked would add the show and download nothing: Request waits for a season.
  const ready = () => { send.disabled = mode === 'pick' && !picked.size; send.title = send.disabled ? 'Pick at least one season' : ''; };
  const send = el('button', { class: 'btn sm pri', type: 'button', text: 'Request', 'aria-label': 'Request ' + result.title, onclick: async () => {
    send.disabled = true;
    try {
      const added = await api('POST', '/api/media/request', { kind, id: kind === 'film' ? result.tmdb : result.tvdb, seasons: mode, picked: Array.from(picked) });
      if (added && added.id && !(added.already && added.downloaded)) Tracker.follow(kind, added.id);
      fill(box, el('div', { class: 'small ok', role: 'status' }, added && added.already ? 'Already on the list. ' : 'Requested. ',
        added && added.id ? el('a', { href: '#/movies/' + kind + '/' + added.id, text: added.already ? 'See where it is up to' : 'Watch the search happen' }) : null));
    } catch (err) { send.disabled = false; oops(err); }
  } });
  if (kind === 'show') {
    box.append(el('div', { class: 'row gap6', role: 'group', 'aria-label': 'Which seasons' }, [['all', 'Whole series'], ['latest', 'Latest season'], ['pick', 'Pick seasons']].map(([key, label]) =>
      el('button', { class: 'chip xs', type: 'button', 'aria-pressed': String(key === mode), text: label, onclick: (event) => {
        mode = key; event.target.parentNode.querySelectorAll('button').forEach((button) => button.setAttribute('aria-pressed', String(button === event.target))); seasons.hidden = key !== 'pick'; ready();
      } }))), seasons);
  }
  box.append(send);
  return box;
}

// Admin, Hub: whether the film and TV services answer, and the button that connects them.
function mediaCard(reload) {
  const body = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: 'Checking the services…' }));
  const results = el('div', { class: 'list' });
  async function draw() {
    const status = await api('GET', '/api/admin/media/status');
    const line = (item) => el('div', { class: 'row between' }, el('span', { text: item.label }),
      !item.configured ? el('span', { class: 'dim', text: 'Not set up' }) : el('span', { class: item.ok ? 'ok' : 'warn',
          text: item.ok ? 'Connected' + (item.version ? ' · ' + item.version : '') : 'Not reachable · ' + (item.error || '') }));
    fill(body, el('div', { class: 'list' }, line(status.radarr), line(status.sonarr), line(status.bazarr), line(status.jellyfin),
      el('div', { class: 'row between' }, el('span', { text: 'VPN for torrents' }), el('span', { class: status.vpn.ok ? 'ok' : /not set up/i.test(status.vpn.message) ? 'dim' : 'warn', text: status.vpn.message }))));
  }
  const go = el('button', { class: 'btn pri', type: 'button', text: 'Connect everything', onclick: async () => {
    go.disabled = true; go.textContent = 'Connecting…';
    try {
      const result = await api('POST', '/api/admin/media/connect');
      fill(results, ...result.steps.map((step) => el('div', { class: 'row between' }, el('span', { text: step.step }), el('span',
          { class: 'small ' + (step.ok ? 'ok' : 'warn'), text: step.message }))));
      draw().catch(oops);
    } catch (err) { oops(err); }
    go.disabled = false; go.textContent = 'Connect everything';
  } });
  draw().catch((err) => fill(body, el('p', { class: 'small bad', text: err.message })));
  return el('section', { class: 'panel cut' }, head('Films and TV', el('span', { class: 'small dim', text: 'Radarr, Sonarr, Bazarr, Jellyfin and the VPN' })),
    body,
    el('p', { class: 'small dim',
        text: 'Connect everything links Radarr and Sonarr to Prowlarr and qBittorrent, gives them their folders and the household quality (2160p first, then 1080p, never lower, never remux), sets up English subtitles in Bazarr, and adds the libraries to a Jellyfin started from this project. Anything already in place is left alone, so it is safe to press again.' }),
    el('div', { class: 'row' }, go), results);
}

// ------------------------------------------------------------------ home

// The Scope, the design's showpiece on Home: today's visual (or the one an admin pinned), with its name and,
// for a visual that has them, a switch for its modes in the header.
function setPiece(look) {
  const name = el('span', { text: '' });
  const modes = el('span', { class: 'seg mini', role: 'group', hidden: true });
  let frame = null;
  frame = visualFrame(look.scene === 'daily' ? '' : look.scene, (visual) => {
    name.textContent = visual.name || '';
    const list = Array.isArray(visual.modes) ? visual.modes : [];
    modes.hidden = !list.length;
    modes.setAttribute('aria-label', (visual.name || 'Visual') + ' view');
    fill(modes, list.map(([id, label]) => el('button', { type: 'button', 'aria-pressed': String(id === visual.mode), text: label,
      onclick: () => frame.contentWindow.postMessage({ type: 'hub-mode', mode: id }, '*') })));
  });
  return el('div', { class: 'dossier holo' },
    el('div', { class: 'cell dhead' }, el('span', { text: look.piece.title }), el('span', { class: 'dim', text: look.piece.state })),
    el('div', { class: 'cell dhead' }, name, modes),
    el('div', { class: 'cell', style: 'grid-column:1/-1;line-height:0' }, frame));
}

async function pageHome() {
  const home = await api('GET', '/api/home');
  // Films and shows join "This week at home" once Jellyfin is connected; until then an admin gets the reminder at the foot.
  const filmsNote = !appState.media.jellyfin && isAdmin() ? el('section', { class: 'panel cut' }, head('Films and TV', el('a', { class: 'btn sm', href: '#/admin', text: 'Open Admin' })),
    el('p', { class: 'small dim', text: 'Films and shows join the week here once Jellyfin is connected under Admin.' })) : null;
  const bookCard = (book) => el('div', { class: 'book' },
    el('a', Object.assign({ class: 'cover' + (book.has_cover ? ' has-img' : '') + titleSize(book.title), title: book.title, href: '#/book/' + book.id,
        style: '--cv:' + coverColor(book.title) + (book.has_cover ? ';background-image:url(' + coverUrl(book) + ')' : '') }, jacket(book)),
      el('span', { class: 'fmt', text: book.formats.includes('EPUB') ? 'EPUB' : (book.formats[0] || '') }), el('span', { class: 't', text: book.title }), jacketAuthor(book)),
    el('div', { class: 'small dim', text: book.author }),
    el('div', { class: 'small', text: dayWord(book.added) }));
  const books = home.books.map(bookCard);
  // News from the watchlist: shown only when something new has turned up since the last visit to it.
  const watchNews = el('section', { class: 'panel cut', hidden: true });
  if (!isGuest()) {
    api('GET', '/api/watchlist').then((data) => {
      const fresh = data.items.flatMap((item) => (item.found || []).filter((hit) => hit.new).map((hit) => ({ x: item, f: hit })));
      if (!fresh.length) return;
      fill(watchNews, head('News from your watchlist', el('a', { class: 'btn sm', href: '#/watchlist', text: 'Open the watchlist' })),
        el('div', { class: 'list' }, fresh.slice(0, 5).map(({ x: watched, f: hit }) => el('div', { class: 'row between gap8' },
          el('span', { text: hit.title + (watched.kind === 'author' ? ' · ' + watched.value : '') }), el('span', { class: 'small ' + (hit.coming ? 'warn' : 'dim'), text: hit.words })))));
      watchNews.hidden = false;
    }).catch(() => {});
  }
  setMain(
    pageHead('Welcome home', 'Everything on the family server, newest first.'),
    setPiece(appState.look),
    watchNews,
    thisWeek(home, books, bookCard),
    filmsNote);
}

// "Today", "Yesterday", "Saturday", then a date: when something arrived, the way you would say it at home.
function dayWord(iso) {
  if (!iso) return '';
  const day = new Date(iso.slice(0, 10) + 'T00:00:00'), today = new Date(); today.setHours(0, 0, 0, 0);
  const days = Math.round((today - day) / 86400000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return day.toLocaleDateString(undefined, { weekday: 'long' });
  return niceDate(iso.slice(0, 10));
}

// Home under the visual: this week at home. Your book to carry on, the week in one line, and what arrived, books and
// (once Jellyfin is connected) films and shows, newest first. A quiet week says so and shows the most recent instead.
function thisWeek(home, latestBooks, bookCard) {
  const week = home.week;
  const mine = week.mine;
  const reel = el('div', { class: 'reel' }, week.added.map(bookCard));
  const facts = el('p', { class: 'week-facts', role: 'status' });
  const counts = { added: week.added.length, films: 0, coming: 0 };
  // The week in one line, leaving out what did not happen ("0 books added" says nothing); the first word gets a capital.
  const drawFacts = () => {
    const parts = [
      counts.added ? plural(counts.added, 'book') + ' added' : null,
      counts.films ? plural(counts.films, 'film or show', 'films and shows') + ' ready to watch' : null,
      week.family_finished ? 'the family finished ' + plural(week.family_finished, 'book') : null,
      counts.coming ? el('a', { href: '#/downloads', text: counts.coming + ' on the way' }) : null,
    ].filter(Boolean);
    if (!parts.length) parts.push(week.family_finished === null ? 'A quiet week so far' : 'A quiet week so far: nothing added or finished yet');
    if (typeof parts[0] === 'string') parts[0] = parts[0][0].toUpperCase() + parts[0].slice(1);
    fill(facts, ...parts.flatMap((part, index) => (index ? [' · ', part] : [part])));
  };
  drawFacts();
  const quiet = el('div', { class: 'stack gap8' }, el('p', { class: 'small dim', text: 'Nothing new since ' + dayWord(week.since) + '. The most recent:' }),
    latestBooks.length ? el('div', { class: 'reel' }, latestBooks) : el('p', { class: 'small dim', text: 'No books in the library yet.' }));
  const showQuiet = () => { reel.hidden = !reel.childElementCount; quiet.hidden = !!reel.childElementCount; };
  showQuiet();
  if (appState.media.jellyfin && !isGuest()) {
    api('GET', '/api/media/latest').then((data) => {
      const fresh = data.items.filter((item) => (item.added || '').slice(0, 10) >= week.since);
      counts.films = fresh.length; drawFacts();
      reel.prepend(...fresh.map((item) => posterCard(Object.assign({}, item, { id: null }), el('div', { class: 'small', text: dayWord(item.added) }))));
      showQuiet();
    }).catch(() => { /* the books still show */ });
  }
  if (seesDownloads() && appState.media.downloads) {
    api('GET', '/api/media/torrents').then((data) => { counts.coming = data.torrents.filter((item) => !item.done && !item.missing).length; drawFacts(); })
      .catch(() => { /* the line just leaves it out */ });
  }
  let carry = null;
  if (mine && mine.reading) {
    const book = mine.reading;
    carry = el('div', { class: 'week-carry' },
      el('span', { class: 'lab', text: 'Carry on reading' }),
      el('strong', { class: 'fs-lg', text: book.title }),
      el('span', { class: 'small dim', text: [book.author, book.device ? 'on ' + book.device : '', book.updated ? ago(book.updated).toLowerCase() : ''].filter(Boolean).join(' · ') }),
      bar(book.percent, book.percent + ' percent read'),
      book.id ? el('a', { class: 'btn sm pri', href: '#/book/' + book.id, text: 'Open the book' })
        : el('span', { class: 'small dim', text: 'Read outside the family library' }));
  } else if (mine) {
    carry = el('div', { class: 'week-carry' }, el('span', { class: 'lab', text: 'Carry on reading' }),
      el('p', { class: 'small dim', text: 'Nothing on the go right now.' }), el('a', { class: 'btn sm', href: '#/library', text: 'Find something in the library' }));
  }
  const range = niceDate(week.since).replace(/\s\d{4}$/, '') + ' to today';
  return el('section', { class: 'panel cut week' },
    head('This week at home', el('span', { class: 'small dim', text: range }), el('a', { class: 'btn sm', href: '#/library', text: 'Open books' })),
    el('div', { class: 'week-top' + (carry ? '' : ' solo') }, carry, el('div', { class: 'stack gap8' }, facts,
      mine && mine.finished ? el('p', { class: 'small dim', text: 'You finished ' + plural(mine.finished, 'book') + ' this week.' }) : null)),
    reel, quiet);
}

// A section that is not built yet. Says so plainly, with no made-up content.
function pageSoon() {
  const page = location.hash.replace(/^#\/?/, '').split('/')[0];
  const what = { photos: ['Photos', 'The family photo albums, once the home server has a photo service.'],
    files: ['Files', 'Shared folders on the home server.'] }[page] || ['Coming soon', ''];
  setMain(pageHead(what[0], what[1]),
    el('section', { class: 'panel cut soon' }, head('Coming soon'),
      el('p', { text: 'This room of the house is not built yet, so there is nothing here to set up or change.' })));
}

// The household's password vault (Vaultwarden, guide 22). Family Hub only points the way: the vault has its own
// accounts and master passwords, and Family Hub never sees inside it.
function pagePasswords() {
  const link = seesVault() ? appState.vault : '';
  const intro = 'One vault for the household: logins, cards and notes. Each person has their own account, and what you share sits in one shared collection.';
  if (!link) {
    setMain(pageHead('Passwords', intro),
      el('section', { class: 'panel cut soon' }, head('Not set up yet'),
        el('p', {}, isAdmin() ? 'The vault has no address yet. ' : 'An admin has not set the vault up yet. ',
          guide('22-passwords.md', 'Guide 22'), ' has the steps: start the vault on the server, give it its https address through Tailscale, then save that address under Admin, Hub, Connections, Passwords.')));
    return;
  }
  const copy = el('button', { class: 'btn sm', type: 'button', text: 'Copy the address', onclick: async () => {
    try { await navigator.clipboard.writeText(link); toast('Copied. Paste it into the Bitwarden app as the server address.'); }
    catch (err) { toast('Could not copy. Press and hold the address to copy it.'); }
  } });
  setMain(pageHead('Passwords', intro),
    el('section', { class: 'panel cut' }, head('The vault', el('a', { class: 'btn sm pri', href: link, target: '_blank', rel: 'noopener', text: 'Open the vault' })),
      el('p', { class: 'small dim', text: 'It opens in a new tab and asks for your own vault email and master password, not your Family Hub passcode. Tailscale has to be switched on, at home as well as away.' }),
      el('div', { class: 'row between gap8' }, el('strong', { style: 'overflow-wrap:anywhere', text: link }), copy)),
    el('section', { class: 'panel cut' }, head('On your devices'),
      el('p', { class: 'small dim', text: 'Day to day you use the Bitwarden app or browser add-on, which fills passwords in for you. Set each one up once:' }),
      el('ol', { class: 'kd-steps small' },
        el('li', { text: 'Switch Tailscale on, on that device.' }),
        el('li', { text: 'Firefox or Chrome: add the Bitwarden add-on. iPad, iPhone or Android: install the Bitwarden app.' }),
        el('li', { text: 'Before signing in, choose Self-hosted (under "Logging in on" or "Accessing") and paste the address above as the server address.' }),
        el('li', { text: 'Sign in with your vault email and master password.' })),
      el('p', { class: 'small dim' }, 'Passwords already on a device keep working with Tailscale off; it is only needed to fetch changes and save new ones. ',
        guide('22-passwords.md', 'Guide 22'), ' has every step, for each device.')));
}

// ----------------------------------------------------------------- printer
// The household's 3D printer (printer.py, guide 23): its camera, and what it says about the print on its bed.
// A page for looking: Family Hub cannot start, pause or stop a print, so there are no buttons that would.
const PRINTER_WORDS = { printing: 'Printing', preparing: 'Getting ready', paused: 'Paused', problem: 'Stopped, needs a hand',
    finished: 'Finished', idle: 'Idle', off: "Can't be reached" };
const clockTime = (secs) => new Date(secs * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).toLowerCase();
function dayAndTime(secs) {
  const then = new Date(secs * 1000), start = new Date(); start.setHours(0, 0, 0, 0);
  const days = Math.round((start - new Date(then).setHours(0, 0, 0, 0)) / 86400000);
  const day = days === 0 ? 'today' : days === 1 ? 'yesterday' : then.toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' });
  return day + ' at ' + clockTime(secs);
}
const hoursAndMinutes = (minutes) => (minutes >= 60 ? Math.floor(minutes / 60) + ' hr ' : '') + (minutes % 60) + ' min';
function svgNode(tag, attrs, ...kids) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  node.append(...kids);
  return node;
}
// A spool seen from the side: the more filament is left, the fuller it is drawn. Its colour is the filament's own.
function spoolPicture(colour, left) {
  const wound = colour ? svgNode('circle', { cx: 20, cy: 20, r: 6 + 11 * (left === null ? 0.6 : left / 100), fill: colour }) : '';
  return svgNode('svg', { class: 'pr-spool', viewBox: '0 0 40 40', 'aria-hidden': 'true' },
    svgNode('circle', { class: 'rim', cx: 20, cy: 20, r: 18.5 }), wound, svgNode('circle', { class: 'hub', cx: 20, cy: 20, r: 5 }));
}

// The camera: live video where the browser plays it, a still picture every few seconds where it does not (an iPhone).
// Video holds a line open to the server for as long as it shows, so it is let go when the page or the tab is left.
function printerCamera(gen) {
  const gone = el('div', { class: 'gone' });
  const node = el('figure', { class: 'pr-cam', 'data-mode': 'wait' },
    el('span', { class: 'live' }, el('i', { 'aria-hidden': 'true' }), 'Live'),
    el('button', { class: 'btn sm full', type: 'button', text: 'Full screen', onclick: () => {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (node.requestFullscreen) node.requestFullscreen().catch(() => {});
      else if (video && video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    } }), gone);
  let mode = 'none', video = null, still = null, timer = null, wanted = false;
  const clear = () => {
    clearTimeout(timer);
    if (video) { video.removeAttribute('src'); video.load(); video.remove(); video = null; }
    if (still) { still.remove(); still = null; }
    mode = 'none';
  };
  const say = (words, more) => { fill(gone, el('p', {}, el('strong', { text: words })), more ? el('p', { class: 'small', text: more }) : null); node.dataset.mode = 'gone'; };
  const stills = () => {
    clear(); mode = 'stills';
    still = el('img', { alt: 'The print bed, a new picture every few seconds' }); node.prepend(still);
    let failed = 0;
    const next = () => {
      if (gen !== routeGen || mode !== 'stills') return;
      const shot = new Image();
      shot.onload = () => { if (mode !== 'stills' || !still) return; failed = 0; still.src = shot.src; node.dataset.mode = 'stills'; timer = setTimeout(next, 3000); };
      shot.onerror = () => {
        if (mode !== 'stills') return;
        if (++failed >= 2) say('The camera is not sending a picture.', isAdmin()
          ? 'Check its converter is running on the server (docker compose --profile printer up -d) and that LAN Only Liveview is switched on at the printer. Guide 23 has the steps.'
          : 'The rest of the page still works. An admin can check the camera.');
        timer = setTimeout(next, failed >= 2 ? 15000 : 3000);
      };
      shot.src = '/api/printer/snapshot.jpg?t=' + Date.now();
    };
    next();
  };
  const start = () => {
    clear(); mode = 'video'; node.dataset.mode = 'wait';
    video = el('video', { autoplay: true, playsinline: true, 'aria-label': 'The print bed, live' });
    video.muted = true;
    video.addEventListener('playing', () => { clearTimeout(timer); node.dataset.mode = 'video'; });
    // Live video never has "enough" loaded for the browser to start it by itself, so it is started as soon as it can play.
    video.addEventListener('canplay', () => { if (video && video.paused) video.play().catch(() => {}); });
    // ...and it is kept live: if the picture has fallen more than a few seconds behind what has arrived, skip ahead.
    video.addEventListener('timeupdate', () => {
      if (!video || !video.buffered.length) return;
      const newest = video.buffered.end(video.buffered.length - 1);
      if (newest - video.currentTime > 4) video.currentTime = newest - 0.5;
    });
    video.addEventListener('error', stills);
    video.addEventListener('ended', stills);
    timer = setTimeout(() => { if (mode === 'video' && node.dataset.mode !== 'video') stills(); }, 10000);
    video.src = '/api/printer/camera.mp4?t=' + Date.now();
    node.prepend(video);
  };
  const tabChanged = () => { if (document.hidden) clear(); else if (wanted && mode === 'none') start(); };
  document.addEventListener('visibilitychange', tabChanged);
  return {
    node,
    // on: the printer is in touch and has a camera. why: what to say when it is not.
    show(on, why, more) {
      wanted = on;
      if (!on) { clear(); say(why, more); } else if (mode === 'none' && !document.hidden) start();
    },
    stop() { wanted = false; clear(); document.removeEventListener('visibilitychange', tabChanged); },
  };
}

// The layer rule beside the picture: a ruler marked in layers, filled as far as the print has got.
function drawLayerRule(rule, job, state) {
  const total = job && job.layers ? job.layers : 0;
  if (!total) { fill(rule); rule.removeAttribute('aria-label'); rule.hidden = true; return; }
  rule.hidden = false;
  const layer = Math.min(job.layer, total);
  const minor = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000].find((step) => total / step <= 40) || 5000;
  rule.style.setProperty('--minor', 'calc(100% * ' + minor + ' / ' + total + ')');
  rule.style.setProperty('--major', 'calc(100% * ' + minor * 5 + ' / ' + total + ')');
  rule.style.setProperty('--p', layer / total);
  rule.setAttribute('aria-label', 'Layer ' + layer + ' of ' + total);
  const ticks = [];
  for (let at = minor * 5; at < total; at += minor * 5) {
    if (Math.abs(at - layer) / total < 0.045) continue;  // the marker is sitting on this number
    ticks.push(el('span', { class: 'tick', style: '--at:' + at / total, text: at }));
  }
  fill(rule, el('span', { class: 'cap', text: 'Layer' }), el('div', { class: 'stick' }), el('i', { class: 'done' }), ticks,
    state === 'off' ? null : el('div', { class: 'mark' }, el('b', { text: layer })));
}

async function pagePrinter() {
  if (!appState.printer) {
    setMain(pageHead('Printer', "The household's 3D printer: its camera, and how the print on its bed is getting on."),
      el('section', { class: 'panel cut soon' }, head('Not set up yet'),
        el('p', {}, isAdmin() ? 'Family Hub has not been told where the printer is. ' : 'An admin has not set the printer up yet. ',
          guide('23-3d-printer.md', 'Guide 23'), ' has the steps: read the access code off the printer\'s screen, save it under Admin, Hub, Connections, 3D printer, then start the camera on the server.'),
        isAdmin() ? el('a', { class: 'btn pri', href: '#/admin', text: 'Open Admin' }) : null));
    return;
  }
  const gen = routeGen;
  const word = el('strong', { role: 'status' });
  const heard = el('span');
  const camera = printerCamera(gen);
  const rule = el('div', { class: 'pr-rule', role: 'img', hidden: true });
  const tell = el('div', { class: 'pr-tell' });
  const heatBox = el('section', { class: 'panel cut' }), spoolBox = el('section', { class: 'panel cut' }), aboutBox = el('section', { class: 'panel cut' });
  setMain(el('div', { class: 'col gap8' }, el('h1', { class: 'glow', text: 'Printer' }),
      el('p', { class: 'pr-line dim' }, el('span', { class: 'dot', 'aria-hidden': 'true' }), word, heard)),
    el('div', { class: 'pr-stage' }, el('div', { class: 'pr-view' }, camera.node, rule), tell),
    el('div', { class: 'pr-cols' }, heatBox, spoolBox, aboutBox));

  let drawn = '';
  const draw = (s) => {
    const state = s.state;
    main().dataset.printer = state;
    if (word.textContent !== PRINTER_WORDS[state]) word.textContent = PRINTER_WORDS[state];
    heard.textContent = s.in_touch ? 'heard from ' + (s.heard < 2 ? 'just now' : s.heard + ' seconds ago')
      : s.heard_at ? 'last heard from ' + dayAndTime(s.heard_at) : 'not heard from yet';
    const lost = s.error || 'Family Hub has lost touch with the printer. It may be switched off, or its address on the home network has changed.';
    if (!s.in_touch) camera.show(false, "The printer can't be reached.", lost);
    else if (!s.camera) camera.show(false, 'The camera is not set up.', 'An admin can add it under Admin, Hub, Connections, 3D printer.');
    else camera.show(true);
    const same = JSON.stringify(Object.assign({}, s, { heard: 0 }));
    if (same === drawn) return;
    drawn = same;

    const job = s.job;
    drawLayerRule(rule, job, state);
    const facts = [];
    const fact = (name, ...value) => facts.push(el('dt', { text: name }), el('dd', {}, ...value));
    if (job) {
      fact('File', job.file);
      if (job.started) fact('Started', dayAndTime(job.started));
      fact('Progress', el('span', { class: 'pr-prog' }, el('b', { text: job.percent + '%' }), bar(job.percent, job.percent + '% printed')));
      const left = job.minutes_left ? hoursAndMinutes(job.minutes_left) : '';
      fact('Finish time', state === 'finished' ? (job.finished ? dayAndTime(job.finished) : 'done')
        : state === 'paused' || state === 'problem' ? 'on hold' + (left ? ', ' + left + ' of printing left' : '')
        : state === 'off' ? 'not known'
        : job.finish ? 'around ' + clockTime(job.finish) + ', in ' + left : 'not known yet');
      if (job.layers) fact('Layer', Math.min(job.layer, job.layers) + ' of ' + job.layers);
      if (s.nozzle) fact('Nozzle', s.nozzle + ' mm');
      if (s.speed) fact('Speed', s.speed);
    }
    const codes = (s.problems || []).join(', ');
    const note = state === 'off' ? ''  // the picture's place already says so
      : state === 'problem' ? (codes ? 'The printer reports a problem (' + codes + '). Its screen says what to do.' : "The print stopped before it finished. The printer's screen says why.")
      : state === 'paused' ? "The print is paused. Press Resume on the printer's screen to carry on."
      : !job ? 'Nothing is printing.' : '';
    fill(tell, facts.length ? el('dl', { class: 'pr-facts' }, facts) : null, note ? el('p', { class: 'note', text: note }) : null);

    const heatRows = (s.heat || []).map((row) => el('tr', {}, el('th', { scope: 'row', text: row.part }),
      el('td', { class: 'num' }, el('b', { text: row.now + '°' })),
      el('td', { class: 'num' }, row.target === null ? el('span', { class: 'dim', text: 'not heated' }) : row.target ? row.target + '°' : el('span', { class: 'dim', text: 'off' }))));
    fill(heatBox, head('Heat'), heatRows.length
      ? el('table', {}, el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Part' }), el('th', { scope: 'col', class: 'num', text: 'Now' }), el('th', { scope: 'col', class: 'num', text: 'Set to' }))),
          el('tbody', {}, heatRows))
      : el('p', { class: 'small dim', text: 'The printer has not said yet.' }));

    const spoolRows = (s.spools || []).map((spool) => spool.empty
      ? el('div', { class: 'empty' }, spoolPicture('', 0), el('span', { class: 'pr-slot' }, el('span', { text: 'Empty' }), el('span', { class: 'small', text: 'Slot ' + spool.slot })))
      : el('div', {}, spoolPicture(spool.colour, spool.left), el('span', { class: 'pr-slot' }, el('span', { text: spool.kind }),
          el('span', { class: 'small', text: (spool.slot === 'Outside' ? 'Outside spool' : 'Slot ' + spool.slot) + (spool.left === null ? '' : ' · about ' + spool.left + '% left') })),
          spool.using ? el('span', { class: 'tag on', text: 'In use' }) : null));
    fill(spoolBox, head('Filament'), spoolRows.length ? el('div', { class: 'list' }, spoolRows) : el('p', { class: 'small dim', text: 'The printer has not said what is loaded.' }));

    const about = [];
    const add = (name, value) => about.push(el('dt', { text: name }), el('dd', { text: value }));
    if (s.fan !== null && s.fan !== undefined) add('Part fan', s.fan + '%');
    if (s.light !== null && s.light !== undefined) add('Light', s.light ? 'On' : 'Off');
    if (s.wifi) add('Wi-Fi', s.wifi);
    if (s.address) add('Address', s.address);
    fill(aboutBox, head('The printer'),
      el('p', { class: 'pr-ok' + (codes || state === 'off' ? ' bad' : '') }, el('span', { class: 'dot', 'aria-hidden': 'true' }),
        state === 'off' ? 'No word from the printer.' : codes ? 'Problem reported: ' + codes : 'No problems reported.'),
      el('dl', { class: 'pr-facts' }, about));
  };
  const look = async () => {
    try { draw(await api('GET', '/api/printer')); } catch (err) {
      if (err instanceof Stale) return;
      draw({ state: 'off', in_touch: false, error: err.message, heat: [], spools: [], problems: [] });
    }
  };
  await look();
  const timer = setInterval(() => {
    if (gen !== routeGen) { clearInterval(timer); camera.stop(); return; }
    if (!document.hidden) look();
  }, 3000);
}

// ----------------------------------------------------------------- setup

function pageSetup() {
  const name = el('input', { type: 'text', autocomplete: 'off' });
  const pass = el('input', { type: 'password', autocomplete: 'new-password' });
  setMain(el('form', { class: 'panel cut narrow', onsubmit: async (event) => {
    event.preventDefault();
    try { await api('POST', '/api/setup', { name: name.value, passcode: pass.value }); goHome(); } catch (err) { oops(err); }
  } },
    el('h1', { class: 'glow', text: 'Welcome to Family Hub' }),
    el('p', { class: 'dim', text: 'Create the first profile. It will be an admin, so it can add the rest of the family afterwards.' }),
    field('Your name', name, 'wide'), field('Passcode (4 or more characters)', pass, 'wide'),
    el('button', { class: 'btn pri', type: 'submit', text: 'Create admin profile' })));
}

// -------------------------------------------------------------- profiles

const TONES = ['var(--accent)', 'var(--accent3)', 'var(--accent2)'];
function pageProfiles() {
  const panel = el('div', { class: 'narrow' });
  let chosen = null;
  async function enter(body) {
    try { await api('POST', '/api/login', body); goHome(); return true; } catch (err) { oops(err); return false; }
  }
  function ask(profile, door) {
    if (chosen) chosen.setAttribute('aria-pressed', 'false');
    chosen = door; door.setAttribute('aria-pressed', 'true');
    const pass = el('input', { type: 'password', autocomplete: 'off', style: 'font:400 30px/1 var(--font-num);letter-spacing:.5em;min-height:52px' });
    const admins = appState.profiles.filter((admin) => admin.role === 'admin' && admin.id !== profile.id);
    const adminSel = el('select', {}, admins.map((admin) => el('option', { value: admin.id, text: admin.name })));
    const adminPass = el('input', { type: 'password', autocomplete: 'off' });
    const override = el('div', { class: 'stack', hidden: true },
      el('p', { class: 'small dim', text: 'An admin can open this profile with their own passcode.' }),
      el('div', { class: 'row end' }, field('Admin', adminSel), field('Admin passcode', adminPass),
        el('button', { class: 'btn', type: 'button', text: 'Open as admin',
            onclick: async () => { if (!await enter({ profile_id: profile.id, admin_id: Number(adminSel.value),
            admin_passcode: adminPass.value })) adminPass.select(); } })));
    // Cancel (or Escape) closes the box and puts focus back on the door that opened it.
    const cancel = () => { door.setAttribute('aria-pressed', 'false'); chosen = null; fill(panel); door.focus(); };
    fill(panel, el('form', { class: 'panel cut focus', 'aria-label': 'Enter passcode for ' + profile.name,
      onkeydown: (event) => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } },
      // A wrong passcode stays selected, so typing again replaces it.
      onsubmit: async (event) => { event.preventDefault(); if (!await enter({ profile_id: profile.id, passcode: pass.value })) pass.select(); } },
      head('Passcode for ' + profile.name, el('span', { class: 'small dim', text: 'Locked' })),
      field('Passcode', pass, 'wide'),
      el('div', { class: 'row' },
        el('button', { class: 'btn pri', type: 'submit', style: 'flex:1 1 140px', text: 'Unlock' }),
        el('button', { class: 'btn', type: 'button', style: 'flex:1 1 100px', text: 'Cancel', onclick: cancel })),
      admins.length ? el('div', { class: 'line between' }, el('span', { class: 'small dim grow', text: 'Forgotten it? An admin can open this profile or reset the passcode.' }),
        el('button', { type: 'button', class: 'btn line2', text: 'Admin override', onclick: () => { override.hidden = false; adminPass.focus(); } })) : null,
      override));
    pass.focus();
  }
  const doors = appState.profiles.map((profile, index) => {
    const own = appState.look.personal && appState.hues ? appState.hues[profile.id] : undefined;
    const door = el('button', { class: 'door', type: 'button', 'aria-pressed': 'false',
      style: own === undefined ? '--tone:' + TONES[index % TONES.length] : '--door-h:' + own, 'data-own': own === undefined ? null : '' },
      el('span', { class: 'glass glow', 'aria-hidden': 'true', text: profile.name[0].toUpperCase() }),
      el('span', { class: 'name', text: profile.name }),
      el('span', { class: 'tag' + (profile.role === 'admin' ? ' on' : ''), text: profile.role === 'admin' ? 'Admin' : 'Member' }),
      el('span', { class: 'small dim', text: profile.has_passcode ? 'Passcode on' : 'No passcode' }),
      appState.me && appState.me.id === profile.id ? el('span', { class: 'small here', text: 'In use now' }) : null,
      // Admins can always find new books, whatever their own switch says, so they are never "Reading only".
      profile.tracker_linked ? el('span', { class: 'small dim',
          text: 'Kindle tracking linked' }) : (profile.can_request || profile.role === 'admin' ? null : el('span', { class: 'small dim',
          text: 'Reading only' })));
    door.addEventListener('click', () => (profile.has_passcode ? ask(profile, door) : enter({ profile_id: profile.id })));
    return door;
  });
  if (appState.guest_enabled) doors.push(el('button', { class: 'door', type: 'button', style: '--tone:var(--dim)', onclick: () => enter({ guest: true }) },
    el('span', { class: 'glass', 'aria-hidden': 'true' }, icon('M8 8a4 4 0 1 0 8 0a4 4 0 1 0 -8 0M4 21c0-4 3.6-7 8-7s8 3 8 7')), el('span',
        { class: 'name', text: 'Guest' }), el('span', { class: 'tag', text: 'No passcode' }),
    el('span', { class: 'small dim', text: 'Browse and download books' }), el('span', { class: 'small dim', text: 'Nothing is tracked' })));
  if (isAdmin()) doors.push(el('a', { class: 'door add', href: '#/admin' }, el('span', { style: 'font:400 64px/1 var(--font-num)', 'aria-hidden': 'true', text: '+' }),
    el('span', { class: 'name', text: 'Add profile' }), el('span', { class: 'small', text: 'Admins only' })));

  setMain(
    el('div', { class: 'col center gap14' }, el('h1', { class: 'glow', text: "Who's here?" }),
      el('div', { class: 'rule', style: 'width:min(100%,420px)' }, starMark()),
      el('p', { class: 'dim', style: 'max-width:60ch', text: 'Everyone shares the family server. Each profile keeps its own reading, ratings, devices and requests.' })),
    el('div', { class: 'doors' }, doors), panel,
    appState.me && !isGuest() ? mySettings() : null,
    appState.me ? el('div', { class: 'row', style: 'justify-content:center' },
      el('button', { class: 'btn', type: 'button', text: 'Sign out of ' + appState.me.name, onclick: async () => { try { await api('POST',
          '/api/logout'); route(); } catch (err) { oops(err); } } })) : null);
}

function mySettings() {
  const save = (body, done) => api('PATCH', '/api/profiles/' + appState.me.id, body).then(() => { toast(done); route(); }).catch(oops);
  const pass = el('input', { type: 'password', autocomplete: 'new-password' });
  const sync = el('input', { type: 'password', autocomplete: 'new-password' });
  const token = el('input', { type: 'password', autocomplete: 'off', placeholder: appState.me.tracker_linked ? 'Saved. Paste a new key to replace it' : '' });
  const syncUrl = location.origin + '/kosync';
  // Your colour: only offered when an admin has switched on each person's own colour.
  const mine = ownHue();
  const colour = appState.look.personal ? el('div', { class: 'stack huepick' }, el('h3', { text: 'Your colour' }),
    el('p', { class: 'small dim', text: 'The hub shows in this colour while you are signed in, on any device. Others keep theirs.' }),
    el('div', { class: 'presets', role: 'group', 'aria-label': 'Your colour' },
      el('button', { type: 'button', 'aria-pressed': String(mine === null), onclick: () => save({ hue: null }, 'You see the household colour again.') },
        el('i', { style: '--sw:var(--accent2)' }), 'Household'),
      appState.look.accents.map((accent) => el('button', { type: 'button', 'aria-pressed': String(mine === accent.hue),
        onclick: () => save({ hue: accent.hue }, 'The hub is now ' + accent.name.toLowerCase() + ' for you.') },
        el('i', { style: '--sw:oklch(.68 .16 ' + accent.hue + ')' }), accent.name)))) : null;
  return el('section', { class: 'panel cut' },
    head('Settings for ' + appState.me.name),
    el('div', { class: 'list' }, colour,
      el('div', { class: 'stack' }, el('h3', { text: 'Passcode' }),
        el('div', { class: 'row end' }, field('New passcode (leave empty to remove)', pass),
          // An empty box removes the passcode, so say so before doing it rather than after.
          el('button', { class: 'btn', type: 'button', text: 'Save passcode', onclick: async () => {
            if (!pass.value && !(await ask('Remove your passcode? Anyone using this hub could then open your profile.', { yes: 'Remove passcode', danger: true }))) return;
            save({ passcode: pass.value }, pass.value ? 'Passcode saved.' : 'Passcode removed.');
          } }))),
      el('div', { class: 'stack' }, el('h3', { text: 'Reading app sync' }),
        el('p', { class: 'small dim',
            text: 'One password signs your reading apps in to your book catalogue and to progress sync. In Readest or KOReader choose a custom KOReader sync server and enter: server ' + syncUrl + ' · user name ' + appState.me.name + ' · the sync password you set here.' }),
        el('p', { class: 'small ' + (appState.me.sync_ready ? 'ok' : 'dim'), text: appState.me.sync_ready ? 'A sync password is set.' : 'No sync password yet.' }),
        el('div', { class: 'row end' }, field('Sync password', sync),
          el('button', { class: 'btn', type: 'button', text: 'Save sync password', onclick: () => save({ sync_password: sync.value }, 'Sync password saved.') }))),
      devicesBox(appState.me.id),
      goodreadsBox(appState.me.id),
      el('div', { class: 'stack' }, el('h3', { text: 'Kindle and other reading (experimental)' }),
        el('p', { class: 'small dim', text: 'Paste a Hardcover API key to pull in books marked as reading or read there, such as Kindle books passed along from Goodreads.' }),
        el('div', { class: 'row end' }, field('Hardcover API key', token),
          el('button', { class: 'btn', type: 'button', text: 'Save key', onclick: () => save({ hardcover_token: token.value }, 'Key saved.') }),
          appState.me.tracker_linked ? el('button', { class: 'btn', type: 'button', text: 'Remove key', onclick: () => save({ hardcover_token: '' }, 'Key removed.') }) : null))));
}

// A profile's Goodreads link. The link itself is only ever shown to its owner.
function goodreadsBox(profileId) {
  const box = el('div', { class: 'stack' }, el('h3', { text: 'Goodreads' }), el('p', { class: 'small dim', text: 'Loading…' }));
  const url = '/api/profiles/' + profileId + '/goodreads';
  let polls = 0;
  function show(info) {
    const input = el('input', { type: 'url', value: info.url, autocomplete: 'off',
        placeholder: info.linked && !info.mine ? 'Saved. Paste a new link to replace it' : 'https://www.goodreads.com/user/show/…' });
    const file = el('input', { type: 'file', accept: '.csv,text/csv' });
    const send = (body, msg) => api('POST', url, body).then((reply) => { if (msg) toast(msg); polls = 0; show(reply); }).catch(oops);
    let state = 'Not linked.';
    if (info.busy) state = 'Reading the shelves from Goodreads… this can take a minute for a long list.';
    else if (info.linked && info.synced) state = 'Linked. Last read ' + ago(info.synced).toLowerCase() + ' · ' + plural(info.books, 'book') + ' taken from Goodreads. Checked again every six hours.';
    else if (info.linked) state = 'Linked, not read yet.';
    else if (info.books) state = 'Not linked. ' + plural(info.books, 'book') + ' came from an export file.';
    fill(box, el('h3', { text: 'Goodreads' }),
      el('p', { class: 'small dim',
          text: 'Paste the address of ' + (info.mine ? 'your' : 'their') + ' Goodreads profile. Family Hub reads the Read and Currently reading shelves into ' + (info.mine ? 'your' : 'their') + ' reading history, with ratings. Books the library does not have are listed for the family as "Available on Kindle", without saying whose they are. Only ' + (info.mine ? 'you see' : 'they see') + ' this link.' }),
      el('p', { class: 'small ' + (info.linked && !info.note ? 'ok' : 'dim'), role: 'status', text: state }),
      info.note && !info.busy ? el('p', { class: 'small warn', text: info.note }) : null,
      el('div', { class: 'row end' }, field('Goodreads profile link', input),
        el('button', { class: 'btn', type: 'button', text: 'Save link', onclick: () => send({ link: input.value }, input.value.trim() ? 'Link saved. Reading the shelves now.' : 'Link removed.') }),
        info.linked ? el('button', { class: 'btn', type: 'button', disabled: info.busy, text: 'Read shelves now', onclick: () => send({ sync: true }, 'Reading the shelves now.') }) : null,
        info.linked ? el('button', { class: 'btn', type: 'button', text: 'Remove link',
            onclick: async () => { if (await ask('Remove the Goodreads link? Reading history already taken from it stays; the "Available on Kindle" books from it are no longer listed.', { yes: 'Remove link', danger: true })) send({ link: '' },
            'Link removed.'); } }) : null),
      el('div', { class: 'row end' }, field('Or import a Goodreads export file (.csv)', file),
        el('button', { class: 'btn', type: 'button', text: 'Import file', onclick: async () => {
          if (!file.files[0]) return toast('Choose the export file first.', true);
          const fd = new FormData(); fd.append('file', file.files[0]);
          try { const result = await api('POST', url + '/import', fd); toast(plural(result.books,
              'book') + ' read from the file, ' + result.changed + ' new or changed.'); draw(); } catch (err) { oops(err); }
        } })),
      el('p', { class: 'small dim',
          text: 'The link only works while the Goodreads profile is public. For a private profile, use the export file: on Goodreads open My Books, Import and export, Export library.' }));
    if (info.busy && polls++ < 40) setTimeout(() => { if (box.isConnected) draw(); }, 3000);
  }
  const draw = () => api('GET', url).then(show).catch((err) => fill(box, el('h3', { text: 'Goodreads' }), el('p', { class: 'small bad', text: err.message })));
  draw();
  return box;
}

// Devices and reading apps for one profile. Shown in your own settings, and to admins for anyone.
function devicesBox(profileId) {
  const box = el('div', { class: 'stack' }, el('h3', { text: 'Devices and reading apps' }), el('p', { class: 'small dim', text: 'Loading…' }));
  const mine = profileId === appState.me.id;
  let editing = null;
  async function draw() {
    const data = await api('GET', '/api/profiles/' + profileId + '/devices');
    const who = data.profile.name;
    const change = (id, body, msg) => api('PATCH', '/api/devices/' + id, body).then(() => { toast(msg); draw(); }).catch(oops);
    const help = (dev) => {
      if (dev.kind === 'kindle') {
        return [el('span', { class: 'small dim', text: 'Books are emailed to ' + dev.address + ', up to ' + data.limit_mb + ' MB each. Comics cannot be sent.' }),
          data.mail_ready ? el('span', { class: 'small dim',
              text: 'On Amazon, add ' + data.sender + ' as an approved sender for this Kindle: Manage Your Content and Devices → Preferences → Personal Document Settings.' })
            : el('span', { class: 'small warn', text: 'Sending by email is not set up yet. An admin can add it under Admin → Hub → Connections.' })];
      }
      if (dev.kind === 'readest' || dev.kind === 'koreader') {
        return [el('span', { class: 'small dim',
            text: 'In the app, add a catalogue (OPDS) with address ' + location.origin + '/opds · user name ' + who + ' · the sync password. "My list" there lists the books chosen for ' + (mine ? 'you' : who) + '.' }),
          el('span', { class: 'small dim', text: 'Reading position: KOReader sync server ' + location.origin + '/kosync, same name and password.' }),
          data.profile.sync_ready ? null : el('span', { class: 'small warn', text: mine ? 'Set a sync password above first.' : who + ' has no sync password yet. It is set in their own settings.' })];
      }
      if (dev.kind === 'kobo') return [el('span', { class: 'small dim',
          text: "Open Family Hub in the Kobo's browser and download books from there. With KOReader installed on the Kobo, add it as a KOReader device instead to get the catalogue and progress sync." })];
      return [];
    };
    const kindName = Object.fromEntries(appState.device_kinds);
    const list = data.devices.length ? el('div', { class: 'list' }, data.devices.map((dev) => el('div', { class: 'stack gap6' },
      el('div', { class: 'row between' },
        el('div', { class: 'row' }, el('strong', { text: dev.name }), el('span', { class: 'tag', text: kindName[dev.kind] || dev.kind })),
        el('div', { class: 'row' },
          dev.kind === 'kindle' ? el('button', { class: 'chip', type: 'button', 'aria-pressed': String(dev.auto_send),
              'aria-label': 'Send new books to ' + dev.name + ' automatically', text: dev.auto_send ? 'Sends automatically' : 'Send automatically: off',
              onclick: () => change(dev.id, { auto_send: !dev.auto_send },
              dev.auto_send ? 'Books will only be sent when you press Send.' : 'Books added to My list will be sent straight away.') }) : null,
          dev.link ? el('a', { class: 'btn', href: dev.link, target: '_blank', rel: 'noopener', 'aria-label': 'Open ' + dev.name + ' in a new tab', text: 'Open' }) : null,
          el('button', { class: 'btn', type: 'button', text: 'Change', 'aria-label': 'Change ' + dev.name, onclick: () => { editing = dev; draw(); } }),
          el('button', { class: 'btn danger', type: 'button', text: 'Remove', 'aria-label': 'Remove ' + dev.name, onclick: async () => {
            if (!(await ask('Remove ' + dev.name + ' from the list? Books already on it stay on it.', { yes: 'Remove device', danger: true }))) return;
            try { await api('DELETE', '/api/devices/' + dev.id); toast('Device removed.'); draw(); } catch (err) { oops(err); }
          } }))),
      help(dev)))) : el('p', { class: 'small dim', text: 'No devices yet.' });

    const kind = el('select', {}, appState.device_kinds.map(([key, label]) => el('option', { value: key, text: label, selected: editing ? editing.kind === key : key === 'kindle' })));
    const name = el('input', { type: 'text', maxlength: 60, value: editing ? editing.name : '', placeholder: "Nan's Kindle" });
    const address = el('input', { type: 'email', value: editing ? editing.address : '', placeholder: 'name@kindle.com' });
    const link = el('input', { type: 'url', value: editing ? editing.custom_link : '', placeholder: 'https://' });
    const auto = el('input', { type: 'checkbox', checked: editing ? editing.auto_send : true });
    const addressField = field('Send-to-Kindle email address', address);
    const autoField = el('label', { class: 'check' }, auto, 'Send books automatically when they are added to My list');
    const showKindle = () => { addressField.hidden = autoField.hidden = kind.value !== 'kindle'; };
    kind.addEventListener('change', showKindle);
    showKindle();
    const form = el('form', { class: 'stack', onsubmit: async (event) => {
      event.preventDefault();
      const body = { kind: kind.value, name: name.value, address: address.value, link: link.value, auto_send: auto.checked };
      try {
        if (editing) await api('PATCH', '/api/devices/' + editing.id, body); else await api('POST', '/api/profiles/' + profileId + '/devices', body);
        toast(editing ? 'Device saved.' : 'Device added.'); editing = null; draw();
      } catch (err) { oops(err); }
    } },
      el('strong', { text: editing ? 'Change ' + editing.name : 'Add a device or app' }),
      el('div', { class: 'row end' }, field('Kind', kind), field('Name', name), addressField, field('Link to open it (optional)', link)),
      autoField,
      el('div', { class: 'row' }, el('button', { class: 'btn pri', type: 'submit', text: editing ? 'Save changes' : 'Add device' }),
        editing ? el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => { editing = null; draw(); } }) : null));
    fill(box, el('h3', { text: 'Devices and reading apps' }),
      el('p', { class: 'small dim',
          text: 'Where ' + (mine ? 'you read' : who + ' reads') + '. Reading apps fetch books from a private catalogue. A Kindle is sent books by email. Only ' + (mine ? 'you' : who) + ' and admins can see this list.' }),
      list, form);
  }
  draw().catch((err) => fill(box, el('p', { class: 'bad', text: err.message })));
  return box;
}

async function pageDevices(id) {
  nameThePage('Devices');
  // a bare #/devices means my own
  const profile = appState.profiles.find((candidate) => candidate.id === Number(id || appState.me.id));
  if (!profile || (!isAdmin() && profile.id !== appState.me.id)) { location.hash = '#/profiles'; return; }
  setMain(back(isAdmin() ? '#/admin' : '#/profiles', isAdmin() ? 'Back to admin' : 'Back to profiles'),
    el('h1', { class: 'glow', text: 'Devices for ' + profile.name }),
    el('section', { class: 'panel cut' }, devicesBox(profile.id)),
    el('section', { class: 'panel cut' }, goodreadsBox(profile.id)));
}

// --------------------------------------------------------------- library

// A library book's cover goes by its number; a book the library has no copy of (a Kindle book) by its key.
function coverUrl(book) {
  if (!book.id) return '/api/covers/outside?' + qs({ key: book.key, v: book.cover_v || '' });
  return '/api/books/' + book.id + '/cover' + (book.cover_v ? '?v=' + encodeURIComponent(book.cover_v) : '');
}

// Choosing a different cover for a book. The picture is kept in Family Hub; the library is not changed.
function coverBox(book, again) {
  const panel = el('div', { class: 'stack gap8', hidden: true });
  const url = '/api/books/' + book.id + '/cover';
  const done = (msg) => { toast(msg); again(); };
  const file = el('input', { type: 'file', accept: 'image/*', 'aria-label': 'Picture to use as the cover' });
  const found = el('div', { class: 'row', role: 'status' });
  const look = el('button', { class: 'btn', type: 'button', text: 'Look for covers', onclick: async () => {
    look.disabled = true; fill(found, el('span', { class: 'small dim', text: 'Asking Open Library…' }));
    try {
      const result = await api('GET', url + '/options');
      fill(found, ...(result.options.length ? result.options.map((option, index) => el('button', { class: 'btn', type: 'button',
          style: 'padding:2px', 'aria-label': 'Use cover ' + (index + 1) + ': ' + option.label, title: option.label,
        onclick: () => api('POST', url, { url: option.url }).then(() => done('Cover changed.')).catch(oops) },
        el('img', { src: '/api/covers/preview?' + qs({ url: option.url.replace('-L.jpg', '-M.jpg') }), alt: '', loading: 'lazy',
            class: 'cover-choice' })))
        : [el('span', { class: 'small dim', text: 'Open Library has no cover for a book with this title and author.' })]));
    } catch (err) { fill(found, el('span', { class: 'small bad', text: err.message })); }
    look.disabled = false;
  } });
  panel.append(
    el('p', { class: 'small dim', text: 'The new cover is kept in Family Hub. The library and the book file are not changed.' }),
    el('div', { class: 'row end' }, file, el('button', { class: 'btn', type: 'button', text: 'Use this picture', onclick: async () => {
      if (!file.files[0]) return toast('Choose a picture first.', true);
      const fd = new FormData(); fd.append('file', file.files[0]);
      try { await api('POST', url, fd); done('Cover changed.'); } catch (err) { oops(err); }
    } })),
    el('div', { class: 'row' }, look,
      el('button', { class: 'btn', type: 'button', text: 'Make a title cover', onclick: () => api('POST', url, { generated: true }).then(() => done('Cover made from the title.')).catch(oops) }),
      book.own_cover ? el('button', { class: 'btn', type: 'button', text: "Back to the library's cover", onclick: () => api('DELETE',
          url).then(() => done("Back to the library's cover.")).catch(oops) }) : null),
    found);
  const toggle = el('button', { class: 'btn', type: 'button', 'aria-expanded': 'false', text: 'Change cover',
      onclick: () => { panel.hidden = !panel.hidden; toggle.setAttribute('aria-expanded', String(!panel.hidden)); } });
  return el('div', { class: 'stack gap8' }, toggle, panel);
}

// What to type into the book search for a book the library lacks.
function findQuery(book) { return (book.title.split(':')[0] + ' ' + book.author.split(/[&,]/)[0]).replace(/\s+/g, ' ').trim(); }
function goodreadsLink(book) {
  return el('a', { class: 'small', href: 'https://www.goodreads.com/book/show/' + encodeURIComponent(book.goodreads_id), target: '_blank',
      rel: 'noopener', 'aria-label': 'View ' + book.title + ' on Goodreads', text: 'View on Goodreads' });
}

// What readers at large gave a book.
function readersText(readers) { return readers.rating.toFixed(1) + ' of 5 on ' + readers.source + (readers.count ? ' (' + plural(readers.count, 'rating') + ')' : ''); }
// A cover with no picture is drawn as a jacket: its frame, its title and author, and a faint pattern for its kind.
const KIND_KEY = { Fiction: 'fiction', 'Non-fiction': 'nonfiction', 'Graphic novel': 'graphic', Tabletop: 'tabletop' };
const jacket = (book) => (book.has_cover ? {} : { 'data-kind': KIND_KEY[book.kind] || 'other' });
const jacketAuthor = (book) => (book.has_cover || !book.author ? null : el('span', { class: 'a', text: book.author.split(/\s*(?:&|;)\s*/)[0] }));

function bookCard(book, onChange, opts) {
  // A series followed chapter by chapter has no book page or cover of its own (its id is empty), so it gets its series card.
  if (book.chapter_series) return chapterCard(book, onChange);
  const fmt = !book.in_library ? (book.kindle ? 'KINDLE' : 'ELSEWHERE') : (book.formats.includes('EPUB') ? 'EPUB' : (book.formats[0] || ''));
  const coverProps = Object.assign({ class: 'cover' + (book.has_cover ? ' has-img' : '') + titleSize(book.title), title: book.title,
    style: '--cv:' + coverColor(book.title) + (book.has_cover ? ';background-image:url(' + coverUrl(book) + ')' : '') }, jacket(book));
  const inner = [el('span', { class: 'fmt', text: fmt }), el('span', { class: 't', text: book.title }), jacketAuthor(book), langBadge(book)];
  const picture = book.in_library ? el('a', Object.assign({ href: '#/book/' + book.id }, coverProps), inner) : el('div', coverProps, inner);
  // A book this person has finished is shown faded, with a note across it.
  const done = book.status === 'finished' && !isGuest() && !(opts && opts.plain);
  const under = book.status === 'reading' && !isGuest() && !(opts && opts.plain);
  const cover = el('div', { class: 'coverwrap' + (done ? ' done' : '') }, picture,
    done ? el('span', { class: 'readnote', text: 'Already read' }) : null,
    under ? el('span', { class: 'readnote going', text: 'Reading' + (book.percent ? ', ' + Math.round(book.percent) + '%' : '') }) : null);
  const allTags = (book.kind === 'Unsorted' ? [] : [book.kind]).concat(Array.from(new Set(book.tags.epub.concat(book.tags.community))));
  const genre = allTags.slice(0, 3).join(' · ');
  const moreTags = allTags.length - 3;
  let status = 'Not started';
  if (book.status === 'reading') status = (book.percent ? 'Reading · ' + Math.round(book.percent) + '%' : 'Reading') + (book.device ? ' · on ' + book.device : '');
  // a card is narrow: this year's dates go without the year
  const shortDate = (iso) => (iso && iso.slice(0, 4) === String(new Date().getFullYear()) ? niceDate(iso).replace(/\s+\d{4}$/, '') : niceDate(iso));
  if (book.status === 'finished') status = 'Finished ' + shortDate(book.finished);
  if (book.status === 'dnf') status = 'Gave up';
  // The library has a copy now: "On Kindle only" gives way to a quiet note of where it came from.
  if (book.in_library && book.kindle && !isGuest()) status = 'From Kindle · ' + status;
  let action = el('div', { class: 'small dim', text: 'Not on the server' });
  if (book.kindle) {
    action = el('div', { class: 'stack gap6' }, el('strong', { class: 'small', text: 'On Kindle only' }),
      appState.me.can_request || isAdmin() ? el('a', { class: 'small', href: '#/discover/' + encodeURIComponent(findQuery(book)),
          'aria-label': 'Find the EPUB of ' + book.title, text: 'Find the EPUB' }) : null);
  }
  if (book.in_library) {
    const bestFormat = book.formats.includes('EPUB') ? 'EPUB' : book.formats[0];
    action = bestFormat ? el('a', { class: 'small', href: '/api/books/' + book.id + '/download/' + bestFormat,
        'aria-label': 'Download ' + bestFormat + ': ' + book.title, text: 'Download ' + bestFormat })
      : el('div', { class: 'small dim', text: 'No file in the library' });
  }
  // One line for where I am with it and what I thought of it; what readers at large gave it follows, quieter.
  const stars = !isGuest() && book.rating ? ' · ' + book.rating + '/5' : '';
  const starsSaid = !isGuest() && book.rating ? ', my rating ' + book.rating + ' of 5' : '';
  const readers = book.readers ? 'Readers: ' + readersText(book.readers) : '';
  const listed = book.in_library && !isGuest() ? (book.on_shelf ? el('div', { class: 'small ok', text: 'On my list' })
    : el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Add to my list: ' + book.title, text: 'Add to my list',
        onclick: () => setShelf(book.id, true).then(onChange).catch(oops) })) : null;
  // Fixed lines (see .book in app.css), so the buttons line up along a row of cards.
  return el('div', { class: 'book' }, cover,
    el('div', { class: 'card-title', title: book.title, text: book.title }),
    el('div', { class: 'small dim card-line', title: book.author, text: book.author }),
    el('div', { class: 'card-tags', title: allTags.join(' · ') }, genre ? el('span', { class: 'lab', text: genre }) : null,
      moreTags > 0 ? el('span', { class: 'more', 'aria-label': moreTags + ' more tags', text: '+' + moreTags }) : null),
    book.why && book.why.length ? el('div', { class: 'small card-line', title: book.why.join(', '), text: 'Because: ' + book.why.join(', ') }) : null,
    isGuest() ? null : el('div', { class: 'small card-line', title: status + starsSaid, 'aria-label': status + starsSaid, text: status + stars }),
    readers ? el('div', { class: 'small dim card-line', title: readers, text: readers }) : null,
    el('div', { class: 'card-foot' },
      listed,
      action,
      book.goodreads_id ? goodreadsLink(book) : null,
      book.editable && onChange ? el('button', { class: 'linkish', type: 'button', text: 'Edit or remove', 'aria-label': 'Edit or remove ' + book.title,
        onclick: (event) => editOutside(book, onChange, event.target.closest('.book')) }) : null));
}

// Volumes of one series in the library are shown as a single card, where the first one would have been.
// Comics gather by franchise (every Star Trek run together); other books by their series.
// The Library's order: newest first, by title, or by the author's surname. A series card goes by its series name,
// its first volume's author and its newest volume. Books with no proper author go last.
// The letter a card is filed under in that order (as `ordered` sorts it); '#' for numbers and books with no author.
const LETTERS_FROM = 60;
function orderLetter(item, order) {
  let text = (item.volumes ? item.series : item.title || '').replace(/^(the|a|an)\s+/i, '');
  if (order === 'author') {
    const author = ((item.volumes ? item.volumes[0].author : item.author) || '').split(/\s*(?:&|;| and )\s*/)[0].trim();
    text = !author || /^unknown$/i.test(author) ? '' : (author.includes(',') ? author.split(',')[0] : author.split(/\s+/).pop()).replace(/[^\p{L}\p{N} ]+/gu, '');
  }
  const first = text.trim().charAt(0).normalize('NFD').charAt(0).toUpperCase();
  return /\p{L}/u.test(first) ? first : '#';
}
function ordered(items, order) {
  const title = (item) => (item.volumes ? item.series : item.title || '').replace(/^(the|a|an)\s+/i, '').toLowerCase();
  const added = (item) => (item.volumes ? item.volumes.reduce((total, volume) => ((volume.added_at || '') > total ? volume.added_at : total), '') : item.added_at || item.added || '');
  // "Ursula K. Le Guin" and "Baldwin, James" both file under the surname; stray brackets and marks are ignored.
  const surname = (item) => {
    const author = ((item.volumes ? item.volumes[0].author : item.author) || '').split(/\s*(?:&|;| and )\s*/)[0].trim();
    if (!author || /^unknown$/i.test(author)) return '\uffff';
    const last = author.includes(',') ? author.split(',')[0] : author.split(/\s+/).pop();
    const clean = (text) => text.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, '').trim();
    return (clean(last) || '\uffff') + ' ' + clean(author);
  };
  const byTitle = (left, right) => title(left).localeCompare(title(right));
  const list = items.slice();
  if (order === 'added') list.sort((left, right) => added(right).localeCompare(added(left)) || byTitle(left, right));
  else if (order === 'author') list.sort((left, right) => surname(left).localeCompare(surname(right)) || byTitle(left, right));
  else list.sort(byTitle);
  return list;
}

function groupSeries(books) {
  const keyOf = (book) => (book.in_library && book.kind !== 'Tabletop' && (book.collection || book.series) ? (book.collection || book.series).toLowerCase() : null);
  const by = {};
  for (const book of books) { const key = keyOf(book); if (key) (by[key] = by[key] || []).push(book); }
  const out = [], done = new Set();
  for (const book of books) {
    const key = keyOf(book);
    if (!key || by[key].length < 2) { out.push(book); continue; }
    if (done.has(key)) continue;
    done.add(key);
    const volumes = by[key].slice().sort((left, index) => (left.series || '').localeCompare(index.series || '') || (left.series_index || 0) - (index.series_index || 0));
    out.push({ series: book.collection || book.series, volumes, runs: new Set(volumes.map((volume) => volume.series || volume.title)).size });
  }
  return out;
}

// The badge on a series card while the series is on my list: where its book for the reading app stands.
const SERIES_BADGE = { ready: ['ok', 'Ready for your reading app'], making: ['', 'Being put together'], waiting: ['dim', 'Waiting to be put together'], failed: ['bad', 'Could not be put together'] };

function seriesStack(item, info, state, onChange) {
  const first = item.volumes[0], href = '#/shelf/' + encodeURIComponent(item.series);
  const word = partWord(item.volumes);
  const read = item.volumes.filter((volume) => volume.status === 'finished').length;
  const going = item.volumes.find((volume) => volume.status === 'reading');
  const rated = item.volumes.filter((volume) => volume.rating).map((volume) => volume.rating);
  const average = rated.length ? (rated.reduce((total, rating) => total + rating, 0) / rated.length).toFixed(1) : '';
  const own = info || { rating: 0, tags: { family: [], mine: [] } };
  const tagList = own.tags.family.concat(own.tags.mine);
  const coverProps = { href, class: 'cover' + (first.has_cover ? ' has-img' : '') + titleSize(item.series), title: item.series, 'aria-label': item.series + ', ' + plural(item.volumes.length, word),
    style: '--cv:' + coverColor(item.series) + (first.has_cover ? ';background-image:url(' + coverUrl(first) + ')' : '') };
  const status = going ? 'Reading ' + (going.part || 'one') : read ? read + ' of ' + item.volumes.length + ' read' : 'Not started';
  const badge = state && SERIES_BADGE[state];
  return el('div', { class: 'book' },
    el('div', { class: 'coverwrap stack-of' }, el('a', coverProps, el('span', { class: 'fmt', text: plural(item.volumes.length, word) }),
      el('span', { class: 't', text: first.has_cover ? '' : item.series }))),
    el('a', { class: 'card-title', href, title: item.series, text: item.series }),
    el('div', { class: 'small dim card-line', text: [plural(item.volumes.length, word), item.runs > 1 ? plural(item.runs, 'run') : first.author].filter(Boolean).join(' · ') }),
    el('div', { class: 'card-tags', title: tagList.join(' · ') }, tagList.length ? el('span', { class: 'lab', text: tagList.slice(0, 3).join(' · ') }) : null,
      tagList.length > 3 ? el('span', { class: 'more', text: '+' + (tagList.length - 3) }) : null),
    isGuest() ? null : el('div', { class: 'small card-line', text: status }),
    el('div', { class: 'card-rating small' },
      !isGuest() && own.rating ? el('div', { text: 'Series rating: ' + own.rating + ' of 5' }) : null,
      average ? el('div', { class: 'dim', text: 'Volumes average ' + average + ' of 5 (' + plural(rated.length, 'rated', 'rated') + ')' }) : null),
    el('div', { class: 'card-foot' },
      badge ? el('span', { class: 'badge ' + badge[0], text: badge[1] }) : null,
      seriesButtons(item, href, onChange)));
}

// Download the whole series (to keep, or to give someone), and put every volume on my list.
function seriesButtons(item, href, onChange) {
  const comics = item.volumes.every((volume) => volume.formats.some((fmt) => fmt === 'CBZ' || fmt === 'CBR'));
  const download = item.runs > 1 ? el('a', { class: 'btn sm', href, text: 'Open the series' })
    : el('a', { class: 'btn sm', href: '/api/books/series-file?' + qs({ series: item.volumes[0].series }), download: '', 'aria-label': 'Download all of ' + item.series,
      title: comics ? 'Every volume joined into one comic file, in order. Putting it together can take a minute.' : 'Every volume in one ZIP file',
      text: comics ? 'Download CBZ' : 'Download all (.zip)' });
  // One volume on my list brings the whole series to the reading app, so any one counts.
  const missing = item.volumes.filter((volume) => volume.in_library && !volume.on_shelf);
  const mine = isGuest() ? null : item.volumes.some((volume) => volume.on_shelf) ? el('div', { class: 'small ok', text: 'On my list' })
    : el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Add every volume of ' + item.series + ' to my list', text: 'Add to my list', onclick: async (ev) => {
      ev.currentTarget.disabled = true;
      try {
        for (const volume of missing) await api('POST', '/api/books/' + volume.id + '/shelf', { on: true });
        toast(item.series + ' is in your books: your reading app gets it as one book.');
      } catch (err) { oops(err); }
      if (onChange) onChange();
    } });
  return [download, mine];
}

// "issue", "chapter" or "volume": what most parts of a series call themselves.
function partWord(volumes) {
  const count = {};
  for (const volume of volumes) { const word = (volume.part || 'Volume').split(' ')[0].toLowerCase(); count[word] = (count[word] || 0) + 1; }
  const top = Object.keys(count).sort((left, right) => count[right] - count[left])[0];
  return ['issue', 'chapter', 'volume'].includes(top) ? top : 'volume';
}

// A series' own rating and tags, kept apart from its volumes' own. Series tags count in searches on every volume;
// a series followed chapter by chapter has them too.
function seriesOwn(name) {
  const own = el('div', { class: 'stack' });
  const drawOwn = async () => {
    let info;
    try { info = await api('GET', '/api/series-info?' + qs({ name })); } catch (err) { fill(own); return; }
    const send = (path, body, method) => api(method || 'POST', '/api/series-info' + path, Object.assign({ name: info.name }, body)).then(drawOwn).catch(oops);
    const canTag = canSort();
    fill(own,
      isGuest() ? null : el('section', { class: 'panel cut' }, el('div', { class: 'cols' },
        el('div', { class: 'stack' }, head('My rating of the whole series'),
          el('div', { class: 'stars', role: 'group', 'aria-label': 'Rate the whole series' }, [1, 2, 3, 4, 5].map((stars) =>
            el('button', { class: 'star' + (stars <= info.rating ? ' on' : ''), type: 'button',
                'aria-label': 'Rate the series ' + stars + ' of 5', 'aria-pressed': String(stars === info.rating), onclick: () => send('/rating',
                { rating: stars === info.rating ? 0 : stars }) }, starMark()))),
          el('p', { class: 'small dim', text: info.rating ? 'You rated the series ' + info.rating + ' of 5' : 'Not rated yet' })),
        info.volumes ? el('div', { class: 'stack' }, head('Your volume ratings'),
          el('p', { class: 'small',
              text: info.volume_average ? 'Average ' + info.volume_average + ' of 5, from ' + plural(info.volumes_rated, 'volume') + ' of ' + info.volumes + ' you rated' : 'No volumes rated yet. Rate each on its own page.' })) : el('div'))),
      tagSection('Family tags for the series', 'Shared with the whole family · found when searching any volume', 'family', info.tags.family,
        canTag ? (tag) => send('/tags', { kind: 'family', tag: tag }, 'DELETE') : null, canTag ? (tag) => send('/tags', { kind: 'family', tag: tag }) : null, 'New family tag'),
      isGuest() ? null : tagSection('My tags for the series', 'Only on your profile · found when searching any volume', 'mine', info.tags.mine,
        (tag) => send('/tags', { kind: 'mine', tag: tag }, 'DELETE'), (tag) => send('/tags', { kind: 'mine', tag: tag }), 'New tag'));
  };
  drawOwn();
  return own;
}

// Every volume of one series, in order.
async function pageShelf(name) {
  const set = decodeURIComponent(name || '');
  nameThePage(set);
  // Inside a series a part is called by its own title when it has one, otherwise "Volume 3", "Issue 12" and so on.
  const asPart = (book) => Object.assign({}, book, { title: book.subtitle || book.part || book.title, author: book.subtitle ? book.part : book.part ? '' : book.author });
  const body = el('div', { class: 'stack gap28' });
  const wholeFile = (series, books, word) => {
    const comics = books.every((book) => book.formats.some((fmt) => fmt === 'CBZ' || fmt === 'CBR'));
    return el('a', { class: 'btn sm', href: '/api/books/series-file?' + qs({ series }), download: '',
      title: comics ? 'Every ' + word + ' joined into one comic file, in order' : 'Every ' + word + ' in one ZIP file',
      text: comics ? 'Download the whole run as one comic (.cbz)' : 'Download all (.zip)' });
  };
  const load = async () => {
    // A set made of several runs (Star Trek: Gold Key, Deep Space Nine, ...) or a plain series.
    let found = await api('GET', '/api/books?' + qs({ collection: set }));
    if (!found.total) found = await api('GET', '/api/books?' + qs({ series: set }));
    const runs = [];
    for (const book of found.books) {
      const key = book.series || book.title;
      let run = runs.find((existing) => existing.name === key);
      if (!run) runs.push(run = { name: key, books: [] });
      run.books.push(book);
    }
    runs.sort((left, right) => right.books.length - left.books.length || left.name.localeCompare(right.name));
    fill(body, runs.map((run) => {
      const word = partWord(run.books);
      return el('section', { class: 'stack' },
        runs.length > 1 ? el('div', { class: 'row between gap10' },
          el('h2', { text: run.name }), el('div', { class: 'row gap10' }, el('span', { class: 'small dim', text: plural(run.books.length, word) }),
            run.books.length > 1 && run.books[0].series ? wholeFile(run.books[0].series, run.books, word) : null)) : null,
        el('div', { class: 'shelf' }, run.books.map((book) => bookCard(asPart(book), () => load().catch(oops)))));
    }));
    return { d: found, runs };
  };
  const { d: data, runs } = await load();
  const own = seriesOwn(set);
  const word = runs.length > 1 ? 'issue' : partWord(data.books);
  const author = runs.length > 1 ? '' : (data.books.find((book) => book.author && book.author !== 'Unknown') || {}).author;
  const single = runs.length === 1 && data.total > 1 && data.books[0].series;
  setMain(back('#/library', 'Back to the library'),
    pageHead(set, [plural(data.total, runs.length > 1 ? 'comic' : word), runs.length > 1 ? plural(runs.length, 'run') : '', author].filter(Boolean).join(' · ')),
    data.total ? own : null,
    single ? el('section', { class: 'panel cut' }, head('The whole series in one file'),
      el('p', { class: 'small dim',
          text: 'Every ' + word + ' in one file, in order. Each ' + word + ' can still be downloaded on its own below. Putting it together can take a minute for a long series; the download starts by itself.' }),
      el('div', { class: 'row' }, wholeFile(data.books[0].series, data.books, word))) : null,
    runs.length > 1 ? el('p', { class: 'small dim', text: 'Each run can be downloaded as one comic with the button beside its name.' }) : null,
    data.total ? body : el('p', { class: 'dim', text: 'Nothing in the library belongs to this series any more.' }));
}

// The Library has two halves. Which one was open is remembered on this device, per profile.
const GRAPHIC = 'Graphic novel';
const sectionKey = () => 'bookhub-section-' + (appState.me && appState.me.id ? appState.me.id : 'guest');
function savedSection() { try { return localStorage.getItem(sectionKey()) === 'graphic' ? 'graphic' : 'books'; } catch (err) { return 'books'; } }

// The library search. What is typed becomes terms (see search.py for how they match):
//   plain words      look in the fields chosen with Title · Author · Series · Tag
//   by …  /  in …    an author / a tag, up to the next of these words
//   +word  -word     must match / must not match;  not …  is the same as -
//   a OR b           either will do;  "two words"  together, in order;  mag*  any ending
const TERM_FIELDS = [['title', 'Title'], ['author', 'Author'], ['series', 'Series'], ['tag', 'Tag']];
const TERM_LABEL = { title: 'Title', author: 'Author', series: 'Series', tag: 'Tag', epub: 'Book file', community: 'Community', family: 'Family', mine: 'Mine' };
const SIGN_NEXT = { '+': '-', '-': 'or', or: '+' };
const SIGN_TEXT = { '+': '+', '-': '−', or: 'or' };
const SIGN_SAY = { '+': 'must match', '-': 'must not match', or: 'one of the "or" terms will do' };

// plain: "by" and "in" are read as the ordinary words they are in a title ("Stolen by an Alien").
function parseSearch(text, fields, plain) {
  const tokens = [];
  // replace() used as a loop, not to replace anything: it walks every "quoted phrase" or bare word in order
  String(text || '').replace(/"([^"]*)"|(\S+)/g, (whole, quoted, word) => { tokens.push(quoted !== undefined ? { w: quoted, quoted: true } : { w: word }); return whole; });
  const out = [];
  let mode = null, sign = null, words = [];
  const flush = (phrase) => {
    if (!words.length) return;
    // from: what was typed, and op: this term came from a "by" or "in". Together they let the search be run as plain words too.
    out.push({ fields: mode === 'by' ? ['author'] : mode === 'in' ? ['tag'] : fields.slice(), value: words.join(' '), source: null, sign: sign || '+', phrase: !!phrase,
      from: String(text || ''), op: !!mode });
    words = []; sign = null;
  };
  for (const token of tokens) {
    const low = token.w.toLowerCase();
    if (!token.quoted && token.w === 'OR') { flush(); if (out.length) out[out.length - 1].sign = 'or'; sign = 'or'; continue; }
    if (!plain && !token.quoted && (low === 'by' || low === 'in')) { flush(); mode = low; continue; }
    // "not" and +word / -word end a "by" or "in": "by Pratchett -horror" leaves out horror, not an author called Horror.
    if (!token.quoted && low === 'not') { flush(); mode = null; sign = '-'; continue; }
    if (!token.quoted && /^[+-]./.test(token.w)) { flush(); mode = null; sign = token.w[0] === '+' ? '+' : '-'; words.push(token.w.slice(1)); flush(); continue; }
    if (token.quoted) { flush(); if (token.w.trim()) { words.push(token.w.trim()); flush(true); } continue; }
    words.push(token.w);
  }
  flush();
  return out;
}

// The colour dots a term or tag wears, one per place it is looked for or sort of tag that carries it.
// The names go to screen readers and the hover note; the colours are explained by the key under the tags.
function termDots(term) {
  const kinds = term.fields && !(term.fields.length === 1 && term.fields[0] === 'tag') ? term.fields : (term.sources && term.sources.length ? term.sources : [term.source || 'tag']);
  return { dots: el('span', { class: 'dots', 'aria-hidden': 'true' }, kinds.map((kind) => el('span', { class: 'dot', 'data-k': kind }))),
    say: kinds.map((kind) => TERM_LABEL[kind]).join(' or ') };
}

// "/" jumps to the Library's search box, as it does on most sites, unless something is being typed already.
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
  const at = document.activeElement;
  if (at && (/^(input|textarea|select)$/i.test(at.tagName) || at.isContentEditable)) return;
  const box = document.querySelector('.lib-search input[type="search"]');
  if (!box || document.querySelector('dialog[open]')) return;
  event.preventDefault();
  box.focus(); box.select();
});
function pageLibrary(section) {
  const pid = appState.me && appState.me.id ? appState.me.id : 'guest';
  const remember = (key, value) => { try { localStorage.setItem('bookhub-' + key + '-' + pid, JSON.stringify(value)); } catch (err) { /* private browsing */ } };
  const recall = (key,
      fallback) => { try { const value = JSON.parse(localStorage.getItem('bookhub-' + key + '-' + pid)); return value === null ? fallback : value; } catch (err) { return fallback; } };
  const view = { section: section === 'graphic' || section === 'books' ? section : savedSection(), chips: [], draft: '' };
  view.fields = recall('search-fields', ['title', 'author', 'series', 'tag']);
  const tabOf = () => recall('tab-' + view.section, 'all');
  const grid = el('div', { class: 'shelf' });
  const count = el('div', { class: 'dim', role: 'status' });
  // Pick one for me: a book from the ones on screen that is in the library and not started, brought into view.
  let pickable = [], picked = null;
  const pickNote = el('p', { class: 'small pick-note', role: 'status' });
  const pickBtn = el('button', { class: 'btn sm', type: 'button', hidden: true, text: 'Pick one for me', onclick: () => pickOne() });
  function pickOne() {
    const choices = pickable.filter(([, card]) => card !== picked);
    if (!choices.length) return;
    const [book, card] = choices[Math.floor(Math.random() * choices.length)];
    if (picked) { picked.classList.remove('picked'); picked.querySelector('.readnote.pick')?.remove(); }
    picked = card;
    card.classList.add('picked');
    // said on the cover too, since on a phone the sentence above is scrolled out of sight
    card.querySelector('.coverwrap').append(el('span', { class: 'readnote going pick', 'aria-hidden': 'true', text: 'Picked for you' }));
    if (viewMode !== 'shelf') card.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    pickBtn.textContent = 'Pick another';
    fill(pickNote, 'From the ' + plural(pickable.length, 'book') + ' here you have not started: ',
      el('a', { href: '#/book/' + book.id, text: book.title }), book.author ? ' by ' + book.author + '.' : '.');
  }
  const picks = el('div', { class: 'lib-picks', id: 'lib-picks' });
  // On a phone the menus fold behind one button, so covers reach the first screen; it says when they narrow the list.
  const picksToggle = el('button', { class: 'btn sm lib-picks-toggle', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'lib-picks', onclick: () => {
    const open = picks.classList.toggle('open');
    picksToggle.setAttribute('aria-expanded', String(open));
  } });
  function markPicks() {
    const narrowing = [showNow() !== 'all', statusNow() !== 'any'];
    [...picks.querySelectorAll('.pick')].slice(1).forEach((menu, index) => menu.classList.toggle('on', !!narrowing[index]));
    const count = narrowing.filter(Boolean).length;
    fill(picksToggle, 'Sort and filter', count ? el('span', { class: 'n', text: count + ' on' }) : null);
  }
  const tagCount = el('p', { class: 'small tag-count', role: 'status' });
  const sectionRow = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Part of the library' });
  const tabRow = el('div', { class: 'tabs sm', role: 'group', 'aria-label': 'Kind of book' });
  const modes = el('div', { class: 'toggles', role: 'group', 'aria-label': 'Where plain words are looked for' });
  const chipsRow = el('div', { class: 'terms', 'aria-label': 'Search terms', role: 'list' });
  const suggest = el('div', { class: 'terms suggest', role: 'group', 'aria-label': 'Tags that match what you are typing' });
  const moreTags = el('div', { class: 'row' });
  // The tag list is folded away unless asked for (remembered), so the books come first.
  let tagsOpen = recall('tags-open', false);
  // What the dots mean, right under the tags that wear them.
  const colourKey = el('p', { class: 'small dim colour-key' }, el('span', { text: 'A dot shows where a tag comes from:' }),
    ['epub', 'community', 'family', 'mine'].map((dotKey) => el('span', {}, el('span', { class: 'dot',
        'data-k': dotKey, 'aria-hidden': 'true' }), ' ' + TERM_LABEL[dotKey])));
  const seriesBox = el('div', { class: 'stack' });
  const gamesLink = el('a', { class: 'btn sm', href: '#/tabletop', hidden: true, text: 'Game books by game' });
  const bookKinds = () => appState.kinds.filter((kind) => kind !== GRAPHIC);
  let states = {};  // series on my list (lower-case name) -> where its book for the reading app stands

  // Books show as words are typed (after a short pause); Enter or Search keeps the words as a term. Picking a tag,
  // changing a term or taking one away shows its books at once.
  let ran = [], live = [], asked = 0;
  const terms = () => ran.concat(live);
  const sent = (term) => ({ fields: term.fields, value: term.value, source: term.source, sign: term.sign, phrase: term.phrase });

  async function loadStates() {
    if (isGuest()) return;
    const order = ['failed', 'making', 'waiting', 'ready'];
    const data = await api('GET', '/api/me/series');
    states = {};
    for (const entry of data.series) states[entry.name.toLowerCase()] = order.find((state) => entry.parts.some((part) => part.state === state));
  }

  const kindsNow = () => {
    const tab = tabOf();
    return view.section === 'graphic' ? [GRAPHIC] : tab !== 'all' && bookKinds().includes(tab) ? [tab] : bookKinds();
  };
  // The same search with every "by" and "in" taken as a plain word, or null when none was typed.
  const asWords = (list) => {
    if (!list.some((term) => term.op)) return null;
    const out = [], done = new Set();
    for (const term of list) {
      if (!term.from || !list.some((other) => other.op && other.from === term.from)) { out.push(term); continue; }
      if (done.has(term.from)) continue;
      done.add(term.from);
      out.push(...parseSearch(term.from, view.fields, true).map((plain) => Object.assign(plain, { op: false })));
    }
    return out;
  };
  // A term changed by hand is no longer what was typed: it and the ones typed with it stay as they are.
  const settle = (term) => { if (term.from) view.chips.filter((other) => other.from === term.from).forEach((other) => { other.op = false; other.from = ''; }); };
  // Which books (where they are) and how far I am with them: two separate choices. 'dnf' is from when they were one.
  const showNow = () => { const show = isGuest() ? 'all' : recall('show', 'all'); return show === 'dnf' ? 'all' : show; };
  const statusNow = () => (isGuest() ? 'any' : recall('status', recall('show', 'all') === 'dnf' ? 'dnf' : 'any'));
  async function loadBooks() {
    const tab = tabOf();
    const kinds = kindsNow();
    const all = terms();
    const plain = asWords(all);
    const turn = ++asked;
    const data = await api('GET', '/api/books?' + qs(Object.assign({ kinds: kinds.join(','), terms: JSON.stringify(all.map(sent)), feed: 1, filter: showNow(), status: statusNow() },
      plain ? { plain: JSON.stringify(plain.map(sent)) } : {})));
    if (turn !== asked) return;  // a newer search went out while this one was on its way: its answer is the one to show
    if (data.plain_used && !live.length) {  // a title or author has those words: the terms on screen say what was looked for
      view.chips = plain; ran = plain.map((picked) => Object.assign({}, picked));
      drawChips(); reload();
    }
    let shown = ordered(groupSeries(groupGameBooks(data.books)), recall('order', 'title'));
    gamesLink.hidden = view.section !== 'books' || !data.books.some((book) => book.kind === 'Tabletop' || book.game);
    if (view.section === 'graphic' && tab === 'series') shown = shown.filter((item) => item.volumes || item.chapter_series);
    if (view.section === 'graphic' && tab === 'oneshots') shown = shown.filter((item) => !item.volumes && !item.chapter_series);
    const info = data.series_info || {};
    fill(grid, ...shown.map((item) => item.chapter_series ? chapterCard(item,
        () => loadBooks().catch(oops)) : item.volumes ? seriesStack(item, info[item.series.toLowerCase()], states[item.series.toLowerCase()],
        () => loadBooks().catch(oops)) : item.game_group ? gameStack(item) : bookCard(item, () => loadBooks().catch(oops))));
    pickable = shown.map((item, index) => [item, grid.children[index]])
      .filter(([item]) => !item.volumes && !item.game_group && !item.chapter_series && item.in_library && item.status !== 'finished' && item.status !== 'reading');
    picked = null;
    pickBtn.hidden = pickable.length < 2;
    drawShelf(shown);
    drawLetters(shown);
    pickBtn.textContent = 'Pick one for me';
    pickNote.textContent = '';
    const stacks = shown.filter((item) => item.volumes || item.game_group).length;
    const followed = shown.filter((item) => item.chapter_series).length;
    const books = shown.reduce((total, item) => total + (item.volumes ? item.volumes.length : item.game_group ? item.items.length : item.chapter_series ? 0 : 1), 0);
    fill(tagCount, all.length ? el('span', { text: plural(books, 'book') + ' with these terms.' }) : null,
      all.length && books ? el('button', { class: 'linkish', type: 'button', text: 'See them', onclick: () => { grid.scrollIntoView({ block: 'start' }); grid.focus({ preventScroll: true }); } }) : null);
    const narrowed = showNow() !== 'all' || statusNow() !== 'any';
    if (!books && !followed) {
      // Nothing to show: say why in plain words, and offer the way back.
      const meant = data.did_you_mean;
      fill(count, all.length ? 'No book matches this search.' + (meant ? '' : ' Check the spelling, or take a term away.')
          : narrowed ? 'No books fit what is chosen under ' + [showNow() !== 'all' ? 'Show' : '', statusNow() !== 'any' ? 'Progress' : ''].filter(Boolean).join(' and ') + '.' : !appState.library_available ? '' : 'Nothing here yet.',
        all.length && meant ? el('button', { class: 'btn sm pri', type: 'button', text: 'Search for ' + meant + ' instead', onclick: () => {
          view.chips = [{ fields: view.fields.slice(), value: meant, source: null, sign: '+', phrase: meant.includes(' ') }]; emptyBox(); apply();
        } }) : null,
        all.length || narrowed ? el('button', { class: 'btn sm', type: 'button', text: all.length ? 'Clear the search' : 'Show everything', onclick: () => {
          if (all.length) { view.chips = []; emptyBox(); apply(); } else { remember('show', 'all'); remember('status', 'any'); draw(); }
        } }) : null);
    } else {
      count.textContent = plural(books, 'book') + (stacks ? ' · ' + plural(stacks, 'series',
          'series') + ' shown as one card each' : '') + (followed ? ' · ' + plural(followed, 'series',
          'series') + ' followed chapter by chapter' : '') + (data.hidden ? ' · ' + plural(data.hidden, 'book') + ' you hid (Tags and options to change)' : '');
    }
  }
  const searchBtn = el('button', { class: 'btn pri', type: 'button', text: 'Search', onclick: () => run() });
  const reload = () => {};
  const emptyBox = () => { view.draft = ''; box.value = ''; live = []; };
  // What is being typed, looked for as it stands once the typing pauses. One letter is not worth a search.
  const liveSearch = debounce(() => {
    const next = view.draft.trim().length >= 2 ? parseSearch(view.draft, view.fields) : [];
    if (JSON.stringify(next.map(sent)) === JSON.stringify(live.map(sent))) return;
    live = next;
    loadBooks().catch(oops);
  }, 350);
  // The terms changed by a click: show their books straight away. What is being typed stays in the box.
  function apply() {
    ran = view.chips.map((picked) => Object.assign({}, picked));
    drawChips(); reload(); showSuggestions();
    loadBooks().catch(oops);
  }
  function run() {
    const add = parseSearch(view.draft, view.fields);
    emptyBox();
    placeTags(add).then(() => {
      view.chips = view.chips.concat(add);
      ran = view.chips.map((picked) => Object.assign({}, picked));
      drawChips(); reload(); showSuggestions();
      loadBooks().catch(oops);
    });
  }

  function chip(term, index) {
    const { dots, say: where } = termDots(term);
    const say = (term.fields.length === 1 && term.fields[0] === 'tag' ? 'tag' : where) + ' "' + term.value + '"';
    return el('span', { class: 'term' + (term.draft ? ' draft' : '') + (term.sign === '-' ? ' minus' : ''), role: 'listitem',
      title: term.draft ? 'Being looked for as you type. Press Enter to keep it as a term' : where + ': ' + term.value + ' (' + SIGN_SAY[term.sign] + ')' },
      term.draft ? el('span', { class: 'sign', 'aria-hidden': 'true', text: SIGN_TEXT[term.sign] })
        : el('button', { class: 'sign', type: 'button', text: SIGN_TEXT[term.sign],
            'aria-label': say + ' ' + SIGN_SAY[term.sign] + '. Change it',
            onclick: () => { settle(term); term.sign = SIGN_NEXT[term.sign]; apply(); } }),
      term.fields.length === 1 && term.fields[0] === 'tag' ? dots : null,
      el('span', { class: 'val', text: term.phrase ? '"' + term.value + '"' : term.value }),
      term.draft ? el('span', { class: 'small dim hint', text: 'Enter to keep' })
        : el('button', { class: 'x', type: 'button', text: '×', 'aria-label': 'Take away ' + say, onclick: () => { settle(term); view.chips.splice(index, 1); apply(); } }));
  }
  function drawChips() {
    const drafts = parseSearch(view.draft, view.fields).map((term) => Object.assign(term, { draft: true }));
    chipsRow.hidden = !view.chips.length && !drafts.length;
    fill(chipsRow, ...view.chips.map(chip), ...drafts.map((draft) => chip(draft, -1)),
      view.chips.length ? el('button', { class: 'btn sm', type: 'button', text: 'Clear all', onclick: () => { view.chips = []; apply(); } }) : null);
  }

  // A tag typed after "in" gets the colour of where the library has it, when it has it.
  async function placeTags(list) {
    for (const term of list.filter((entry) => entry.fields.length === 1 && entry.fields[0] === 'tag' && !entry.source)) {
      try {
        const data = await api('GET', '/api/tags?' + qs({ q: term.value, merged: 1 }));
        const same = data.tags.find((tag) => tag.tag.toLowerCase() === term.value.toLowerCase());
        if (same) { term.value = same.tag; term.sources = same.sources; }
      } catch (err) { /* stays a plain tag */ }
    }
  }
  // The tags to pick from, always under the box: the most used ones, or those matching what is being typed.
  // A tag already in the search shows pressed; clicking it again takes it away.
  let addSign = '+', showAll = false;
  const TOP_TAGS = 16;
  const signRow = el('div', { class: 'tabs sm', role: 'radiogroup', 'aria-label': 'How a tag you click counts' });
  const drawSigns = () => { fill(signRow,
    ...[['+', 'Must have'], ['-', 'Must not have'], ['or', 'Any of these']].map(([key, label]) => el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(addSign === key), text: label,
      onclick: () => { addSign = key; drawSigns(); } }))); roving(signRow); };
  // a tag with others under it is drawn in one box with them: Pathfinder [1e] [2e]
  const nestBox = (group, picks) => (picks.length > 1 ? el('span', { class: 'tagnest', role: 'group', 'aria-label': group[0].tag + ' and the tags under it' }, picks) : picks[0]);
  const showSuggestions = debounce(async () => {
    const last = view.draft.replace(/.*\b(?:by|in|not|OR)\s+/i, '').replace(/^[+-]/, '').trim();
    // Words after "by" are an author, not a tag: the list stays as it is.
    const typing = last.length >= 2 && !/\bby\s+[^]*$/i.test(view.draft.replace(/.*\b(?:in|not|OR)\s+/i, ''));
    let data;
    try { data = await api('GET', '/api/tags?' + qs(Object.assign({ kinds: kindsNow().join(','), merged: 1 }, typing ? { q: last } : {}))); } catch (err) { fill(suggest); return; }
    const chosen = (tag) => view.chips.findIndex((picked) => picked.fields.length === 1 && picked.fields[0] === 'tag' && picked.value.toLowerCase() === tag.tag.toLowerCase());
    const list = data.tags.slice(0, typing || showAll ? 120 : TOP_TAGS);
    suggest.classList.toggle('all', typing || showAll);
    fill(suggest, ...(list.length ? nestTags(list).map((group) => nestBox(group, group.map((entry) => {
      const at = chosen(entry);
      const term = at >= 0 ? view.chips[at] : null;
      const { dots, say } = termDots({ sources: entry.sources });
      return el('button', { class: 'tagpick' + (entry.depth ? ' child' : '') + (term && term.sign === '-' ? ' minus' : ''), type: 'button', 'aria-pressed': String(!!term),
        title: say + ' tag' + (entry.depth ? ': ' + entry.tag : ''),
        'aria-label': (term ? 'Take away' : 'Add, as ' + SIGN_SAY[addSign] + ',') + ' the tag ' + entry.tag + ' (' + plural(entry.count, 'book') + ', ' + say + ')',
        onclick: () => {
          if (term) view.chips.splice(at, 1);
          else {
            if (typing) { view.draft = view.draft.slice(0, view.draft.length - last.length).replace(/\b(?:in|by)\s*$/i, '').trim(); box.value = view.draft; }
            view.chips.push({ fields: ['tag'], value: entry.tag, sources: entry.sources, sign: addSign, phrase: false });
          }
          apply();
        } }, term ? el('span', { class: 'sg', text: SIGN_TEXT[term.sign] }) : null,
        dots, el('span', { class: 'val', text: entry.label }), el('span', { class: 'n', text: entry.count }));
    }))) : [el('span', { class: 'small dim', text: typing ? 'No tags match "' + last + '".' : 'No tags yet.' })]));
    fill(moreTags, !typing && data.tags.length > TOP_TAGS ? el('button', { class: 'btn sm', type: 'button',
        text: showAll ? 'Fewer tags' : 'All tags (' + data.tags.length + ')', 'aria-expanded': String(showAll),
        onclick: () => { showAll = !showAll; showSuggestions(); } }) : null);
  }, 200);

  const box = el('input', { type: 'search', placeholder: 'Title, author or tag', 'aria-label': 'Search the library',
    'aria-describedby': 'search-help',
    title: 'Press / anywhere on this page to type here',
    oninput: (event) => { view.draft = event.target.value; drawChips(); reload(); showSuggestions(); liveSearch(); },
    onkeydown: (event) => { if (event.key === 'Enter') { event.preventDefault(); run(); } } });

  function draw() {
    fill(sectionRow, ...[['books', 'Books'], ['graphic', 'Graphic novels']].map(([key, label]) => el('button', { type: 'button',
        'aria-pressed': String(view.section === key), text: label, onclick: () => {
      view.section = key;
      try { localStorage.setItem(sectionKey(), key); } catch (err) { /* private browsing */ }
      draw();
    } })));
    const tabs = view.section === 'graphic' ? [['all', 'All'], ['series', 'Series'], ['oneshots', 'One-shots']]
      : [['all', 'All']].concat(bookKinds().map((bookKind) => [bookKind, KIND_LABEL[bookKind] || bookKind]));
    const tab = tabOf();
    fill(tabRow, ...tabs.map(([key, label]) => el('button', { type: 'button', 'aria-pressed': String(tab === key), text: label, onclick: () => { remember('tab-' + view.section, key); draw(); } })));
    fill(modes, ...TERM_FIELDS.map(([key, label]) => el('button', { type: 'button', 'aria-pressed': String(view.fields.includes(key)), onclick: () => {
      const next = view.fields.includes(key) ? view.fields.filter((other) => other !== key) : view.fields.concat(key);
      if (!next.length) return toast('Keep at least one place to look.', true);
      view.fields = TERM_FIELDS.map((entry) => entry[0]).filter((name) => next.includes(name));
      remember('search-fields', view.fields);
      draw();
    } }, el('span', { class: 'dot', 'data-k': key, 'aria-hidden': 'true' }), label)));
    fill(picks,
      pick('Sort', [['title', 'Title A–Z'], ['author', 'Author A–Z'], ['added', 'Last added']], recall('order', 'title'), (key) => { remember('order', key); loadBooks().catch(oops); }),
      isGuest() ? null : pick('Show', [['all', 'Every book'], ['library', 'On the server'], ['outside', 'Read elsewhere'], ['kindle', 'On Kindle']],
        showNow(), (key) => { remember('show', key); markPicks(); loadBooks().catch(oops); }),
      isGuest() ? null : pick('Progress', [['any', 'Any'], ['unread', 'Not started'], ['reading', 'Reading'], ['read', 'Finished'], ['dnf', 'Gave up']],
        statusNow(), (key) => { remember('status', key); markPicks(); loadBooks().catch(oops); }));
    markPicks();
    fill(seriesBox, ...(view.section === 'graphic' ? [seriesShelf()] : []));
    seriesBox.hidden = !seriesBox.childElementCount;  // empty, it would still add a gap above the search
    drawChips();
    drawSigns(); showSuggestions();
    loadBooks().catch(oops);
  }

  // Tags and options: the tags to pick from and how a picked one counts, then the rarely changed things
  // (where plain words are looked for, what I keep out of my library, how to type a search). Open when wanted, remembered.
  const tagsBox = el('section', { class: 'panel cut stack lib-tags', id: 'lib-tags', 'aria-label': 'Tags and search options', hidden: !tagsOpen },
    el('div', { class: 'lib-opt' }, el('span', { class: 'lab', text: 'A tag you pick' }), signRow),
    suggest, moreTags, tagCount, colourKey,
    el('details', { class: 'lib-more' }, el('summary', { text: 'Search options' }),
      el('div', { class: 'stack gap10' },
        el('div', { class: 'lib-opt' }, el('span', { class: 'lab', text: 'Look for words in' }), modes),
        isGuest() ? null : hiddenFeedBox(() => loadBooks().catch(oops)))));
  // How to type a search: one press away from the box, not folded inside the options.
  const helpBox = el('p', { class: 'small dim lib-help-text', id: 'search-help', hidden: true,
    text: 'Type a title or an author: books show as you type, and Enter keeps the words as a term. Words are looked for in titles and authors first. When typing: "by" an author, "in" a tag, + must match, - or "not" must not, OR for either, quotes keep words together, * for any ending. Click the sign in front of a term to switch it between +, − and "or". Press / to jump to the box.' });
  const helpBtn = el('button', { class: 'btn lib-help', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'search-help', 'aria-label': 'How to search', title: 'How to search', text: '?',
    onclick: () => { helpBox.hidden = !helpBox.hidden; helpBtn.setAttribute('aria-expanded', String(!helpBox.hidden)); } });
  const tagsToggle = el('button', { class: 'btn', type: 'button', 'aria-expanded': String(tagsOpen), 'aria-controls': 'lib-tags',
    'aria-label': 'Tags and options', onclick: () => {
      tagsOpen = !tagsOpen; remember('tags-open', tagsOpen);
      tagsToggle.setAttribute('aria-expanded', String(tagsOpen));
      tagsBox.hidden = !tagsOpen;
      showSuggestions();
    } }, 'Tags', el('span', { class: 'wide-only', text: 'and options' }));
  // Covers or Shelf: the same books, as a grid of covers or as spines standing on planks (remembered).
  let viewMode = recall('view', 'covers');
  const shelfView = el('div', { class: 'libshelf', hidden: viewMode !== 'shelf' });
  const viewSwitch = el('div', { class: 'tabs sm', role: 'radiogroup', 'aria-label': 'Show the books as' });
  const drawSwitch = () => { fill(viewSwitch, ...[['covers', 'Covers'], ['shelf', 'Shelf']].map(([key, label]) => el('button', { type: 'button', role: 'radio',
    'aria-checked': String(viewMode === key), text: label, onclick: () => {
      viewMode = key; remember('view', key); drawSwitch();
      grid.hidden = key === 'shelf'; shelfView.hidden = key !== 'shelf';
      loadBooks().catch(oops);
    } }))); roving(viewSwitch); };
  drawSwitch();
  grid.hidden = viewMode === 'shelf';
  function drawShelf(items) {
    if (viewMode !== 'shelf') { fill(shelfView); return; }
    fill(shelfView, libraryShelf(items, recall('order', 'title'), () => loadBooks().catch(oops)),
      el('p', { class: 'small dim', text: 'Longer books stand thicker. Striped spines are not on the server. Quieter spines you have read.' }));
  }
  // A long library sorted by title or author gets its letters above the books: press one to jump to it.
  const letters = el('nav', { class: 'lib-letters', 'aria-label': 'Jump to a letter', hidden: true });
  function drawLetters(shown) {
    const order = recall('order', 'title');
    const marks = [];  // [letter, the first card or spine filed under it]
    if (order !== 'added' && shown.length >= LETTERS_FROM) {
      if (viewMode === 'shelf') shelfView.querySelectorAll('.slot[data-letter]').forEach((slot) => marks.push([slot.dataset.letter, slot]));
      else shown.forEach((item, index) => { const letter = orderLetter(item, order); if (!marks.some(([seen]) => seen === letter)) marks.push([letter, grid.children[index]]); });
    }
    letters.hidden = marks.length < 3;
    fill(letters, ...(letters.hidden ? [] : marks.map(([letter, target]) => el('button', { class: 'linkish', type: 'button', text: letter,
      'aria-label': letter === '#' ? 'Jump to the books filed under numbers or no name' : 'Jump to ' + letter, onclick: () => {
        target.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
        const first = target.querySelector('a, button') || target;
        first.focus({ preventScroll: true });
      } }))));
  }
  // Keyboard users jump past the search to the books (a button: a #link would change the page).
  Object.assign(grid, { id: 'lib-results', tabIndex: -1 });
  grid.setAttribute('aria-label', 'Books');
  const skipToBooks = el('button', { class: 'skip', type: 'button', text: 'Skip to the books', onclick: () => grid.focus() });
  setMain(skipToBooks,
    el('div', { class: 'row between page-top' }, pageHead('Library',
        isGuest() ? 'Browse and download. Nothing is tracked for guests.' : 'The family\'s books, with the ones you have read elsewhere and on Kindle.'),
      isGuest() ? null : el('a', { class: 'btn', href: '#/add', text: 'Add a book' })),
    appState.library_available ? null : el('p', { class: 'bad', text: 'The book library could not be found. Check the CALIBRE_LIBRARY folder in the settings.' }),
    el('div', { class: 'lib-bar' }, sectionRow, tabRow, gamesLink),
    el('div', { class: 'lib-search', role: 'search' }, box, searchBtn, tagsToggle, helpBtn),
    helpBox, chipsRow, tagsBox,
    seriesBox, el('div', { class: 'lib-count' }, count, el('div', { class: 'row gap8 lib-view' }, pickBtn, viewSwitch), picksToggle, picks), pickNote, letters, grid, shelfView);
  draw();
  loadStates().then(() => loadBooks()).catch(() => { /* the badges are a nicety */ });
}

// ------------------------------------------------------------- game books
// Tabletop books (and novels or comics carrying a game's tag) by Game › Edition › Product line; the cards that
// keep small game books from flooding the library; nested tags in the tag picker; what each person hides.
// The grouping itself is worked out on the server (tabletop.py); these only draw it.

const ROLE_PLURAL = { Rulebook: 'Rulebooks', Adventure: 'Adventures', 'Player aid': 'Player aids', 'GM aid': 'GM aids' };
const ROLE_WORD = { Rulebook: 'rulebook', Adventure: 'adventure', 'Player aid': 'player aid', 'GM aid': 'GM aid' };
const NO_GAME = 'Game not known';
// the library keeps three-letter codes ("rus"); the badge shows two letters and says the whole name on hover
const LANGUAGES = { rus: ['RU', 'Russian'], ukr: ['UK', 'Ukrainian'], deu: ['DE', 'German'], ger: ['DE', 'German'], fra: ['FR', 'French'],
  fre: ['FR', 'French'], spa: ['ES', 'Spanish'], ita: ['IT', 'Italian'], por: ['PT', 'Portuguese'], pol: ['PL', 'Polish'],
  nld: ['NL', 'Dutch'], dut: ['NL', 'Dutch'], swe: ['SV', 'Swedish'], ces: ['CS', 'Czech'], cze: ['CS', 'Czech'], hun: ['HU', 'Hungarian'],
  tur: ['TR', 'Turkish'], ell: ['EL', 'Greek'], gre: ['EL', 'Greek'], jpn: ['JA', 'Japanese'], kor: ['KO', 'Korean'], zho: ['ZH', 'Chinese'], chi: ['ZH', 'Chinese'] };

function langBadge(book) {
  if (!book.language) return null;
  const [code, name] = LANGUAGES[book.language] || [book.language.slice(0, 3).toUpperCase(), book.language];
  return el('span', { class: 'lang', title: 'In ' + name, 'aria-label': 'In ' + name, text: code });
}

// "Pathfinder 2e" under "Pathfinder" reads "2e" (tabletop.short_name does the same on the server)
function shortTag(tag, parent) {
  if (parent && tag.toLowerCase().startsWith(parent.toLowerCase()) && tag.length > parent.length) {
    const rest = tag.slice(parent.length).replace(/^[\s:\-–·]+/, '');
    if (rest) return rest;
  }
  return tag;
}

const tabletopLink = (focus) => '#/tabletop/' + encodeURIComponent(qs(focus));
const isMaps = (book) => /\bmaps?\b|flip-?mats?|\btiles?\b/i.test(book.title);
const isPlayersGuide = (book) => /players?'?s? ?guide/i.test(book.title);

// Small game books shown together in the library: an adventure series (with its player's guide and maps) is one
// card, and player or GM aids that belong to no series are one card per game, edition and role. Rulebooks and
// lone adventures stay cards of their own. A "group" of one is just its book.
function groupGameBooks(books) {
  const groups = new Map(), out = [];
  for (const book of books) {
    const small = book.kind === 'Tabletop' && book.in_library && book.role && book.role !== 'Rulebook';
    const by = !small ? null : book.game_series ? 'series' : book.role !== 'Adventure' ? 'role' : null;
    if (!by) { out.push(book); continue; }
    const key = [by, book.game, book.edition, by === 'series' ? book.game_series : book.role].join('|').toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { game_group: true, by, game: book.game, edition: book.edition, role: book.role, items: [], added_at: '',
        title: by === 'series' ? book.game_series : (book.edition || book.game || 'Game books') + ' · ' + ROLE_PLURAL[book.role], author: '' };
      groups.set(key, group);
      out.push(group);
    }
    group.items.push(book);
    if ((book.added_at || '') > group.added_at) group.added_at = book.added_at;
  }
  return out.map((item) => (item.game_group && item.items.length < 2 ? item.items[0] : item));
}

// "6 parts + Player's Guide + maps", or "34 GM aids"
function gameGroupLine(group) {
  if (group.by === 'role') return plural(group.items.length, ROLE_WORD[group.role]);
  const of = (role) => group.items.filter((book) => book.role === role);
  const adventures = of('Adventure'), players = of('Player aid'), gms = of('GM aid');
  return [adventures.length ? plural(adventures.length, 'part') : '',
    players.length === 1 && isPlayersGuide(players[0]) ? "Player's Guide" : players.length ? plural(players.length, 'player aid') : '',
    gms.length && gms.every(isMaps) ? 'maps' : gms.length ? plural(gms.length, 'GM aid') : ''].filter(Boolean).join(' + ');
}

function gameStack(group) {
  const first = group.items.find((book) => book.has_cover) || group.items[0];
  const focus = group.by === 'role' ? { game: group.game || NO_GAME, edition: group.edition, role: group.role }
    : { game: group.game || NO_GAME, edition: group.edition, key: group.items[0].key };
  const href = tabletopLink(focus);
  const line = gameGroupLine(group);
  const read = group.items.filter((book) => book.status === 'finished').length;
  const coverProps = { href, class: 'cover' + (first.has_cover ? ' has-img' : '') + titleSize(group.title), title: group.title,
    'aria-label': group.title + ', ' + line, style: '--cv:' + coverColor(group.title) + (first.has_cover ? ';background-image:url(' + coverUrl(first) + ')' : '') };
  return el('div', { class: 'book' },
    el('div', { class: 'coverwrap stack-of' }, el('a', coverProps, el('span', { class: 'fmt', text: plural(group.items.length, 'book') }),
      el('span', { class: 't', text: first.has_cover ? '' : group.title }))),
    el('a', { class: 'card-title', href, title: group.title, text: group.title }),
    el('div', { class: 'small dim card-line', title: line, text: line }),
    el('div', { class: 'card-tags' }, el('span', { class: 'lab', text: ['Tabletop', group.by === 'series' ? group.edition || group.game : ''].filter(Boolean).join(' · ') })),
    isGuest() ? null : el('div', { class: 'small card-line', text: read ? read + ' of ' + group.items.length + ' read' : 'Not started' }),
    el('div', { class: 'card-rating' }),
    el('div', { class: 'card-foot' }, el('a', { class: 'btn sm', href, 'aria-label': 'Open ' + group.title, text: 'Open' })));
}

// The tag picker's list as a tree: each tag followed by the tags nested under it, which read short ("2e").
function nestTags(list) {
  const byName = new Map(list.map((entry) => [entry.tag.toLowerCase(), entry]));
  const kids = new Map();
  for (const entry of list) {
    const up = (entry.parent || '').toLowerCase();
    if (up && byName.has(up)) { if (!kids.has(up)) kids.set(up, []); kids.get(up).push(entry); }
  }
  const out = [], seen = new Set();
  const walk = (entry, depth, parent) => {
    if (seen.has(entry.tag.toLowerCase())) return;
    seen.add(entry.tag.toLowerCase());
    out.push(Object.assign({}, entry, { depth, label: depth ? shortTag(entry.tag, parent) : entry.tag }));
    for (const kid of (kids.get(entry.tag.toLowerCase()) || []).sort((left, right) => left.tag.localeCompare(right.tag))) walk(kid, depth + 1, entry.tag);
  };
  for (const entry of list) if (!entry.parent || !byName.has(entry.parent.toLowerCase())) walk(entry, 0, '');
  for (const entry of list) walk(entry, 0, '');  // anything a loop left out
  // back into groups: a tag with others under it wears them in one box
  const groups = [];
  for (const entry of out) {
    if (entry.depth && groups.length) groups[groups.length - 1].push(entry);
    else groups.push([entry]);
  }
  return groups;
}

// The tags and roles this person hides from their own library feed, in the library's Refine panel.
function hiddenFeedBox(onChange) {
  const box = el('div', { class: 'lib-opt' });
  const choices = el('datalist', { id: 'hide-choices' });
  const input = el('input', { type: 'text', list: 'hide-choices', maxlength: 60, placeholder: 'A tag, or a role such as GM aid',
    'aria-label': 'Tag or role to hide from my library', class: 'hide-in' });
  let names = [];
  const save = (next) => api('PUT', '/api/me/hidden', { hidden: next }).then((reply) => { names = reply.hidden; draw(); onChange(); }).catch(oops);
  const draw = () => fill(box, el('span', { class: 'lab', text: 'Hidden' }),
    el('div', { class: 'terms', role: 'list', 'aria-label': 'Hidden from my library' }, names.map((name) => el('span', { class: 'term', role: 'listitem' },
      el('span', { class: 'val lead', text: name }),
      el('button', { class: 'x', type: 'button', text: '×', 'aria-label': 'Show ' + name + ' in my library again', onclick: () => save(names.filter((other) => other !== name)) })))),
    el('form', { class: 'row', onsubmit: (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (name) { input.value = ''; save(names.concat(name)); }
    } }, input, choices, el('button', { class: 'btn sm', type: 'submit', text: 'Hide from my library' })),
    el('span', { class: 'small dim', text: names.length ? 'Hidden books still turn up when you search, and under Game books.' : 'Nothing hidden. Hide a tag or a role to keep those books out of your library list.' }));
  api('GET', '/api/me/hidden').then((reply) => {
    names = reply.hidden;
    draw();
    return api('GET', '/api/tags?' + qs({ merged: 1, scopes: 'family,epub,community' })).then((tags) => fill(choices,
      reply.roles.concat(tags.tags.map((tag) => tag.tag)).map((name) => el('option', { value: name }))));
  }).catch(() => { /* a nicety */ });
  draw();
  return box;
}

// Every game book, by Game › Edition › Product line. Hidden tags still show here.
async function pageTabletop(focusText) {
  nameThePage('Game books');
  const focus = new URLSearchParams(decodeURIComponent(focusText || ''));
  const data = await api('GET', '/api/books?' + qs({ view: 'tabletop' }));
  const books = data.books;
  let hiddenNow = (data.hidden || []).slice();
  const view = { game: focus.get('game') || '', edition: focus.has('edition') ? focus.get('edition') : null,
    roles: new Set(focus.get('role') ? [focus.get('role')] : []), open: focus.get('key') || '' };
  const gameRow = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Game' });
  const editionRow = el('div', { class: 'tabs sm', role: 'group', 'aria-label': 'Edition' });
  const roleRow = el('div', { class: 'terms', role: 'group', 'aria-label': 'Show only these' });
  const hideRow = el('div', { class: 'row gap10' });
  const body = el('div', { class: 'stack gap28' });
  const shown = (book) => !view.roles.size || view.roles.has(book.role);
  const isHidden = (name) => hiddenNow.some((tag) => tag.toLowerCase() === name.toLowerCase());

  // Inside an adventure path a part says its number where the author would be.
  const asPart = (book) => (book.role === 'Adventure' && book.game_index
    ? Object.assign({}, book, { author: 'Part ' + book.game_index + (book.author && book.author !== 'Unknown' ? ' · ' + book.author : '') }) : book);
  // after "Add to my list" and the like: the same game and edition again, with that book's line open
  const refresh = async (key) => {
    const fresh = await api('GET', '/api/books?' + qs({ view: 'tabletop' }));
    books.splice(0, books.length, ...fresh.books);
    data.tree = fresh.tree;
    view.open = key;
    draw();
  };
  const card = (book) => bookCard(asPart(book), () => refresh(book.key).catch(oops));

  function lineSummary(items) {
    const count = {};
    for (const book of items) { const word = ROLE_WORD[book.role] || 'book'; count[word] = (count[word] || 0) + 1; }
    return Object.entries(count).map(([word, many]) => plural(many, word)).join(', ');
  }
  function lineBox(line, openAll) {
    const items = line.items.map((at) => books[at]).filter(shown);
    if (!items.length) return null;
    const holder = el('div', { class: 'shelf' });
    const draw = () => { if (!holder.childElementCount) fill(holder, items.map(card)); };
    const box = el('details', { class: 'tt-line', ontoggle: () => { if (box.open) draw(); } },
      el('summary', {}, el('span', { class: 'tt-name', text: line.name }), el('span', { class: 'small dim', text: lineSummary(items) })), holder);
    if (openAll || (view.open && items.some((book) => book.key === view.open))) { box.open = true; draw(); }
    if (view.open && items.some((book) => book.key === view.open)) requestAnimationFrame(() => box.scrollIntoView({ block: 'start' }));
    return box;
  }
  function editionBox(edition, titled, openAll) {
    const lines = edition.lines.map((line) => lineBox(line, openAll)).filter(Boolean);
    if (!lines.length) return null;
    return el('section', { class: 'stack' }, titled ? el('h2', { class: 'tt-edition', text: edition.edition || edition.label }) : null, lines);
  }

  function hideButton(name) {
    if (isGuest() || !name) return null;
    const hidden = isHidden(name);
    return el('button', { class: 'btn sm', type: 'button', 'aria-pressed': String(hidden),
      text: hidden ? 'Show ' + name + ' in my library again' : 'Hide ' + name + ' from my library', onclick: async () => {
        const next = hidden ? hiddenNow.filter((tag) => tag.toLowerCase() !== name.toLowerCase()) : hiddenNow.concat(name);
        try {
          hiddenNow = (await api('PUT', '/api/me/hidden', { hidden: next })).hidden;
          toast(hidden ? name + ' is back in your library.' : name + ' is hidden from your library. It still shows here and when you search.');
        } catch (err) { oops(err); }
        draw();
      } });
  }

  function draw() {
    const game = data.tree.find((entry) => entry.game === view.game) || data.tree[0];
    if (!game) {
      fill(body, el('p', { class: 'dim', text: 'No game books yet. Books sorted as Tabletop, and novels or comics with a game\'s tag, show here.' }));
      return;
    }
    view.game = game.game;
    fill(gameRow, data.tree.map((entry) => el('button', { type: 'button', 'aria-pressed': String(entry === game),
      title: entry.parent ? entry.parent + ' › ' + entry.game : entry.game,
      onclick: () => { view.game = entry.game; view.edition = null; view.open = ''; draw(); } }, entry.game, el('span', { class: 'tt-n', text: entry.count }))));
    const edition = view.edition === null ? null : game.editions.find((entry) => entry.edition === view.edition) || null;
    editionRow.hidden = game.editions.length < 2;
    fill(editionRow, el('button', { type: 'button', 'aria-pressed': String(!edition), onclick: () => { view.edition = null; draw(); } }, 'All editions'),
      game.editions.map((entry) => el('button', { type: 'button', 'aria-pressed': String(entry === edition), title: entry.edition || entry.label,
        onclick: () => { view.edition = entry.edition; draw(); } }, entry.label, el('span', { class: 'tt-n', text: entry.count }))));
    const scope = edition ? [edition] : game.editions;
    const counts = {};
    for (const one of scope) for (const line of one.lines) for (const at of line.items) if (books[at].role) counts[books[at].role] = (counts[books[at].role] || 0) + 1;
    fill(roleRow, Object.keys(ROLE_PLURAL).filter((role) => counts[role]).map((role) => el('button', { class: 'tagpick', type: 'button',
      'aria-pressed': String(view.roles.has(role)), 'aria-label': (view.roles.has(role) ? 'Stop showing only ' : 'Show only ') + ROLE_PLURAL[role].toLowerCase(),
      onclick: () => { if (view.roles.has(role)) view.roles.delete(role); else view.roles.add(role); draw(); } },
      el('span', { class: 'val', text: ROLE_PLURAL[role] }), el('span', { class: 'n', text: counts[role] }))));
    fill(hideRow, hideButton(edition ? edition.edition : game.game === NO_GAME ? '' : game.game),
      view.roles.size === 1 ? hideButton([...view.roles][0]) : null);
    // a short list opens by itself; so does everything once one role is picked (the feed's "GM aids" card)
    const lineCount = scope.reduce((total, one) => total + one.lines.length, 0);
    const parts = scope.map((one) => editionBox(one, scope.length > 1, lineCount <= 2 || view.roles.size > 0)).filter(Boolean);
    fill(body, parts.length ? parts : [el('p', { class: 'dim', text: 'Nothing here with the roles picked. Pick another, or none to see everything.' })]);
    view.open = '';
  }

  setMain(back('#/library', 'Back to the library'),
    pageHead('Game books', 'Every role-playing game book, by game, edition and product line. Novels and comics set in a game\'s world are here too. Books you hide from your library still show here.'),
    el('div', { class: 'stack gap10' }, gameRow, editionRow, roleRow, hideRow),
    body);
  draw();
}

// Admin → Tidy tags: putting one tag under another ("Pathfinder 2e" under "Pathfinder"). Asking for the
// outer tag then finds the books with the inner ones too, and the tag picker shows them as a tree.
function tagNestPanel() {
  const box = el('section', { class: 'panel cut' }, head('Nested tags'), el('p', { class: 'small dim', text: 'Loading…' }));
  const tag = el('input', { type: 'text', maxlength: 60, list: 'nest-choices' });
  const parent = el('input', { type: 'text', maxlength: 60, list: 'nest-choices' });
  const choices = el('datalist', { id: 'nest-choices' });
  const send = (body, done) => api('POST', '/api/admin/tag-parents', body).then(() => { toast(done); tag.value = ''; parent.value = ''; reload(); }).catch(oops);
  function draw(data) {
    const byParent = {};
    for (const pair of data.parents) (byParent[pair.parent] = byParent[pair.parent] || []).push(pair.tag);
    fill(box, head('Nested tags'),
      el('p', { class: 'small dim', text: 'Put a tag under another, such as Pathfinder 2e under Pathfinder. Picking the outer tag in a search then finds the books with the inner ones too, and the tag list shows them as a tree. The sorter nests game editions by itself.' }),
      Object.keys(byParent).length ? el('div', { class: 'list' }, Object.entries(byParent).map(([up, tags]) => el('div', { class: 'row gap8' },
        el('strong', { text: up }), el('span', { class: 'dim', 'aria-hidden': 'true', text: '›' }),
        tags.map((name) => el('span', { class: 'term' }, el('span', { class: 'val', style: 'padding-left:10px', text: shortTag(name, up), title: name }),
          el('button', { class: 'x', type: 'button', text: '×', 'aria-label': 'Take ' + name + ' out from under ' + up,
            onclick: () => send({ tag: name, parent: '' }, name + ' is no longer under ' + up + '.') })))))) : el('p', { class: 'small dim', text: 'No tags are nested yet.' }),
      el('form', { class: 'row end', onsubmit: (event) => {
        event.preventDefault();
        if (tag.value.trim() && parent.value.trim()) send({ tag: tag.value, parent: parent.value }, tag.value.trim() + ' is now under ' + parent.value.trim() + '.');
      } }, field('Tag', tag), field('Goes under', parent), choices, el('button', { class: 'btn', type: 'submit', text: 'Nest' })));
  }
  const reload = () => api('GET', '/api/admin/tag-parents').then(draw).catch(oops);
  reload();
  api('GET', '/api/tags?' + qs({ merged: 1 })).then((tags) => fill(choices, tags.tags.map((entry) => el('option', { value: entry.tag })))).catch(() => {});
  return box;
}

// ------------------------------------------------- series by chapter

const seriesCover = (followed) => '/api/series/' + followed.id + '/cover';
// A series followed chapter by chapter, in the library beside the books, tagged "Chapter by chapter" and with
// how far publication has got.
const PUB_BADGE = { Ongoing: 'ok', Hiatus: 'dim', Finished: '', Cancelled: 'bad', Licensed: 'dim' };
function chapterCard(item, onChange) {
  const href = '#/series/' + item.series_id;
  const genres = item.tags.community;
  const done = item.status === 'finished' && !isGuest();
  return el('div', { class: 'book' },
    el('div', { class: 'coverwrap' + (done ? ' done' : '') },
      el('a', { href, class: 'cover has-img' + titleSize(item.title), title: item.title,
          style: '--cv:' + coverColor(item.title) + ';background-image:url(' + seriesCover({ id: item.series_id }) + ')' },
        el('span', { class: 'fmt', text: 'Chapters' }), el('span', { class: 't', text: '' })),
      done ? el('span', { class: 'readnote', text: 'All caught up' }) : null),
    el('a', { class: 'card-title', href, title: item.title, text: item.title }),
    el('div', { class: 'small dim card-line', text: [item.author, item.source].filter(Boolean).join(' · ') }),
    el('div', { class: 'card-tags', title: genres.join(' · ') }, genres.length ? el('span', { class: 'lab', text: genres.slice(0, 3).join(' · ') }) : null,
      genres.length > 3 ? el('span', { class: 'more', 'aria-label': (genres.length - 3) + ' more tags', text: '+' + (genres.length - 3) }) : null),
    el('div', { class: 'small card-line', text: !item.chapters ? 'No chapters found yet' : isGuest() ? plural(item.chapters, 'chapter')
      : item.read + ' of ' + plural(item.chapters, 'chapter') + ' read' + (item.unread && item.read ? ' · ' + item.unread + ' new' : '') }),
    el('div', { class: 'card-rating small' }, !isGuest() && item.rating ? el('div', { text: 'Series rating: ' + item.rating + ' of 5' }) : null),
    el('div', { class: 'card-foot' },
      el('div', { class: 'row gap6' }, el('span', { class: 'badge', text: 'Chapter by chapter' }),
        item.publication ? el('span', { class: 'badge ' + (PUB_BADGE[item.publication] || ''), text: item.publication }) : null,
        // the same title is followed from another site as well: one of the two is a spare (its page says which is which)
        item.also && item.also.length ? el('span', { class: 'badge warn', text: 'Followed twice',
            title: 'Also followed from ' + item.also.map((other) => other.source || 'another site').join(' and ') }) : null),
      // The chapters kept so far as one comic file, to keep or give someone; a long series has a file per 50 chapters.
      item.file_parts === 1 ? el('a', { class: 'btn sm', href: '/api/series/' + item.series_id + '/file/1', download: '',
          'aria-label': 'Download ' + item.title + ' as a comic file', text: 'Download CBZ' })
        : item.file_parts > 1 ? el('a', { class: 'btn sm', href,
            'aria-label': item.title + ': ' + item.file_parts + ' comic files to download, on the series page',
            text: 'CBZ · ' + item.file_parts + ' parts' }) : null,
      // As for a book: on my list, it goes to my reading app as one book with a chapter list.
      isGuest() ? el('a', { class: 'btn sm', href, text: 'Open the series' })
        : item.on_shelf ? el('div', { class: 'small ok', text: 'On my list' })
        : el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Add to my list: ' + item.title, text: 'Add to my list',
          onclick: () => api('POST', '/api/series/' + item.series_id + '/mine',
              { on: true }).then(() => { toast('In your books: your reading app gets it as one book, with a chapter list.'); onChange(); }).catch(oops) })));
}

// What a search of the reading sites found, one heading per site. after() runs once a series is followed.
function seriesHits(data, after) {
  if (!data.sources) return [el('p', { class: 'warn', role: 'status',
      }, 'The series server has no sources yet, so there is nowhere to search. An admin adds them in the series server itself; ',
      guide('13-manga-and-series-by-chapter.md', 'guide 13'), ' shows how.')];
  const hits = data.groups.filter((group) => group.results.length);
  const quiet = data.groups.filter((group) => group.error).map((group) => group.source);
  return [
    hits.length ? null : el('p', { class: 'dim', role: 'status', text: 'Nothing found. Try fewer words.' }),
    ...hits.map((hit) => el('div', { class: 'stack gap8' }, el('h3', { text: hit.source }),
      el('div', { class: 'list' }, hit.results.map((result) => {
        const btn = el('button', { class: 'btn pri', type: 'button', text: 'Follow', 'aria-label': 'Follow ' + result.title, onclick: async () => {
          btn.disabled = true; btn.textContent = 'Following…';
          try { const added = await api('POST', '/api/series/' + result.id + '/follow',
              { on: true }); toast('Following ' + result.title + '. ' + plural(added.queued,
              'chapter') + ' queued to download.'); btn.textContent = 'Following'; if (after) after(); } catch (err) { btn.disabled = false; btn.textContent = 'Follow'; oops(err); }
        } });
        return el('div', { class: 'row between' },
          el('div', { class: 'row' }, el('img', { class: 'thumb', src: seriesCover(result), alt: '', loading: 'lazy' }), el('a', { href: '#/series/' + result.id, text: result.title })),
          result.following ? el('span', { class: 'ok', text: 'Following' }) : btn);
      })))),
    quiet.length ? el('p', { class: 'small dim', text: 'No answer from: ' + quiet.join(', ') + '.' }) : null];
}

// The top of Library → Graphic novels: the series being followed, and a box to follow another.
function seriesShelf() {
  if (!appState.series) {
    return isAdmin() ? el('p', { class: 'small dim', text: 'Manga and manhwa read chapter by chapter can be kept here too. Guide 13 in the docs folder explains how to switch that on.' }) : null;
  }
  const note = el('p', { class: 'small dim', role: 'status', text: 'Loading…' });
  const found = el('div', { class: 'stack' });
  const searchBox = el('input', { type: 'search', placeholder: 'Title of a manga or manhwa' });
  async function load() {
    const data = await api('GET', '/api/series');
    note.textContent = data.series.length ? plural(data.series.length, 'series',
        'series') + ' followed, shown with the other graphic novels below and tagged "Chapter by chapter"' + (data.queued ? ' · ' + plural(data.queued,
        'chapter') + ' still downloading' : '') + '.'
      : (canRequest() ? 'No series followed yet. Search below to follow one.' : 'No series followed yet.');
    // The same title followed from two sites: named here, each copy a link, so the spare is easy to find.
    const spare = data.series.filter((followed) => followed.also && followed.also.length);
    twice.hidden = !spare.length;
    fill(twice, 'Followed from more than one site: ', spare.flatMap((followed, index) => [index ? ', ' : '',
      el('a', { href: '#/series/' + followed.id, text: followed.title + (followed.source ? ' (' + followed.source + ')' : '') })]),
      '. One copy of each is enough; an admin can delete the spare from its page.');
  }
  const twice = el('p', { class: 'small warn', role: 'status', hidden: true });
  async function search() {
    if (searchBox.value.trim().length < 2) return;
    fill(found, el('p', { class: 'dim', role: 'status', text: 'Searching the reading sites…' }));
    try {
      const data = await api('GET', '/api/series/search?' + qs({ q: searchBox.value.trim() }));
      fill(found, ...seriesHits(data, () => load().catch(oops)));
    } catch (err) { fill(found, el('p', { class: 'bad', role: 'status', text: err.message })); }
  }
  // Once something is followed, the panel is one line; following another opens on request.
  const more = el('div', { class: 'stack', id: 'series-follow', hidden: true },
    el('p', { class: 'small dim',
        text: 'Manga and manhwa followed on reading sites. Every chapter is downloaded and kept on the server. Reading progress here is shared by everyone who can see this shelf.' }),
    canRequest() ? el('form', { class: 'row end', role: 'search', onsubmit: (event) => { event.preventDefault(); search(); } },
        field('Follow a new series', searchBox), el('button', { class: 'btn', type: 'submit', text: 'Search' })) : null,
    found);
  const open = el('button', { class: 'btn sm', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'series-follow', hidden: true,
    text: canRequest() ? 'Follow a new series' : 'About this shelf', onclick: () => {
      more.hidden = !more.hidden; open.setAttribute('aria-expanded', String(!more.hidden));
      if (!more.hidden && canRequest()) searchBox.focus();
    } });
  load().then(() => { const none = note.textContent.startsWith('No series'); more.hidden = none ? false : more.hidden; open.hidden = none; })
    .catch((err) => { note.className = 'small bad'; note.textContent = err.message; more.hidden = false; });
  return el('section', { class: 'panel cut', 'aria-label': 'Series by chapter' },
    head('Series, chapter by chapter', el('button', { class: 'btn', type: 'button', text: 'Look for new chapters',
        onclick: async () => { try { await api('POST',
        '/api/series/check'); toast('Checking every series. New chapters appear here as they are found.'); } catch (err) { oops(err); } } })),
    el('div', { class: 'row between' }, note, open),
    twice,
    more);
}

// A long description, cut to a few lines on a phone with "Read more" (computers show it all).
function clampText(text) {
  const para = el('p', { class: 'small clamp', style: 'white-space:pre-line', text });
  const more = el('button', { class: 'linkish small', type: 'button', text: 'Read more', onclick: () => {
    const open = para.classList.toggle('open'); more.textContent = open ? 'Show less' : 'Read more'; more.setAttribute('aria-expanded', String(open));
  }, 'aria-expanded': 'false' });
  return el('div', { class: 'clampbox' }, para, text.length > 240 ? more : null);
}

// "every week, on Mondays" and when the next one should come, from the dates the site gave each chapter
function scheduleLine(info) {
  const plan = info.cadence || {};
  if (!plan.last) return null;
  const quiet = Math.round((Date.now() - new Date(plan.last + 'T00:00:00').getTime()) / 86400000);
  const lastText = 'Newest chapter went up ' + (quiet < 1 ? 'today' : quiet === 1 ? 'yesterday' : plural(quiet, 'day') + ' ago') + ' (' + niceDate(plan.last) + ').';
  const done = info.status === 'Finished' || info.status === 'Cancelled';
  const how = plan.weekday ? (plan.every === 14 ? 'every other week' : 'every week') + ', on ' + plan.weekday
    : plan.every ? 'about ' + (plan.every === 1 ? 'every day' : 'every ' + plural(plan.every, 'day')) : '';
  const rhythm = !how ? '' : plan.paused ? ' It used to come ' + how + '; nothing since for far longer than that, so it may be on a break.'
    : ' Usually ' + how + '.';
  let next = '';
  if (plan.next && !done) {
    next = plan.late ? ' The next was due ' + niceDate(plan.next) + ' and has not turned up yet.'
      : ' Next expected around ' + new Date(plan.next + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) + '.';
    if (info.following && !plan.late) next += ' Family Hub looks for it that day.';
  }
  return el('p', { class: 'small ' + (plan.late || plan.paused ? 'warn' : 'dim'), text: lastText + rhythm + next });
}

// What is asked before a series is deleted: the series and its site by name, and plainly what goes.
function deleteSeriesWords(info) {
  const going = [info.following ? 'It will no longer be followed' : 'It is not followed now',
    'any of its chapters still waiting to download come off the queue',
    info.downloaded ? 'the ' + plural(info.downloaded, 'chapter') + ' kept on the server ' + (info.downloaded === 1 ? 'is' : 'are') + ' deleted'
      + (info.files.length ? ', with the comic file' + (info.files.length > 1 ? 's' : '') + ' made from them' : '') : '',
    info.set_aside ? 'the ' + plural(info.set_aside, 'chapter') + ' of it set aside in needs-attention ' + (info.set_aside === 1 ? 'goes' : 'go') + ' too' : ''];
  const kept = info.also.map((other) => other.source || 'another site').join(' and ');
  return 'Delete "' + info.title + '"' + (info.source ? ' from ' + info.source : '') + ' for good? ' + going.filter(Boolean).join(', ') + '. It comes out of everyone\'s My list. '
    + (kept ? 'The copy from ' + kept + ' stays, and what was read here is marked read there. ' : 'No other copy of it is followed, so it will be gone from the library. ')
    + 'This cannot be undone.';
}

async function pageSeries(id) {
  const info = await api('GET', '/api/series/' + encodeURIComponent(id));
  nameThePage(info.title);
  const again = () => pageSeries(id).catch(oops);
  const mark = (ids, read) => api('POST', '/api/series/chapters/read', { ids, read }).then(again).catch(oops);
  const list = info.chapters_list.slice().reverse();
  const missing = info.chapters_list.filter((chapter) => !chapter.downloaded).length;
  setMain(
    back('#/library/graphic', 'Back to graphic novels'),
    el('div', { class: 'detail' },
      el('div', { class: 'bside' }, el('div', { class: 'cover has-img', style: '--cv:' + coverColor(info.title) + ';background-image:url(' + seriesCover(info) + ')' })),
      el('div', { class: 'stack' }, el('h1', { class: 'glow' + titleFit(info.title), text: info.title }),
        el('p', { class: 'dim', text: [info.author, info.status, info.source].filter(Boolean).join(' · ') }),
        info.genres.length ? el('div', { class: 'row gap6', 'aria-label': 'Genres on the reading site' }, info.genres.map((genre) => el('span', { class: 'tag', text: genre }))) : null,
        el('p', { text: plural(info.chapters, 'chapter') + ' · ' + info.read + ' read · ' + info.downloaded + ' kept on the server' }),
        scheduleLine(info),
        info.chapters ? null : el('p', { class: 'small warn', text: (info.source || 'This site') + ' lists no chapters for this series. '
          + 'Sites often list the same series twice, one copy empty: go back and try the same title again, or the one from another site.' }),
        info.doubles ? el('p', { class: 'small dim', text: 'The site lists ' + plural(info.doubles,
            'chapter') + ' twice. Only one copy of each is kept: the 18+ or uncensored one when there is one.' }) : null,
        info.status === 'Finished' || info.status === 'Cancelled' ? el('p', { class: 'small dim',
            text: 'Publication is ' + (info.status === 'Finished' ? 'finished' : 'cancelled') + ', so new chapters are not looked for. Every chapter found is kept. "Look for new chapters" below still checks once.' }) : null,
        // The same title followed from another site too: say where, with enough to tell the keeper from the spare.
        info.also.length ? el('p', { class: 'small warn' }, 'Also followed from ',
          info.also.flatMap((other, index) => [index ? ' and ' : '', el('a', { href: '#/series/' + other.id, text: other.source || 'another site' }),
            ' (' + plural(other.chapters, 'chapter') + ', ' + other.downloaded + ' kept, ' + other.read + ' read)']),
          '. One copy is enough: ' + (info.can_delete ? 'Delete series, on the copy you do not want, removes it for good.' : 'an admin can delete the spare.')) : null,
        info.description ? clampText(info.description) : null,
        el('div', { class: 'row' },
          info.next ? el('a', { class: 'btn pri', href: '#/read/' + info.id + '/' + info.next.order, text: (info.read ? 'Continue: ' : 'Start: ') + info.next.name }) : null,
          !canRequest() ? null : el('button', { class: 'btn', type: 'button', text: info.following ? 'Stop following' : 'Follow', onclick: async () => {
            if (info.following && !(await ask('Stop following ' + info.title + '? New chapters will no longer be fetched. The chapters already kept stay on the server.',
                { yes: 'Stop following' }))) return;
            try { const added = await api('POST', '/api/series/' + info.id + '/follow',
                { on: !info.following }); toast(info.following ? 'No longer following.' : 'Following. ' + plural(added.queued,
                'chapter') + ' queued to download.'); again(); } catch (err) { oops(err); }
          } }),
          // Every kept chapter as one book in the reading app's catalogue, with a contents entry per chapter.
          el('button', { class: 'btn', type: 'button', text: info.mine ? 'On my list' : 'Add to my list', 'aria-pressed': String(!!info.mine),
            title: 'Your reading app (Readest) gets every kept chapter as one book, and a longer copy as new chapters arrive.', onclick: async () => {
              try { await api('POST', '/api/series/' + info.id + '/mine',
                  { on: !info.mine }); toast(info.mine ? 'Taken out of your books.' : 'In your books: your reading app gets it as one book, with a chapter list.'); again(); } catch (err) { oops(err); }
            } }),
          missing && !info.local && canRequest() ? el('button', { class: 'btn', type: 'button', text: 'Keep the ' + plural(missing,
              'missing chapter'), onclick: async () => { try { const added = await api('POST',
              '/api/series/' + info.id + '/download'); toast(plural(added.queued,
              'chapter') + ' queued to download.'); } catch (err) { oops(err); } } }) : null,
          el('button', { class: 'btn', type: 'button', text: 'Look for new chapters', onclick: async () => { try { await api('GET',
              '/api/series/' + info.id + '?refresh=1'); toast('Chapter list refreshed.'); again(); } catch (err) { oops(err); } } }),
          info.unread ? el('button', { class: 'btn', type: 'button', text: 'Mark all as read',
              onclick: () => mark(info.chapters_list.filter((chapter) => !chapter.read).map((chapter) => chapter.id), true) }) : null,
          // Admins: this copy gone for good (Stop following keeps its chapters). For the spare of a series followed twice.
          info.can_delete ? el('button', { class: 'btn danger', type: 'button', text: 'Delete series', 'aria-label': 'Delete ' + info.title + ' for good',
            onclick: async (event) => {
              const btn = event.currentTarget;
              if (!(await ask(deleteSeriesWords(info), { yes: 'Delete series', danger: true }))) return;
              btn.disabled = true;
              try {
                const gone = await api('DELETE', '/api/series/' + info.id);
                toast(gone.message, false, 10000);
                location.hash = info.also.length ? '#/series/' + info.also[0].id : '#/library/graphic';  // to the copy kept, when there is one
              } catch (err) { btn.disabled = false; oops(err); }
            } }) : null))),
    info.files.length ? el('section', { class: 'panel cut stack' }, head('As comic files'),
      el('p', { class: 'small dim',
          text: 'Every kept chapter joined into one comic file (CBZ), with a chapter list inside, ' + (info.files.length > 1 ? 'in parts of 50 chapters. ' : '') + 'The server makes it by itself as chapters arrive; only the last part changes when new ones come.' }),
      el('div', { class: 'list' }, info.files.map((file) => el('div', { class: 'row between' },
        el('span', {}, el('strong', { text: info.files.length > 1 ? 'Part ' + file.part : info.title }), el('span', { class: 'small dim',
            text: ' · ' + plural(file.chapters,
            'chapter') + ' (' + file.first + (file.chapters > 1 ? ' – ' + file.last : '') + ')' + (file.size ? ' · ' + (file.size / 1048576).toFixed(0) + ' MB' : '') })),
        // a shorter copy made earlier still downloads while the newest chapters are being added
        file.state === 'ready' || file.older ? el('a', { class: 'btn sm', href: '/api/series/' + info.id + '/file/' + file.part, download: '',
            title: file.state === 'ready' ? null : 'The newest chapters are still being added; this is the copy made before them.',
            'aria-label': 'Download ' + file.title + ' as a comic file', text: 'Download CBZ' })
          : el('span', { class: 'small ' + (file.state === 'failed' ? 'bad' : 'dim'),
              text: file.state === 'making' ? 'Being put together…' : file.state === 'failed' ? 'Could not be made: ' + file.error : 'Waiting to be put together' }))))) : null,
    seriesOwn(info.title),
    el('section', { class: 'panel cut' }, head('Chapters'),
      list.length ? el('div', { class: 'scroll' }, foldTable(el('table', { style: 'min-width:760px' },
        el('thead', {}, el('tr', {}, ['Chapter', 'Went up', 'Read', 'On the server', ''].map((heading) => el('th', { scope: 'col', text: heading })))),
        el('tbody', {}, list.map((entry) => el('tr', {},
          el('th', { scope: 'row', style: 'font-weight:' + (entry.read ? 400 : 700) }, el('a', { href: '#/read/' + info.id + '/' + entry.order, text: entry.name })),
          // the date the reading site gives; a few sites give every chapter the day the series was added there
          el('td', { class: 'dim', text: entry.uploaded ? niceDate(new Date(entry.uploaded).toISOString()) : '' }),
          el('td', { class: entry.read ? 'dim' : '', text: entry.read ? 'Read' : 'Not yet' }),
          el('td', { class: entry.downloaded || info.local ? 'ok' : 'dim', text: entry.downloaded || info.local ? 'Kept' : 'Not yet' }),
          el('td', {}, el('div', { class: 'row' },
            entry.downloaded ? el('a', { class: 'btn', href: '/api/series/chapters/' + entry.id + '/file', 'aria-label': 'Download ' + entry.name + ' as a file', text: 'Download' }) : null,
            el('button', { class: 'btn', type: 'button', 'aria-label': (entry.read ? 'Mark as not read: ' : 'Mark as read: ') + entry.name,
                text: entry.read ? 'Mark unread' : 'Mark read', onclick: () => mark([entry.id], !entry.read) }))))))))) : el('p', { class: 'dim',
                text: 'No chapters found. Try "Look for new chapters".' })));
}

// One chapter, every page under the last: the way manhwa are drawn, and fine for manga on a tablet.
async function pageRead(id, order) {
  const info = await api('GET', '/api/series/' + encodeURIComponent(id));
  const orderNo = Number(order);
  const at = info.chapters_list.findIndex((candidate) => candidate.order === orderNo);
  if (at < 0) { location.hash = '#/series/' + id; return; }
  const chapter = info.chapters_list[at], before = info.chapters_list[at - 1], after = info.chapters_list[at + 1];
  const pages = el('div', { class: 'pages', role: 'status' }, el('p', { class: 'dim', text: 'Fetching the pages…' }));
  let marked = chapter.read;
  const done = async () => { if (marked) return; marked = true; try { await api('POST', '/api/series/chapters/read', { ids: [chapter.id],
      read: true }); } catch (err) { marked = false; oops(err); } };
  const nav = (where) => el('nav', { class: 'row between', 'aria-label': 'Chapters, ' + where },
    before ? el('a', { class: 'btn', href: '#/read/' + id + '/' + before.order, text: '← ' + before.name }) : el('span'),
    el('a', { href: '#/series/' + id, text: info.title }),
    after ? el('a', { class: 'btn', href: '#/read/' + id + '/' + after.order, text: after.name + ' →' }) : el('span'));
  const end = el('div', { class: 'row', style: 'justify-content:center' },
    after ? el('button', { class: 'btn pri', type: 'button', text: 'Next: ' + after.name, onclick: async () => { await done(); location.hash = '#/read/' + id + '/' + after.order; } })
      : el('button', { class: 'btn pri', type: 'button', text: 'Finished. Back to the series', onclick: async () => { await done(); location.hash = '#/series/' + id; } }));
  setMain(nav('top'), el('h1', { class: 'glow', text: chapter.name }), pages, end, nav('bottom'));
  window.scrollTo(0, 0);
  try {
    const data = await api('GET', '/api/series/chapters/' + chapter.id + '/pages');
    pages.removeAttribute('role');
    fill(pages, ...Array.from({ length: data.pages }, (_, index) => el('img',
        { src: '/api/series/' + id + '/chapter/' + chapter.order + '/page/' + index, alt: 'Page ' + (index + 1) + ' of ' + data.pages,
        loading: index < 3 ? 'eager' : 'lazy' })));
    // Reaching the end of the last page counts as having read the chapter.
    if (window.IntersectionObserver) new IntersectionObserver((seen, observer) => { if (seen.some((entry) => entry.isIntersecting)) { observer.disconnect(); done(); } }).observe(end);
  } catch (err) { fill(pages, el('p', { class: 'bad', text: err.message })); }
}

// ------------------------------------------------------------ book detail

// Where one book stands on one Kindle, with the button that fits.
function deviceLine(device, bookId, again) {
  const send = (label) => el('button', { class: 'btn', type: 'button', text: label, onclick: () => api('POST',
      '/api/books/' + bookId + '/send',
      { device_id: device.id }).then(() => { toast('Sending to ' + device.name + '.'); again(); }).catch(oops) });
  if (device.state === 'sent') return el('div', { class: 'row' }, el('span', { class: 'small ok',
      text: 'Sent to ' + device.name + ' · ' + niceDate(device.at) }), device.can_send ? send('Send again') : null);
  if (device.state === 'queued') return el('div', { class: 'row' }, el('span', { class: 'small dim', role: 'status', text: 'Sending to ' + device.name + '…' }));
  if (device.state === 'failed') return el('div', { class: 'row' }, el('span', { class: 'small bad',
      text: 'Not sent to ' + device.name + ': ' + device.reason }), device.can_send ? send('Try again') : null);
  return el('div', { class: 'row' }, device.can_send ? send('Send to ' + device.name) : el('span', { class: 'small dim', text: device.name + ': ' + device.why }));
}
let sendPolls = 0;

function tagSection(title, note, cls, list, onRemove, onAdd, addLabel, sub) {
  const input = el('input', { type: 'text', maxlength: 60 });
  return el('section', { class: 'stack' + (sub ? ' tagsub' : '') },
    sub ? el('div', { class: 'row gap8' }, el('h3', { text: title }), el('span', { class: 'small dim', text: note }))
      : head(title, el('span', { class: 'small dim', text: note })),
    el('div', { class: 'row gap8' }, list.length ? list.map((entry) => el('span', { class: 'chip tg' + (cls === 'mine' ? ' mine' : '') }, entry,
      onRemove ? el('button', { class: 'x', type: 'button', 'aria-label': 'Remove tag ' + entry, onclick: () => onRemove(entry), text: '×' }) : null))
      : el('span', { class: 'small dim', text: 'None yet.' })),
    onAdd ? el('form', { class: 'row end', onsubmit: (event) => { event.preventDefault(); if (input.value.trim()) onAdd(input.value.trim()); } },
      field(addLabel, input), el('button', { class: 'btn', type: 'submit', text: 'Add' })) : null);
}

// A heading's size by its length, so a long manga title does not take four lines of capitals.
function titleFit(title) {
  const length = (title || '').length;
  return length > 70 ? ' fit-xl' : length > 40 ? ' fit-l' : '';
}

// A "More" disclosure for actions used now and then; the dangerous ones go last inside it.
function moreMenu(items) {
  // Escape folds it back up, like the phone's More menu, and leaves focus on its button.
  return el('details', { class: 'more-menu', onkeydown: (event) => { if (event.key === 'Escape' && event.currentTarget.open) {
    event.currentTarget.open = false; event.currentTarget.querySelector('summary').focus(); } } },
  el('summary', { class: 'btn', text: 'More' }), el('div', { class: 'stack gap8' }, items));
}

async function pageBook(id) {
  const [book, sim] = await Promise.all([api('GET', '/api/books/' + id), api('GET', '/api/similar/' + id)]);
  // An old link to a second copy opens the book it is a copy of; its downloads and buttons belong to that book.
  if (String(book.id) !== String(id)) { history.replaceState(null, '', '#/book/' + book.id); lastHash = location.hash; id = book.id; }
  const again = () => pageBook(id).catch(oops);
  const post = (path, body, method) => api(method || 'POST', '/api/books/' + id + path, body).then(again).catch(oops);
  const guest = isGuest();
  const side = el('div', { class: 'bside' },
    el('div', Object.assign({ class: 'cover' + (book.has_cover ? ' has-img' : '') + titleSize(book.title),
        style: '--cv:' + coverColor(book.title) + (book.has_cover ? ';background-image:url(' + coverUrl(book) + ')' : '') + ';view-transition-name:book-cover' }, jacket(book)),
      el('span', { class: 'fmt', text: book.formats.join(' · ') }), el('span', { class: 't t-hero', text: book.has_cover ? '' : book.title }), jacketAuthor(book),
      book.status === 'reading' && !guest ? el('span', { class: 'ribbon', style: '--at:' + Math.max(16, Math.min(100, Math.round(book.percent || 0))) + '%',
        title: Math.round(book.percent || 0) + '% read', 'aria-hidden': 'true' }, el('b', { text: Math.round(book.percent || 0) + '%' })) : null),
    book.kindle ? el('span', { class: 'tag', text: 'From Kindle', title: 'You also have this book in your Kindle library' }) : null,
    book.formats.map((fmt, index) => el('a', { class: 'btn' + (index === 0 ? ' pri' : ''), href: '/api/books/' + id + '/download/' + fmt, text: 'Download ' + fmt })),
    book.formats.length || book.converted ? null : el('p', { class: 'small warn',
        text: 'The library has this book\'s details but no file for it, so there is nothing to download. Adding the file again in Calibre-Web fixes it.' }),
    book.converted ? el('a', { class: 'btn pri', href: '/api/books/' + id + '/download/converted', text: 'Download converted EPUB' }) : null);
  if (book.formats.includes('PDF') && !book.formats.includes('EPUB') && !book.converted && !guest) {
    const running = book.convert_status === 'running';
    // append() would print a left-out part as the word "null"; filter them first
    side.append(...[el('button', { class: 'btn', type: 'button', disabled: running || !appState.can_convert, text: running ? 'Converting…' : 'Convert to EPUB',
        onclick: () => post('/convert').then(() => toast('Conversion started. Check back in a minute.')) }),
      book.convert_status === 'failed' ? el('p', { class: 'small bad', text: 'The last conversion failed. Scanned PDFs often cannot be converted.' }) : null,
      appState.can_convert ? null : el('p', { class: 'small dim',
          text: 'The converter is not installed in Family Hub' + (appState.cwa_url ? '; use Convert in Calibre-Web instead.' : '.') })].filter(Boolean));
  }
  // the details editor, with the book open beside it
  if (isAdmin()) side.append(el('a', { class: 'btn', href: '#/fix/' + id, text: 'Edit details' }));
  // Things done now and then (and deleting) wait behind More, away from the download buttons.
  const more = [];
  if (canSort()) more.push(coverBox(book, again));
  if (isAdmin() && appState.cwa_url) more.push(el('a', { class: 'btn', href: appState.cwa_url + '/book/' + book.id, target: '_blank', rel: 'noopener', text: 'Open in Calibre-Web' }));
  if (isAdmin()) {
    const copies = (book.copies || []).length;
    more.push(el('button', { class: 'btn danger', type: 'button', text: 'Delete this book', onclick: async () => {
      const files = (book.formats.join(', ') || 'no file') + (copies ? ' and ' + plural(copies, 'other copy', 'other copies') : '');
      if (!(await ask('Delete "' + book.title + '" (' + files + ') from the library for good? Its files are removed. A copy of the library\'s database is saved first, and the nightly copy (if switched on) still has the book.', { yes: 'Delete book', danger: true }))) return;
      try { const result = await api('DELETE', '/api/books/' + book.id); toast('"' + result.removed + '" was deleted.'); location.hash = '#/library'; } catch (err) { oops(err); }
    } }));
  }
  if (more.length) side.append(moreMenu(more));
  if (book.goodreads_id) side.append(goodreadsLink(book));
  if (book.copies && book.copies.length) {
    side.append(el('div', { class: 'stack gap6' },
      el('p', { class: 'small dim', text: 'The library holds ' + plural(book.copies.length, 'more copy', 'more copies') + ' of this book, shown here as one.' }),
      book.copies.flatMap((copy) => copy.files.map((file) => el('a', { class: 'small',
          href: '/api/books/' + copy.id + '/download/' + file.format, text: 'Other copy: ' + file.format + ', ' + fileSize(file.size) }))),
      el('a', { class: 'small', href: '#/copies', text: 'Manage copies' })));
  }

  const body = el('div', { class: 'bbody' });
  // A volume or issue names its own story under the title, and links to the rest of its series.
  const seriesName = book.collection || book.series;
  body.append(el('div', { class: 'stack' }, el('h1', { class: 'glow' + titleFit(book.title), text: book.title }),
    book.subtitle ? el('p', { class: 'fs-lg', text: book.subtitle }) : null,
    el('p', { class: 'dim fs-lg' }, [book.author, book.pages ? 'about ' + book.pages + ' pages' : ''].filter(Boolean).join(' · '),
      seriesName ? [book.author || book.pages ? ' · ' : '', el('a', { href: '#/shelf/' + encodeURIComponent(seriesName),
          text: (book.series_index && !book.part ? 'Book ' + book.series_index + ' of ' : 'Part of ') + book.series })] : null)));

  // Tags and the rating given to the whole series count for this volume too; they are changed on the series' page.
  const fs = book.from_series;
  body.append(el('section', { class: 'stack' }, head('Synopsis'),
    el('p', { class: 'synopsis' + (book.synopsis ? '' : ' dim'), text: book.synopsis || 'No synopsis in this book\'s details yet. Add one in Calibre-Web.' })));
  // Your own reading comes first, under the synopsis; what an admin keeps for the rest of the family goes last.
  let familyPanel = null;
  if (!guest) {
    const shelfRow = el('div', { class: 'stack gap8' },
      el('div', { class: 'row' },
        el('button', { class: 'btn' + (book.shelf.on ? ' done' : ''), type: 'button', 'aria-pressed': String(book.shelf.on),
            text: book.shelf.on ? 'On my list' : 'Add to my list', onclick: () => setShelf(id, !book.shelf.on).then(again).catch(oops) }),
        el('span', { class: 'small dim', text: book.shelf.on ? 'Listed under My list in your reading app.' : 'Your list is what your devices are offered.' })),
      book.shelf.devices.map((device) => deviceLine(device, id, again)));
    if (book.family_shelves && book.family_shelves.length) {
      familyPanel = el('section', { class: 'panel cut' }, head("Other people's books"),
        el('p', { class: 'small dim', text: 'Admins can put this book on someone else\'s list, send it to their Kindle, and record how far they have got.' }),
        el('div', { class: 'list' }, book.family_shelves.map((shelf) => el('div', { class: 'row between' },
          el('div', { class: 'stack gap6' },
            el('div', { class: 'row' }, el('strong', { text: shelf.name }),
              el('button', { class: 'btn sm' + (shelf.on ? ' done' : ''), type: 'button', 'aria-pressed': String(shelf.on),
                  text: shelf.on ? 'In ' + shelf.name + "'s books ✓" : 'Add to ' + shelf.name + "'s books", onclick: () => setShelf(id, !shelf.on,
                  { id: shelf.profile_id, name: shelf.name }).then(again).catch(oops) })),
            shelf.devices.map((device) => deviceLine(device, id, again))),
          field('Reading status for ' + shelf.name, el('select', { onchange: (event) => api('POST', '/api/books/' + id + '/reading',
              { profile_id: shelf.profile_id, status: event.target.value }).then((got) => { if (got.finished) finishedToast(got.finished, book.title); again(); }).catch(oops) },
            [['none', 'Not started'], ['reading', 'Reading'], ['finished', 'Finished']].map(([key, label]) => el('option', { value: key, text: label, selected: shelf.status === key }))))))));
    }
    const waiting = book.shelf.devices.concat(...(book.family_shelves || []).map((person) => person.devices)).some((device) => device.state === 'queued');
    if (!waiting) sendPolls = 0;
    else if (sendPolls++ < 12) setTimeout(() => { if (location.hash === '#/book/' + id) again(); }, 5000);
    const pct = el('input', { type: 'number', min: 0, max: 100, value: Math.round(book.percent || 0) });
    body.append(el('section', { class: 'stack my-reading', 'aria-label': 'My reading' }, head('My reading'),
      book.status === 'reading' ? el('div', { style: 'max-width:480px' }, bar(book.percent, Math.round(book.percent) + ' percent read')) : null,
      el('p', { class: 'small dim',
          text: book.status === 'finished' ? 'Finished ' + niceDate(book.finished) : (book.status === 'reading' ? Math.round(book.percent) + '% read' + (book.device ? ' · last read on ' + book.device : '') : 'Not started') }),
      el('div', { class: 'row end', role: 'group', 'aria-label': 'Reading status' },
        el('button', { class: 'chip', type: 'button', 'aria-pressed': String(book.status === 'none'), text: 'Not started', onclick: () => post('/reading', { status: 'none' }) }),
        el('button', { class: 'chip', type: 'button', 'aria-pressed': String(book.status === 'reading'), text: 'Reading', onclick: () => post('/reading', { status: 'reading' }) }),
        el('button', { class: 'chip', type: 'button', 'aria-pressed': String(book.status === 'finished'), text: 'Finished',
          onclick: () => api('POST', '/api/books/' + id + '/reading', { status: 'finished' }).then((got) => { if (got.finished) finishedToast(got.finished, book.title); again(); }).catch(oops) }),
        el('div', { class: 'field', style: 'max-width:140px' }, el('label', { class: 'lab', for: 'pct', text: 'My place (%)' }), Object.assign(pct, { id: 'pct' })),
        el('button', { class: 'btn', type: 'button', text: 'Set my place', onclick: () => post('/reading', { percent: Number(pct.value) }) })),
      shelfRow));
  }
  if (!guest) {
    body.append(el('section', { class: 'panel cut' }, el('div', { class: 'cols' },
      el('div', { class: 'stack' }, head('My rating'),
        el('div', { class: 'stars', role: 'group', 'aria-label': 'Rate this book' }, [1, 2, 3, 4, 5].map((stars) =>
          el('button', { class: 'star' + (stars <= book.rating ? ' on' : ''), type: 'button', 'aria-label': 'Rate ' + stars + ' of 5',
              'aria-pressed': String(stars === book.rating), onclick: () => post('/rating', { rating: stars === book.rating ? 0 : stars }) },
              starMark()))),
        el('p', { class: 'small dim',
            text: book.rating ? 'You rated this ' + book.rating + ' of 5' : fs && fs.rating ? 'Not rated on its own; the whole series has ' + fs.rating + ' of 5' : 'Not rated yet' }),
        book.readers ? el('p', { class: 'small', text: '★ Readers: ' + readersText(book.readers) }) : null),
      el('div', { class: 'stack' }, head('Family ratings'),
        book.family_ratings.length ? el('div', { class: 'list' }, book.family_ratings.map((rating) => el('div', { class: 'row between' },
            el('span', { text: rating.name }), el('strong', { text: rating.rating + ' of 5' }))))
          : el('p', { class: 'small dim', text: 'Nobody else has rated this yet.' })))));
  }
  const kindSel = el('select', { 'aria-label': 'Kind of book', onchange: (event) => api('POST', '/api/books/kind', { ids: [book.id], kind: event.target.value }).then(again).catch(oops) },
    appState.kinds.map((kind) => el('option', { value: kind, text: kind, selected: kind === book.kind })));
  const tagsPanel = el('section', { class: 'panel cut stack tagpanel' }, head('Tags'),
    el('div', { class: 'row' }, el('span', { class: 'small dim', text: 'Kind of book' }), canSort() ? kindSel : el('strong', { text: book.kind })));

  const canTag = canSort();
  tagsPanel.append(tagSection('Book file tags', "From the file's own details, tidied", '', book.tags.epub, null, null, null, true));
  const community = tagSection('Community tags',
      (book.community_sources.length ? 'From ' + book.community_sources.join(', ') : 'From book catalogues') + ' · read-only', 'community',
      book.tags.community, null, null, null, true);
  if (canTag && book.can_look_up) {
    const look = el('button', { class: 'btn', type: 'button', text: book.tags.community.length ? 'Look up again' : 'Look up tags', onclick: async () => {
      look.disabled = true; look.textContent = 'Asking the catalogues…';
      try {
        const result = await api('POST', '/api/books/' + id + '/lookup');
        if (result.added) toast(plural(result.added, 'tag') + ' from ' + result.sources.join(' and ') + '.');
        else if (result.failed.length) toast(result.failed.join(' and ') + ' could not be reached. Try again later.', true);
        else toast('The catalogues do not know this book under this title and author. ' + (isAdmin() ? 'Fixing its details in Calibre-Web usually helps.' : 'Whoever looks after the library can fix its details.'), false, 9000);
        again();
      } catch (err) { oops(err); look.disabled = false; look.textContent = 'Look up tags'; }
    } });
    community.append(el('div', { class: 'row' }, look));
  }
  tagsPanel.append(community);
  tagsPanel.append(tagSection('Family tags', 'Shared with the whole family', 'family', book.tags.family,
    canTag ? (tag) => post('/tags', { kind: 'family', tag: tag }, 'DELETE') : null, canTag ? (tag) => post('/tags', { kind: 'family', tag: tag }) : null, 'New family tag', true));
  if (!guest) {
    tagsPanel.append(tagSection('My tags', 'Only on your profile', 'mine', book.tags.mine,
      (tag) => post('/tags', { kind: 'mine', tag: tag }, 'DELETE'), (tag) => post('/tags', { kind: 'mine', tag: tag }), 'New tag', true));
  }
  body.append(tagsPanel);
  if (fs && (fs.rating || fs.tags.family.length || fs.tags.mine.length)) {
    body.append(el('section', { class: 'panel cut stack' }, head('From the whole series'),
      el('p', { class: 'small dim' }, 'Given to every volume of ', el('a', { href: '#/shelf/' + encodeURIComponent(fs.name), text: fs.name }), ". Change them on the series' page."),
      fs.tags.family.length || fs.tags.mine.length ? el('div', { class: 'row gap6' },
        fs.tags.family.map((tag) => el('span', { class: 'tag', text: tag })), fs.tags.mine.map((tag) => el('span', { class: 'tag mine', text: tag }))) : null,
      !guest && fs.rating ? el('p', { class: 'small', text: 'Series rating: ' + fs.rating + ' of 5' }) : null));
  }
  body.append(similarList('Similar books', sim.books));
  if (familyPanel) body.append(familyPanel);
  setMain(back('#/library', 'Back to the library'),
    coverWash(el('div', { class: 'detail' }, side, body), book));
  nameThePage(book.title);
}

function similarList(title, books) {
  return el('section', { class: 'stack' }, head(title),
    books.length ? el('div', { class: 'tiles' }, books.slice(0, 9).map((book) => el('div', { class: 'tile cut stack' },
      el('strong', { class: 'fs-lg', text: book.title }), el('span', { class: 'small dim', text: book.author }),
      el('span', { class: 'lab', text: 'Shares: ' + book.shared.join(', ') }),
      book.already_read ? el('span', { class: 'small dim', text: 'You have read this' }) : null,
      book.in_library ? el('a', { class: 'btn', href: '#/book/' + book.id, text: 'Open in library' })
        : (canRequest() ? el('a', { class: 'btn pri', href: '#/discover/' + encodeURIComponent(book.title + ' ' + book.author),
            text: 'Find it' }) : el('span', { class: 'small dim', text: 'Not in the library' })))))
      : el('p', { class: 'small dim', text: 'No matches yet. Add a few tags to this book to get suggestions.' }));
}

// ------------------------------------------------------------- dashboard

// The Personal / My list tabs, with Refresh: catch up now (new books, Hardcover, series for the reading app).
function dashTabs(active, reload) {
  const btn = el('button', { class: 'btn sm', type: 'button', text: 'Refresh', title: 'Look again for new books and reading, and get your series ready for your reading app', onclick: async () => {
    btn.disabled = true; btn.textContent = 'Refreshing…';
    try {
      const result = await api('POST', '/api/me/refresh');
      const said = ['Up to date.'];
      if (result.hardcover !== null) said.push('Hardcover: ' + plural(result.hardcover, 'book') + ' updated.');
      if (result.hardcover_error) said.push('Hardcover: ' + result.hardcover_error);
      if (result.series_making) said.push(plural(result.series_making, 'series', 'series') + ' being put together for your reading app; it arrives there by itself in a few minutes.');
      else if (result.series_ready) said.push('Your series are ready for your reading app.');
      toast(said.join(' '));
      await reload();
    } catch (err) { oops(err); } finally { btn.disabled = false; btn.textContent = 'Refresh'; }
  } });
  return el('div', { class: 'row between dash-top' },
    el('nav', { class: 'tabs', 'aria-label': 'Dashboard views' },
      el('a', { href: '#/dashboard', 'aria-current': active === 'me' ? 'page' : null, text: 'My reading' }),
      el('a', { href: '#/mylist', 'aria-current': active === 'mybooks' ? 'page' : null, text: 'My list' })),
    el('div', { class: 'row gap8' }, el('a', { class: 'btn sm', href: '#/add', text: 'Add a book' }), btn));
}
// Dashboard, My list: what is on my list and my devices, what I am reading, what I have finished.
async function pageMyBooks() {
  nameThePage('My list');
  const [shelf, mine] = await Promise.all([api('GET', '/api/me/shelf'), api('GET', '/api/books?filter=shelf')]);
  const again = () => pageMyBooks().catch(oops);
  const apps = shelf.devices.filter((device) => device.kind !== 'kindle').map((device) => device.name);
  const appBox = el('section', { class: 'panel cut', 'aria-label': 'For your reading app' });
  const comicsBox = el('section', { class: 'panel cut', 'aria-label': 'For your graphic novel app', hidden: true });
  setMain(
    pageHead('My list', 'The books you chose for your devices, and where each one stands on them.'),
    dashTabs('mybooks', () => pageMyBooks()),
    appBox,
    comicsBox,
    el('section', { class: 'panel cut' }, head('On my devices', el('a', { class: 'btn', href: '#/devices/' + appState.me.id, text: 'Add or change devices' })),
      shelf.devices.length ? null : el('p', { class: 'small dim', text: 'You have no devices yet. Add one and the books on your list are offered to it.' }),
      apps.length ? el('p', { class: 'small dim',
          text: apps.join(' and ') + (apps.length === 1 ? ' fetches' : ' fetch') + ' these from the catalogue under My list. "For your reading app" above shows which ones have been downloaded.' }) : null,
      mine.books.length ? el('div', { class: 'list' }, mine.books.map((book) => {
        const onShelf = shelf.books[book.id] || { devices: [] };
        return el('div', { class: 'row between' },
          el('div', { class: 'stack', style: 'gap:4px;min-width:220px;flex:1' }, el('a', { class: 'ink', href: '#/book/' + book.id, text: book.title }),
            el('span', { class: 'small dim', text: book.author + (onShelf.added ? ' · added ' + niceDate(onShelf.added) : '') })),
          el('div', { class: 'stack', style: 'gap:4px;flex:2' }, onShelf.devices.length ? onShelf.devices.map((device) => deviceLine(device, book.id, again)) : null),
          el('button', { class: 'btn', type: 'button', 'aria-label': 'Take off my list: ' + book.title, text: 'Take off my list', onclick: () => setShelf(book.id, false).then(again).catch(oops) }));
      })) : el('p', { class: 'small dim', text: 'Nothing on your list yet. Press "Add to my list" under a book in the Library.' })),
    el('p', { class: 'small dim' }, 'What you are reading and have finished is on ', el('a', { href: '#/dashboard', text: 'My reading' }), '.'));
  watchReadingApp(appBox);
  watchComicsApp(comicsBox);
}

// What the graphic novel app (Paperback) can get from Komga, and what's new in it. Paperback is really bad at
// saying what it has and hasn't got yet, so this is the list to check it against.
const KOMGA_STATUS = { ONGOING: 'Ongoing', HIATUS: 'On hiatus', ENDED: 'Ended', ABANDONED: 'No more coming' };
async function watchComicsApp(box) {
  let data;
  try { data = await api('GET', '/api/me/comics-app'); } catch (err) { box.hidden = false; fill(box, el('p', { class: 'small bad', text: err.message })); return; }
  if (!box.isConnected) return;
  box.hidden = !data.used;
  if (!data.used) return;
  if (!data.ready) { fill(box, head('For your graphic novel app'), el('p', { class: 'small warn', text: data.message })); return; }
  // straight to the series on Komga's own page, which also works as a reader in the browser
  const seriesLink = (item) => el('a', { class: 'ink', text: item.title, target: '_blank', rel: 'noopener',
    href: data.port ? location.protocol + '//' + location.hostname + ':' + data.port + '/series/' + item.series_id : null });
  const isNew = (group) => !data.seen || group.newest > data.seen;
  const unit = (kind, count) => plural(count, kind === 'graphic' ? 'volume' : 'chapter');
  const added = (group) => {
    const books = group.books, span = books.length > 1 ? books[0].name + ' – ' + books[books.length - 1].name : books[0].name;
    return el('div', { class: 'stack gap4' },
      el('div', { class: 'row between' },
        el('div', { class: 'row gap10' }, seriesLink(group), isNew(group) ? el('span', { class: 'chip xs', text: 'New' }) : null),
        el('span', { class: 'small dim', text: 'added ' + niceDate(group.newest) })),
      el('span', { class: 'small' + (group.unread ? '' : ' dim'),
        text: unit(group.kind, books.length) + ': ' + span + (group.unread ? ' · ' + group.unread + ' unread' : ' · all read') }));
  };
  const onTheWay = (item) => el('div', { class: 'row between' }, el('span', { text: item.title }),
    el('span', { class: 'small dim', text: item.kind === 'graphic'
      ? unit('graphic', item.count) + ' being copied in · there within 10 minutes'
      : unit('chapters', item.count) + ' still downloading on the series server' + (item.status === 'Hiatus' ? ' · on hiatus' : '') }));
  const shelfRow = (item) => el('div', { class: 'stack gap4' },
    el('div', { class: 'row between' },
      el('div', { class: 'row gap10' }, seriesLink(item), item.status ? el('span', { class: 'chip xs', text: KOMGA_STATUS[item.status] || item.status }) : null),
      el('span', { class: 'small ' + (item.unread ? '' : 'ok'), text: item.unread ? item.unread + ' of ' + item.total + ' unread' : 'All ' + item.total + ' read' })),
    item.kind === 'chapters' && item.summary ? el('span', { class: 'small dim', text: item.summary }) : null);
  const fresh = data.added.filter(isNew);
  const unread = data.shelf.reduce((total, item) => total + item.unread, 0);
  const section = (title, items, row) => items.length ? el('div', { class: 'stack' }, el('h3', { text: title + ' (' + items.length + ')' }), el('div', { class: 'list' }, items.map(row))) : null;
  const seenButton = fresh.length ? el('button', { class: 'btn sm', type: 'button', text: 'Mark all as seen',
    title: 'Clears the New marks, once your graphic novel app has everything',
    onclick: () => api('POST', '/api/me/comics-app/seen').then(() => watchComicsApp(box)).catch(oops) }) : null;
  fill(box, head('For your graphic novel app', seenButton),
    el('div', { class: 'stack gap6' },
      el('div', { class: 'row between' },
        el('strong', { role: 'status', text: fresh.length ? plural(fresh.length, 'series', 'series') + ' with something new' : 'Nothing new since you last looked' }),
        el('span', { class: 'small dim', text: plural(data.shelf.length, 'series', 'series') + ' in Komga · ' + unread + ' unread' }))),
    el('p', { class: 'small dim', text: 'Paperback gets these from Komga, signed in as ' + data.account + ". It doesn't always notice new ones by itself: "
      + 'open a series marked New, pull down to refresh it, then download what you want to read offline.' }),
    section('Added in the last ' + data.days + ' days', data.added, added) || el('p', { class: 'small dim', text: 'Nothing added in the last ' + data.days + ' days.' }),
    data.coming.length ? el('details', {}, el('summary', { text: 'On the way (' + data.coming.length + ')' }), el('div', { class: 'list' }, data.coming.map(onTheWay))) : null,
    data.shelf.length ? el('details', {}, el('summary', { text: 'Everything in Komga (' + data.shelf.length + ')' }), el('div', { class: 'list' }, data.shelf.map(shelfRow))) : null);
}

// Everything on my list as the reading app gets it: how much of it the app has downloaded, what is still to come
// and why. Looks again every few seconds while something is being put together, and now and then otherwise,
// so a download by the app shows up.
const APP_STATE = { on_app: ['ok', 'On your reading app'], newer: ['', 'A new copy is ready · your app fetches it at its next check'],
  ready: ['', 'Ready · your app fetches it at its next check'], making: ['', 'Being put together'],
  waiting: ['dim', 'Waiting its turn'], failed: ['bad', 'Could not be put together'] };
async function watchReadingApp(box) {
  let data;
  try { data = await api('GET', '/api/me/reading-app'); } catch (err) { fill(box, el('p', { class: 'small bad', text: err.message })); return; }
  if (!box.isConnected) return;
  box.hidden = !data.total;
  const todo = data.items.filter((item) => item.state !== 'on_app'), have = data.items.filter((item) => item.state === 'on_app');
  // Still to come, in two groups: what the server is still making, and what is ready for the app to fetch.
  const making = todo.filter((item) => ['making', 'waiting', 'failed'].includes(item.state)), fetch = todo.filter((item) => !making.includes(item));
  const group = (title, items) => items.length ? el('div', { class: 'stack' }, el('h3', { text: title + ' (' + items.length + ')' }), el('div', { class: 'list' }, items.map(row))) : null;
  const row = (item) => {
    const [cls, words] = APP_STATE[item.state] || ['', item.state];
    return el('div', { class: 'stack gap4' },
      el('div', { class: 'row between' }, el('a', { class: 'ink', href: item.link, text: item.title }),
        el('div', { class: 'row gap10' },
          el('span', { class: 'small ' + cls, text: words + (item.state === 'making' ? ' · ' + item.percent + '%' : '') + (item.error ? ': ' + item.error : '') }),
          item.state === 'ready' || item.state === 'newer' ? el('button', { class: 'btn sm', type: 'button', 'aria-label': "It's on my app: " + item.title, text: "It's on my app",
            title: 'For a book your reading app downloaded before Family Hub started noting downloads',
            onclick: () => api('POST', '/api/me/reading-app/have', { item: item.item }).then(() => watchReadingApp(box)).catch(oops) }) : null)),
      item.state === 'making' ? bar(item.percent, item.title + ': ' + item.percent + ' percent put together') : null);
  };
  const share = data.total ? Math.round(100 * data.on_app / data.total) : 0;
  fill(box, head('For your reading app'),
    el('div', { class: 'stack gap6' },
      el('div', { class: 'row between' }, el('strong', { role: 'status', text: data.on_app + ' of ' + plural(data.total, 'item') + ' on your reading app' }),
        el('span', { class: 'small dim', text: todo.length ? todo.length + ' still to come' : 'Everything is there' })),
      bar(share, share + ' percent of your list is on your reading app')),
    el('p', { class: 'small dim', text: data.comics_elsewhere
      ? 'Counted from what your reading app has downloaded from the catalogue. Graphic novels and series by chapter are read in Paperback instead, from Komga, so they are not counted here.'
      : 'Counted from what your reading app has downloaded from the catalogue. A comic series counts once per part; a series by chapter once per 50 chapters.' }),
    group('Being made on the server', making),
    group('Ready, not fetched yet', fetch),
    have.length ? el('details', {}, el('summary', { text: 'On your reading app (' + have.length + ')' }), el('div', { class: 'list' }, have.map(row))) : null);
  const busy = data.making.length > 0;
  if (busy || todo.length) setTimeout(() => watchReadingApp(box), busy ? 5000 : 20000);
}

// On every page of a profile: a note while something on its list is being put together for the reading app.
const makingNote = el('a', { class: 'making-note', href: '#/mylist', 'aria-live': 'polite', hidden: true });
async function checkMaking() {
  if (!appState || !appState.me || isGuest()) { makingNote.hidden = true; return; }
  try {
    const data = await api('GET', '/api/me/reading-app');
    const now = data.making.find((item) => item.state === 'making') || data.making[0];
    makingNote.hidden = !now;
    if (now) {
      fill(makingNote, el('span', { class: 'lab', text: 'Being added to your reading app' }),
        el('span',
            { text: now.title + (now.state === 'making' ? ' · ' + now.percent + '%' : ' · waiting its turn') + (data.making.length > 1 ? ' (and ' + (data.making.length - 1) + ' more)' : '') }),
        now.state === 'making' ? bar(now.percent, now.percent + ' percent') : null);
      if (!makingNote.isConnected) document.body.append(makingNote);
    }
  } catch (err) { makingNote.hidden = true; }
}
setInterval(() => { if (!document.hidden) checkMaking(); }, 10000);

// A number tile. empty: a sentence shown instead of a big 0.
function tile(label, num, note, empty) {
  if (empty && !num) return el('div', { class: 'tile cut empty' }, el('div', { class: 'lab', text: label }), el('div', { class: 'num glow', text: '0' }),
    el('div', { class: 'small dim', text: empty }));
  return el('div', { class: 'tile cut' }, el('div', { class: 'lab', text: label }), el('div', { class: 'num glow', text: num }), el('div', { class: 'small dim', text: note || '' }));
}
// The year written out: the recap page (Dashboard, "Your year so far", and in December "Your <year> in books").
// Sentences, not a wall of numbers: what was read, the longest, the most-read author, how the year began and where it is.
function pageRecap(base) {
  const books = base.shelf || [];
  const december = new Date().getMonth() === 11;
  const longest = books.filter((book) => book.pages).sort((left, right) => right.pages - left.pages)[0];
  const month = (iso) => (iso && iso.length >= 7 ? new Date(iso.slice(0, 7) + '-01T00:00:00').toLocaleDateString(undefined, { month: 'long' }) : '');
  const elsewhere = books.filter((book) => !book.in_library).length;
  const author = base.authors[0];
  const tag = (base.top.epub[0] || base.top.community[0] || [])[0];
  const big = (text) => el('strong', { class: 'recap-n', text });
  const lines = books.length ? [
    el('p', {}, 'You have read ', big(plural(base.read_year, 'book')), ' this year', base.pages_year ? [', ', big(base.pages_year.toLocaleString()), ' pages of them'] : '', '.'),
    el('p', {}, 'It began with ', el('em', { text: books[0].title }), ' in ', month(books[0].finished),
      books.length > 1 ? [' and, ' + (december ? 'as the year closes' : 'so far'), ', ends with ', el('em', { text: books[books.length - 1].title }), '.'] : '.'),
    longest ? el('p', {}, 'The longest was ', el('em', { text: longest.title }), ', at ' + longest.pages.toLocaleString() + ' pages.') : null,
    author ? el('p', {}, 'You read ', author[0], ' most', author[1] > 1 ? ' (' + plural(author[1], 'book') + ')' : '', tag ? '; mostly ' + tag.toLowerCase() + '.' : '.') : null,
    elsewhere ? el('p', { text: plural(elsewhere, 'book') + ' came from outside the family library.' }) : null,
  ] : [el('p', { text: 'Nothing finished yet this year. The recap writes itself as you go.' })];
  setMain(back('#/dashboard', 'Back to my reading'),
    pageHead(december ? 'Your ' + base.year + ' in books' : 'Your ' + base.year + ' so far'),
    el('section', { class: 'recap' }, lines),
    books.length ? el('section', { class: 'panel cut' }, head('The books, in the order you finished them'),
      el('ol', { class: 'recap-list' }, books.map((book) => el('li', {},
        book.id ? el('a', { class: 'ink', href: '#/book/' + book.id, text: book.title }) : el('span', { text: book.title }),
        el('span', { class: 'small dim', text: [book.author, book.finished && book.finished.length === 10 ? niceDate(book.finished) : '', book.in_library ? '' : 'read elsewhere'].filter(Boolean).join(' · ') }))))) : null);
}

// The Library as a shelf: one spine per book (a series stands as one spine with its volume count), in the Library's
// order, with a bookend at each new letter (or month, when newest first). Reading books carry a mark at how far.
function libraryShelf(items, order, onChange) {
  const surname = (author) => { const first = (author || '').split(/\s*(?:&|;| and )\s*/)[0].trim(); return first.includes(',') ? first : first.split(/\s+/).pop() || ''; };
  const sortTitle = (text) => (text || '').replace(/^(the|a|an)\s+/i, '');
  const books = items.filter((item) => !item.chapter_series && !item.game_group);
  const pagesOf = (item) => (item.volumes ? item.volumes.reduce((total, volume) => total + (volume.pages || 0), 0) : item.pages || 0);
  const longest = Math.max(1, ...books.map(pagesOf));
  let mark = null;
  const slots = books.map((item) => {
    const title = item.volumes ? item.series : item.title;
    const author = item.volumes ? item.volumes[0].author : item.author;
    const added = item.volumes ? item.volumes.reduce((top, volume) => ((volume.added_at || '') > top ? volume.added_at : top), '') : (item.added_at || item.added || '');
    const here = order === 'added' ? MONTHS[Number(added.slice(5, 7)) - 1] || '' : (order === 'author' ? surname(author) : sortTitle(title)).charAt(0).toUpperCase();
    const bookend = here && here !== mark ? el('span', { class: 'bookend', 'aria-hidden': 'true', text: here }) : null;
    if (bookend) mark = here;
    const pages = pagesOf(item);
    const width = pages ? Math.round(24 + 32 * Math.sqrt(pages / longest)) : 32;
    const reading = !item.volumes && item.status === 'reading' && !isGuest();
    const finished = !item.volumes && item.status === 'finished' && !isGuest();
    const label = title + (author ? ', ' + author : '') + (item.volumes ? ', ' + plural(item.volumes.length, 'volume') : '')
      + (reading ? ', reading, ' + Math.round(item.percent || 0) + '%' : '') + (finished ? ', already read' : '');
    const href = item.volumes ? '#/shelf/' + encodeURIComponent(item.series) : item.in_library ? '#/book/' + item.id : null;
    const look = '--cv:' + coverColor(title) + ';--w:' + width + 'px;--h:' + (100 + (titleHash(title) % 33)) + 'px'
      + (reading ? ';--at:' + Math.max(4, Math.min(96, Math.round(item.percent || 0))) + '%' : '');
    const kids = [el('span', { class: 'spine-t', text: title + (item.volumes ? ' · ' + item.volumes.length : '') }), reading ? el('i', { class: 'spine-at', 'aria-hidden': 'true' }) : null];
    const spine = href ? el('a', { class: 'spine' + (finished ? ' read' : ''), href, style: look, title: label, 'aria-label': label }, kids)
      : item.editable && onChange ? el('button', { class: 'spine away' + (finished ? ' read' : ''), type: 'button', style: look, title: label + '. Edit or remove',
          'aria-label': label + '. Edit or remove', onclick: () => editOutside(item, onChange) }, kids)
      : el('span', { class: 'spine away' + (finished ? ' read' : ''), role: 'img', tabindex: '0', style: look, title: label, 'aria-label': label }, kids);
    return el('span', Object.assign({ role: 'listitem', class: 'slot' }, bookend && order !== 'added' ? { 'data-letter': here } : {}), bookend, spine);
  });
  return books.length ? el('div', { class: 'yearshelf', role: 'list', 'aria-label': 'The books, as spines on a shelf' }, slots)
    : el('p', { class: 'small dim', text: 'No books to stand on the shelf here.' });
}

// Reading by year (Dashboard): every year this person has finished anything in, as a table. The ticked years are
// summed in one sentence, drawn month by month on one scale (a strip a year, so years can be compared), and
// their most-read kinds of book and authors listed. only: a year from the address, ticked alone.
function yearsPanel(only) {
  const pid = appState.me && appState.me.id ? appState.me.id : 'guest';
  const keep = (name, value) => { try { localStorage.setItem('bookhub-years-' + name + '-' + pid, JSON.stringify(value)); } catch (err) { /* private browsing */ } };
  const kept = (name, fallback) => { try { const value = JSON.parse(localStorage.getItem('bookhub-years-' + name + '-' + pid)); return value === null ? fallback : value; } catch (err) { return fallback; } };
  const view = { ticked: null, metric: kept('metric', 'books') === 'pages' ? 'pages' : 'books', kind: '', value: '' };
  const thisYear = new Date().getFullYear(), thisMonth = new Date().getMonth() + 1;
  const body = el('div', { class: 'stack gap16' }, el('p', { class: 'small dim', role: 'status', text: 'Loading…' }));
  const measure = el('div', { class: 'tabs sm', role: 'radiogroup', 'aria-label': 'Draw the months in' });
  const narrow = el('select', { 'aria-label': 'Count only', onchange: (event) => {
    const [kind, ...rest] = event.target.value.split(':');
    view.kind = kind; view.value = rest.join(':');
    load().catch(oops);
  } });
  const box = el('section', { class: 'panel cut stack', 'aria-label': 'Reading by year' },
    head('Reading by year', el('label', { class: 'pick' }, el('span', { class: 'lab', text: 'Count' }), narrow), measure), body);
  const big = (text) => el('strong', { text });
  const short = (number) => (number >= 10000 ? Math.round(number / 1000) + 'k' : number >= 1000 ? (number / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(number));
  const yearsSaid = (list) => {
    const up = list.slice().sort((left, right) => left - right);
    if (up.length === 1) return 'in ' + up[0];
    if (up.length === 2) return 'in ' + up[0] + ' and ' + up[1];
    return up[up.length - 1] - up[0] === up.length - 1 ? 'from ' + up[0] + ' to ' + up[up.length - 1] : 'across ' + up.length + ' years';
  };
  const drawMeasure = () => { fill(measure, ...[['books', 'Books'], ['pages', 'Pages']].map(([key, label]) => el('button', { type: 'button', role: 'radio',
    'aria-checked': String(view.metric === key), text: label, onclick: () => { view.metric = key; keep('metric', key); drawMeasure(); draw(); measure.querySelector('[aria-checked="true"]').focus(); } }))); roving(measure); };
  let data = null;
  function draw() {
    const years = data.years;
    const narrowed = view.kind ? (view.kind === 'author' ? ' by ' : ' tagged ') + view.value : '';
    if (!years.length) {
      fill(body, el('p', { class: 'dim measure', text: view.kind ? 'Nothing finished' + narrowed + ' yet.'
        : 'Nothing finished yet. Each book you finish is counted here, year by year and month by month.' }),
        view.kind ? null : el('p', { class: 'small' }, 'Read something on Kindle or on paper already? ', el('a', { href: '#/add', text: 'Add a book' }), '.'));
      return;
    }
    const have = years.map((entry) => entry.year);
    if (!view.ticked) view.ticked = only && have.includes(only) ? [only] : kept('ticked', []).filter((year) => have.includes(year));
    view.ticked = view.ticked.filter((year) => have.includes(year));
    if (!view.ticked.length) view.ticked = have.slice(0, 3);
    const chosen = years.filter((entry) => view.ticked.includes(entry.year));
    const sum = (name) => chosen.reduce((total, entry) => total + entry[name], 0);
    const authors = new Set(chosen.flatMap((entry) => entry.authors.map(([name]) => name)));
    const rated = sum('rated'), stars = rated ? (sum('stars') / rated).toFixed(1) : '';
    const anyGraphic = years.some((entry) => entry.graphic);
    const books = sum('books'), graphic = sum('graphic'), pages = sum('pages'), unknown = sum('pages_unknown');
    const line = el('p', { class: 'year-line' },
      big(plural(books, 'book')), narrowed, graphic ? [' and ', big(plural(graphic, 'graphic novel volume'))] : null, ' ' + yearsSaid(view.ticked) + '. ',
      pages ? [big(pages.toLocaleString() + ' pages'), unknown ? ' (' + plural(unknown, 'title') + ' without a page count)' : '', ', '] : null,
      big(plural(authors.size, 'author')), rated ? [', rated ', big(stars + ' stars'), ' on average.'] : '.');
    const tick = (year) => el('input', { type: 'checkbox', checked: view.ticked.includes(year), onchange: (event) => {
      view.ticked = event.target.checked ? view.ticked.concat(year) : view.ticked.filter((other) => other !== year);
      if (!view.ticked.length) { view.ticked = [year]; toast('Keep at least one year ticked.'); }
      keep('ticked', view.ticked);
      draw();
      body.querySelector('input[data-year="' + year + '"]')?.focus();
    }, 'data-year': year });
    const cells = (entry, authorCount) => [
      el('td', { class: 'num', text: entry.books.toLocaleString() }),
      anyGraphic ? el('td', { class: 'num', text: entry.graphic ? entry.graphic.toLocaleString() : '' }) : null,
      el('td', { class: 'num', text: entry.pages ? entry.pages.toLocaleString() : '' }),
      el('td', { class: 'num wide-col', text: authorCount }),
      el('td', { class: 'num', text: entry.rated ? (entry.stars / entry.rated).toFixed(1) : '' })];
    const table = el('div', { class: 'scroll' }, el('table', { class: 'years' },
      el('caption', { class: 'sr-only', text: 'What you finished each year. Tick the years to compare below.' }),
      el('thead', {}, el('tr', {}, el('th', { scope: 'col', text: 'Year' }), el('th', { class: 'num', scope: 'col', text: 'Books' }),
        anyGraphic ? el('th', { class: 'num', scope: 'col', text: 'Graphic novels' }) : null, el('th', { class: 'num', scope: 'col', text: 'Pages' }),
        el('th', { class: 'num wide-col', scope: 'col', text: 'Authors' }), el('th', { class: 'num', scope: 'col' }, el('span', { class: 'wide-only', text: 'Average ' }), 'rating'))),
      el('tbody', {}, years.map((entry) => el('tr', { class: view.ticked.includes(entry.year) ? 'on' : '' },
        el('th', { scope: 'row' }, el('label', { class: 'year-tick' }, tick(entry.year), el('span', { text: entry.year }))), cells(entry, entry.authors.length)))),
      chosen.length > 1 ? el('tfoot', {}, el('tr', {}, el('th', { scope: 'row', text: 'Ticked years' }),
        cells({ books, graphic, pages, rated, stars: sum('stars') }, authors.size))) : null));
    // the months: one strip a ticked year, newest first, every strip on the same scale
    const amount = (month) => (view.metric === 'pages' ? month.pages : month.library + month.outside + month.graphic);
    const top = Math.max(1, ...chosen.flatMap((entry) => entry.months.map(amount)));
    const tall = chosen.length === 1 ? 132 : 76;
    const strip = (entry) => el('div', { class: 'ystrip' },
      el('div', { class: 'ystrip-year', text: entry.year }),
      el('div', { class: 'ystrip-months', style: '--tall:' + tall + 'px' }, entry.months.map((month) => {
        const total = month.library + month.outside + month.graphic, value = amount(month);
        const ahead = entry.year === thisYear && month.month > thisMonth;
        const unit = total ? (tall * value / top) / total : 0;
        const said = MONTHS[month.month - 1] + ' ' + entry.year + ': ' + (ahead ? 'still to come' : [plural(month.library + month.outside, 'book'),
          month.graphic ? plural(month.graphic, 'graphic novel volume') : '', month.pages ? month.pages.toLocaleString() + ' pages' : ''].filter(Boolean).join(', '));
        return el('div', { class: 'm' + (ahead ? ' ahead' : ''), role: 'img', 'aria-label': said, title: said },
          el('span', { class: 'num', text: value ? short(value) : '' }),
          el('span', { class: 'col' }, [['g', month.graphic], ['k', month.outside], ['e', month.library]].map(([cls, count]) =>
            (count ? el('i', { class: cls, style: 'height:' + Math.max(2, Math.round(count * unit)) + 'px' }) : null))));
      })));
    const key = el('div', { class: 'row chart-key small' }, el('span', { class: 'key' }, el('i', { class: 'sw here' }), 'Books on the server'),
      el('span', { class: 'key' }, el('i', { class: 'sw away' }), 'Books read elsewhere'),
      anyGraphic ? el('span', { class: 'key' }, el('i', { class: 'sw graphic' }), 'Graphic novels') : null);
    // most read in the ticked years: what the suggestions do not show (they go by what is rated best)
    const tags = new Map(), sorts = {}, byAuthor = new Map();
    chosen.forEach((entry) => {
      entry.tags.forEach(([tag, sort, count]) => { tags.set(tag, (tags.get(tag) || 0) + count); sorts[tag] = sort; });
      entry.authors.forEach(([name, count]) => byAuthor.set(name, (byAuthor.get(name) || 0) + count));
    });
    const most = (map) => [...map.entries()].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0])).slice(0, 6);
    const ranked = (rows, dot) => (rows.length ? el('div', { class: 'list' }, rows.map(([name, count]) => el('div', { class: 'row between' },
      el('span', {}, dot ? [el('span', { class: 'dot', 'data-k': sorts[name], 'aria-hidden': 'true' }), ' '] : null, name),
      el('span', { class: 'small dim', text: plural(count, 'title') })))) : el('p', { class: 'small dim', text: 'Nothing to count yet.' }));
    fill(body, line, table,
      el('div', { class: 'stack gap10' }, el('div', { class: 'row between' }, el('h3', { text: 'Month by month' }), key),
        el('div', { class: 'ystrips' }, chosen.map(strip),
          el('div', { class: 'ystrip ystrip-names', 'aria-hidden': 'true' }, el('div', { class: 'ystrip-year' }), el('div', { class: 'ystrip-months' }, MONTHS.map((name) => el('span', { text: name })))))),
      el('div', { class: 'taste' },
        el('div', { class: 'stack gap10' }, el('h3', { text: 'Most read ' + yearsSaid(view.ticked) }), ranked(most(tags), true)),
        el('div', { class: 'stack gap10' }, el('h3', { text: 'Authors most read' }), ranked(most(byAuthor), false))),
      data.undated ? el('p', { class: 'small dim', text: plural(data.undated, 'finished book') + ' with no day finished ' + (data.undated === 1 ? 'is' : 'are') + ' in no year. Give ' + (data.undated === 1 ? 'it' : 'them') + ' a day under Edit on the Library card.' }) : null,
      years.some((entry) => entry.year === thisYear) && !view.kind ? el('p', { class: 'small' }, el('a', { href: '#/dashboard/recap', text: 'Your ' + thisYear + ', written out' })) : null);
  }
  async function load() {
    data = await api('GET', '/api/stats/me/years' + (view.kind ? '?' + qs({ kind: view.kind, value: view.value }) : ''));
    if (!view.kind) {  // what there is to narrow by comes with the first, unnarrowed answer
      fill(narrow, el('option', { value: '', text: 'Everything' }),
        data.filters.tags.length ? el('optgroup', { label: 'Only one kind of book' }, data.filters.tags.map(([tag, sort]) => el('option', { value: ({ epub: 'genre' }[sort] || sort) + ':' + tag, text: tag }))) : null,
        data.filters.authors.length ? el('optgroup', { label: 'Only one author' }, data.filters.authors.map(([name]) => el('option', { value: 'author:' + name, text: name }))) : null);
      narrow.value = '';
      narrow.closest('.pick').hidden = !data.years.length;
      measure.hidden = !data.years.length;
    }
    draw();
  }
  drawMeasure();
  load().catch((err) => { if (!(err instanceof Stale)) fill(body, el('p', { class: 'small bad', text: err.message })); });
  return box;
}

// Your taste (Dashboard): how the stars spread, the tags and authors rated best, the ones read but rated lower.
// The same picture of a person the suggestions are made from (recommend.py), shown to them: everything together,
// or the books and the graphic novels (volumes, and series followed by chapter) each on their own.
function tastePanel() {
  const box = el('section', { class: 'panel cut stack', 'aria-label': 'Your taste' }, head('Your taste'), el('p', { class: 'small dim', role: 'status', text: 'Loading…' }));
  let scope = 'all';
  try { scope = localStorage.getItem('bookhub-taste-scope') || 'all'; } catch (err) { /* private browsing */ }
  const UNIT = { all: ['title', 'titles'], books: ['book', 'books'], graphic: ['graphic novel', 'graphic novels'] };
  const stars = (average) => (average === null ? '' : average.toFixed(1) + ' stars');
  async function load() {
    const taste = await api('GET', '/api/me/taste');
    if (!taste.ready) {
      fill(box, head('Your taste'), el('p', { class: 'dim measure',
        text: 'Finish or rate ' + plural(taste.need - taste.have, 'more book') + ' and this shows what you like: how you rate, the kinds of book and the authors you rate best, and more books like them. You have ' + taste.have + ' so far.' }));
      return;
    }
    const both = taste.scopes.books.titles > 0 && taste.scopes.graphic.titles > 0;
    if (!both || !UNIT[scope]) scope = 'all';
    const seen = scope === 'all' ? taste : taste.scopes[scope];
    const [one, many] = UNIT[!both && taste.scopes.graphic.titles ? 'graphic' : !both ? 'books' : scope];
    const over = (row) => (row.average === null ? plural(row.books, one, many) + ', not rated' : stars(row.average) + ' over ' + plural(row.books, one, many));
    const tagRow = (row) => el('div', { class: 'row between' },
      el('span', {}, el('span', { class: 'dot', 'data-k': row.kind, 'aria-hidden': 'true' }), ' ', row.tag),
      el('span', { class: 'small dim', text: over(row) }));
    const rated = seen.ratings;
    // each rated title is one book lying on a pile, a pile for each number of stars
    const piles = el('div', { class: 'piles', role: 'img', 'aria-label': rated.spread.map((count, index) => plural(index + 1, 'star') + ': ' + plural(count, one, many)).join(', ') },
      rated.spread.map((count, index) => el('div', { class: 'pile' },
        el('div', { class: 'pile-books' }, Array.from({ length: Math.min(count, 12) }, () => el('i', {})), count > 12 ? el('span', { class: 'small dim', text: '+' + (count - 12) }) : null),
        el('strong', { text: count }), el('span', { class: 'lab', text: plural(index + 1, 'star').replace(/^\d+ /, (index + 1) + ' ') }))));
    const setAuthor = (name, how) => api('POST', '/api/me/authors', { author: name, how }).then(() => {
      toast(how === 'like' ? name + ' is a favourite: suggested first from now on.' : name + ' is no longer a favourite.');
      return load();
    }).catch(oops);
    const scopes = el('div', { class: 'tabs sm', role: 'radiogroup', 'aria-label': 'Your taste in' });
    fill(scopes, ...[['all', 'Everything'], ['books', 'Books'], ['graphic', 'Graphic novels']].map(([key, label]) => el('button', { type: 'button', role: 'radio',
      'aria-checked': String(scope === key), text: label, onclick: () => {
        scope = key; try { localStorage.setItem('bookhub-taste-scope', key); } catch (err) { /* private browsing */ }
        load().then(() => box.querySelector('[role="radiogroup"] [aria-checked="true"]')?.focus()).catch(oops);
      } })));
    roving(scopes);
    fill(box, head('Your taste', both ? scopes : null, el('a', { class: 'btn sm', href: '#/discover', text: 'Find more in Discover' })),
      el('p', { class: 'small dim measure', text: 'From ' + plural(seen.titles, one, many) + ' you have finished or rated' + (scope !== 'books' && taste.followed ? ', with ' + plural(taste.followed, 'series', 'series') + ' you follow by chapter' : '') + '. What you have open but not finished does not count.' }),
      el('div', { class: 'taste' },
        el('div', { class: 'stack gap10' }, el('h3', { text: 'How you rate' }),
          rated.count ? el('p', { class: 'measure' }, 'You have rated ', el('strong', { text: plural(rated.count, one, many) }), ', ', el('strong', { text: stars(rated.average) }), ' on average.')
            : el('p', { class: 'small dim', text: 'No stars given yet. Rate a book on its page.' }),
          rated.count ? piles : null),
        el('div', { class: 'stack gap10' }, el('h3', { text: rated.count ? 'What you rate best' : 'What you read most' }),
          seen.likes.length ? el('div', { class: 'list' }, seen.likes.map(tagRow)) : el('p', { class: 'small dim', text: 'Nothing stands out yet. Tags on what you rate fill this in.' }),
          seen.cooler.length ? [el('h3', { text: 'Read, but rated lower' }), el('div', { class: 'list' }, seen.cooler.map(tagRow))] : null),
        el('div', { class: 'stack gap10' },
          scope !== 'books' && seen.series.length ? [el('h3', { text: 'Series' }), el('div', { class: 'list' }, seen.series.map((series) => el('div', { class: 'row between' },
            el('span', { text: series.name }), el('span', { class: 'small dim', text: series.rating ? plural(series.rating, 'star') : 'Not rated' }))))] : null,
          el('h3', { text: 'Authors' }),
          seen.authors.length ? el('p', { class: 'small dim', text: 'A favourite counts for more, and their other books are suggested first.' }) : null,
          seen.authors.length ? el('div', { class: 'list' }, seen.authors.map((author) => el('div', { class: 'row between' },
            el('span', { class: 'stack gap4' }, el('span', { text: author.name }), el('span', { class: 'small dim', text: over(author) })),
            el('button', { class: 'chip xs', type: 'button', 'aria-pressed': String(author.liked), 'aria-label': (author.liked ? 'Stop counting ' : 'Count ') + author.name + ' as a favourite',
              text: author.liked ? 'Favourite' : 'Make a favourite', onclick: () => setAuthor(author.name, author.liked ? 'none' : 'like') }))))
            : el('p', { class: 'small dim', text: 'No authors stand out yet.' }),
          taste.disliked_authors.length ? el('p', { class: 'small dim', text: 'Never suggested: ' + taste.disliked_authors.join(', ') + '. Change this in Discover.' }) : null)));
  }
  load().catch((err) => { if (!(err instanceof Stale)) fill(box, head('Your taste'), el('p', { class: 'small bad', text: err.message })); });
  return box;
}

// More like what you like (Dashboard): unread books on the server that match, then books the library lacks.
function readNextPanel() {
  const here = el('div', {}), away = el('div', {});
  const box = el('section', { class: 'panel cut stack', 'aria-label': 'More like what you like' }, head('More like what you like'), here, away);
  const loadHere = () => api('GET', '/api/books?filter=foryou').then((data) => {
    box.hidden = !data.taste.ready;  // nothing to go on yet: "Your taste" above already says how many books to go
    fill(here, el('h3', { text: 'On the server, not started' }),
      data.books.length ? el('div', { class: 'shelf' }, data.books.slice(0, 4).map((book) => bookCard(book, () => loadHere().catch(oops))))
        : el('p', { class: 'small dim', text: 'Nothing unread on the server resembles what you have enjoyed yet.' }),
      data.books.length > 4 ? el('p', { class: 'small' }, el('a', { href: '#/discover', text: 'All ' + data.books.length + ' in Discover' })) : null);
  });
  const drawAway = (data) => {
    const dismiss = (book) => api('POST', '/api/recommendations/dismiss', { key: book.key }).then(() => api('GET', '/api/recommendations')).then(drawAway).catch(oops);
    fill(away, el('h3', { text: 'Not in the library yet' }),
      !data.on ? el('p', { class: 'small dim', text: 'Looking things up outside is switched off. An admin can switch it on under Connections.' })
        : !data.books.length ? el('p', { class: 'small dim', text: data.updated ? 'Nothing new this week. Rating more books gives Family Hub more to go on.' : 'Your first suggestions arrive within the hour.' })
        : el('div', { class: 'list' }, data.books.slice(0, 5).map((book) => el('div', { class: 'row between' },
          el('span', { class: 'stack gap4' },
            el('span', {}, el('strong', { text: book.title }), el('span', { class: 'dim', text: ' · ' + book.author + (book.year ? ' · ' + book.year : '') })),
            el('span', { class: 'small dim', text: book.reason })),
          el('span', { class: 'row gap8' },
            canRequest() ? el('a', { class: 'btn sm', href: '#/discover/' + encodeURIComponent(findQuery(book)), 'aria-label': 'Find it: ' + book.title, text: 'Find it' }) : null,
            el('button', { class: 'linkish', type: 'button', 'aria-label': 'Not for me: ' + book.title, text: 'Not for me', onclick: () => dismiss(book) }))))),
      data.books.length > 5 ? el('p', { class: 'small' }, el('a', { href: '#/discover', text: 'All ' + data.books.length + ' in Discover' })) : null);
  };
  loadHere().catch(() => { box.hidden = true; });
  api('GET', '/api/recommendations').then(drawAway).catch(() => {});
  return box;
}

function titleHash(title) { let hash = 7; for (const char of title || '') hash = (hash * 33 + char.charCodeAt(0)) >>> 0; return hash; }

// Dashboard, My reading: what has been read (by year, month and kind), what this person likes, and what to read
// next from that. Nothing here is about the book that is open now: that is the Library's and the reading app's job.
async function pageDashboard(sub, year) {
  if (/^\d{4}$/.test(sub || '')) { year = sub; sub = ''; }
  year = Number(year) || null;
  if (sub === 'recap') { nameThePage('Your year'); return pageRecap(await api('GET', '/api/stats/me')); }
  setMain(
    pageHead('My reading', 'What you have read, year by year, what you like, and what to read next.'),
    dashTabs('me', () => pageDashboard(undefined, year)),
    yearsPanel(year),
    tastePanel(),
    readNextPanel(),
    el('p', { class: 'small dim' }, 'Read something on Kindle or on paper? ', el('a', { href: '#/add', text: 'Add a book' }), '.'));
}

// ------------------------------------------------- books the server has no file for
// Add a book (#/add): the one place for a book read on Kindle, on paper or anywhere else. Three ways in:
// type it in, bring in Kindle reading, or bring in a list. Edit and Remove are on the book's Library card.

// The fields for a book read elsewhere: for adding one, and for putting one right from its card.
// Only the title is needed, so it is the only field marked; a missing one is said under the field, not in a toast.
function outsideFields(book) {
  const day = new Date(), today = day.getFullYear() + '-' + String(day.getMonth() + 1).padStart(2, '0') + '-' + String(day.getDate()).padStart(2, '0');
  const title = el('input', { type: 'text', required: true, autocomplete: 'off', 'aria-describedby': 'of-title-err', value: book ? book.title : '' });
  const author = el('input', { type: 'text', autocomplete: 'off', value: book ? book.author : '' });
  const pages = el('input', { type: 'number', min: 1, inputmode: 'numeric', value: book && book.pages ? book.pages : '' });
  const status = el('select', {}, [['finished', 'Finished'], ['reading', 'Reading now'], ['dnf', 'Gave up']].map(([value, text]) =>
    el('option', { value, text, selected: book ? book.status === value : value === 'finished' })));
  // The day it was finished: today unless another is picked, never a day still to come.
  const finished = el('input', { type: 'date', max: today, value: book ? (book.finished || '').slice(0, 10) : today });
  // How far through a book being read: without it the card can only say "Reading".
  const percent = el('input', { type: 'number', min: 0, max: 100, inputmode: 'numeric', placeholder: 'Not sure',
    value: book && book.status === 'reading' && book.percent ? Math.round(book.percent) : '' });
  const rating = el('select', {}, el('option', { value: book ? '0' : '', text: 'Not rated' }),
    [5, 4, 3, 2, 1].map((stars) => el('option', { value: stars, text: plural(stars, 'star'), selected: !!book && book.rating === stars })));
  const where = el('select', {}, el('option', { value: '', text: 'Paper or anything else' }), el('option', { value: 'kindle', text: 'Kindle', selected: !!book && book.kindle }));
  // Amazon's number for the book (in its Amazon address, after /dp/): with it the hub can fetch Amazon's cover.
  const asin = el('input', { type: 'text', maxlength: 10, autocomplete: 'off', value: book && book.asin ? book.asin : '', placeholder: 'B0…' });
  const titleErr = el('p', { class: 'small bad field-err', id: 'of-title-err', role: 'alert', hidden: true });
  const titleField = field('Title (needed)', title, 'full'); titleField.append(titleErr);
  const finishedField = field('Day finished', finished), percentField = field('How far, in percent', percent), asinField = field('Amazon number, for its cover', asin);
  const show = () => { finishedField.hidden = status.value !== 'finished'; percentField.hidden = status.value !== 'reading'; asinField.hidden = where.value !== 'kindle'; };
  status.addEventListener('change', show);
  where.addEventListener('change', show);
  title.addEventListener('input', () => { if (title.value.trim()) { titleErr.hidden = true; title.removeAttribute('aria-invalid'); } });
  show();
  return {
    nodes: [titleField, field('Author', author, 'wide'), field('Status', status), finishedField, percentField,
      field('My rating', rating), field('Read on', where), asinField, field('Pages', pages)],
    // False, with the reason under the field and the cursor in it, when the title is missing.
    check: () => {
      if (title.value.trim()) return true;
      titleErr.textContent = 'Type the book\'s title. It is the one thing needed.'; titleErr.hidden = false;
      title.setAttribute('aria-invalid', 'true'); title.focus();
      return false;
    },
    clear: () => { title.value = author.value = pages.value = percent.value = asin.value = ''; rating.value = ''; title.focus(); },
    values: () => ({ title: title.value, author: author.value, pages: pages.value, status: status.value,
      finished: status.value === 'finished' ? finished.value : '', percent: status.value === 'reading' ? percent.value : '',
      rating: rating.value, kindle: where.value === 'kindle', asin: asin.value.trim() }),
  };
}
// What was just said about a book, as the Library card says it.
function outsideSaid(values) {
  return values.status === 'finished' ? 'Finished' + (values.finished ? ' ' + niceDate(values.finished) : '')
    : values.status === 'reading' ? 'Reading' + (values.percent ? ' · ' + Math.round(values.percent) + '%' : '') : 'Gave up';
}

// Edit on the card of a book this person typed in. Remove is in here too, away from the card's other buttons.
function editOutside(book, onChange, card) {
  const fields = outsideFields(book);
  const box = el('dialog', { class: 'ask', 'aria-labelledby': 'edit-outside-title' });
  const problem = el('p', { class: 'small bad', role: 'alert', hidden: true });
  const form = el('form', { class: 'stack', novalidate: true, onsubmit: async (event) => {
    event.preventDefault();
    if (!fields.check()) return;
    try {
      await api('POST', '/api/me/outside/edit', Object.assign({ book_key: book.key }, fields.values()));
      box.close(); toast('Saved.'); onChange();
    } catch (err) { if (!(err instanceof Stale)) { problem.textContent = err.message; problem.hidden = false; } }
  } }, el('h2', { id: 'edit-outside-title', text: 'Edit ' + book.title }), fields.nodes, problem,
    el('p', { class: 'small dim', id: 'edit-outside-loss', text: 'Remove book takes its dates, rating and your own tags with it. You get a few seconds to undo.' }),
    el('div', { class: 'row ask-buttons' },
      el('button', { class: 'btn danger ask-remove', type: 'button', text: 'Remove book', 'aria-describedby': 'edit-outside-loss', onclick: () => { box.close(); removeOutside(book, onChange, card); } }),
      el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: () => box.close() }),
      el('button', { class: 'btn pri', type: 'submit', text: 'Save' })));
  box.append(form);
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
}
async function editByKey(key, onChange) {
  try {
    const mine = await api('GET', '/api/books?filter=outside');
    const book = mine.books.find((found) => found.key === key && found.editable);
    if (book) editOutside(book, onChange); else toast('This one came from Kindle or a reading tracker, so it is changed there.');
  } catch (err) { oops(err); }
}
// Removing a typed-in book takes its dates, rating and own tags with it, so it waits a few seconds behind an
// Undo: the card goes at once, the record only when the notice has gone (or the page is left, or another is removed).
let pendingRemoval = null;
function flushRemoval() {
  if (!pendingRemoval) return;
  const { key, timer } = pendingRemoval;
  pendingRemoval = null; clearTimeout(timer);
  // keepalive: the request outlives the page when this runs as the tab closes
  fetch('/api/me/outside/remove', { method: 'POST', credentials: 'same-origin', keepalive: true,
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ book_key: key }) }).catch(() => { /* the book stays: it can be removed again */ });
}
window.addEventListener('pagehide', flushRemoval);
function removeOutside(book, onChange, card) {
  flushRemoval();
  if (card) card.hidden = true;
  const wait = 8000;
  const timer = setTimeout(async () => {
    pendingRemoval = null;
    try { await api('POST', '/api/me/outside/remove', { book_key: book.key }); onChange(); } catch (err) { if (card) card.hidden = false; oops(err); }
  }, wait);
  pendingRemoval = { key: book.key, timer };
  toast('Removed ' + book.title + ', with its dates, rating and your own tags.', false, wait, { text: 'Undo', run: () => {
    if (!pendingRemoval || pendingRemoval.key !== book.key) return;
    clearTimeout(timer); pendingRemoval = null;
    if (card) { card.hidden = false; card.querySelector('.linkish')?.focus(); }
    toast('Kept ' + book.title + '.');
  } });
  document.querySelector('#toast .toast-do')?.focus();  // the card that had the focus is gone: Undo is the next thing to reach
}

// A file to bring in, as a button that says which file it wants (two bare "Choose File" buttons read the same).
function filePick(label, accept, onFile) {
  const input = el('input', { type: 'file', accept, class: 'file-in' });
  input.addEventListener('change', async () => { const file = input.files[0]; if (file) { try { await onFile(file); } catch (err) { oops(err); } } input.value = ''; });
  return el('label', { class: 'btn file-pick' }, input, label);
}

async function pageAddBook(sub) {
  const way = sub === 'kindle' || sub === 'list' ? sub : 'type';
  nameThePage('Add a book');
  const ways = el('nav', { class: 'tabs', 'aria-label': 'Ways to add a book' },
    [['type', '#/add', 'Type it in'], ['kindle', '#/add/kindle', 'From Kindle'], ['list', '#/add/list', 'From a list']].map(([key, href, label]) =>
      el('a', { href, 'aria-current': way === key ? 'page' : null, text: label })));
  setMain(back('#/library', 'Library'),
    pageHead('Add a book', 'For books the server has no file for: read on Kindle, on paper, borrowed, anywhere. They join your Library and your reading counts.'),
    ways,
    way === 'kindle' ? kindlePanel() : way === 'list' ? listPanel() : typePanel());
}

// Type it in: one book at a time. What was added stays listed underneath, so adding several is add, add, add.
function typePanel() {
  const fields = outsideFields();
  const problem = el('p', { class: 'small bad', role: 'alert', hidden: true });
  const added = el('div', { class: 'list', role: 'status', 'aria-label': 'Added just now' });
  const addedBox = el('section', { class: 'panel cut stack', hidden: true }, head('Added just now'), added,
    el('div', { class: 'row' }, el('a', { class: 'btn sm', href: '#/library', text: 'See them in the Library' })));
  // Copies of books read elsewhere that the hub found on the download sites; nothing is fetched until Save is pressed.
  const copies = el('div', { class: 'stack' });
  async function drawCopies() {
    const data = await api('GET', '/api/me/outside/copies');
    const answer = (book, path, done) => async (event) => {
      event.target.disabled = true;
      try { await api('POST', '/api/me/outside/copies/' + path, { book_key: book.book_key }); toast(done); } catch (err) { oops(err); }
      drawCopies().catch(oops);
    };
    fill(copies,
      data.found.length ? el('section', { class: 'panel cut stack' }, head('Copies found for the server'),
        el('div', { class: 'list' }, data.found.map((book) => el('div', { class: 'row between' },
          el('div', { class: 'stack gap6' },
            el('strong', { text: 'A copy of ' + book.title + ' can be saved to the server' }),
            el('span', { class: 'small dim', text: book.release.title + (book.release.format ? ' · ' + book.release.format : '') + (book.release.indexer ? ' · ' + book.release.indexer : '') })),
          el('div', { class: 'row' },
            el('button', { class: 'btn sm pri', type: 'button', text: 'Save a copy', onclick: answer(book, 'save', 'Sent to the download client. It joins the library when it arrives.') }),
            el('button', { class: 'btn sm', type: 'button', text: 'No thanks', 'aria-label': 'Do not save a copy of ' + book.title, onclick: answer(book, 'dismiss', 'Left as it is.') })))))) : null,
      data.looking.length ? el('p', { class: 'small dim', role: 'status',
          text: 'Looking for a copy to save to the server: ' + data.looking.join(', ') + '. A book is looked for once a day for a week.' }) : null,
      data.kindle_looking ? el('p', { class: 'small dim',
          text: plural(data.kindle_looking, 'Kindle book') + ' without a copy on the server ' + (data.kindle_looking === 1 ? 'is' : 'are') + ' looked for once a week.' }) : null);
  }
  const submit = el('button', { class: 'btn pri', type: 'submit', text: 'Add book' });
  const form = el('form', { class: 'panel cut stack', novalidate: true, 'aria-label': 'Type a book in', onsubmit: async (event) => {
    event.preventDefault();
    problem.hidden = true;
    if (!fields.check()) return;
    const values = fields.values();
    submit.disabled = true;
    try {
      const reply = await api('POST', '/api/me/outside', values);
      added.prepend(el('div', { class: 'row between' },
        el('span', {}, el('strong', { text: values.title.trim() }), values.author.trim() ? el('span', { class: 'dim', text: ' · ' + values.author.trim() }) : null),
        el('span', { class: 'row gap8' },
          el('span', { class: 'small dim', text: (reply.matched ? 'Already on the server: marked there · ' : '') + outsideSaid(values) + (reply.looking ? ' · looking for a copy for the server' : '') }),
          reply.matched ? null : el('button', { class: 'linkish', type: 'button', text: 'Edit', 'aria-label': 'Edit ' + values.title.trim(), onclick: () => editByKey(reply.book_key, () => {}) }))));
      addedBox.hidden = false;
      fields.clear();
      drawCopies().catch(() => {});
    } catch (err) { if (!(err instanceof Stale)) { problem.textContent = err.message; problem.hidden = false; } }
    submit.disabled = false;
  } },
    el('div', { class: 'add-fields' }, fields.nodes),
    problem,
    el('div', { class: 'row between add-foot' },
      el('p', { class: 'small dim', text: 'Only the title is needed. Gave up is for a book you stopped: it is kept, but left out of your reading counts.' }),
      submit));
  drawCopies().catch(() => {});  // the form works without it
  return el('div', { class: 'stack' }, form, addedBox, copies);
}

// From a list: a CSV of books (Amazon's "Request your data" files, or one somebody kept). Counted first, saved on a yes.
function listPanel() {
  const undated = { value: 'dnf' };
  const result = el('p', { class: 'small', role: 'status' });
  const pickFile = filePick('Choose a CSV file', '.csv,text/csv,.tsv,.txt', async (file) => {
    const text = await file.text();
    const found = await api('POST', '/api/me/outside/import', { text, undated: undated.value });
    const parts = [found.finished ? found.finished + ' finished' : '', found.reading ? found.reading + ' reading now' : '', found.dnf ? found.dnf + ' given up' : ''].filter(Boolean).join(', ');
    if (!found.new) { result.textContent = 'Nothing new in that file: ' + plural(found.already, 'book') + ' already here.'; return; }
    if (!await ask(plural(found.new, 'new book') + ' in that file (' + parts + ')' + (found.already ? '; ' + found.already + ' already here are left as they are' : '')
        + '. The first: ' + found.sample.join(', ') + '. Each is added as read on Kindle and can be edited or removed from its Library card.',
        { yes: 'Bring in ' + plural(found.new, 'book'), title: 'Bring these in?' })) return;
    await api('POST', '/api/me/outside/import', { text, undated: undated.value, save: true });
    fill(result, plural(found.new, 'book') + ' brought in. ', el('a', { href: '#/library', text: 'See them in the Library' }), '.');
  });
  return el('section', { class: 'panel cut stack', 'aria-label': 'Bring in a list of books' },
    el('p', { class: 'small dim measure', text: 'A CSV file with a title for each book, such as the Kindle files in Amazon\'s "Request your data" download. An author and a day finished are used when the file has them. Books already here are left as they are.' }),
    el('label', { class: 'pick plain' }, el('span', { text: 'A book with no day finished is one you' }),
      el('select', { onchange: (event) => { undated.value = event.target.value; } }, el('option', { value: 'dnf', text: 'gave up' }), el('option', { value: 'reading', text: 'are reading now' }))),
    el('div', { class: 'row' }, pickFile),
    result);
}

// From Kindle: the books in this person's Kindle library and a diary of the days each one moved on. Amazon gives
// out no reading history, so a script run on the Kindle library page saves where each book is up to, and every
// file brought in here is one entry in the diary (see kindle.py). Finished is pressed here: Amazon does not say
// how long a book is.
function kindlePanel() {
  const box = el('section', { class: 'panel cut stack', 'aria-label': 'Kindle' }, el('p', { class: 'small dim', role: 'status', text: 'Loading…' }));
  const shortDay = (iso) => new Date(iso + 'T00:00:00').toLocaleDateString('en-AU', { day: 'numeric', month: 'short' });
  // The file is counted and asked about before anything is saved, as a list of books is.
  const pickFile = filePick('Choose kindle-reading.json', '.json,application/json', async (file) => {
    let payload;
    try { payload = JSON.parse(await file.text()); } catch (err) { toast('That file is not the one the script saves (kindle-reading.json).', true); return; }
    const count = payload && Array.isArray(payload.books) ? payload.books.length : 0;
    if (count && !await ask('This file lists ' + plural(count, 'Kindle book') + '. New ones are added, and the ones read further since the last file get today as a day you read.',
        { yes: 'Bring in ' + plural(count, 'book'), title: 'Bring this file in?' })) return;
    const got = await api('POST', '/api/me/kindle', payload);
    toast(plural(count, 'book') + ' brought in' + (got.new ? ', ' + got.new + ' new' : '') + (got.moved ? ', ' + plural(got.moved, 'book') + ' read further' : '') + '.');
    draw(got);
  });
  const copy = el('button', { class: 'btn sm', type: 'button', text: 'Copy the script', onclick: async () => {
    try {
      const text = await (await fetch('/static/kindle-export.js')).text();
      await navigator.clipboard.writeText(text);
      toast('Copied. Paste it into the console on your Kindle library page.');
    } catch (err) { window.open('/static/kindle-export.js', '_blank', 'noopener'); }
  } });
  // A bookmark that holds the whole script: dragged to the bookmarks bar once, pressed on the Kindle library page after
  // that. (The script cannot be fetched from here by Amazon's page, so the bookmark carries it.) Pressed here, it explains.
  const marker = el('a', { class: 'btn sm kd-mark', href: '#', draggable: 'true', text: 'Family Hub: Kindle', title: 'Drag this to your bookmarks bar',
    onclick: (event) => { event.preventDefault(); toast('Drag this button up to your bookmarks bar, then press it on your Kindle library page.', false, 7000); } });
  fetch('/static/kindle-export.js').then((reply) => (reply.ok ? reply.text() : Promise.reject())).then((text) => { marker.href = 'javascript:' + encodeURIComponent(text); })
    .catch(() => { marker.hidden = true; });
  const steps = el('ol', { class: 'kd-steps small' },
    el('li', {}, 'Once: drag this button up to your browser\'s bookmarks bar (Ctrl+Shift+B shows the bar). ', marker),
    el('li', {}, 'Open ', el('a', { href: 'https://read.amazon.com.au/kindle-library', target: '_blank', rel: 'noopener', text: 'your Kindle library' }),
      ', sign in, and press the bookmark. A note at the top of the page counts the books; it saves a file called kindle-reading.json.'),
    el('li', {}, 'Bring that file in: ', pickFile),
    el('li', { class: 'dim kd-other' }, 'If the bookmark does nothing (some browsers stop it on Amazon\'s pages): ', copy,
      ', open the console on the Kindle library page (Ctrl+Shift+J in Chrome), paste it and press Enter.'));
  function bookLine(book) {
    const status = book.status === 'finished' ? 'Finished' + (book.finished ? ' ' + niceDate(book.finished) : '')
      : book.status === 'reading' ? 'Reading' : 'Not started';
    const days = book.days.length ? 'Read on ' + book.days.map(shortDay).join(', ')
      : book.status === 'reading' ? 'Started before ' + shortDay(book.first_seen) + '; no reading since' : '';
    const mark = (finished) => api('POST', '/api/me/kindle/' + book.asin + '/finished', { finished }).then((got) => {
      if (finished) finishedToast(got.finished, book.title); else toast('Back to not finished yet.');
      draw(got);
    }).catch(oops);
    return el('div', { class: 'row between gap8' },
      el('div', { class: 'stack gap4 grow' },
        el('strong', { class: 'wrap', text: book.title }),
        el('span', { class: 'small dim', text: [book.author, book.unlimited ? 'Kindle Unlimited' : ''].filter(Boolean).join(' · ') }),
        el('span', { class: 'small' + (book.status === 'finished' ? ' ok' : '') }, status, days ? el('span', { class: 'dim', text: ' · ' + days }) : null)),
      book.status === 'finished'
        ? el('button', { class: 'linkish', type: 'button', text: 'Undo finished', 'aria-label': 'Undo finished: ' + book.title, onclick: () => mark(false) })
        : book.status === 'reading' ? el('button', { class: 'btn sm', type: 'button', text: 'Finished', 'aria-label': 'Finished: ' + book.title, onclick: () => mark(true) }) : null);
  }
  function draw(data) {
    const groups = [['reading', 'Reading'], ['finished', 'Finished'], ['none', 'Not started']].map(([state, name]) => [name, data.books.filter((book) => book.status === state)]);
    const first = !data.books.length;
    fill(box,
      el('p', { class: 'small dim measure', text: first
        ? 'Amazon only gives out how far you are in each book, so a small script reads that from your Kindle library page and saves it as a file. Bring a file in every week or so and Family Hub works out the days you read.'
        : 'Bring a newer file in every week or so: the books that moved on since the last one get that day as a day you read. Press Finished when you finish one.' }),
      el('p', { class: 'small phone-only', role: 'note', text: 'This part needs a computer: the script runs in a computer browser. Books already brought in are listed below.' }),
      // Set-up is open the first time, then folds to one line.
      el('details', Object.assign({ class: 'kd-how' }, first ? { open: true } : {}),
        el('summary', { text: first ? 'Set it up on a computer' : 'Bring in a newer file' + (data.last_import ? ' (last one ' + niceDate(data.last_import) + ')' : '') }),
        steps),
      first ? null : groups.filter(([, books]) => books.length).map(([name, books]) => el('div', { class: 'stack gap8' },
        el('h3', { text: name + ' (' + books.length + ')' }),
        el('div', { class: 'list' }, (name === 'Not started' ? books.slice(0, 8) : books).map(bookLine)),
        name === 'Not started' && books.length > 8 ? el('p', { class: 'small dim' }, 'And ' + (books.length - 8) + ' more. All of them are in the ',
          el('a', { href: '#/library', text: 'Library' }), ', under Show, On Kindle.') : null)));
  }
  api('GET', '/api/me/kindle').then(draw).catch((err) => { if (!(err instanceof Stale)) fill(box, el('p', { class: 'small bad', text: err.message })); });
  return box;
}

// ----------------------------------------------------------------- admin

// A column chart in the design's style: one stacked column per month, the months underneath.
// series: [[class, value], ...] per month, drawn bottom first. Classes are the design's: 'e' solid, 'k' hatched.
function monthChart(months, label) {
  const total = (month) => month.series.reduce((sum, followed) => sum + followed[1], 0);
  const max = Math.max(1, ...months.map((month) => month.scale === undefined ? total(month) : month.scale));
  return el('div', { class: 'scroll' },
    el('div', { class: 'chart' }, months.map((month) => {
      const unit = 140 / max * (month.scale === undefined ? 1 : (total(month) ? month.scale / total(month) : 0));
      return el('div', { class: 'm' }, el('div', { class: 'num fs-lg tight', text: month.value }),
        el('div', { class: 'stack', role: 'img', 'aria-label': label(month) },
          month.series.slice().reverse().map(([cls, value]) => el('div', { class: cls, style: 'height:' + Math.round(value * unit) + 'px' }))));
    })),
    el('div', { class: 'months', 'aria-hidden': 'true' }, months.map((month) => el('span', { text: MONTHS[month.month - 1] }))));
}

function serverCard(sv, reload) {
  const status = (ok, yes, no) => el('span', { class: ok ? 'ok' : 'warn', text: ok ? yes : no });
  return el('section', { class: 'panel cut' }, head('Server'),
    el('div', { class: 'list' },
      el('div', { class: 'row between' }, 'Book library', status(sv.library, 'Found', 'Not found')),
      el('div', { class: 'row between' }, 'Search (Prowlarr)', sv.search.configured ? status(sv.search.ok, 'Connected', 'Not reachable') : el('span', { class: 'dim', text: 'Not set up' })),
      el('div', { class: 'row between' }, 'Series by chapter (Suwayomi)', sv.series.configured ? (sv.series.ok ? el('span',
          { class: sv.series.sources ? 'ok' : 'warn', text: sv.series.sources ? 'Connected · ' + plural(sv.series.sources,
          'source') : 'Connected, but it has no sources yet' }) : status(false, '', 'Not reachable')) : el('span', { class: 'dim',
          text: 'Not set up' })),
      el('div', { class: 'row between' }, 'Finished-downloads folder', sv.downloads_folder ? status(true, 'Found', '') : el('span', { class: 'dim', text: 'Not set up' })),
      el('div', { class: 'row between' }, 'Inbox for new files', sv.inbox_waiting === null ? el('span', { class: 'dim',
          text: 'Not set up' }) : el('span', { class: 'ok', text: sv.inbox_waiting ? plural(sv.inbox_waiting, 'file') + ' waiting' : 'Empty' })),
      el('div', { class: 'row between' }, 'Library import folder', sv.ingest_folder ? (sv.ingest_stuck ? el('span', { class: 'warn',
          text: plural(sv.ingest_stuck,
          'file') + ' waiting longer than usual. Family Hub has asked Calibre-Web to look again; if this stays, restart Calibre-Web.' }) : el('span',
          { class: 'ok', text: sv.ingest_waiting ? plural(sv.ingest_waiting, 'file') + ' being added' : 'Found' })) : el('span', { class: 'dim',
          text: 'Not set up' })),
      el('div', { class: 'row between' }, 'Guest access', el('span', { class: 'dim', text: sv.remote_guest_blocked ? 'Home network only' : 'Anywhere' }))),
    el('div', { class: 'row' }, el('button', { class: 'btn sm', type: 'button', text: 'Rescan library and tag packs',
        onclick: async () => { try { const result = await api('POST', '/api/admin/rescan'); toast(plural(result.books,
        'book') + ' in the library.'); reload(); } catch (err) { oops(err); } } })));
}

// Admin, Hub: the look, the profiles, the connections and the server. Visible to admins only.
async function pageHubAdmin() {
  const [stats, conn, looks] = await Promise.all([api('GET', '/api/stats/admin'), api('GET', '/api/admin/connections'), api('GET', '/api/admin/look')]);
  const reload = () => pageHubAdmin().catch(oops);
  setMain(
    pageHead('Admin', 'Set-up for the whole hub. Visible to admins only.'),
    appearanceCard(looks, reload),
    profilesCard(stats),
    mediaCard(reload),
    servicesCard(),
    connectionsCard(conn.groups, reload, conn.in_file),
    setupFileCard(conn.in_file),
    el('div', { class: 'cols' }, serverCard(stats.services, reload),
      el('section', { class: 'panel cut' }, head('Copies to a second disk'), secondCopyLines(stats.services.second_copy, reload))));
  const unset = conn.groups.filter((group) => !group.fields.some((setting) => setting.set && setting.source !== 'default')).length;
  jumpBar({ Connections: unset ? unset + ' not set up' : '' });
}

// A program's address as this device can reach it: the saved one, or this page's address with the program's port.
// A saved address on "localhost" only works on the server itself, so this page's address is used instead.
function localLink(link, port) {
  let href = link || 'http://' + location.hostname + ':' + port;
  try { const url = new URL(href); if (['localhost',
      '127.0.0.1'].includes(url.hostname)) { url.hostname = location.hostname; href = url.href.replace(/\/$/,
      ''); } } catch (err) { /* keep it as saved */ }
  return href;
}
const jellyfinWatch = (jellyfin, id) => localLink(jellyfin.link, jellyfin.port) + '/web/#/details?id=' + id;

// A show's seasons, then its episodes, each with a Watch button once it is on the server. A film gets one button.
function watchPanel(kind, id, item) {
  const box = el('div', { class: 'stack' }, el('p', { class: 'small dim', role: 'status', text: kind === 'film' ? 'Finding it in Jellyfin…' : 'Asking for the episodes…' }));
  const section = el('section', { class: 'panel cut' }, head(kind === 'film' ? 'Watch' : 'Seasons and episodes'), box);
  api('GET', '/api/media/watch/' + kind + '/' + id).then((data) => {
    if (kind === 'film') {
      if (!item.downloaded) { section.remove(); return; }
      // Watching happens here, in the hub's own player; Jellyfin's page stays one press away for anyone who prefers it.
      fill(box, data.watch_id ? el('div', { class: 'row' }, el('a', { class: 'btn pri', href: Watch.playLink('film', id), text: 'Watch ' + item.title }),
          el('a', { class: 'btn', href: jellyfinWatch(data.jellyfin, data.watch_id), target: '_blank', rel: 'noopener', text: 'Open in Jellyfin' }))
        : el('p', { class: 'small dim', text: 'On the server, but Jellyfin has not listed it yet. It usually appears within a few minutes.' }));
      return;
    }
    if (!data.seasons.length) { fill(box, el('p', { class: 'small dim', text: 'Sonarr has no episodes listed for this show yet.' })); return; }
    let pick = (data.seasons.find((season) => season.episodes.some((episode) => episode.on_server)) || data.seasons[0]).number;
    const chips = el('div', { class: 'row gap6', role: 'group', 'aria-label': 'Season' });
    const list = el('div', { class: 'list' });
    function draw() {
      fill(chips, data.seasons.map((option) => {
        const have = option.episodes.filter((episode) => episode.on_server).length;
        return el('button', { class: 'chip', type: 'button', 'aria-pressed': String(option.number === pick), onclick: () => { pick = option.number; draw(); } },
          'Season ' + option.number, el('span', { class: 'src', text: have + '/' + option.episodes.length }));
      }));
      const season = data.seasons.find((candidate) => candidate.number === pick);
      fill(list, season.episodes.map((episode) => el('div', { class: 'row between gap10' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0' },
          el('strong', { text: episode.number + '. ' + (episode.title || 'Episode ' + episode.number) }),
          el('span', { class: 'small ' + (episode.downloading !== null && episode.downloading !== undefined && !episode.on_server ? 'ok' : 'dim'),
            text: [episode.aired ? niceDate(episode.aired) : 'Not aired yet',
                episode.on_server ? '' : episode.downloading !== null && episode.downloading !== undefined ? 'downloading · ' + episode.downloading + '%' : episode.wanted ? 'being looked for' : 'not wanted'].filter(Boolean).join(' · ') })),
        episode.on_server && episode.watch_id ? el('div', { class: 'row gap8', style: 'flex-wrap:nowrap' },
            el('a', { class: 'small', href: jellyfinWatch(data.jellyfin, episode.watch_id), target: '_blank', rel: 'noopener',
              'aria-label': 'Open episode ' + episode.number + ' in Jellyfin', text: 'In Jellyfin' }),
            el('a', { class: 'btn sm pri', href: Watch.playLink('show', id, pick, episode.number), 'aria-label': 'Watch episode ' + episode.number + ', ' + episode.title, text: 'Watch' }))
          : episode.on_server ? el('span', { class: 'small dim', text: 'On the server' }) : null)));
    }
    draw();
    fill(box, chips, list);
  }).catch((err) => { if (!(err instanceof Stale)) fill(box, el('p', { class: 'small bad', text: err.message })); });
  return section;
}

// Links to each program's own page, built from the address Family Hub was opened with, so they work from
// any device at home. Checking which ones answer takes a moment, so the card fills in by itself.
function servicesCard() {
  const list = el('div', { class: 'list' }, el('p', { class: 'small dim', role: 'status', text: 'Checking which programs are running…' }));
  api('GET', '/api/admin/services').then((data) => fill(list, data.services.map((service) => {
    const href = localLink(service.link, service.port);
    return el('div', { class: 'row between gap8' },
      el('div', { class: 'stack', style: 'gap:2px;min-width:0' }, el('strong', { text: service.name }), el('span', { class: 'small dim', text: service.what })),
      el('div', { class: 'row gap10' },
        el('span', { class: 'small ' + (service.running ? 'ok' : 'dim'), text: service.running ? 'Running' : 'Not running' }),
        service.running && service.https_only && !service.link ? el('span', { class: 'small dim', text: 'No address saved yet' })
          : service.running ? el('a', { class: 'btn sm', href, target: '_blank', rel: 'noopener', 'aria-label': 'Open ' + service.name + ' in a new tab', text: 'Open' }) : null));
  }))).catch((err) => { if (!(err instanceof Stale)) fill(list, el('p', { class: 'small bad', text: err.message })); });
  return el('section', { class: 'panel cut' }, head('Manage the programs', el('span', { class: 'small dim', text: 'Each opens its own page in a new tab' })),
    el('p', { class: 'small dim',
        text: 'These work from any computer or phone on the home network. From outside the house they need a VPN into home (for example Tailscale); they are not on the internet by themselves.' }),
    list);
}

// The colour scheme and accent everyone sees, the Scope on Home, and the screen-change scan.
const HUE_NAMES = [[15, 'Pink'], [40, 'Red'], [70, 'Orange'], [105, 'Yellow'], [165, 'Green'], [215, 'Teal'], [250, 'Sky'], [280, 'Blue'], [320, 'Purple'], [345, 'Magenta'], [360, 'Pink']];
const hueName = (hue) => (HUE_NAMES.find(([top]) => hue < top) || HUE_NAMES[0])[1];

function appearanceCard(data, reload) {
  const look = data.look;
  const design = data.designs.find((candidate) => candidate.id === look.design) || data.designs[0];
  const save = (body, msg) => api('POST', '/api/admin/look', body).then((reply) => { appState.look = reply.look; applyLook(reply.look); toast(msg); reload(); }).catch(oops);
  const swatch = (colours) => el('span', { class: 'swatch', 'aria-hidden': 'true' }, colours.filter(Boolean).map((colour) => el('i', { style: 'background:' + colour })));
  const hue = look.accent === null ? design.default_hue : look.accent;
  const hueLabel = el('span', { class: 'small dim', text: look.accent === null ? 'Purple · default' : hueName(hue) + ' · ' + hue + '°' });
  // The slider shows the colour as it moves and saves when it is let go.
  const slider = el('input', { type: 'range', min: '0', max: '359', step: '1', value: String(hue), 'aria-label': 'Accent hue', 'aria-valuetext': hueName(hue),
    oninput: () => { const chosenHue = +slider.value; setAccent(chosenHue); slider.setAttribute('aria-valuetext',
        hueName(chosenHue)); hueLabel.textContent = hueName(chosenHue) + ' · ' + chosenHue + '°'; },
    onchange: () => save({ accent: +slider.value }, 'The accent is now ' + hueName(+slider.value).toLowerCase() + ' for everyone.') });
  return el('section', { class: 'panel cut' }, head('Appearance', el('span', { class: 'small dim', text: 'For everyone, on every device' })),
    el('div', { class: 'stack' }, el('span', { class: 'lab', text: 'Colour scheme' }),
      el('div', { class: 'looks', role: 'group', 'aria-label': 'Colour scheme' }, design.schemes.map((sc) =>
        el('button', { class: 'chip scheme', type: 'button', 'aria-pressed': String(sc.id === look.theme),
            onclick: () => save({ theme: sc.id }, sc.name + ' is now the colour scheme for everyone.') },
          swatch(sc.swatch), el('span', { text: sc.name }))))),
    el('div', { class: 'huepick' },
      el('div', { class: 'row', style: 'justify-content:space-between;gap:10px' }, el('span', { class: 'lab', text: 'Accent colour' }), hueLabel),
      el('div', { class: 'track' }, slider),
      el('div', { class: 'presets', role: 'group', 'aria-label': 'Accent presets' }, design.accents.map((accent) =>
        el('button', { type: 'button', 'aria-pressed': String(accent.hue === hue), onclick: () => save({ accent: accent.hue }, 'The accent is now ' + accent.name.toLowerCase() + ' for everyone.') },
          el('i', { style: '--sw:oklch(.68 .16 ' + accent.hue + ')' }), accent.name))),
      el('div', { class: 'row gap10' },
        look.accent === null ? null : el('button', { class: 'btn sm', type: 'button', text: 'Reset to purple', onclick: () => save({ accent: null }, 'The accent is back to purple.') }),
        el('span', { class: 'small dim', text: 'Dark and Light use it as the accent; Blueprint prints everything in it. Paper is printed in black only and keeps no accent.' }))),
    el('div', { class: 'line' }, el('div', { class: 'grow' }, el('div', { style: 'font-weight:600', text: 'Each person’s own colour' }),
      el('div', { class: 'small dim', text: 'When on, anyone who picks a colour in their own settings sees the hub in it; everyone else, and guests, see the accent above.' })),
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(look.personal), text: look.personal ? 'Own colours: on' : 'Own colours: off',
        onclick: () => save({ personal: !look.personal }, look.personal ? 'Everyone sees the household accent again.' : 'Each person can now pick their own colour in their settings.') })),
    visualsChooser(look, save),
    el('div', { class: 'line' }, el('div', { class: 'grow' }, el('div', { style: 'font-weight:600', text: look.piece.transition }),
      el('div', { class: 'small dim', text: 'A sheet of grid paper passes down the page when anyone moves between screens. It stays off on devices set to reduce motion.' })),
    // Named in full, as the design has it: a bare "On" or "Off" says nothing about what it switches.
    el('button', { class: 'chip', type: 'button', 'aria-pressed': String(look.transition), text: look.transition ? 'Scan: on' : 'Scan: off',
      onclick: () => save({ transition: !look.transition }, look.transition ? 'The screen-change scan is off.' : 'The screen-change scan is on.') })));
}

// Which visual shows at the top of Home: a different one each day, or one pinned. The list comes from the
// preview frame itself, so visuals added on GitHub appear here as soon as they arrive.
function visualsChooser(look, save) {
  const chips = el('div', { class: 'row gap8', role: 'group', 'aria-label': 'Visual on Home' });
  const status = el('p', { class: 'small dim', role: 'status' });
  const nowShowing = el('span', { class: 'small dim' });
  const preview = visualFrame(look.scene === 'daily' ? '' : look.scene, (visual) => {
    nowShowing.textContent = visual.name ? (look.scene === 'daily' ? 'Today: ' + visual.name : 'Showing ' + visual.name) : '';
    const list = Array.isArray(visual.list) ? visual.list : [];
    fill(chips, [['daily', 'A different one each day']].concat(list.map((entry) => [entry.id, entry.name])).map(([id, name]) =>
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(id === look.scene), text: name,
        onclick: () => save({ scene: id }, id === 'daily' ? 'Home now shows a different visual each day.' : name + ' now shows on Home every day.') })));
  });
  const check = el('button', { class: 'btn sm', type: 'button', text: 'Check for new visuals', onclick: async () => {
    check.disabled = true;
    try { showStatus(await api('POST', '/api/admin/visuals/check')); } catch (err) { oops(err); }
    check.disabled = false;
  } });
  function showStatus(st) {
    const where = st.source === 'github' ? 'From GitHub: ' + st.repo + ' (version ' + st.version + '), ' + plural(st.count, 'visual')
      : (st.repo ? 'Built in for now (' + plural(st.count,
          'visual') + '); ' + st.repo + ' has not been read yet' : 'Built in: ' + plural(st.count,
          'visual') + '. Add your own from a GitHub repository under Connections, Visuals on Home');
    status.className = 'small ' + (st.error ? 'bad' : 'dim');
    status.textContent = where + (st.checked ? ' · checked ' + ago(st.checked).toLowerCase() : '') + (st.error ? ' · ' + st.error : '');
    check.hidden = !st.repo;
    if (appState.visuals && st.version !== appState.visuals.version) { appState.visuals.version = st.version; toast('New visuals arrived.'); route(); }
  }
  api('GET', '/api/admin/visuals').then(showStatus).catch(() => {});
  return el('div', { class: 'stack' }, el('div', { class: 'row between' }, el('span', { class: 'lab', text: 'Visual on Home' }), nowShowing),
    chips,
    el('div', { style: 'border:1px solid var(--line2);line-height:0' }, preview),
    el('div', { class: 'row between gap8' }, status, check));
}

// Every profile, what it may do, and adding another.
function profilesCard(stats) {
  const patch = (id, body, msg) => api('PATCH', '/api/profiles/' + id, body).then(() => { toast(msg || 'Saved.'); route(); }).catch(oops);
  const nName = el('input', { type: 'text' }), nPass = el('input', { type: 'password', autocomplete: 'new-password' });
  const nKind = el('select', {}, el('option', { value: 'member', text: 'Member: everything except admin tools' }),
    el('option', { value: 'restricted', text: 'Restricted: read, rate and tag only' }), el('option', { value: 'admin', text: 'Admin' }));
  // Admins may do all of these whatever the switch says, so their rows say "Always" rather than offer a switch that does nothing.
  const yesNo = (person, profile, key, label) => person.role === 'admin' ? el('td', { class: 'small dim', text: 'Always' }) : el('td', {},
      el('button', { class: 'chip xs', type: 'button', 'aria-pressed': String(!!profile[key]), 'aria-label': label + ': ' + person.name,
      text: profile[key] ? 'Yes' : 'No', onclick: () => patch(person.id, { [key]: !profile[key] }) }));
  return el('section', { class: 'panel cut' }, head('Profiles', el('span', { class: 'small dim', text: 'Who can do what' })),
    el('div', { class: 'scroll' }, el('table', { style: 'min-width:1080px' },
      el('thead', {}, el('tr', {}, ['Profile', 'Role', 'Last activity', 'Can find new books', 'Can request films and TV',
          'Can edit family tags', 'Can see series by chapter', ''].map((heading) => el('th', { scope: 'col', text: heading })))),
      el('tbody', {}, stats.family.map((person) => {
        const profile = appState.profiles.find((candidate) => candidate.id === person.id) || {};
        return el('tr', {}, el('th', { scope: 'row', text: person.name }),
          el('td', {}, el('div', { class: 'field' }, el('select', { 'aria-label': 'Role for ' + person.name, style: 'min-width:120px',
              onchange: (event) => patch(person.id, { role: event.target.value }) },
            el('option', { value: 'member', text: 'Member', selected: person.role === 'member' }), el('option', { value: 'admin', text: 'Admin', selected: person.role === 'admin' })))),
          el('td', { class: 'small dim', text: ago(person.last) }),
          yesNo(person, profile, 'can_request', 'Can find new books'),
          yesNo(person, profile, 'can_request_media', 'Can request films and TV'),
          yesNo(person, profile, 'can_tag', 'Can edit family tags'),
          yesNo(person, profile, 'can_series', 'Can see series by chapter'),
          el('td', {}, el('div', { class: 'row', style: 'gap:8px;flex-wrap:nowrap' },
            el('a', { class: 'btn sm', href: '#/devices/' + person.id, 'aria-label': 'Devices for ' + person.name, text: 'Devices' }),
            el('button', { class: 'btn sm', type: 'button', text: 'Reset passcode',
                onclick: async () => {
                  const answer = await ask('Choose a new passcode for ' + person.name + '. Tell them what it is; it is not shown again.',
                    { title: 'Reset passcode', yes: 'Set passcode', passcode: { removable: true } });
                  if (!answer) return;
                  if (answer.remove && !(await ask('Remove ' + person.name + '\'s passcode? Anyone using this hub could then open their profile.',
                    { yes: 'Remove passcode', danger: true }))) return;
                  patch(person.id, { passcode: answer.remove ? '' : answer.set }, answer.remove ? person.name + ' has no passcode now.' : 'Passcode updated.');
                } }),
            person.id === appState.me.id ? null : el('button', { class: 'btn sm danger', type: 'button', text: 'Delete', onclick: async () => {
              if (!(await ask('Delete ' + person.name + ' and their ratings, tags and reading history? A backup is saved first.', { yes: 'Delete ' + person.name, danger: true }))) return;
              try { await api('DELETE', '/api/profiles/' + person.id); toast('Profile deleted.'); route(); } catch (err) { oops(err); }
            } }))));
      })))),
    el('form', { class: 'row end', onsubmit: async (event) => {
      event.preventDefault();
      const restricted = nKind.value === 'restricted';
      try { await api('POST', '/api/profiles', { name: nName.value, passcode: nPass.value,
          role: nKind.value === 'admin' ? 'admin' : 'member', can_request: !restricted,
          can_tag: true }); toast('Profile added.'); route(); } catch (err) { oops(err); }
    } }, field('New profile name', nName), field('Passcode (optional)', nPass), field('Type', nKind), el('button', { class: 'btn pri', type: 'submit', text: 'Add profile' })));
}

// Admin, Books: the library, its tidying, the family's reading, and the book data backup.
async function pageBooksAdmin() {
  nameThePage('Books admin');
  const stats = await api('GET', '/api/stats/admin');
  const reload = () => pageBooksAdmin().catch(oops);
  const file = el('input', { type: 'file', accept: 'application/json,.json' });
  setMain(
    pageHead('Library and family', 'Books only · visible to admins · ' + stats.year + ' so far'),
    el('div', { class: 'tiles' },
      tile('Books in the library', stats.total.toLocaleString(), stats.formats.map(([fmt, count]) => count + ' ' + fmt).join(' · ')),
      tile('Added this month', stats.added_month.toLocaleString(), stats.added_year.toLocaleString() + ' added this year'),
      tile('Books read by the family', stats.read_year, stats.read_month + ' so far this month'),
      tile('Never opened', stats.never_opened.toLocaleString(), 'Books no profile has started')),
    sortCard(stats), tagsCard(stats.tags), detailsCard(), copiesCard(stats.copies), elsewhereCard(stats.elsewhere), attentionCard(stats, reload),
    el('section', { class: 'panel cut' }, head('Books added each month'),
      monthChart(stats.added_by_month.map((month) => ({ month: month.month, value: month.count, series: [['e', month.count]] })),
          (month) => MONTHS[month.month - 1] + ': ' + plural(month.value, 'book') + ' added')),
    el('section', { class: 'panel cut' }, head('Family reading'),
      el('div', { class: 'scroll' }, el('table', {},
        el('thead', {}, el('tr', {}, ['Profile', 'Read this year', 'This month', 'Reading now', 'Last activity'].map((heading,
            index) => el('th', { scope: 'col', class: index >= 1 && index <= 3 ? 'num' : '', text: heading })))),
        el('tbody', {}, stats.family.map((person) => el('tr', {}, el('th', { scope: 'row', text: person.name }),
          el('td', { class: 'num', text: person.read_year }), el('td', { class: 'num', text: person.read_month }), el('td', { class: 'num', text: person.reading }),
          el('td', { class: 'small dim', text: ago(person.last) }))))))),
    el('div', { class: 'cols2' },
      el('section', { class: 'panel cut' }, head('Recently added'),
        stats.recent.length ? el('div', { class: 'list' }, stats.recent.map((book) => el('div', { class: 'row between' }, el('a',
            { href: '#/book/' + book.id, text: book.title }), el('span', { class: 'small dim',
            text: book.author + ' · ' + niceDate(book.added) })))) : el('p', { class: 'small dim', text: 'Nothing yet.' })),
      el('section', { class: 'panel cut' }, head('Book data backup'),
        el('p', { class: stats.last_backup ? 'ok' : 'dim',
            text: 'Last backup: ' + (stats.last_backup ? niceDate(stats.last_backup) + ' (' + ago(stats.last_backup).toLowerCase() + ')' : 'none yet') }),
        el('p', { class: 'small dim',
            text: 'Ratings, family tags, personal tags, community tags, book file tags and reading history, saved as one file. A copy is written automatically every day.' }),
        el('div', { class: 'row gap8' }, el('button', { class: 'btn pri sm', type: 'button', text: 'Back up now',
            onclick: async () => { try { const result = await api('POST',
            '/api/admin/backup'); toast('Saved ' + result.file); reload(); } catch (err) { oops(err); } } }),
          el('a', { class: 'btn sm', href: '/api/admin/export', text: 'Download book data' })),
        el('div', { class: 'row end' }, field('Restore from a book data file', file), el('button', { class: 'btn', type: 'button', text: 'Import', onclick: async () => {
          if (!file.files[0]) return toast('Choose a file first.', true);
          const fd = new FormData(); fd.append('file', file.files[0]);
          try { const result = await api('POST', '/api/admin/import', fd); toast('Imported data for ' + plural(result.books, 'book') + '.'); reload(); } catch (err) { oops(err); }
        } })))));
  jumpBar();
}

// The whole setup in one zip locked with a passphrase, to set up or rebuild the server (setupfile.py).
function setupFileCard(inFile) {
  const phrase = el('input', { type: 'password', autocomplete: 'new-password', minlength: '10' });
  const again = el('input', { type: 'password', autocomplete: 'new-password' });
  const note = el('p', { class: 'small', role: 'status' });
  const make = async (event) => {
    event.preventDefault();
    if (phrase.value.length < 10) { note.className = 'small bad'; note.textContent = 'Use a passphrase of at least 10 characters.'; return; }
    if (phrase.value !== again.value) { note.className = 'small bad'; note.textContent = 'The two passphrases are not the same.'; return; }
    const btn = event.target.querySelector('button[type=submit]');
    btn.disabled = true;
    note.className = 'small dim'; note.textContent = 'Packing the setup… this takes a moment.';
    try {
      const res = await fetch('/api/admin/setup-file', { method: 'POST', credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passphrase: phrase.value }) });
      if (!res.ok) { let msg = 'Something went wrong (' + res.status + ').'; try { msg = (await res.json()).error || msg; } catch (err) { /* not JSON */ } throw new Error(msg); }
      const blob = await res.blob();
      const name = (res.headers.get('Content-Disposition') || '').match(/filename="?([^";]+)/);
      const link = el('a', { href: URL.createObjectURL(blob), download: name ? name[1] : 'family-hub-setup.zip' });
      document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 10000);
      phrase.value = again.value = '';
      note.className = 'small ok'; note.textContent = 'Downloaded (' + fileSize(blob.size) + '). Give the passphrase separately, by voice or another app.';
    } catch (err) { note.className = 'small bad'; note.textContent = err.message; }
    btn.disabled = false;
  };
  return el('section', { class: 'panel cut' }, head('Setup file'),
    el('p', { class: 'small dim', text: 'Everything needed to set Family Hub up again, or on the home server, in one file locked with a passphrase: '
      + 'the .env file with every setting and password, the profiles and reading history, and each program\'s own setup (indexers, qBittorrent, Radarr, Sonarr, subtitles, Jellyfin, Calibre-Web). '
      + 'No books or films. Unpack it into the Family Hub folder with 7-Zip and the passphrase (guide 7 has the steps).' }),
    inFile ? el('form', { class: 'row end gap8', onsubmit: make }, field('Passphrase (10 or more characters)', phrase), field('Again', again),
      el('button', { class: 'btn pri', type: 'submit', text: 'Make the setup file' }))
      : el('p', { class: 'small bad', text: 'Family Hub cannot see the .env file. Start it with docker compose from its folder, which shares the file with it.' }),
    note);
}

function connectionsCard(groups, reload, inFile) {
  return el('section', { class: 'panel cut' }, head('Connections'),
    el('p', { class: 'small dim', text: inFile
      ? 'Addresses and keys for the other services. Saving writes them into the .env file, the one file that holds every setting and password, and takes effect straight away. Keys and passwords are never shown again.'
      : 'Addresses and keys for the other services. A value saved here replaces the one in the .env file and takes effect straight away. Keys and passwords are stored on the server and never shown again.' }),
    el('div', { class: 'list' }, groups.map((group) => {
      const inputs = {};
      const note = el('p', { class: 'small', role: 'status' });
      const typed = () => { const values = {}; group.fields.forEach((setting) => { const value = inputs[setting.name].value.trim(); if (setting.kind !== 'secret' || value) values[setting.name] = value; }); return values; };
      const fields = group.fields.map((setting) => {
        const secret = setting.kind === 'secret';
        const input = setting.kind === 'toggle' ? el('select', {}, el('option', { value: 'on', text: 'On',
            selected: setting.value === 'on' }), el('option', { value: 'off', text: 'Off', selected: setting.value !== 'on' }))
          : el('input', { type: secret ? 'password' : (setting.kind === 'url' ? 'url' : 'text'),
              inputmode: setting.kind === 'number' ? 'numeric' : setting.kind === 'coordinate' ? 'decimal' : null,
              autocomplete: secret ? 'new-password' : 'off', value: setting.value,
            placeholder: secret ? (setting.set ? 'Saved. Type a new one to replace it' : '') : (setting.kind === 'url' ? 'http://' : '') });
        inputs[setting.name] = input;
        const where = setting.source === 'here' ? 'Saved here' : setting.source === 'file' ? 'In the .env file' : (setting.source === 'env' ? 'From the .env file' : (setting.source === 'default' ? 'Usual setting' : 'Not set'));
        return el('div', { class: 'stack', style: 'gap:4px;flex:1;min-width:220px' }, field(setting.label, input),
          el('div', { class: 'row gap8' }, el('span', { class: 'small dim', text: where }),
            setting.source === 'here' || setting.source === 'file' ? el('button', { class: 'btn', type: 'button', text: 'Remove', 'aria-label': 'Remove saved ' + setting.label, onclick: async () => {
              try { await api('POST', '/api/admin/connections', { values: { [setting.name]: '' } }); toast(setting.label + ' removed.'); reload(); } catch (err) { oops(err); }
            } }) : null));
      });
      // Each service folds away; its line says whether anything is filled in yet.
      const used = group.fields.some((setting) => setting.set && setting.source !== 'default');
      return el('details', {}, el('summary', { class: 'row between' }, el('span', { text: group.title }), el('span', { class: 'small ' + (used ? 'ok' : 'dim'), text: used ? 'Set' : 'Not set up' })),
        el('form', { class: 'stack', style: 'padding-top:8px', onsubmit: async (event) => {
        event.preventDefault();
        try { await api('POST', '/api/admin/connections', { values: typed() }); toast(group.title + ' saved.'); reload(); } catch (err) { oops(err); }
      } }, el('p', { class: 'small dim', text: group.hint }),
        el('div', { class: 'row end' }, fields),
        el('div', { class: 'row' },
          group.can_test ? el('button', { class: 'btn', type: 'button', text: 'Test connection', onclick: async () => {
            note.className = 'small dim'; note.textContent = 'Testing…';
            try { const result = await api('POST', '/api/admin/connections/test', { group: group.id,
                values: typed() }); note.className = 'small ' + (result.ok ? 'ok' : 'bad'); note.textContent = result.message; } catch (err) { note.className = 'small bad'; note.textContent = err.message; }
          } }) : null,
          el('button', { class: 'btn pri', type: 'submit', text: 'Save' })),
        note));
    })));
}

function sortCard(stats) {
  const unsorted = (stats.kinds.find((kind) => kind[0] === 'Unsorted') || [0, 0])[1];
  return el('section', { class: 'panel cut' }, head('Kinds of book', el('a', { class: 'btn', href: '#/sort', text: 'Sort the library' })),
    el('p', { class: 'small dim', text: 'Family Hub guesses a kind for each new book. ' + (unsorted ? plural(unsorted, 'book') + ' could not be guessed.' : 'Every book has a kind.') }),
    el('div', { class: 'row' }, stats.kinds.map(([key, count]) => el('span', { class: 'tag', text: (KIND_LABEL[key] || key) + ' · ' + count }))));
}

function lookupLine(lookup) {
  if (!lookup.on) return 'Looking up tags is switched off under Connections.';
  const from = lookup.sources.join(' and ');
  if (lookup.running || lookup.waiting) return 'Asking ' + from + ': ' + lookup.asked + ' of ' + lookup.books + ' books looked up so far, ' + lookup.matched + ' recognised. This carries on by itself.';
  return lookup.matched + ' of ' + lookup.books + ' books were recognised by ' + from + '.' + (lookup.errors ? ' ' + plural(lookup.errors, 'lookup') + ' failed and will be tried again.' : '');
}

function tagsCard(tags) {
  return el('section', { class: 'panel cut' }, head('Tags', el('a', { class: 'btn', href: '#/tags', text: 'Tidy tags' })),
    el('p', { class: 'small dim', text: lookupLine(tags.lookups) }),
    el('div', { class: 'row' }, el('span', { class: 'tag', text: 'Community tags · ' + tags.community }), el('span', { class: 'tag', text: 'Book file tags · ' + tags.file }),
      el('span', { class: 'tag', text: 'Removed as clutter · ' + tags.removed }), tags.hidden ? el('span', { class: 'tag', text: 'Hidden or renamed by you · ' + tags.hidden }) : null));
}

// Tags written back into the library (tagsync.py), so Calibre-Web and reading apps see the same tags as Family
// Hub. A switch, what is next, and every change with an Undo (which also leaves that book's tags alone after).
function tagSyncPanel() {
  const box = el('section', { class: 'panel cut' });
  const chips = (list, sign) => list.map((tag) => el('span', { class: 'tag small' + (sign === '−' ? ' dim' : ''), text: sign + ' ' + tag }));
  async function draw() {
    let data;
    try { data = await api('GET', '/api/admin/tagsync'); } catch (err) { if (!(err instanceof Stale)) box.hidden = true; return; }
    const auto = el('input', { type: 'checkbox', checked: data.auto, onchange: async () => {
      auto.disabled = true;
      try { await api('POST', '/api/admin/tagsync', { auto: auto.checked }); toast(auto.checked ? 'Tags will be written to the library, ten books a minute.' : 'Tags stay in Family Hub only.'); draw(); }
      catch (err) { if (!(err instanceof Stale)) oops(err); auto.checked = !auto.checked; auto.disabled = false; }
    } });
    const row = (title, bookId, added, removed, right) => el('div', { class: 'row between gap8' },
      el('div', { class: 'stack', style: 'gap:4px;min-width:0;flex:1 1 260px' },
        el('strong', { class: 'book' }, el('a', { href: '#/book/' + bookId, text: title })),
        el('div', { class: 'row gap6' }, ...chips(added, '+'), ...chips(removed, '−'))),
      right);
    const changes = data.changes.map((change) => row(change.title, change.book_id, change.added, change.removed,
      change.undone ? el('div', { class: 'row gap6' }, el('span', { class: 'small dim', text: 'Undone' }),
        el('button', { class: 'btn sm', type: 'button', text: 'Look after it again', 'aria-label': 'Look after the tags of ' + change.title + ' again',
          onclick: () => api('POST', '/api/admin/tagsync/release/' + change.book_id).then(() => { toast('Family Hub looks after its tags again.'); draw(); }).catch(oops) }))
        : el('button', { class: 'btn sm', type: 'button', text: 'Undo', 'aria-label': 'Undo the tags of ' + change.title, onclick: async (ev) => {
          ev.target.disabled = true;
          try { toast((await api('POST', '/api/admin/tagsync/undo/' + change.id)).message); draw(); }
          catch (err) { if (!(err instanceof Stale)) oops(err); ev.target.disabled = false; }
        } })));
    fill(box, head('Tags in the library'),
      el('label', { class: 'check' }, auto, ' Write tags to the library'),
      el('p', { class: 'small dim', text: 'Each book in Calibre gets the tags you see here: its own tags tidied (with your hidden and renamed tags), the best few from the catalogues, '
        + 'and family tags. Personal tags never leave Family Hub. A copy of the library database is made before each batch. '
        + (data.waiting ? plural(data.waiting, 'book') + ' still to write.' : 'Every book is up to date.') }),
      data.blocked ? el('p', { class: 'small bad', text: data.blocked }) : null,
      data.next.length ? el('h3', { class: 'small', text: data.auto ? 'Next' : 'Would change' }) : null,
      data.next.length ? el('div', { class: 'list' }, data.next.map((item) => row(item.title, item.book_id, item.add, item.remove, null))) : null,
      changes.length ? el('h3', { class: 'small', text: 'Written' }) : null,
      changes.length ? el('div', { class: 'list' }, changes) : null);
  }
  draw();
  return box;
}

async function pageTags() {
  nameThePage('Tidy tags');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  const tags = await api('GET', '/api/admin/tags');
  const again = () => pageTags().catch(oops);
  const rule = (body, msg) => api('POST', '/api/admin/tags/rule', body).then(() => { toast(msg); again(); }).catch(oops);
  const shown = tags.tags.filter((tag) => tag.becomes === null || tag.becomes === undefined);
  const merged = new Set((tags.merged || []).map((tag) => tag.toLowerCase()));  // merges have their own list, with Undo
  const changed = tags.tags.filter((tag) => tag.becomes !== null && tag.becomes !== undefined && !merged.has(tag.tag.toLowerCase()));
  const filterBox = el('input', { type: 'search', placeholder: 'Filter', oninput: debounce(() => draw(), 200) });
  const body = el('tbody');
  function draw() {
    const needle = filterBox.value.trim().toLowerCase();
    fill(body, ...shown.filter((item) => !needle || item.tag.toLowerCase().includes(needle)).map((entry) => {
      const name = el('input', { type: 'text', maxlength: 60, value: entry.tag, 'aria-label': 'New name for ' + entry.tag });
      return el('tr', {}, el('th', { scope: 'row', text: entry.tag }), el('td', { class: 'num', text: entry.count }), el('td', { class: 'small dim', text: entry.sources.join(', ') }),
        el('td', {}, el('div', { class: 'row' }, name,
          el('button', { class: 'btn', type: 'button', text: 'Rename', 'aria-label': 'Rename ' + entry.tag, onclick: () => rule({ tag: entry.tag, becomes: name.value }, 'Renamed everywhere.') }),
          el('button', { class: 'btn', type: 'button', text: 'Hide', 'aria-label': 'Hide ' + entry.tag,
              onclick: () => rule({ tag: entry.tag, hide: true }, '"' + entry.tag + '" is hidden everywhere.') }))));
    }));
  }
  const lookNow = (again_) => api('POST', '/api/admin/tags/lookup',
      { again: again_ }).then((reply) => { toast(reply.started ? 'Looking up tags. This page shows progress when you reopen it.' : 'A lookup is already running.'); again(); }).catch(oops);
  setMain(back('#/admin/books', 'Back to books admin'),
    pageHead('Tidy tags',
        'Tags that come from book files and from catalogues. Hide the ones that say nothing, or rename two spellings to the same name to merge them. Merge tags, below, merges family tags as well. Personal tags are not listed: change those on the book itself.'),
    tagSyncPanel(),
    el('section', { class: 'panel cut' }, head('Community tags from catalogues'),
      el('p', { class: 'small', role: 'status', text: lookupLine(tags.lookups) }),
      tags.lookups.on ? el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', disabled: tags.lookups.running, text: tags.lookups.running ? 'Looking up…' : 'Look up waiting books now', onclick: () => lookNow(false) }),
        el('button', { class: 'btn', type: 'button', disabled: tags.lookups.running, text: 'Ask again about unrecognised books', onclick: () => lookNow(true) })) : null,
      el('p', { class: 'small dim',
          text: 'A book is only recognised when its title and author match a catalogue entry. Books whose details are a file name or a user name will not be; correct them in Calibre-Web, then ask again.' })),
    tagMergePanel(),
    tagNestPanel(),
    el('section', { class: 'panel cut' }, head(plural(shown.length, 'tag') + ' in use', field('Filter tags', filterBox)),
      shown.length ? el('div', { class: 'scroll' }, foldTable(el('table', { style: 'min-width:760px' },
        el('thead', {}, el('tr', {}, ['Tag', 'Books', 'From', 'Change'].map((heading, index) => el('th', { scope: 'col', class: index === 1 ? 'num' : '', text: heading })))), body)))
        : el('p', { class: 'small dim', text: 'No tags yet.' })),
    changed.length ? el('section', { class: 'panel cut' }, head('Hidden or renamed by you'),
      el('div', { class: 'list' }, changed.map((entry) => el('div', { class: 'row between' },
        el('span', {}, el('strong', { text: entry.tag }), el('span', { class: 'small dim',
            text: entry.becomes ? ' shown as "' + entry.becomes + '"' : ' hidden' }), el('span', { class: 'small dim', text: ' · ' + plural(entry.count,
            'book') })),
        el('button', { class: 'btn', type: 'button', text: 'Put back', 'aria-label': 'Put back ' + entry.tag, onclick: () => rule({ tag: entry.tag, restore: true }, 'Put back.') }))))) : null,
    tags.removed.length ? el('section', { class: 'panel cut' }, head('Removed as clutter'),
      el('p', { class: 'small dim',
          text: 'Found in book files and left out automatically: ISBNs, dates, publishers, adverts and whole sentences. Family Hub does not show them, and with Write tags to the library on, it takes them off the library entries too.' }),
      el('div', { class: 'row gap8' }, tags.removed.map((entry) => el('span', { class: 'tag small dim', text: entry.tag.length > 60 ? entry.tag.slice(0, 60) + '…' : entry.tag })))) : null);
  draw();
}

// ---- Merging tags, on the Tidy tags page: two spellings become one, across family, book file and community
// tags. Suggestions Family Hub spotted itself, a picker for merging by hand, and the merges made so far.
function mergeSentence(preview) {
  if (!preview.books) return 'No books carry ' + (preview.names.length === 1 ? 'that tag' : 'those tags') + ' yet. Merging still catches it in future.';
  return plural(preview.books, 'book') + ' change' + (preview.books === 1 ? 's' : '')
    + (preview.already ? '; ' + preview.already + ' already ' + (preview.already === 1 ? 'has' : 'have') + ' "' + preview.keep + '"' : '') + '.';
}

function tagMergePanel() {
  const box = el('section', { class: 'panel cut' }, head('Merge tags'), el('p', { class: 'small dim', text: 'Loading…' }));
  const reload = () => api('GET', '/api/admin/tags/merges').then(draw).catch(oops);

  // ask first, saying what will happen, then merge
  async function merge(names, keep) {
    const preview = await api('POST', '/api/admin/tags/merge/preview', { tags: names, keep });
    if (!preview.names.length) { toast('Choose at least one other tag to merge into "' + keep + '".', true); return; }
    const from = preview.names.map((name) => '"' + name + '"').join(', ');
    if (!(await ask('Merge ' + from + ' into "' + keep + '"? ' + mergeSentence(preview), { yes: 'Merge tags' }))) return;
    await api('POST', '/api/admin/tags/merge', { tags: preview.names, keep });
    toast('Merged into "' + keep + '".');
    pageTags().catch(oops);  // the tag list below changes too
  }

  // a tag to click: solid when it is the name kept
  const namePick = (entry, kept, onPick) => el('button', { class: 'tagpick', type: 'button', 'aria-pressed': String(kept),
      title: kept ? 'The name kept' : 'Keep this name instead', onclick: onPick },
    kept ? el('span', { class: 'sg', 'aria-hidden': 'true', text: '✓' }) : null, el('span', { class: 'val', text: entry.tag }),
    el('span', { class: 'n', text: entry.books }));

  function suggestion(item) {
    let keep = item.keep;
    const line = el('div', { class: 'col gap8' });
    function drawOne() {
      const others = item.names.map((entry) => entry.tag).filter((tag) => tag !== keep);
      fill(line,
        el('div', { class: 'row gap8' }, item.names.map((entry) => namePick(entry, entry.tag === keep, () => { keep = entry.tag; drawOne(); }))),
        el('div', { class: 'row gap8' },
          el('button', { class: 'btn', type: 'button', text: 'Merge into "' + keep + '"', onclick: () => merge(others, keep).catch(oops) }),
          el('button', { class: 'btn', type: 'button', text: 'Not the same',
              onclick: () => api('POST', '/api/admin/tags/merge/dismiss', { tags: item.names.map((entry) => entry.tag) })
                .then(() => { toast('Will not suggest those again.'); reload(); }).catch(oops) })));
    }
    drawOne();
    return line;
  }

  function byHand(tags) {
    const known = new Map(tags.map((entry) => [entry.tag.toLowerCase(), entry]));
    const listId = 'mergetags' + Math.random().toString(36).slice(2, 7);
    const options = el('datalist', { id: listId }, tags.map((entry) => el('option', { value: entry.tag })));
    const adder = el('input', { type: 'search', list: listId, maxlength: 60, placeholder: 'Start typing a tag', autocomplete: 'off' });
    const keepBox = el('input', { type: 'text', maxlength: 60, placeholder: 'Or type a new name' });
    const picked = [];
    let keep = '';
    const chips = el('div', { class: 'row gap8' });
    const status = el('p', { class: 'small', role: 'status' });
    const go = el('button', { class: 'btn', type: 'button', disabled: true, text: 'Merge', onclick: () => merge(picked, keepName()).catch(oops) });
    const keepName = () => keepBox.value.trim() || keep;
    const preview = debounce(() => {
      const name = keepName();
      const from = picked.filter((tag) => tag !== name);
      if (!name || !from.length) { status.textContent = picked.length ? 'Click the name to keep, or type a new one.' : ''; go.disabled = true; return; }
      api('POST', '/api/admin/tags/merge/preview', { tags: from, keep: name }).then((reply) => {
        status.textContent = mergeSentence(reply) + (reply.new_name ? ' "' + name + '" is a new name.' : '');
        go.textContent = 'Merge into "' + name + '"';
        go.disabled = false;
      }).catch(oops);
    }, 250);
    function drawPicked() {
      fill(chips, picked.map((tag) => {
        const entry = known.get(tag.toLowerCase()) || { tag, books: 0 };
        return el('span', { class: 'row', style: 'gap:2px' },
          namePick(entry, !keepBox.value.trim() && tag === keep, () => { keep = tag; keepBox.value = ''; drawPicked(); }),
          el('button', { class: 'btn', type: 'button', text: '×', 'aria-label': 'Take ' + tag + ' out',
              onclick: () => { picked.splice(picked.indexOf(tag), 1); if (keep === tag) keep = picked[0] || ''; drawPicked(); } }));
      }));
      preview();
    }
    function add() {
      const typed = adder.value.trim();
      const tag = (known.get(typed.toLowerCase()) || { tag: typed }).tag;
      if (!tag || picked.some((other) => other === tag)) { adder.value = ''; return; }
      picked.push(tag);
      // the most used one is kept unless you say otherwise
      if (!keep || (known.get(tag.toLowerCase()) || { books: 0 }).books > (known.get(keep.toLowerCase()) || { books: 0 }).books) keep = tag;
      adder.value = '';
      drawPicked();
    }
    adder.addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); add(); } });
    adder.addEventListener('change', () => { if (known.has(adder.value.trim().toLowerCase())) add(); });  // picked from the list
    keepBox.addEventListener('input', () => drawPicked());
    return el('div', { class: 'col gap8' },
      el('h3', { class: 'small', style: 'margin:8px 0 0', text: 'Merge by hand' }),
      el('div', { class: 'row end' }, field('Tags to merge', adder), options,
        el('button', { class: 'btn', type: 'button', text: 'Add', onclick: add }), field('Name to keep', keepBox)),
      chips, status, el('div', { class: 'row' }, go));
  }

  function draw(data) {
    fill(box, head('Merge tags'),
      el('p', { class: 'small dim', text: 'Two spellings of one tag become one. Family tags are changed on every book, and any added later under the old name get the new one. '
        + 'Book file and community tags are shown under the new name; the files are not changed. Personal tags are never touched.' }),
      data.suggestions.length ? [el('h3', { class: 'small', style: 'margin:8px 0 0', text: 'These look like the same tag' }),
        el('p', { class: 'small dim', text: 'Spellings that differ only by capitals, a plural, a hyphen or "&". The number is how many books carry each. The ticked one is kept: click another to keep that instead.' }),
        el('div', { class: 'list' }, data.suggestions.slice(0, 30).map(suggestion))] : null,
      byHand(data.tags),
      data.merges.length ? [el('h3', { class: 'small', style: 'margin:8px 0 0', text: 'Merged so far' }),
        el('p', { class: 'small dim', text: 'Undo puts the old name back on the family tags that had it when you merged. Tags added since then keep the new name, and nesting stays as it is now.' }),
        el('div', { class: 'list' }, data.merges.map((entry) => el('div', { class: 'row between' },
          el('span', {}, el('strong', { text: entry.tag }), el('span', { class: 'small dim', text: ' becomes "' + entry.becomes + '" · merged ' + (entry.created || '').slice(0, 10)
            + (entry.restorable ? '' : ' · undo stops the renaming only') })),
          el('button', { class: 'btn', type: 'button', text: 'Undo', 'aria-label': 'Undo merging ' + entry.tag,
              onclick: () => api('POST', '/api/admin/tags/merge/undo', { tag: entry.tag })
                .then((reply) => { toast(reply.restored ? '"' + entry.tag + '" is back on ' + plural(reply.restored, 'book') + '.' : 'Stopped merging "' + entry.tag + '".'); pageTags().catch(oops); })
                .catch(oops) }))))] : null);
  }
  reload();
  return box;
}

function fileSize(bytes) { return bytes > 1048576 ? (bytes / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB'; }

// Books whose title is a file name or whose author is a user name, with a link to put them right.
function detailsCard() {
  const box = el('section', { class: 'panel cut', hidden: true });
  api('GET', '/api/admin/book-details').then((data) => {
    if (!data.books.length) return;
    fill(box, head('Books without real details', el('a', { class: 'btn', href: '#/details', text: 'Fix them' })),
      el('p', { class: 'small dim', text: plural(data.books.length, 'book') + ' in the library ' + (data.books.length === 1 ? 'has' : 'have') + ' a file name for a title or no real author, '
        + 'such as "' + data.books[0].title + '" by ' + (data.books[0].author || 'nobody') + '. Family Hub can look for the real details in the files and online catalogues.' }));
    box.hidden = false;
  }).catch(() => {});
  return box;
}

// The AI helper (aihelper.py): a model on a PC at home reads each book's first pages. This card is its switch and
// hours, what it has read, and every change it made by itself, each with an Undo, and one Undo for a whole night.
function aiHelperPanel() {
  const box = el('section', { class: 'panel cut' });
  async function send(path, body) {
    try { const done = await api('POST', path, body); if (done.message) toast(done.message); }
    catch (err) { if (!(err instanceof Stale)) oops(err); }
    draw();
  }
  async function draw() {
    let data;
    try { data = await api('GET', '/api/admin/ai-helper'); } catch (err) { if (!(err instanceof Stale)) box.hidden = true; return; }
    const s = data.settings, c = data.counts;
    const two = (h) => String(h).padStart(2, '0') + ':00';
    const on = el('input', { type: 'checkbox', checked: s.on, onchange: () => send('/api/admin/ai-helper', { on: on.checked }) });
    const hour = (value, label) => el('select', { 'aria-label': label },
      Array.from({ length: 24 }, (_, h) => el('option', { value: String(h), text: two(h), selected: h === value })));
    const start = hour(s.start, 'Start reading at'), end = hour(s.end, 'Stop reading at');
    const address = el('input', { type: 'url', value: s.address, 'aria-label': 'Ollama address', style: 'flex:1 1 220px' });
    const model = el('input', { type: 'text', value: s.model, 'aria-label': 'Model name', style: 'flex:1 1 180px' });
    const save = el('button', { class: 'btn sm', type: 'button', text: 'Save', onclick: () => send('/api/admin/ai-helper',
      { address: address.value, model: model.value, start: Number(start.value), end: Number(end.value) }) });
    const states = { off: 'Switched off.', paused: 'Paused.', resting: 'Resting: ' + (data.problem || 'it will look again shortly.'), reading: 'Reading now.' };
    const tally = [plural(data.read, 'book') + ' read', data.waiting ? data.waiting + ' still to read' : '',
      c.suggested ? c.suggested + ' waiting for you in the review queue' : '', c.applied ? c.applied + ' changed by itself' : '',
      c['could not tell'] ? c['could not tell'] + ' it could not tell' : '',
      data.settled ? data.settled + ' you settled (' + data.corrected + ' corrected)' : ''].filter(Boolean).join(' · ');
    const runs = [...new Set(data.changes.filter((change) => !change.undone).map((change) => change.run))];
    const changes = data.changes.map((change) => el('div', { class: 'row between gap8' },
      el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 240px' },
        el('strong', { class: 'book' }, el('a', { href: '#/book/' + change.book_id, text: change.what === 'details' ? change.after.title : (change.title || 'A book') })),
        el('span', { class: 'small book', text: change.what === 'details'
          ? 'by ' + change.after.authors.join(' & ') + ' · was "' + change.before.title + '" by ' + (change.before.authors.join(' & ') || 'nobody')
          : 'Description written: ' + change.after.description }),
        el('span', { class: 'small dim', text: change.why + ' ' + ago(change.at) })),
      el('div', { class: 'row gap8' },
        el('a', { class: 'btn sm', href: '#/fix/' + change.book_id, text: 'Edit' }),
        change.undone ? el('span', { class: 'small dim', text: 'Undone' })
          : el('button', { class: 'btn sm', type: 'button', text: 'Undo', 'aria-label': 'Undo the change to ' + (change.title || 'this book'),
            onclick: (ev) => { ev.target.disabled = true; send('/api/admin/ai-helper/undo/' + change.id); } }))));
    fill(box, head('AI helper'),
      el('label', { class: 'check' }, on, ' Let a model on a PC at home read the first pages of each book'),
      el('p', { class: 'small dim', text: 'Nothing leaves the house. It suggests titles, authors, tags and descriptions in the review queue. For novels and non-fiction it also '
        + 'writes a missing description itself, and changes a title or author itself when a catalogue agrees. Game books and graphic novels are suggestions only.' }),
      el('div', { class: 'row gap8', style: 'flex-wrap:wrap;align-items:center' }, el('span', { class: 'small', text: 'Read between' }), start, el('span', { class: 'small', text: 'and' }), end),
      el('div', { class: 'row gap8', style: 'flex-wrap:wrap' }, address, model, save),
      el('div', { class: 'row gap8', style: 'flex-wrap:wrap' },
        el('button', { class: 'btn sm', type: 'button', text: 'Run now', disabled: !s.on, onclick: (ev) => { ev.target.disabled = true; ev.target.textContent = 'Reading…'; send('/api/admin/ai-helper/run'); } }),
        el('button', { class: 'btn sm', type: 'button', text: s.paused ? 'Carry on' : 'Pause', disabled: !s.on, onclick: () => send('/api/admin/ai-helper', { paused: !s.paused }) }),
        runs.map((run) => el('button', { class: 'btn sm', type: 'button', text: 'Undo everything from ' + run,
          onclick: () => { if (confirm('Put back every change the AI helper made on ' + run + '?')) send('/api/admin/ai-helper/undo-run', { run }); } }))),
      el('p', { class: 'small dim', text: (states[data.state] || 'Waiting: it reads from ' + two(s.start) + '.') + ' ' + tally + '.' }),
      data.blocked && s.on ? el('p', { class: 'small bad', text: 'It can only suggest until Calibre-Web\'s sign-in is set up: nothing is changed by itself.' }) : null,
      changes.length ? el('div', { class: 'list' }, changes) : null);
  }
  draw();
  return box;
}

// Books Family Hub put right by itself (identify.py): only when the catalogues and the file agree. Each change
// has an Undo, and the switch turns it off; doubtful matches wait in the review queue below instead.
function identifyPanel() {
  const box = el('section', { class: 'panel cut' });
  async function draw() {
    let data;
    try { data = await api('GET', '/api/admin/identify'); } catch (err) { if (!(err instanceof Stale)) box.hidden = true; return; }
    const auto = el('input', { type: 'checkbox', checked: data.auto, onchange: async () => {
      auto.disabled = true;
      try { await api('POST', '/api/admin/identify', { auto: auto.checked }); toast(auto.checked ? 'Clear cases will be put right by themselves.' : 'Every change now waits for you.'); }
      catch (err) { if (!(err instanceof Stale)) oops(err); auto.checked = !auto.checked; }
      auto.disabled = false;
    } });
    const c = data.counts;
    const tally = [c.fixed ? plural(c.fixed, 'book') + ' put right' : '', c.doubt ? c.doubt + ' waiting for you below' : '',
      c.unknown ? c.unknown + ' no catalogue knew' : '', data.waiting ? data.waiting + ' still to look up' : ''].filter(Boolean).join(' · ');
    const changes = data.changes.map((change) => el('div', { class: 'row between gap8' },
      el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 240px' },
        el('strong', { class: 'book' }, el('a', { href: '#/book/' + change.book_id, text: change.after.title })),
        el('span', { class: 'small book', text: 'by ' + change.after.authors.join(' & ') + ' · was "' + change.before.title + '" by ' + (change.before.authors.join(' & ') || 'nobody') }),
        el('span', { class: 'small dim', text: change.why + ' ' + ago(change.at) })),
      change.undone ? el('span', { class: 'small dim', text: 'Undone' })
        : el('button', { class: 'btn sm', type: 'button', text: 'Undo', 'aria-label': 'Undo: ' + change.after.title, onclick: async (ev) => {
          ev.target.disabled = true;
          try { toast((await api('POST', '/api/admin/identify/undo/' + change.id)).message); draw(); }
          catch (err) { if (!(err instanceof Stale)) oops(err); ev.target.disabled = false; }
        } })));
    fill(box, head('Put right by itself'),
      el('label', { class: 'check' }, auto, ' Put clear cases right by themselves'),
      el('p', { class: 'small dim', text: 'Clear means the ISBN or DOI inside the file matched, or two catalogues and the file agree. Anything less certain waits for you in the review queue, already filled in. '
        + (tally ? tally + '.' : 'Nothing looked up yet; a couple of books are looked up each minute.') }),
      data.blocked && data.auto ? el('p', { class: 'small bad', text: 'Nothing can be put right until Calibre-Web\'s sign-in is set up, so clear cases wait in the queue for now.' }) : null,
      changes.length ? el('div', { class: 'list' }, changes) : null);
  }
  draw();
  return box;
}

// One book at a time: what its files say, matches from Open Library and Google Books, and a form to type the
// details in. The library manager makes the change, after a copy of the library's database.
async function pageDetails() {
  nameThePage('Books without real details');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  const data = await api('GET', '/api/admin/book-details');
  const gen = routeGen;
  const again = () => pageDetails().catch(oops);
  function bookRow(book) {
    const area = el('div', { class: 'stack gap10' });
    const find = el('button', { class: 'btn sm pri', type: 'button', text: 'Find details', onclick: () => open() });
    async function open() {
      find.disabled = true;
      fill(area, el('p', { class: 'small dim', role: 'status', text: 'Reading the file and asking the catalogues…' }));
      let result;
      try { result = await api('GET', '/api/admin/book-details/' + book.id); } catch (err) { if (!(err instanceof Stale)) fill(area, el('p',
          { class: 'small bad', text: err.message })); find.disabled = false; return; }
      if (gen !== routeGen) return;
      const first = result.candidates[0], clue = result.clues.titles[0] || {};
      const title = el('input', { type: 'text', value: first ? first.title : clue.title || '' });
      const authors = el('input', { type: 'text', value: first ? first.authors.join(' & ') : clue.author || '' });
      let picked = first || null;
      const save = async (ev) => {
        ev.preventDefault();
        const btn = ev.target.querySelector('button[type=submit]');
        btn.disabled = true;
        const same = picked && picked.title === title.value && picked.authors.join(' & ') === authors.value;
        try {
          const done = await api('POST', '/api/admin/book-details/' + book.id, { title: title.value, authors: authors.value,
            synopsis: same ? picked.synopsis : '', publisher: same ? picked.publisher : '', cover: same ? picked.cover : '' });
          toast(done.message);
          row.remove();
        } catch (err) { if (!(err instanceof Stale)) oops(err); btn.disabled = false; }
      };
      const clues = [...result.clues.isbns.map((found) => 'ISBN ' + found.isbn + ' ' + found.where),
          ...(result.clues.dois || []).map((found) => 'DOI ' + found.doi + ' ' + found.where),
          ...result.clues.titles.map((found) => '"' + found.title + '"' + (found.author ? ' by ' + found.author : '') + ' from ' + found.where)];
      fill(area,
        el('p', { class: 'small dim', text: clues.length ? 'Clues: ' + clues.join(' · ') : 'The file gave no clues; type the details in below.' }),
        result.errors.length ? el('p', { class: 'small bad', text: 'A catalogue did not answer: ' + result.errors[0] }) : null,
        result.why && result.candidates.length ? el('p', { class: 'small', text: result.why }) : null,
        result.candidates.length ? el('div', { class: 'list' }, result.candidates.map((candidate) => el('div', { class: 'row', style: 'gap:12px;align-items:flex-start' },
          candidate.cover ? el('img', { class: 'thumb', src: candidate.cover, alt: '', loading: 'lazy' }) : el('span', { class: 'thumb' }),
          el('div', { class: 'stack', style: 'gap:2px;flex:1;min-width:0' }, el('strong', { class: 'book', text: candidate.title }),
            el('span', { class: 'small', text: [candidate.authors.join(' & '), candidate.year, candidate.publisher].filter(Boolean).join(' · ') }),
            el('span', { class: 'small dim', text: candidate.why })),
          el('button', { class: 'btn sm', type: 'button', text: 'Use this', 'aria-label': 'Use this: ' + candidate.title,
            onclick: () => { picked = candidate; title.value = candidate.title; authors.value = candidate.authors.join(' & '); title.focus(); } }))))
          : el('p', { class: 'small dim', text: 'No catalogue knew it. Type the details in, or leave it as it is.' }),
        el('form', { class: 'row end gap8', onsubmit: save }, field('Title', title), field('Authors (separate with &)', authors),
          el('button', { class: 'btn pri', type: 'submit', text: 'Save to the library' })));
    }
    const row = el('div', { class: 'stack gap8' },
      el('div', { class: 'row between gap8' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 240px' }, el('strong', { class: 'book', text: book.title }),
          el('span', { class: 'small dim book', text: (book.author || 'no author') + ' · ' + (book.formats.join(', ') || 'no file') + ' · ' + book.problems.join(', ').toLowerCase() })),
        el('div', { class: 'row gap6' }, find,
          el('a', { class: 'btn sm', href: '#/book/' + book.id, 'aria-label': 'Open ' + book.title, text: 'Open' }),
          el('button', { class: 'btn sm', type: 'button', text: 'It is right', 'aria-label': 'It is right: ' + book.title,
            onclick: () => api('POST', '/api/admin/book-details/' + book.id, { leave: true }).then(() => {
              toast('Marked as right. It is left as it is.');
              // the row goes, so focus moves on to the next book rather than falling back to the top of the page
              const next = row.nextElementSibling && row.nextElementSibling.querySelector('button, a[href]');
              row.remove();
              if (next) next.focus({ preventScroll: true });
            }).catch(oops) }))),
      area);
    return row;
  }
  const PAGE = 40;
  let shown = PAGE;
  const list = el('div', { class: 'list' });
  const more = el('button', { class: 'btn', type: 'button', text: 'Show more', onclick: () => { shown += PAGE; draw(); } });
  function draw() {
    fill(list, data.books.slice(0, shown).map(bookRow));
    more.hidden = shown >= data.books.length;
  }
  draw();
  setMain(back('#/admin/books', 'Back to books admin'),
    pageHead('Books without real details', 'Titles that are file names and authors that are user names. Find details reads the file for an ISBN, a DOI, its own title and the biggest words on its first page, then asks Open Library, '
      + 'Crossref (and Google Books, when its key is saved). Saving changes the title and author in the library through Calibre-Web, after a copy of the library database. '
      + 'Reading progress, tags and ratings stay with the book. Afterwards, Copies of the same book may find more spare copies.'),
    data.blocked ? el('p', { class: 'bad' }, data.blocked + ' ', el('a', { href: '#/admin', text: 'Open Admin, Hub' })) : null,
    identifyPanel(),
    aiHelperPanel(),
    reviewPanel(),
    el('section', { class: 'panel cut' }, head(plural(data.books.length, 'book') + ' to look at', el('button', { class: 'btn sm', type: 'button', text: 'Look again', onclick: again })),
      data.books.length ? list : el('p', { class: 'small dim', text: 'Every book has a real title and author.' }), more));
}

// ---------------------------------------------------------------- the review queue
// The sorter's suggestions (review.py), in tabs by media. Each book shows what confirming would change in the
// library; Edit opens the details as boxes. Confirming writes through the library manager and saves a learned
// rule, so the next books like it sort themselves. Skip only hides a book until the page is opened again.

const REVIEW_FIELDS = { title: 'Title', authors: 'Author', series: 'Series', series_index: 'Number', publisher: 'Publisher', tags: 'Tags to add', language: 'Language' };
let reviewTab = null;
const reviewSkipped = new Set();

function reviewValue(value) {
  if (Array.isArray(value)) return value.join(' & ');
  return value === null || value === undefined || value === '' ? '' : String(value);
}

// A look inside one library entry, its own file not its copy's (peek.py): a PDF's first pages in the browser's
// own viewer, an EPUB's opening text or a comic's first pictures, all scrollable, with more pages on request.
// marker (optional): { labels: {}, pick(field, answer) }. A PDF then gets "Mark on the page": its pages as pictures
// to drag a box round the title or the author. The box's text goes in the field, and the box is kept in
// marker.labels so confirming teaches the rule where to read the next book like it.
const MARK_NAMES = { title: 'Title', authors: 'Author' };

function markPages(base, total, marker, back) {
  let shown = Math.min(3, total);
  const strip = el('div', { class: 'pk-page pk-pictures pk-mark', tabindex: '0' });
  const line = el('span', { class: 'small dim' });
  const more = el('button', { class: 'btn sm', type: 'button', text: 'Show 5 more pages', onclick: () => { shown = Math.min(shown + 5, total, 30); draw(); } });
  const pages = [];
  const pct = (n) => (n * 100).toFixed(2) + '%';
  const place = (node, box) => Object.assign(node.style, { left: pct(box[0]), top: pct(box[1]), width: pct(box[2] - box[0]), height: pct(box[3] - box[1]) });

  // The kept boxes, each with its name, on whichever page it is on.
  function drawMarks() {
    pages.forEach((wrap, n) => {
      wrap.querySelectorAll('.pk-box.kept').forEach((node) => node.remove());
      Object.entries(marker.labels).forEach(([field, mark]) => {
        if (mark.page !== n) return;
        const node = el('div', { class: 'pk-box kept ' + field }, el('span', { text: MARK_NAMES[field] }));
        place(node, mark.box);
        wrap.append(node);
      });
    });
  }

  function addPage(n) {
    const wrap = el('div', { class: 'pk-sheet' }, el('img', { src: base + '/page/' + n + '.png', alt: 'Page ' + (n + 1), draggable: 'false' }));
    let start = null;
    let ghost = null;
    const at = (event) => {
      const rect = wrap.getBoundingClientRect();
      return [Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)), Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))];
    };
    wrap.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || event.target.closest('.pk-ask')) return;
      event.preventDefault();
      wrap.setPointerCapture(event.pointerId);
      strip.querySelectorAll('.pk-box.new, .pk-ask').forEach((node) => node.remove());
      start = at(event);
      ghost = el('div', { class: 'pk-box new' });
      place(ghost, [start[0], start[1], start[0], start[1]]);
      wrap.append(ghost);
    });
    wrap.addEventListener('pointermove', (event) => {
      if (!start) return;
      const now = at(event);
      place(ghost, [Math.min(start[0], now[0]), Math.min(start[1], now[1]), Math.max(start[0], now[0]), Math.max(start[1], now[1])]);
    });
    wrap.addEventListener('pointerup', (event) => {
      if (!start) return;
      const now = at(event);
      const box = [Math.min(start[0], now[0]), Math.min(start[1], now[1]), Math.max(start[0], now[0]), Math.max(start[1], now[1])];
      start = null;
      if (box[2] - box[0] < 0.01 || box[3] - box[1] < 0.005) { ghost.remove(); return; }
      // What is this box? Asked right under it.
      const ask = el('div', { class: 'pk-ask', role: 'group', 'aria-label': 'What did you mark?' },
        ...Object.entries(MARK_NAMES).map(([field, name]) => el('button', { class: 'btn sm', type: 'button', text: 'This is the ' + name.toLowerCase(),
          onclick: () => use(field) })),
        el('button', { class: 'btn sm', type: 'button', text: 'Cancel', onclick: () => { ghost.remove(); ask.remove(); } }));
      Object.assign(ask.style, { left: pct(Math.min(box[0], 0.55)), top: pct(Math.min(box[3], 0.94)) });
      wrap.append(ask);
      ask.querySelector('button').focus();
      const use = async (field) => {
        ask.querySelectorAll('button').forEach((btn) => { btn.disabled = true; });
        try {
          const answer = await api('POST', base + '/box', { page: n, box });
          if (!answer.text) { toast('There is no text in that box. A scanned page is only a picture, so type it in instead.', true); return; }
          marker.labels[field] = { page: n, box: answer.box };
          marker.pick(field, answer);
          toast(MARK_NAMES[field] + ': ' + (field === 'title' ? answer.title : answer.authors.join(' & ')));
        } catch (err) { if (!(err instanceof Stale)) oops(err); } finally { ghost.remove(); ask.remove(); drawMarks(); }
      };
    });
    pages.push(wrap);
    strip.append(wrap);
  }
  function draw() {
    while (pages.length < shown) addPage(pages.length);
    line.textContent = 'Pages 1–' + shown + ' of ' + total.toLocaleString() + '. Drag a box round the title or the author.';
    more.hidden = shown >= Math.min(total, 30);
    drawMarks();
  }
  draw();
  return [strip, el('div', { class: 'row between gap8' }, line, el('div', { class: 'row gap6' }, more,
    el('button', { class: 'btn sm', type: 'button', text: 'Back to reading', onclick: back })))];
}

function peekPane(bookId, marker) {
  const pane = el('div', { class: 'pk', role: 'region', 'aria-label': 'Inside the book' }, el('p', { class: 'small dim', text: 'Opening the book…' }));
  const base = '/api/admin/books/' + bookId + '/peek';
  const moreBtn = (label, onclick) => el('button', { class: 'btn sm', type: 'button', text: label, onclick });
  api('GET', base).then((info) => {
    if (info.kind === 'pdf') {
      let pages = Math.min(3, info.pages);
      const frame = el('iframe', { class: 'pk-page', title: 'The first pages of the book' });
      const line = el('span', { class: 'small dim' });
      const more = moreBtn('', () => { pages = Math.min(pages + 10, info.pages, 30); draw(); });
      const draw = () => {
        frame.src = base + '.pdf?pages=' + pages + '#navpanes=0&view=FitH';
        line.textContent = pages >= info.pages ? 'All ' + plural(info.pages, 'page') : 'Pages 1–' + pages + ' of ' + info.pages.toLocaleString();
        more.hidden = pages >= Math.min(info.pages, 30);
        more.textContent = 'Show ' + (Math.min(pages + 10, info.pages, 30) - pages) + ' more pages';
      };
      draw();
      // Reading uses the browser's own PDF viewer; marking needs the pages as pictures to draw on.
      const reading = [frame, el('div', { class: 'row between gap8' }, line, el('div', { class: 'row gap6' }, more,
        marker ? el('button', { class: 'btn sm pri', type: 'button', text: 'Mark title or author on the page',
          onclick: () => fill(pane, ...markPages(base, info.pages, marker, () => fill(pane, ...reading))) }) : null))];
      fill(pane, ...reading);
    } else if (info.kind === 'text') {
      let shown = 40;
      const text = el('div', { class: 'pk-page pk-text', tabindex: '0' });
      const more = moreBtn('Show more of the text', () => { shown += 60; draw(); });
      const draw = () => { fill(text, info.paragraphs.slice(0, shown).map((words) => el('p', { text: words }))); more.hidden = shown >= info.paragraphs.length; };
      draw();
      fill(pane, text, el('div', { class: 'row between gap8' }, el('span', { class: 'small dim', text: 'The opening of the ' + info.format }), more));
    } else if (info.kind === 'pictures') {
      let shown = Math.min(3, info.pages);
      const strip = el('div', { class: 'pk-page pk-pictures', tabindex: '0' });
      const line = el('span', { class: 'small dim' });
      const more = moreBtn('Show 10 more pages', () => { shown = Math.min(shown + 10, info.pages); draw(); });
      const draw = () => {
        while (strip.children.length < shown) {
          const n = strip.children.length;
          strip.append(el('img', { src: base + '/picture/' + n, alt: 'Page ' + (n + 1), loading: 'lazy' }));
        }
        line.textContent = 'Pages 1–' + shown + ' of ' + info.pages.toLocaleString();
        more.hidden = shown >= info.pages;
      };
      draw();
      fill(pane, strip, el('div', { class: 'row between gap8' }, line, more));
    } else {
      fill(pane, el('div', { class: 'pk-page pk-none' }, el('p', { class: 'small dim', text: info.reason })));
    }
  }).catch((err) => { if (!(err instanceof Stale)) fill(pane, el('p', { class: 'small bad', text: err.message })); });
  return pane;
}

// "Edit details" for one book from anywhere: the same editor as the queue, with the book open beside it.
async function pageFix(bookId) {
  nameThePage('Fix a book');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  setMain(back('#/book/' + bookId, 'Back to the book'),
    pageHead('Edit details', 'Look inside the book and put its details right. Saving changes the library entry through Calibre-Web, after a copy of the '
      + 'library database, and Family Hub remembers how books like it are sorted.'),
    reviewPanel(Number(bookId)));
}

function reviewPanel(only) {
  const box = el('section', { class: 'panel cut' }, head('Sorting suggestions'), el('p', { class: 'small dim', role: 'status', text: 'Reading the sorter’s suggestions…' }));
  const gen = routeGen;
  const PAGE = 20;
  let data = null;
  let shown = PAGE;
  const jobArea = el('div', { class: 'stack', style: 'gap:6px', 'aria-live': 'polite' });
  const list = el('div', { class: 'list' });
  const tabRow = el('div', { class: 'tabs', role: 'group', 'aria-label': 'Kind of book' });
  const readyArea = el('div', { class: 'stack' });
  const more = el('button', { class: 'btn', type: 'button', text: 'Show more', onclick: () => { shown += PAGE; load(); } });
  // One tab at a time: the queue can be a thousand books long.
  // only: one book's id, for Edit details. Otherwise one tab at a time: the queue can be a thousand books long.
  const load = () => (only ? api('GET', '/api/admin/review/book/' + only).then((answer) => Object.assign(answer, { items: [answer.item], ready: [], more: 0 }))
    : api('GET', '/api/admin/review?' + qs({ tab: reviewTab || '', limit: shown }))).then((answer) => { data = answer; if (!only) reviewTab = answer.tab; draw(); watch(); })
    .catch((err) => { if (!(err instanceof Stale)) fill(box, head('Sorting suggestions'), el('p', { class: 'small bad', text: err.message })); });

  // A batch or the re-sort is running: show how far it has got, and read the queue again when it ends.
  function watch() {
    drawJob();
    if (!data.job.running) return;
    const timer = setInterval(async () => {
      if (gen !== routeGen) { clearInterval(timer); return; }
      let job;
      try { job = await api('GET', '/api/admin/review/job'); } catch (err) { clearInterval(timer); return; }
      data.job = job;
      drawJob();
      if (job.running) return;
      clearInterval(timer);
      if (job.problems.length) toast(job.problems[0], true);
      else toast(job.what === 'resort' ? 'The whole library is sorted again.' : plural(job.confirmed || 0, 'book') + ' written to the library.');
      load();
    }, 2000);
  }
  function drawJob() {
    const job = data.job;
    if (!job.running) { fill(jobArea); return; }
    const words = job.what === 'resort' ? (job.total ? 'Sorting the library again: ' + job.done.toLocaleString() + ' of ' + job.total.toLocaleString() + ' books'
      : 'Getting ready to sort the library again…') : 'Writing ' + job.done + ' of ' + plural(job.total, 'book') + ' to the library…';
    fill(jobArea, el('p', { class: 'small', role: 'status', text: words }), bar(job.total ? 100 * job.done / job.total : 2, words));
  }
  async function resort(event) {
    const button = event.currentTarget;
    if (!(await ask('Sort every book in the library again? Books whose kind someone chose are left as they are. Reading the first pages of every PDF takes a while; '
      + 'the suggestions fill in when it is done.', { yes: 'Sort again' }))) return;
    button.disabled = true;
    api('POST', '/api/admin/review/resort').then((answer) => { data.job = answer.job; watch(); }).catch(oops);
  }

  // Take answered books off the page at once, then read the tab again (a new rule may have sorted others).
  function gone(ids) {
    if (only) { location.hash = '#/book/' + only; return; }
    data.items = data.items.filter((item) => !ids.includes(item.book_id));
    drawList();
    load();
  }
  async function confirmAll(item, fields) {
    if (!(await ask('Confirm all ' + item.batch_size + ' books like this? Each keeps its own title and number; the game, edition, role, kind, publisher, '
      + 'language and tags you see here go on all of them. The library database is copied first.', { yes: 'Confirm all ' + item.batch_size }))) return;
    api('POST', '/api/admin/review/' + item.book_id, { action: 'confirm_all', batch: item.batch, fields, new_game: item.new_game })
      .then((answer) => { data.job = answer.job; watch(); }).catch(oops);
  }

  function itemCard(item, editing) {
    const card = el('article', { class: 'rv stack', 'aria-label': item.title });
    const blocked = Boolean(data.blocked);
    const batchWords = item.batch_size > 1 ? (item.batch_folder ? 'arrived in ' + item.batch_folder : 'are named like “' + item.batch_pattern.replace(/^\^|\$$/g, '')
      .replace(/\\d\+/g, '#').replace(/\\(.)/g, '$1') + '”') : '';
    const confirmOne = (fields, btn) => {
      btn.disabled = true;
      api('POST', '/api/admin/review/' + item.book_id, { action: 'confirm', fields, new_game: item.new_game }).then((answer) => {
        toast(answer.message + (answer.problems.length ? ' ' + answer.problems[0] : ''));
        gone([item.book_id]);
      }).catch((err) => { btn.disabled = false; oops(err); });
    };
    const reject = (btn) => {
      btn.disabled = true;
      api('POST', '/api/admin/review/' + item.book_id, { action: 'reject' }).then((answer) => { toast(answer.message); gone([item.book_id]); })
        .catch((err) => { btn.disabled = false; oops(err); });
    };
    const skip = () => { reviewSkipped.add(item.book_id); gone([item.book_id]); };
    // A greyed-out Confirm says why, right where it is pressed (the panel's own notice can be off screen).
    const whyOff = () => (blocked ? el('p', { class: 'small bad' }, 'Confirm is off: ' + data.blocked + ' ', el('a', { href: '#/admin', text: 'Open Admin' })) : null);

    // What confirming changes: the new value large, the old one under it.
    function summary() {
      const sorted = [item.suggest.kind, item.suggest.role, [item.suggest.game, item.suggest.edition].filter(Boolean).join(' › ')].filter(Boolean).join(', ');
      fill(card,
        el('div', { class: 'row between gap8' },
          el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 260px' }, el('strong', { class: 'book', text: item.title }),
            el('span', { class: 'small dim book', text: (item.author || 'no author') + ' · ' + (item.formats.join(', ') || 'no file') + (item.origin ? ' · from ' + item.origin : '') })),
          el('a', { class: 'btn sm', href: '#/book/' + item.book_id, 'aria-label': 'Open ' + item.title, text: 'Open' })),
        item.shares > 1 ? el('p', { class: 'small rv-note', text: 'Shares its title and author with ' + plural(item.shares - 1, 'other entry', 'other entries')
          + ', so they share one set of tags. Giving it its own title tells them apart.' }) : null,
        item.why.length ? el('ul', { class: 'small rv-why' }, item.why.map((line) => el('li', { text: line }))) : null,
        item.changes.length ? el('dl', { class: 'rv-changes' }, item.changes.map((change) => el('div', {},
          el('dt', { class: 'lab', text: REVIEW_FIELDS[change.field] || change.field }),
          el('dd', {}, el('span', { class: 'rv-to', text: reviewValue(change.to) }),
            change.field === 'tags' ? null : el('span', { class: 'small dim', text: change.now === null || change.now === '' ? 'now empty' : 'now ' + reviewValue(change.now) })))))
          : el('p', { class: 'small dim', text: 'Nothing in the library entry changes; confirming settles how Family Hub sorts it.' }),
        sorted ? el('p', { class: 'small dim', text: 'Sorted in Family Hub as ' + sorted + '.' }) : null,
        // Confirm and Edit lead; "Not right" (for good) is set apart from Skip (just for now), and the batch, the
        // widest action, sits on its own line under what it covers.
        el('div', { class: 'row gap6 rv-acts' },
          el('button', { class: 'btn sm pri', type: 'button', text: 'Confirm', 'aria-label': 'Confirm: ' + item.title, disabled: blocked,
            onclick: (event) => confirmOne(item.suggest, event.currentTarget) }),
          el('button', { class: 'btn sm', type: 'button', text: 'Edit', 'aria-label': 'Edit: ' + item.title, onclick: edit }),
          el('button', { class: 'linkish', type: 'button', text: 'Skip for now', 'aria-label': 'Skip for now: ' + item.title, onclick: skip }),
          el('button', { class: 'btn sm quiet-danger', type: 'button', text: 'Not right', 'aria-label': 'Not right: ' + item.title,
            title: 'Leave the book as it is and never suggest this for it again', onclick: (event) => reject(event.currentTarget) })),
        whyOff(),
        item.batch_size > 1 ? el('div', { class: 'row between gap8 rv-batch' },
          el('p', { class: 'small dim', text: plural(item.batch_size, 'book') + ' in this batch ' + batchWords + '. Confirming them all gives each the same sorting and keeps its own title.' }),
          el('button', { class: 'btn sm', type: 'button', disabled: blocked || data.job.running, text: 'Confirm all ' + item.batch_size,
            onclick: () => confirmAll(item, item.suggest) })) : null);
    }

    // The details as boxes, started from the suggestion.
    function edit() {
      const s = item.suggest;
      const box = (value) => el('input', { type: 'text', value: reviewValue(value) });
      const inputs = { title: box(s.title), authors: box(s.authors), series: box(s.series), series_index: el('input', { type: 'text', inputmode: 'decimal', value: reviewValue(s.series_index) }),
        publisher: box(s.publisher), game: box(s.game), edition: box(s.edition), tags: box(s.tags.join(', ')) };
      const kind = el('select', {}, data.kinds.map((name) => el('option', { value: name, text: name, selected: name === s.kind })));
      const role = el('select', {}, el('option', { value: '', text: 'None' }), data.roles.map((name) => el('option', { value: name, text: name, selected: name === s.role })));
      const language = el('select', {}, el('option', { value: '', text: 'Leave as it is' }),
        data.languages.map((lang) => el('option', { value: lang.code, text: lang.name, selected: lang.code === s.language })));
      const roleField = field('Role', role);
      const showRole = () => { roleField.hidden = kind.value !== 'Tabletop'; };
      kind.addEventListener('change', showRole);
      showRole();
      const values = () => ({ title: inputs.title.value, authors: inputs.authors.value, series: inputs.series.value, series_index: inputs.series_index.value,
        publisher: inputs.publisher.value, game: inputs.game.value, edition: inputs.edition.value, tags: inputs.tags.value,
        kind: kind.value, role: kind.value === 'Tabletop' ? role.value : '', language: language.value, labels: marker.labels });
      // Boxes drawn on the pages fill the boxes here, and confirming teaches the rule where to look.
      const marker = { labels: {}, pick: (field, answer) => {
        if (field === 'title') inputs.title.value = answer.title;
        else inputs.authors.value = answer.authors.join(' & ');
        markedNote.textContent = 'Marked on the page: ' + Object.keys(marker.labels).map((name) => MARK_NAMES[name].toLowerCase()).join(' and ')
          + '. Confirming teaches Family Hub to read the same places in books like this one.';
        markedNote.hidden = false;
      } };
      const markedNote = el('p', { class: 'small rv-note', hidden: true });
      const findWriters = el('button', { class: 'btn sm', type: 'button', text: 'Find the writers', onclick: async (event) => {
        const btn = event.currentTarget;
        btn.disabled = true;
        btn.textContent = 'Reading the credits…';
        try {
          const found = await api('GET', '/api/admin/review/' + item.book_id + '/credits');
          if (found.authors.length) { inputs.authors.value = found.authors.join(' & '); toast('Found ' + plural(found.authors.length, 'writer') + ' on the credits page.'); }
          else toast('The first pages name no writers. The publisher is a fine author for a game book.');
        } catch (err) { oops(err); }
        btn.textContent = 'Find the writers';
        btn.disabled = false;
      } });
      fill(card,
        el('strong', { class: 'book', text: item.title }),
        el('span', { class: 'small dim book', text: (item.formats.join(', ') || 'no file') + (item.origin ? ' · from ' + item.origin : '') }),
        el('div', { class: 'pk-split' }, peekPane(item.book_id, marker), el('form', { class: 'stack gap10', onsubmit: (event) => { event.preventDefault(); confirmOne(values(), event.submitter || event.target.querySelector('[type=submit]')); } },
          el('div', { class: 'rv-grid' },
            field('Title', inputs.title, 'wide'),
            field('Author (separate with &)', inputs.authors),
            item.formats.includes('PDF') ? el('div', { class: 'field', style: 'justify-content:flex-end' }, findWriters) : null,
            field('Series', inputs.series), field('Number in series', inputs.series_index), field('Publisher', inputs.publisher),
            field('Game', inputs.game), field('Edition', inputs.edition),
            field('Kind', kind), roleField, field('Language', language),
            field('Other tags (separate with commas)', inputs.tags, 'wide')),
          el('p', { class: 'small dim', text: 'The game, edition and role go on the library entry as tags, and become nested family tags here.' }),
          markedNote,
          el('div', { class: 'row gap6' },
            el('button', { class: 'btn sm pri', type: 'submit', text: 'Confirm', disabled: blocked }),
            only ? null : el('button', { class: 'linkish', type: 'button', text: item.media === 'unsorted' ? 'Skip for now' : 'Cancel', onclick: item.media === 'unsorted' ? skip : summary }),
            item.batch_size > 1 ? el('button', { class: 'btn sm rv-all', type: 'button', disabled: blocked || data.job.running, text: 'Confirm all ' + item.batch_size + ' like this',
              onclick: () => confirmAll(item, values()) }) : null),
          whyOff())));
      inputs.title.focus();
    }
    if (editing) edit(); else summary();
    return card;
  }

  // Books a learned rule already sorted: one card per rule, written to the library with one press.
  function readyCard(group) {
    const blocked = Boolean(data.blocked) || data.job.running;
    const books = el('div', { class: 'list' }, group.items.map((item) => {
      const row = el('div', { class: 'row between gap8' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 260px' }, el('strong', { class: 'book', text: item.title }),
          el('span', { class: 'small dim', text: item.changes.map((change) => (REVIEW_FIELDS[change.field] || change.field) + ': ' + reviewValue(change.to)).join('; ') })),
        el('button', { class: 'btn sm', type: 'button', text: 'Edit', 'aria-label': 'Edit ' + item.title, onclick: () => row.replaceWith(itemCard(item, true)) }));
      return row;
    }));
    const write = async (event) => {
      const button = event.currentTarget;
      if (!(await ask('Write ' + plural(group.count, 'book') + ' to the library? The library database is copied first.', { yes: 'Write to the library' }))) return;
      button.disabled = true;
      api('POST', '/api/admin/review/ready/' + group.rule).then((answer) => { data.job = answer.job; watch(); }).catch(oops);
    };
    return el('div', { class: 'rv stack rv-ready' },
      el('div', { class: 'row between gap8' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 320px' }, el('strong', { text: 'Ready to write: ' + plural(group.count, 'book') }),
          el('span', { class: 'small dim', text: group.words })),
        el('button', { class: 'btn sm pri', type: 'button', disabled: blocked, text: 'Write ' + plural(group.count, 'book') + ' to the library', onclick: write })),
      el('details', {}, el('summary', { class: 'small', text: 'See the books and what changes' }), books));
  }

  // Every suggestion in this tab that nothing is in doubt about, written with one press.
  function clearCard() {
    if (!data.clear || data.clear < 2) return null;
    const write = async (event) => {
      const button = event.currentTarget;
      if (!(await ask('Write ' + plural(data.clear, 'book') + ' to the library? Each gets its own suggested title, author, series, publisher and tags, as listed on this page. '
        + 'Books with anything in doubt stay here for you. The library database is copied first.', { yes: 'Write ' + data.clear.toLocaleString() + ' books' }))) return;
      button.disabled = true;
      api('POST', '/api/admin/review/clear', { tab: reviewTab }).then((answer) => { data.job = answer.job; watch(); }).catch((err) => { button.disabled = false; oops(err); });
    };
    return el('div', { class: 'rv stack rv-ready' },
      el('div', { class: 'row between gap8' },
        el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 320px' }, el('strong', { text: plural(data.clear, 'book') + ' with a clear suggestion' }),
          el('span', { class: 'small dim', text: 'The folder and the name agree and nothing is a guess. Books where clues disagree, a title would be replaced unseen, '
            + 'or nothing is known stay below for you.' })),
        el('button', { class: 'btn sm pri', type: 'button', disabled: Boolean(data.blocked) || data.job.running, text: 'Write all ' + data.clear.toLocaleString() + ' to the library', onclick: write })));
  }

  function drawList() {
    const items = data.items.filter((item) => !reviewSkipped.has(item.book_id));
    fill(readyArea, clearCard(), data.ready.map(readyCard));
    // Unsorted books have no suggestion worth reading first: the top one opens straight in the editor, and
    // saving or skipping it opens the next
    fill(list, items.map((item, i) => itemCard(item, only || (reviewTab === 'unsorted' && i === 0))));
    more.hidden = !data.more;
    list.hidden = !items.length;
    empty.hidden = Boolean(items.length || data.ready.length);
  }
  const empty = el('p', { class: 'small dim', text: 'Nothing waiting here. New books are sorted as they arrive; Sort the whole library again looks at every book once more.' });
  function draw() {
    if (only) {
      fill(box, head('Details'), data.blocked ? el('p', { class: 'small bad', text: data.blocked }) : null, list);
      drawList();
      return;
    }
    if (!data.tabs.some((tab) => tab.id === reviewTab)) reviewTab = (data.tabs.find((tab) => tab.count) || data.tabs[0]).id;
    fill(tabRow, data.tabs.map((tab) => el('button', { type: 'button', 'aria-pressed': String(tab.id === reviewTab), onclick: () => { reviewTab = tab.id; shown = PAGE; load(); } },
      tab.label, el('span', { class: 'tt-n', text: tab.count.toLocaleString() }))));
    fill(box,
      head('Sorting suggestions',
        el('a', { class: 'btn sm', href: '#/rules', text: data.merges ? 'Learned rules (' + plural(data.merges, 'merge') + ' to look at)' : 'Learned rules' }),
        el('button', { class: 'btn sm', type: 'button', text: 'Sort the whole library again', disabled: data.job.running, onclick: resort })),
      el('p', { class: 'small dim', text: 'What the sorter would like to put right, from the folder a book arrived in, its name and its first pages. Books that share a name come first, '
        + 'then the biggest batches. Confirming changes the library entry through Calibre-Web, after a copy of the library database, and teaches Family Hub '
        + 'the books like it: they wait under Ready to write until you write them too. Not right leaves the book as it is.' }),
      data.blocked ? el('p', { class: 'small bad', text: data.blocked }) : null,
      jobArea, tabRow, readyArea, list, empty, more);
    drawJob();
    drawList();
  }
  load();
  return box;
}

// Learned rules: what confirming and rejecting taught the sorter, in plain words. Rules that say nearly the
// same thing are offered as one; nothing is combined until an admin says so.
async function pageRules() {
  nameThePage('Learned rules');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  const data = await api('GET', '/api/admin/review/rules');
  const again = () => pageRules().catch(oops);
  const examples = (titles, count) => titles.length ? el('details', { class: 'small' }, el('summary', { text: 'Which books (' + count.toLocaleString() + ')' }),
    el('p', { class: 'small dim', text: titles.join('; ') + (count > titles.length ? '; and ' + (count - titles.length) + ' more' : '') })) : el('p', { class: 'small dim', text: 'No book in the library matches it now.' });
  const merges = data.merges.map((offer) => el('div', { class: 'stack gap8' },
    el('strong', { text: offer.words }),
    el('p', { class: 'small dim', text: 'Would replace ' + plural(offer.replaces.length, 'rule') + ':' }),
    el('ul', { class: 'small rv-why' }, offer.replaces.map((words) => el('li', { text: words }))),
    offer.left_out.length ? el('p', { class: 'small', text: 'Each rule set its own ' + offer.left_out.join(' and ').replace(/_/g, ' ')
      + '; the combined rule leaves that to the sorter, which reads it from each book’s folder and name.' }) : null,
    offer.newly_count ? el('p', { class: 'small rv-note', text: 'It would also cover ' + plural(offer.newly_count, 'book') + ' no rule covers now: ' + offer.newly.join('; ')
      + (offer.newly_count > offer.newly.length ? '; and more' : '') + '.' }) : el('p', { class: 'small dim', text: 'It covers the same books as the rules it replaces.' }),
    examples(offer.examples, offer.matches),
    el('div', { class: 'row gap6' }, el('button', { class: 'btn sm pri', type: 'button', text: 'Combine them', onclick: (event) => {
      event.currentTarget.disabled = true;
      api('POST', '/api/admin/review/rules/merge', { ids: offer.ids }).then(() => { toast('Combined into one rule.'); again(); }).catch(oops);
    } }))));
  const rules = data.rules.map((rule) => el('div', { class: 'stack gap8' },
    el('div', { class: 'row between gap8' }, el('strong', { style: 'flex:1 1 320px;min-width:0', text: rule.words }),
      el('button', { class: 'btn sm danger', type: 'button', text: 'Delete', 'aria-label': 'Delete the rule: ' + rule.words, onclick: async (event) => {
        const button = event.currentTarget;
        if (!(await ask('Delete this rule? Books it sorted keep their sort; new ones like them will wait in the queue again.', { yes: 'Delete rule', danger: true }))) return;
        button.disabled = true;
        api('DELETE', '/api/admin/review/rules/' + rule.id).then(() => { toast('Rule deleted.'); again(); }).catch(oops);
      } })),
    el('p', { class: 'small dim', text: 'From ' + plural(rule.confirmations, 'confirmation') + (rule.note ? ' (' + rule.note + ')' : '') + ', ' + niceDate(rule.created) + '.' }),
    examples(rule.examples, rule.matches)));
  setMain(back('#/details', 'Back to books without real details'),
    pageHead('Learned rules', 'Each time a suggestion is confirmed or turned down, Family Hub remembers it here, and books arriving the same way are sorted by themselves. '
      + 'Delete a rule to have books like it wait in the queue again.'),
    merges.length ? el('section', { class: 'panel cut focus' }, head(plural(merges.length, 'set') + ' of rules that could be one'), el('div', { class: 'list' }, merges)) : null,
    el('section', { class: 'panel cut' }, head(plural(rules.length, 'rule')),
      rules.length ? el('div', { class: 'list' }, rules) : el('p', { class: 'small dim', text: 'No rules yet. Confirm or turn down a suggestion on Books without real details and it appears here.' })));
}

function copiesCard(copies) {
  if (!copies.sets && !copies.apart) return null;
  return el('section', { class: 'panel cut' }, head('Copies of the same book', el('a', { class: 'btn', href: '#/copies', text: 'See the copies' })),
    el('p', { class: 'small dim',
        text: copies.hidden ? (copies.hidden === 1 ? '1 library entry is a second copy of a book and is' : copies.hidden + ' library entries are second copies of a book and are') + ' shown together with it, as one book. Nothing was removed from the library.' : 'Some library entries share a title and author but are not shown as one book.' }),
    el('div', { class: 'row' }, el('span', { class: 'tag', text: 'Books with copies · ' + copies.sets }),
      copies.spare ? el('span', { class: 'tag', text: 'Space the copies take · ' + fileSize(copies.spare) }) : null,
      copies.apart ? el('span', { class: 'tag', text: 'Same name, kept apart · ' + copies.apart }) : null));
}

// Books on people's Goodreads shelves that the library lacks. The one place that says whose they are.
function elsewhereCard(count) {
  if (!count) return null;
  const list = el('div', { class: 'scroll', hidden: true });
  const show = el('button', { class: 'btn', type: 'button', text: 'Show them', onclick: async () => {
    try {
      const data = await api('GET', '/api/admin/elsewhere');
      fill(list, foldTable(el('table', { style: 'min-width:640px' },
        el('thead', {}, el('tr', {}, ['Book', 'Author', 'On whose Goodreads', ''].map((heading) => el('th', { scope: 'col', text: heading })))),
        el('tbody', {}, data.books.map((book) => el('tr', {}, el('th', { scope: 'row', class: 'plain', text: book.title }), el('td',
            { text: book.author }), el('td', { text: book.people.join(', ') }),
          el('td', {}, el('a', { class: 'btn', href: '#/discover/' + encodeURIComponent(findQuery(book)), 'aria-label': 'Find the EPUB of ' + book.title, text: 'Find the EPUB' }))))))));
      list.hidden = false; show.hidden = true;
    } catch (err) { oops(err); }
  } });
  return el('section', { class: 'panel cut' }, head('On Kindle, not in the library', show),
    el('p', { class: 'small dim', text: plural(count,
        'book') + ' on the family\'s Goodreads shelves ' + (count === 1 ? 'is' : 'are') + ' not in the library. Everyone signed in sees them as "Available on Kindle"; only this list says whose they are. Guests do not see them.' }),
    list);
}

// Removing spare copies from the library for good. The one job where Family Hub asks the library manager to change the library.
const SPARE_SORTS = [
  ['identical', 'The very same file twice', 'The spare entry is removed. Nothing is set aside, because the kept file is identical byte for byte.', 'Remove'],
  ['duplicate', 'The same book, the same details',
      'File sizes are within 10% and neither entry says more than the other. The original is kept over a converted copy; the spare is set aside, then removed.',
      'Remove'],
  ['merge', 'The same book, one entry says more',
      'File sizes are within 10%. The entry with the better file is kept, any description, tags, series or publisher it lacks is copied onto it, and the spare is set aside, then removed.',
      'Merge'],
];
function spareEntry(book, extra) {
  const files = book.files.length ? book.files.map((file) => file.format + ' ' + fileSize(file.size)).join(' · ') : 'no book file';
  return el('div', { class: 'row between' },
    el('span', { class: 'wrap' }, book.kept ? el('span', { class: 'tag on', text: 'Keep' }) : el('span', { class: 'tag', text: 'Spare' }), ' ',
      book.files.length ? el('a', { href: '/api/books/' + book.id + '/download/' + book.files[0].format, text: files }) : el('span', { class: 'dim', text: files }),
      el('span', { class: 'small dim',
          text: (book.converted ? ' · converted copy' : '') + ' · added ' + niceDate(book.added) + ' · ' + (book.details.length ? book.details.join(', ') : 'no details') })),
    el('span', { class: 'row gap8' }, appState.cwa_url ? el('a', { class: 'small', href: appState.cwa_url + '/book/' + book.id,
        target: '_blank', rel: 'noopener', text: 'Open in Calibre-Web' }) : null, extra || null));
}
function spareCopiesCard(data, again) {
  const run = async (body, sure) => { if (!(await ask(sure, { yes: 'Go ahead' }))) return; api('POST', '/api/admin/duplicates', body).then(() => { toast('Started. This page follows it.'); again(); }).catch(oops); };
  const busy = data.job.running;
  if (busy) setTimeout(() => { if (location.hash.startsWith('#/copies')) again(); }, 3000);
  const of = (cls) => data.sets.filter((set) => set.cls === cls);
  const review = of('review');
  const setBlock = (group, button) => el('div', { class: 'stack gap6' },
    el('div', { class: 'row between' }, el('span', { class: 'wrap' }, el('strong', { text: group.title }), el('span', { class: 'small dim',
        text: ' · ' + (group.author || 'no author') + (group.copy.length ? ' · copies across: ' + group.copy.map((entry) => entry.label).join(', ') : '') })),
        button),
    group.why ? el('p', { class: 'small warn', text: group.why }) : null,
    el('div', { class: 'list' }, group.books.map((book) => spareEntry(book, group.cls === 'review' && !data.blocked && !busy ? el('button',
        { class: 'btn', type: 'button',
        'aria-label': 'Keep this entry of ' + group.title + ' (' + (book.files[0] ? book.files[0].format + ' ' + fileSize(book.files[0].size) : 'no file') + ')',
        text: 'Keep this one',
      onclick: () => run({ key: group.key, keep: book.id },
          'Keep this entry of "' + group.title + '" and remove the other ' + plural(group.books.length - 1, 'entry',
          'entries') + '? Their files are set aside in ' + data.set_aside + ' first.') }) : null))));
  return el('section', { class: 'panel cut' }, head('Remove spare copies from the library'),
    el('p', { class: 'small dim',
        text: 'This is the one place where Family Hub changes the library, and it does it by asking Calibre-Web. The library\'s database is copied first, every time. A spare is only deleted outright when the kept file is identical; otherwise its files are moved to ' + data.set_aside + ' for you to empty when you are satisfied.' }),
    data.blocked ? el('p', { class: 'warn', role: 'status' }, data.blocked + ' ', el('a', { href: '#/admin', text: 'Open Admin, Hub' })) : null,
    busy ? el('p', { class: 'ok', role: 'status', text: 'Working: ' + data.job.done + ' of ' + data.job.total + ' done…' }) : null,
    !busy && data.job.finished ? el('p', { class: 'small ' + (data.job.problems.length ? 'bad' : 'ok'), role: 'status',
        text: 'Last run: ' + data.job.done + ' of ' + data.job.total + ' done' + (data.job.problems.length ? ', ' + plural(data.job.problems.length,
        'problem') + '.' : ', no problems.') + (data.job.backup ? ' Database copy: ' + data.job.backup : '') }) : null,
    data.job.problems.length ? el('ul', { class: 'small bad' }, data.job.problems.map((problem) => el('li', { text: problem }))) : null,
    SPARE_SORTS.map(([cls, title, what, verb]) => {
      const sets = of(cls);
      return el('div', { class: 'stack gap8' },
        el('div', { class: 'row between' }, el('h3', { text: title + ' · ' + sets.length }),
          sets.length ? el('button', { class: 'btn pri', type: 'button', disabled: data.blocked || busy ? '' : null, text: verb + ' all ' + sets.length,
            onclick: () => run({ cls }, verb + ' all ' + plural(sets.length, 'set') + ' of this sort? ' + what) }) : null),
        el('p', { class: 'small dim', text: what }),
        sets.length ? el('details', {}, el('summary', { text: 'See the ' + plural(sets.length, 'set') + ', or do them one at a time' }),
          el('div', { class: 'list', style: 'margin-top:12px' }, sets.map((set) => setBlock(set, el('button', { class: 'btn',
              type: 'button', disabled: data.blocked || busy ? '' : null, 'aria-label': verb + ': ' + set.title, text: verb + ' this one',
            onclick: () => run({ key: set.key }, verb + ' the spare of "' + set.title + '"?') }))))) : null);
    }),
    el('div', { class: 'stack gap8' }, el('h3', { text: 'For you to decide · ' + review.length }),
      el('p', { class: 'small dim',
          text: 'The files differ in size by more than 10%, an entry has no file, the names are doubtful, or a detail would be lost. Open each file if you need to, then keep one. If they are different books, press "They are different books" and they leave this list.' }),
      review.length ? el('div', { class: 'list' }, review.map((group) => setBlock(group, el('button', { class: 'btn', type: 'button',
          'aria-label': 'They are different books: ' + group.title, text: 'They are different books',
        onclick: () => api('POST', '/api/admin/copies', { key: group.key,
            choice: 'apart' }).then(() => { toast('Kept as separate books.'); again(); }).catch(oops) })))) : el('p', { class: 'small dim',
            text: 'Nothing waiting.' })),
    data.log.length ? el('details', {}, el('summary', { text: 'What has been done (' + data.log.length + (data.log.length === 30 ? ' most recent' : '') + ')' }),
      el('div', { class: 'list', style: 'margin-top:12px' }, data.log.map((entry) => el('div', { class: 'row between' }, el('span', { text: entry.title }),
        el('span', { class: 'small dim', text: ({ identical: 'identical spare removed', duplicate: 'spare set aside and removed',
            merge: 'merged',
            review: 'your choice', apart: 'not duplicates' }[entry.action] || entry.action)
          + (entry.note ? (entry.action === 'apart' ? ' (now ' + entry.note + ')' : ' (' + entry.note + ' copied)') : '') + ' · ' + niceDate(entry.at) }))))) : null);
}

// What the copies say about themselves, as the carousel lists it under each page.
const DUP_ROWS = [
  ['Title', (copy) => copy.title],
  ['Author', (copy) => copy.authors.join(' & ')],
  ['Series', (copy) => copy.series ? copy.series + (copy.series_index !== null ? ' · ' + copy.series_index : '') : ''],
  ['Format', (copy) => copy.files.map((file) => file.format).join(', ') + (copy.converted ? ' (converted)' : '')],
  ['File size', (copy) => copy.files.map((file) => fileSize(file.size)).join(', ')],
  ['Pages', (copy) => copy.pages ? 'about ' + copy.pages : ''],
  ['Added', (copy) => niceDate(copy.added)],
  ['Tags', (copy) => copy.tags.join(', ')],
  ['Publisher', (copy) => copy.publisher],
  ['Language', (copy) => (copy.language || '').toUpperCase()],
  ['ISBN', (copy) => copy.isbn],
  ['Description', (copy) => copy.synopsis ? plural(copy.synopsis, 'word') : ''],
];

// The duplicates queue as a carousel the admin drives: a strip of every set along the top (Previous, Next, the
// arrow keys, or a cover in the strip), and the chosen set's copies laid open like facing pages, front pages
// left and right, each copy's own details under its page ready to put right. Keep one, or say they are
// different books, and the carousel moves on to the next set.
let dupInside = false;  // front pages, or the first few pages of each copy

function dupQueueCard(data, again) {
  const card = el('section', { class: 'panel cut focus dq cs', 'aria-label': 'Copies to sort out' });
  const set = data.set;
  const sets = data.sets;
  const blocked = Boolean(data.blocked) || data.busy;
  if (!set) {
    return fill(card, head('Copies to sort out'), el('p', { class: 'small dim', text: 'Nothing to sort out. Every book is in the library once, or you have said which copies are different books.' }));
  }
  const at = Math.max(0, sets.findIndex((entry) => entry.key === set.key));
  const go = (index) => { const next = sets[(index + sets.length) % sets.length]; if (next && next.key !== set.key) dupGo(next.key, again); };
  // once this set is settled it leaves the list, so the carousel goes on to whichever came after it
  const after = (sets[at + 1] || sets[at - 1] || {}).key;
  const name = (copy) => 'Copy ' + (set.copies.indexOf(copy) + 1);
  let keep = set.copies.find((copy) => copy.id === set.keep) || set.copies[0];

  // the strip: every set's cover, the one open now marked
  const strip = el('div', { class: 'cs-strip', role: 'group', 'aria-label': 'Every set of copies' }, sets.map((entry, i) => el('button', {
    type: 'button', class: 'cs-thumb', 'aria-current': i === at ? 'true' : null, 'aria-label': entry.title + ', ' + plural(entry.copies, 'copy', 'copies'),
    title: entry.title, onclick: () => go(i) },
  entry.cover ? el('img', { src: '/api/admin/duplicates/cover/' + entry.cover, alt: '', loading: 'lazy',
    onerror: (event) => event.currentTarget.replaceWith(el('span', { class: 'cs-thumb-t', text: entry.title })) }) : el('span', { class: 'cs-thumb-t', text: entry.title }),
  el('span', { class: 'cs-thumb-n', 'aria-hidden': 'true', text: String(entry.copies) }))));
  requestAnimationFrame(() => { const now = strip.children[at]; if (now) strip.scrollLeft = now.offsetLeft - strip.clientWidth / 2 + now.offsetWidth / 2; });

  // what differs between the copies, field by field, before anyone types
  const own = (copy) => ({ title: copy.title, authors: copy.authors.join(' & '), series: copy.series || '', series_index: reviewValue(copy.series_index),
    tags: copy.tags.join(', ') });
  const differs = {};
  for (const fieldName of ['title', 'authors', 'series', 'series_index', 'tags']) {
    differs[fieldName] = new Set(set.copies.map((copy) => own(copy)[fieldName])).size > 1;
  }

  const pages = set.copies.map((copy) => {
    const start = own(copy);
    const inputs = {
      title: el('input', { type: 'text', value: start.title }), authors: el('input', { type: 'text', value: start.authors }),
      series: el('input', { type: 'text', value: start.series }), series_index: el('input', { type: 'text', inputmode: 'decimal', value: start.series_index }),
      tags: el('input', { type: 'text', value: start.tags }) };
    const from = el('span', { class: 'small dq-from' });
    const boxed = (label, fieldName, cls) => {
      const box = field(label, inputs[fieldName], cls);
      if (differs[fieldName]) box.classList.add('cs-diff');
      return box;
    };
    const front = el('div', { class: 'cs-front' });
    const keepBtn = el('button', { class: 'btn sm cs-keep', type: 'button', 'aria-label': 'Keep ' + name(copy), onclick: () => { keep = copy; mark(); } });
    const fate = el('p', { class: 'small cs-fate', 'aria-live': 'polite' });
    // the facts nobody edits here: format, size, pages, date added and the rest, the differing ones marked
    const facts = el('dl', { class: 'cs-facts' }, DUP_ROWS.filter(([label]) => !['Title', 'Author', 'Series', 'Tags'].includes(label)).map(([label, show]) => {
      const values = set.copies.map(show);
      if (values.every((value) => !value)) return null;
      return el('div', { class: values.every((value) => value === values[0]) ? '' : 'cs-diff' }, el('dt', { text: label }), el('dd', { text: show(copy) || 'none' }));
    }));
    const page = el('article', { class: 'cs-page', 'aria-label': name(copy) },
      el('div', { class: 'row between gap8' }, el('strong', { text: name(copy) }),
        el('span', { class: 'row gap8' },
          copy.files.length ? el('a', { class: 'small', href: '/api/books/' + copy.id + '/download/' + copy.files[0].format, text: 'Download the ' + copy.files[0].format }) : null,
          el('a', { class: 'small', href: '#/fix/' + copy.id, text: 'Open in the editor' }))),
      front,
      el('div', { class: 'rv-grid' }, boxed('Title', 'title', 'wide'), boxed('Author (separate with &)', 'authors', 'wide'),
        boxed('Series', 'series'), boxed('Number in series', 'series_index'), boxed('Tags (separate with commas)', 'tags', 'wide')),
      from, facts,
      el('div', { class: 'stack gap6' }, keepBtn, fate));
    const values = () => ({ title: inputs.title.value, authors: inputs.authors.value, series: inputs.series.value,
      series_index: inputs.series_index.value, tags: inputs.tags.value });
    return { copy, page, front, inputs, keepBtn, fate, from, values };
  });

  // The copy picked to start with takes what it's missing from whichever copy says more, as a saved keep does.
  const startWith = pages.find((one) => one.copy === keep);
  const fullest = set.start;
  const filled = [];
  for (const [fieldName, value] of Object.entries({ title: fullest.title, authors: fullest.authors.join(' & '), series: fullest.series || '',
    series_index: reviewValue(fullest.series_index), tags: fullest.tags.join(', ') })) {
    if (!startWith.inputs[fieldName].value && value) { startWith.inputs[fieldName].value = value; filled.push(fieldName); }
  }
  if (filled.length) startWith.from.textContent = 'Filled in from the other copy: ' + filled.map((fieldName) => ({ title: 'title', authors: 'author', series: 'series', series_index: 'number', tags: 'tags' })[fieldName]).join(', ') + '.';

  // the front pages, or the first few pages, of every copy side by side
  function drawFronts() {
    for (const one of pages) {
      if (dupInside || !one.copy.has_cover) { fill(one.front, peekPane(one.copy.id)); continue; }
      fill(one.front, el('img', { class: 'cs-cover', src: '/api/admin/duplicates/cover/' + one.copy.id, alt: 'Front page of ' + name(one.copy),
        onerror: (event) => fill(one.front, peekPane(one.copy.id)) }));
    }
    insideBtn.textContent = dupInside ? 'Show the front pages' : 'Show the first pages';
    insideBtn.setAttribute('aria-pressed', String(dupInside));
  }
  const insideBtn = el('button', { class: 'btn sm', type: 'button', onclick: () => { dupInside = !dupInside; drawFronts(); } });

  const keepSave = el('button', { class: 'btn pri dq-go', type: 'button', disabled: blocked });
  const apartSave = el('button', { class: 'btn', type: 'button', disabled: blocked, text: 'They are different books · save each one',
    title: 'Every copy stays in the library with the details written under it' });
  const settle = (btn, body, words) => {
    btn.disabled = true;
    api('POST', '/api/admin/duplicates/queue', Object.assign({ key: set.key }, body)).then((answer) => {
      toast(answer.problem ? answer.problem : (answer.message || words), Boolean(answer.problem), answer.problem ? 8000 : undefined);
      if (after) dupGo(after, again); else again();
    }).catch((err) => { btn.disabled = false; oops(err); });
  };
  keepSave.addEventListener('click', () => {
    const chosen = pages.find((one) => one.copy === keep);
    settle(keepSave, { action: 'keep', keep: keep.id, fields: chosen.values() }, 'Kept ' + name(keep).toLowerCase() + '.');
  });
  apartSave.addEventListener('click', () => {
    const names = {};
    pages.forEach((one) => { names[one.copy.id] = one.values(); });
    settle(apartSave, { action: 'apart', names }, 'Saved as separate books.');
  });

  // picking a copy: its page takes the accent, the others say what becomes of them, the button says it in words
  function mark() {
    const outcome = keep.outcome;
    for (const one of pages) {
      const kept = one.copy === keep;
      one.page.classList.toggle('keep', kept);
      one.keepBtn.setAttribute('aria-pressed', String(kept));
      one.keepBtn.textContent = kept ? 'Keeping this one' : 'Keep this one';
      one.fate.textContent = kept ? '' : (outcome.identical ? 'Will be deleted (identical file)' : 'Will be set aside in needs-attention');
    }
    keepSave.textContent = 'Keep ' + name(keep).toLowerCase() + ' · ' + outcome.words;
  }

  fill(card,
    head('Copies to sort out', el('span', { class: 'small dim', text: (at + 1) + ' of ' + sets.length })),
    el('div', { class: 'cs-nav' },
      el('button', { class: 'btn sm', type: 'button', 'data-go': 'prev', disabled: sets.length < 2, text: 'Previous', onclick: () => go(at - 1) }),
      strip,
      el('button', { class: 'btn sm', type: 'button', 'data-go': 'next', disabled: sets.length < 2, text: 'Next', onclick: () => go(at + 1) })),
    el('div', { class: 'row between gap8' },
      el('div', { class: 'stack', style: 'gap:2px;min-width:0;flex:1 1 320px' }, el('h3', { class: 'book', text: set.title }),
        el('span', { class: 'small dim', text: plural(set.copies.length, 'copy', 'copies') + (set.author ? ' by ' + set.author : '') + '. Move with the arrow keys when you are not typing.' })),
      insideBtn),
    data.blocked ? el('p', { class: 'warn', role: 'status' }, data.blocked + ' ', el('a', { href: '#/admin', text: 'Open Admin, Hub' })) : null,
    data.busy ? el('p', { class: 'small', role: 'status', text: 'A batch is running below. This waits until it is done.' }) : null,
    set.why ? el('p', { class: 'small rv-note', text: set.why }) : null,
    el('div', { class: 'cs-spread' }, pages.map((one) => one.page)),
    el('p', { class: 'small dim', text: 'Marked boxes and facts are where the copies differ. Keeping one writes its details to the library and deals with the rest; '
      + 'different books keeps every copy, each with the details under it.' }),
    el('div', { class: 'row gap6' }, keepSave, apartSave));
  drawFronts();
  mark();
  return card;
}

// ← and → move the carousel, except while typing in a box
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (event.target.closest && event.target.closest('input, textarea, select, [contenteditable], iframe')) return;
  const btn = document.querySelector('.cs [data-go="' + (event.key === 'ArrowLeft' ? 'prev' : 'next') + '"]');
  if (btn && !btn.disabled) { event.preventDefault(); btn.click(); }
});

// Show another set in the queue without reloading the rest of the page.
function dupGo(key, again) {
  api('GET', '/api/admin/duplicates/queue' + (key ? '?' + qs({ key }) : '')).then((data) => {
    const old = document.querySelector('.dq');
    if (old) old.replaceWith(dupQueueCard(data, again));
  }).catch((err) => { if (!(err instanceof Stale)) oops(err); });
}

async function pageCopies() {
  nameThePage('Spare copies');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  const [copies, spares, queue] = await Promise.all([api('GET', '/api/admin/copies'), api('GET', '/api/admin/duplicates'), api('GET', '/api/admin/duplicates/queue')]);
  const again = () => pageCopies().catch(oops);
  const choose = (key, choice, msg) => api('POST', '/api/admin/copies', { key, choice }).then(() => { toast(msg); again(); }).catch(oops);
  const one = copies.sets.filter((set) => set.together), apart = copies.sets.filter((set) => !set.together);
  const files = (book) => (book.files.length ? book.files.map((file) => file.format + ' ' + fileSize(file.size)).join(' · ') : 'no book file');
  const entry = (book) => el('div', { class: 'row between' },
    el('span', { class: 'wrap' }, book.files.length ? el('a', { href: '/api/books/' + book.id + '/download/' + book.files[0].format, text: files(book) }) : el('span', { class: 'dim', text: files(book) }),
      el('span', { class: 'small dim', text: ' · added ' + niceDate(book.added) + (book.has_cover ? '' : ' · no cover') })),
    el('span', { class: 'row gap8' }, book.shown ? el('span', { class: 'tag', text: 'Shown' }) : null,
      appState.cwa_url ? el('a', { class: 'small', href: appState.cwa_url + '/book/' + book.id, target: '_blank', rel: 'noopener', text: 'Open in Calibre-Web' }) : null));
  const block = (group, button) => el('div', { class: 'stack gap6' },
    el('div', { class: 'row between' }, el('span', { class: 'wrap' }, el('strong', { text: group.title }), el('span', { class: 'small dim',
        text: ' · ' + (group.author || 'no author') + (group.choice ? ' · your choice' : '') })), button),
    el('div', { class: 'list' }, group.books.map(entry)));
  setMain(back('#/admin/books', 'Back to books admin'),
    pageHead('Copies of the same book', 'The library holds ' + copies.entries + ' entries for ' + plural(copies.books,
        'book') + '. Entries with the same title and author are shown as one book. Family Hub changes nothing in the library: every copy stays where it is, and can be downloaded here.'),
    dupQueueCard(queue, again),
    // the bulk buttons for the clear-cut sets, folded away: the queue above is the usual way through
    el('details', { class: 'dq-bulk', open: spares.job.running ? true : null }, el('summary', { text: 'Clear-cut sets, all at once' }), spareCopiesCard(spares, again)),
    head('How Family Hub shows them meanwhile'),
    el('section', { class: 'panel cut' }, head(plural(one.length, 'book') + ' shown as one'),
      el('p', { class: 'small dim',
          text: 'The copy marked Shown is the one people download: the one with a cover, an EPUB and the larger file. A format that only another copy has is offered too. To remove spare copies for good, use the queue at the top of this page, or delete one by hand in Calibre-Web.' }),
      one.length ? el('div', { class: 'list' }, one.map((group) => block(group, el('button', { class: 'btn', type: 'button',
          text: 'Keep apart', 'aria-label': 'Keep apart: ' + group.title, onclick: () => choose(group.key, 'apart', 'Shown as separate books.') }))))
        : el('p', { class: 'small dim', text: 'No book is in the library twice.' })),
    apart.length ? el('section', { class: 'panel cut' }, head('Same name, kept apart'),
      el('p', { class: 'small dim',
          text: 'These share a title and author, but the title looks like a file name or the author like a user name, and the files differ. They may be different documents, so each is listed by itself. Entries holding exactly the same file are still shown as one.' }),
      el('div', { class: 'list' }, apart.map((group) => block(group, el('div', { class: 'row' },
        el('button', { class: 'btn', type: 'button', text: 'Show as one', 'aria-label': 'Show as one: ' + group.title, onclick: () => choose(group.key, 'together', 'Shown as one book.') }),
        group.choice ? el('button', { class: 'btn', type: 'button', text: 'Let Family Hub decide',
            'aria-label': 'Let Family Hub decide: ' + group.title, onclick: () => choose(group.key, null,
            'Back to the usual rule.') }) : null))))) : null);
}

// The nightly copy to a second disk: when it last ran, what it did, and a button to run it now.
function secondCopyLines(copy, reload) {
  const title = el('h3', { text: 'Copy to a second disk' });
  if (!copy.configured) return el('div', { class: 'stack gap6' }, title, el('p', { class: 'small dim',
      text: 'Not set up. Every night Family Hub can copy its data, the settings of the other services, the book library and the chapters to another disk. Guide 6 has the steps.' }));
  const last = copy.last;
  let line = el('p', { class: 'small dim', text: 'No copy has been made yet. The first runs tonight.' });
  if (last && last.at) line = el('p', { class: 'small ' + (last.ok ? '' : 'bad'),
      text: 'Last copy: ' + niceDate(last.at) + ' (' + ago(last.at).toLowerCase() + '). ' + (last.error ? last.error : plural(last.copied,
      'file') + ' copied (' + fileSize(last.bytes) + '), ' + last.unchanged + ' unchanged, ' + last.set_aside + ' older ' + (last.set_aside === 1 ? 'version' : 'versions') + ' kept aside.') });
  return el('div', { class: 'stack gap6' }, title, line,
    el('p', { class: 'small dim',
        text: (copy.on ? 'Runs every night.' : 'Switched off under Connections.') + (copy.free ? ' ' + (copy.free / 1e9).toFixed(1) + ' GB free on the second disk.' : '') }),
    el('div', { class: 'row' }, el('button', { class: 'btn', type: 'button', disabled: copy.running ? '' : null, text: copy.running ? 'Copying now…' : 'Copy now', onclick: async (event) => {
      try { await api('POST',
          '/api/admin/second-copy'); event.target.disabled = true; event.target.textContent = 'Copying now…'; toast('Copying. A large library takes a while the first time; reload this page to see the result.',
          false, 8000); } catch (err) { oops(err); }
    } })));
}

function attentionCard(stats, reload) {
  const attention = stats.attention;
  if (!attention.total && !attention.processed) return null;
  return el('section', { class: 'panel cut' }, head('Needs attention', attention.total ? el('button', { class: 'btn', type: 'button', text: 'Try these again', onclick: async () => {
      try { const result = await api('POST', '/api/admin/attention/retry'); toast(plural(result.delivered,
          'file') + ' sent to the library, ' + result.attention + ' still set aside.'); reload(); } catch (err) { oops(err); }
    } }) : null),
    el('p', { class: 'small dim', text: attention.total ? plural(attention.total,
        'file') + ' could not be added and ' + (attention.total === 1 ? 'was' : 'were') + ' moved to the needs-attention folder. Nothing was deleted.' : 'Nothing is waiting.' }),
    attention.items.length ? el('div', { class: 'scroll' }, el('table', {},
      el('thead', {}, el('tr', {}, ['File', 'Why', 'Size'].map((heading, index) => el('th', { scope: 'col', class: index === 2 ? 'num' : '', text: heading })))),
      el('tbody', {}, attention.items.map((item) => el('tr', {}, el('th', { scope: 'row', class: 'plain', text: item.path }), el('td',
          { text: item.reason }), el('td', { class: 'num', text: fileSize(item.size) })))))) : null,
    attention.total > attention.items.length ? el('p', { class: 'small dim', text: 'Showing the newest ' + attention.items.length + '.' }) : null,
    attention.processed ? el('p', { class: 'small dim', text: plural(attention.processed,
        'original file') + ' (unpacked archives, covers, loose comic pages) kept in needs-attention/_processed. They are already in the library and safe to remove.' }) : null);
}

// ------------------------------------------------------- sort the library

async function pageSort() {
  nameThePage('Sort the library');
  if (!isAdmin()) { location.hash = '#/dashboard'; return; }
  const view = { kind: 'Unsorted', q: '' };
  const picked = new Set();
  const table = el('div', { class: 'scroll' });
  const count = el('div', { class: 'dim', role: 'status' });
  const kindRow = el('div', { class: 'row', role: 'group', 'aria-label': 'Kind to show' });
  const toKind = el('select', {}, el('option', { value: '', text: 'Leave as it is' }), appState.kinds.map((kind) => el('option', { value: kind, text: kind })));
  const tag = el('input', { type: 'text', maxlength: 60 });
  const apply = el('button', { class: 'btn pri', type: 'submit', text: 'Apply to selected', disabled: true });
  let shown = [];

  async function load() {
    const data = await api('GET', '/api/books?' + qs({ filter: 'library', kinds: view.kind, q: view.q }));
    shown = data.books;
    picked.forEach((id) => { if (!shown.some((item) => item.id === id)) picked.delete(id); });
    drawTable();
  }
  function drawTable() {
    count.textContent = plural(shown.length, 'book') + ' · ' + picked.size + ' selected';
    const all = el('input', { type: 'checkbox', 'aria-label': 'Select all', checked: shown.length > 0 && picked.size === shown.length,
        onchange: (event) => { shown.forEach((item) => (event.target.checked ? picked.add(item.id) : picked.delete(item.id))); drawTable(); } });
    fill(table, shown.length ? el('table', { style: 'min-width:720px' },
      el('thead', {}, el('tr', {}, el('th', { scope: 'col' }, all), ['Title', 'Author', 'Formats', 'Family tags'].map((heading) => el('th', { scope: 'col', text: heading })))),
      el('tbody', {}, shown.map((item) => el('tr', {},
        el('td', {}, el('input', { type: 'checkbox', 'aria-label': 'Select ' + item.title, checked: picked.has(item.id),
            onchange: (event) => { if (event.target.checked) picked.add(item.id); else picked.delete(item.id); drawTable(); } })),
        el('th', { scope: 'row', class: 'plain' }, el('a', { href: '#/book/' + item.id, text: item.title })),
        el('td', { text: item.author }), el('td', { text: item.formats.join(' · ') }), el('td', { class: 'small', text: item.tags.family.join(', ') })))))
      : el('p', { class: 'dim', text: view.q ? 'No books of this kind match.' : view.kind === 'Unsorted'
        ? 'Nothing left to sort: every book has a kind. Pick a kind above to move some.' : 'No books of this kind.' }));
    apply.disabled = !picked.size;
  }
  function draw() {
    fill(kindRow, ...appState.kinds.map((kind) => el('button', { class: 'chip', type: 'button', 'aria-pressed': String(view.kind === kind),
        text: KIND_LABEL[kind] || kind, onclick: () => { view.kind = kind; picked.clear(); draw(); } })));
    load().catch(oops);
  }
  const search = el('input', { type: 'search', oninput: debounce((event) => { view.q = event.target.value; load().catch(oops); }, 250) });
  setMain(
    el('div', { class: 'row between end' },
      pageHead('Sort the library', 'Tick the books, then choose their kind or add a family tag such as a series or game edition.'),
      field('Search title, author or tag', search)),
    back('#/admin/books', 'Back to books admin'), kindRow,
    el('form', { class: 'panel cut row end', onsubmit: async (event) => {
      event.preventDefault();
      if (!picked.size) return toast('Tick some books first.', true);
      try {
        const result = await api('POST', '/api/books/kind', { ids: Array.from(picked), kind: toKind.value, tag: tag.value });
        toast(plural(result.updated, 'book') + ' updated.'); picked.clear(); tag.value = ''; load().catch(oops);
      } catch (err) { oops(err); }
    } }, field('Set kind to', toKind), field('Add family tag (optional)', tag), apply),
    count, table);
  draw();
}

// -------------------------------------------------------------- discover

// The last Discover search, kept so going back to Discover (after opening a result, say) shows it again,
// where it was scrolled to, without asking the sites again. Kept for the browser tab, for two hours.
const DISCOVER_KEEP_MS = 2 * 60 * 60 * 1000;
let discoverKept = null;
try { discoverKept = JSON.parse(sessionStorage.getItem('bookhub-discover')) || null; } catch (err) { /* private browsing */ }
function keepDiscover(change) {
  discoverKept = Object.assign(discoverKept || { sent: [] }, change);
  try { sessionStorage.setItem('bookhub-discover', JSON.stringify(discoverKept)); } catch (err) { /* too big, or private browsing */ }
}
addEventListener('scroll', debounce(() => { if (discoverKept && location.hash.startsWith('#/discover')) keepDiscover({ scroll: scrollY }); }, 200), { passive: true });

// Ask for it (Discover): asks the hub for a book by name. The hub looks for the best shared copy there and then; the
// answer replaces the button, said in words. onDone runs after any answer, so the list of requests can be drawn again.
function askFor(book, onDone, onPick) {
  const box = el('div', { class: 'stack gap6 ask', role: 'status' });
  const say = (cls, ...words) => fill(box, el('div', { class: 'small ' + cls }, words));
  const pickLink = () => (onPick ? el('button', { class: 'linkish', type: 'button', text: 'Pick a copy yourself', 'aria-label': 'Pick a copy of ' + book.title + ' yourself', onclick: () => onPick(book) }) : null);
  function settled(request, already) {
    if (request.state === 'sent') say('ok', 'A copy is downloading. ', el('a', { href: '#/downloads', text: 'See it in Downloads' }));
    else if (request.state === 'arrived') say('ok', 'It has arrived in the library.');
    else fill(box, el('div', { class: 'small' }, already ? 'Asked for by ' + request.by + '. ' : '', 'Nobody is sharing it right now. The hub looks again every day' + (request.tries_left ? ' for ' + plural(request.tries_left, 'more day') : '') + '.'), pickLink());
  }
  if (book.library_id) say('ok', el('a', { href: '#/book/' + book.library_id, text: 'In the library' }));
  else if (book.request) settled(Object.assign({ tries_left: 0 }, book.request), true);
  else if (!canRequest()) say('dim', 'Not in the library');
  else if (!appState.discover_configured) say('dim', 'Asking for books is not set up yet.');
  else {
    const button = el('button', { class: 'btn sm pri', type: 'button', text: 'Ask for it', 'aria-label': 'Ask for ' + book.title, onclick: async () => {
      button.disabled = true; button.textContent = 'Looking for a copy…';
      try {
        const got = await api('POST', '/api/discover/request', { title: book.title, author: book.author, year: book.year, cover: book.cover });
        if (got.library_id) say('ok', el('a', { href: '#/book/' + got.library_id, text: 'Already in the library' }));
        else {
          settled(got.request, got.already);
          if (got.request.state === 'sent' && !got.already) { Tracker.follow('book', got.request.release); toast('Found a copy of ' + book.title + '. It is on its way.'); }
          if (got.note) box.append(el('div', { class: 'small warn', text: got.note }));
        }
        if (onDone) onDone();
      } catch (err) { button.disabled = false; button.textContent = 'Ask for it'; oops(err); }
    } });
    fill(box, button, pickLink());
  }
  return box;
}
// A book as a catalogue has it: its cover, who wrote it and when, what readers gave it, a few lines about it.
function catalogueCard(book, onDone, onPick) {
  const facts = [book.rating ? book.rating.toFixed(1) + ' stars' : '', book.pages ? book.pages + ' pages' : ''].filter(Boolean).join(' · ');
  return el('div', { class: 'book found' },
    el('div', { class: 'cover' + (book.cover ? ' has-img' : '') + titleSize(book.title), title: book.title,
        style: '--cv:' + coverColor(book.title) + (book.cover ? ';background-image:url(/api/covers/preview?' + qs({ url: book.cover }) + ')' : '') },
      el('span', { class: 't', text: book.cover ? '' : book.title })),
    el('div', { class: 'card-title', title: book.title, text: book.title }),
    el('div', { class: 'small dim card-line', title: book.author, text: [book.author, book.year].filter(Boolean).join(' · ') }),
    el('div', { class: 'small dim card-line', text: facts }),
    book.about ? el('div', { class: 'small card-about', title: book.about, text: book.about }) : null,
    el('div', { class: 'card-foot' }, askFor(book, onDone, onPick)));
}

async function pageDiscover(prefill) {
  // Read before anything else: arriving here scrolls to the top, which would soon be noted as where it was.
  const backTo = discoverKept ? discoverKept.scroll || 0 : 0;
  const results = el('div', { class: 'stack' });
  // Manga and webcomics followed chapter by chapter (Webtoon and the like) are found here too.
  const sites = el('section', { class: 'stack', hidden: true, 'aria-label': 'Series on reading sites' });
  const withSites = appState.series && canRequest();
  // A search asks one place, never both: the torrent sites (books and novels) or the reading sites (manga and
  // webcomics). Which one is remembered on this device, per profile. With no book search set up, the reading
  // sites are all there is to ask, so there is nothing to choose.
  const scopeKey = 'bookhub-discover-where-' + (appState.me && appState.me.id ? appState.me.id : 'guest');
  const onlySites = withSites && !appState.discover_configured;
  let useSites = onlySites;
  if (withSites && !onlySites) try { useSites = localStorage.getItem(scopeKey) === 'sites'; } catch (err) { /* private browsing */ }
  const scope = el('div', { class: 'tabs sm', role: 'radiogroup', 'aria-label': 'Where to search' });
  const drawScope = () => fill(scope, ...[[false, 'Books and novels'], [true, 'Manga and webcomic sites']].map(([on, label]) =>
    el('button', { type: 'button', role: 'radio', 'aria-checked': String(useSites === on), text: label, onclick: () => setScope(on, true) })));
  // remember: the person chose it themselves, rather than a Find button choosing the place for one search
  function setScope(on, remember) {
    useSites = withSites && (on || onlySites);
    if (remember) try { localStorage.setItem(scopeKey, useSites ? 'sites' : 'torrents'); } catch (err) { /* private browsing */ }
    drawScope();
  }
  drawScope();
  const searchBox = el('input', { type: 'search', value: prefill ? decodeURIComponent(prefill) : '' });
  const sitesHead = () => el('h2', { text: 'Series on reading sites' });
  const drawSites = (data) => fill(sites, sitesHead(),
    el('p', { class: 'small dim', text: 'Follow one to keep every chapter on the server; new chapters arrive by themselves.' }), ...seriesHits(data));
  let asked = 0;  // an answer to an earlier search is dropped, so a slow site cannot draw over a newer search
  async function search() {
    const query = searchBox.value.trim();
    if (!query) return;
    const mine = ++asked;
    keepDiscover({ q: query, where: useSites ? 'sites' : 'torrents', data: null, dataFor: '', books: null, sites: null, sent: [], scroll: 0, at: Date.now() });
    if (useSites) {
      fill(results);
      sites.hidden = false;
      if (query.length < 2) { fill(sites, sitesHead(), el('p', { class: 'dim', role: 'status', text: 'Type two letters or more to search the reading sites.' })); return; }
      fill(sites, sitesHead(), el('p', { class: 'dim', role: 'status', text: 'Searching the reading sites…' }));
      try {
        const data = await api('GET', '/api/series/search?' + qs({ q: query }));
        if (mine !== asked) return;
        drawSites(data);
        keepDiscover({ sites: data });
      } catch (err) { if (mine === asked) fill(sites, sitesHead(), el('p', { class: 'bad', role: 'status', text: err.message })); }
      return;
    }
    sites.hidden = true;
    fill(sites);
    fill(releases);
    fill(results, el('p', { class: 'dim', role: 'status', text: 'Looking the book up…' }));
    try {
      const data = await api('GET', '/api/discover/books?' + qs({ q: query }));
      if (mine !== asked) return;
      keepDiscover({ books: data });
      drawBooks(data, query);
    } catch (err) {
      if (mine !== asked || err instanceof Stale) return;
      // no catalogue to ask (lookups are switched off, or it is away): the download sites are asked for the words instead
      const canAsk = canRequest() && appState.discover_configured;
      fill(results, el('p', { class: 'small dim', role: 'status', text: err.message + (canAsk ? ' Asking the download sites for these words instead.' : '') }));
      if (canAsk) searchReleases(query);
    }
  }
  // The copies being shared for some words: the list a book used to be picked from, still there for when the hub's own
  // pick is not the one wanted, or the catalogue does not know the book.
  const releases = el('div', { class: 'stack', id: 'discover-releases' });
  let askedSites = 0;
  async function searchReleases(query) {
    const mine = ++askedSites;
    const stop = searchProgress(releases, query, { typical: 20, what: 'Asking the download sites' });
    releases.scrollIntoView({ block: 'nearest' });
    try {
      const data = await api('GET', '/api/discover/search?' + qs({ q: query })).finally(stop);
      if (mine !== askedSites) return;
      keepDiscover({ data, dataFor: query });
      drawResults(data, query);
    } catch (err) { if (mine === askedSites && !(err instanceof Stale)) fill(releases, el('p', { class: 'bad', role: 'status', text: err.message })); }
  }
  const pickCopy = (book) => searchReleases(findQuery(book));
  function drawBooks(data, query) {
    const byHand = canRequest() && appState.discover_configured ? el('p', { class: 'small' }, data.books.length ? 'Not here, or after one particular copy? ' : '',
      el('button', { class: 'linkish', type: 'button', text: 'Search the download sites for "' + query + '"', onclick: () => searchReleases(query) })) : null;
    if (!data.books.length) { fill(results, el('p', { class: 'dim', role: 'status', text: data.source + ' knows no book by those words. Try the title alone, or the author.' }), byHand); return; }
    fill(results, el('p', { class: 'small dim', role: 'status', text: plural(data.books.length, 'book') + ' from ' + data.source + '. Ask for one and the hub finds a copy.' }),
      el('div', { class: 'shelf' }, data.books.map((book) => catalogueCard(book, () => loadQueue().catch(oops), canRequest() && appState.discover_configured ? pickCopy : null))), byHand);
  }
  function drawResults(data, query) {
    const title = el('h3', { text: 'Copies being shared' + (query ? ' for "' + query + '"' : '') });
    if (!data.results.length) { fill(releases, title, el('p', { class: 'dim', role: 'status', text: 'Nobody is sharing a copy under those words. Try fewer words' + (isAdmin() ? ', or check your indexers in Prowlarr.' : '.') })); return; }
    fill(releases, title, el('p', { class: 'small dim', role: 'status', text: plural(data.results.length, 'copy', 'copies') }),
      el('div', { class: 'scroll' }, foldTable(el('table', { style: 'min-width:720px' },
        el('thead', {}, el('tr', {}, ['Title', 'Format', 'Size', 'Indexer', 'Seeders', 'Action'].map((heading, index) => el('th',
            { scope: 'col', class: index === 2 || index === 4 ? 'num' : '', text: heading })))),
        el('tbody', {}, data.results.map((result) => {
          const already = (discoverKept && discoverKept.sent || []).includes(result.guid);
          const btn = el('button', { class: 'btn pri', type: 'button', disabled: already, text: already ? 'Sent' : result.format === 'PDF' ? 'Get (PDF)' : 'Download', onclick: async () => {
            btn.disabled = true;
            try {
              await api('POST', '/api/discover/grab', { guid: result.guid, indexer_id: result.indexer_id, title: result.title, indexer: result.indexer });
              btn.textContent = 'Sent';
              keepDiscover({ sent: (discoverKept.sent || []).concat(result.guid) });
              Tracker.follow('book', result.title);
              toast('On its way. Follow it in the corner, or in Downloads.');
              loadQueue();
            } catch (err) { btn.disabled = false; oops(err); }
          } });
          return el('tr', {}, el('th', { scope: 'row', class: 'plain', text: result.title }), el('td', { text: result.format || '?' }), el('td', { class: 'num', text: fileSize(result.size) }),
            el('td', { text: result.indexer }), el('td', { class: 'num', text: result.seeders === null || result.seeders === undefined ? '–' : result.seeders }),
            el('td', {}, result.library_id ? el('a', { class: 'ok', href: '#/book/' + result.library_id, text: 'In library' }) : btn));
        }))))));
  }

  // Requests: every book the family has asked for and where it stands, then what arrived lately.
  const queue = el('section', { class: 'panel cut', 'aria-label': 'Requests' });
  const STATE_SAID = { looking: 'Being looked for', sent: 'Downloading', arrived: 'In the library', gave_up: 'Not found' };
  async function loadQueue() {
    const [asks, data] = await Promise.all([api('GET', '/api/discover/requests'), api('GET', '/api/discover/queue')]);
    const act = (request, method, path, done) => async (event) => {
      event.target.disabled = true;
      try { await api(method, '/api/discover/requests/' + request.id + path); if (done) toast(done); } catch (err) { oops(err); }
      loadQueue().catch(oops);
    };
    const line = (request) => {
      const detail = request.state === 'looking' ? (request.looks ? 'looked ' + plural(request.looks, 'time') + ', again within a day' : 'first look within the minute')
        : request.state === 'gave_up' ? 'nobody shared it in two weeks' : '';
      const mayChange = request.mine || isAdmin();
      return el('div', { class: 'row between' },
        el('div', { class: 'stack gap4 grow' },
          request.library_id ? el('a', { class: 'ink', href: '#/book/' + request.library_id, text: request.title }) : el('strong', { class: 'wrap', text: request.title }),
          el('span', { class: 'small dim', text: [request.author, 'asked for by ' + request.by, ago(request.created).toLowerCase()].filter(Boolean).join(' · ') })),
        el('div', { class: 'row gap8' },
          el('span', { class: 'small ' + (request.state === 'arrived' || request.state === 'sent' ? 'ok' : request.state === 'gave_up' ? 'warn' : '') },
            STATE_SAID[request.state] || request.state, detail ? el('span', { class: 'dim', text: ' · ' + detail }) : null),
          request.state === 'sent' ? el('a', { class: 'small', href: '#/downloads', text: 'See the download' }) : null,
          mayChange && canRequest() && (request.state === 'gave_up' || request.state === 'sent') ? el('button', { class: 'btn sm', type: 'button', text: 'Look again',
            'aria-label': 'Look again for ' + request.title, title: request.state === 'sent' ? 'For a download that never came' : '', onclick: act(request, 'POST', '/again') }) : null,
          mayChange && request.state !== 'arrived' ? el('button', { class: 'linkish', type: 'button', text: 'Cancel', 'aria-label': 'Cancel the request for ' + request.title,
            onclick: act(request, 'DELETE', '', 'Request taken away.') }) : null,
          mayChange && request.state === 'arrived' ? el('button', { class: 'linkish', type: 'button', text: 'Clear', 'aria-label': 'Clear ' + request.title + ' from the list',
            onclick: act(request, 'DELETE', '') }) : null));
    };
    const open = asks.requests.filter((request) => request.state !== 'arrived'), done = asks.requests.filter((request) => request.state === 'arrived');
    fill(queue, head('Requests', el('a', { class: 'btn sm', href: '#/downloads', text: 'See every download' })),
      open.length ? el('div', { class: 'list' }, open.map(line))
        : el('p', { class: 'small dim', text: 'Nothing is being looked for. Search for a book above and press Ask for it; anything the family asks for shows here.' }),
      done.length ? [el('h3', { text: 'Arrived' }), el('div', { class: 'list' }, done.slice(0, 6).map(line))] : null,
      data.imported.length ? el('details', { class: 'lib-more' }, el('summary', { text: 'Files added to the library lately' }),
        el('div', { class: 'list' }, data.imported.slice(0, 6).map((file) => el('div', { class: 'row between' },
          el('span', { text: file.name }), el('span', { class: 'small ok', text: ago(file.at) }))))) : null);
  }

  // Popular with readers at large (Hardcover's most active books, a series once): something to ask for with no search.
  const popularBox = el('section', { class: 'panel cut', 'aria-label': 'Popular with readers', hidden: true });
  api('GET', '/api/discover/popular').then((data) => {
    const fresh = data.books.filter((book) => !book.library_id).slice(0, 8);
    popularBox.hidden = !fresh.length;
    fill(popularBox, head('Popular with readers'), el('p', { class: 'small dim', text: 'What Hardcover\'s readers are reading most that the library does not have.' }),
      el('div', { class: 'shelf' }, fresh.map((book) => catalogueCard(book, () => loadQueue().catch(oops), null))));
  }).catch(() => { /* a nicety */ });

  // Unread books already in the library, closest to what this person has enjoyed first.
  const likeBox = el('section', { class: 'panel cut' });
  function loadLike() {
    return api('GET', '/api/books?filter=foryou').then((data) => {
      let body;
      if (!data.taste.ready) body = el('p', { class: 'small dim', text: 'Finish or rate ' + plural(data.taste.need - data.taste.have,
          'more book') + ' and this fills with unread books like the ones you enjoyed. You have ' + data.taste.have + ' so far.' });
      else if (!data.books.length) body = el('p', { class: 'small dim', text: 'Nothing unread in the library resembles what you have enjoyed yet. Tags help: see Admin, Books, Tidy tags.' });
      else body = el('div', { class: 'shelf' }, data.books.slice(0, 12).map((book) => bookCard(book, () => loadLike().catch(oops))));
      fill(likeBox, head("In the library: similar to what I've read"),
        el('p', { class: 'small dim', text: 'Books you have not started, closest to the ones you finished or rated well first.' }), body);
    });
  }
  loadLike().catch(oops);

  // Authors this person likes (suggested more, and looked for first) or does not (never suggested). Only theirs.
  const authorBox = el('section', { class: 'panel cut stack' });
  const authorIn = el('input', { type: 'text', list: 'known-authors', placeholder: 'An author' });
  const known = el('datalist', { id: 'known-authors' });
  async function setAuthor(author, how) {
    await api('POST', '/api/me/authors', { author, how });
    drawAuthors().catch(oops);
    loadLike().catch(oops);
    api('GET', '/api/recommendations').then(drawRecs).catch(() => {});
  }
  async function drawAuthors() {
    const data = await api('GET', '/api/me/authors');
    fill(known, data.known.map((author) => el('option', { value: author })));
    const chips = (list, how, word) => list.length ? el('div', { class: 'terms' }, list.map((entry) => el('span', { class: 'term', role: 'listitem' },
      el('span', { class: 'sign', 'aria-hidden': 'true', text: how === 'like' ? '+' : '−' }), el('span', { class: 'val', text: entry }),
      el('button', { class: 'x', type: 'button', text: '×', 'aria-label': 'Take ' + entry + ' off the authors you ' + word, onclick: () => setAuthor(entry, 'none').catch(oops) }))))
      : el('p', { class: 'small dim', style: 'margin:0', text: 'None yet.' });
    const add = (how) => (event) => { event.preventDefault(); const author = authorIn.value.trim(); if (!author) return; authorIn.value = ''; setAuthor(author, how).catch(oops); };
    fill(authorBox, head('Authors for my suggestions'),
      el('p', { class: 'small dim',
          text: 'Authors you like are suggested more and looked for first when suggesting books the library lacks. Authors you do not like are never suggested. Only you see these lists.' }),
      el('form', { class: 'row end', onsubmit: add('like') }, field('Author', authorIn, 'wide'), known,
        el('button', { class: 'btn', type: 'submit', text: 'I like them' }),
        el('button', { class: 'btn', type: 'button', text: "I don't like them", onclick: add('dislike') })),
      el('div', { class: 'cols' },
        el('div', { class: 'stack gap6' }, el('h3', { text: 'I like' }), chips(data.like, 'like', 'like')),
        el('div', { class: 'stack gap6' }, el('h3', { text: "I don't like" }), chips(data.dislike, 'dislike', 'do not like'))));
  }
  drawAuthors().catch(oops);

  // Manga and manhwa to try, from AniList readers' recommendations for the series this person enjoyed.
  const mangaBox = el('section', { class: 'panel cut' });
  function drawManga(data) {
    const again = el('button', { class: 'btn', type: 'button', text: 'Look again', onclick: () => { again.disabled = true; again.textContent = 'Asking AniList…'; loadManga(true); } });
    let body;
    if (!data.on) body = el('p', { class: 'small dim', text: 'These come from AniList, and looking things up outside is switched off under Connections.' });
    else if (!data.liked) body = el('p', { class: 'small dim', text: 'Rate a manga or manhwa (or read a good way into one you follow) and readers\' recommendations from AniList appear here.' });
    else if (!data.books.length) body = el('p', { class: 'small dim',
        text: data.waiting ? 'Asking AniList about the series you enjoyed; press Look again in a minute.' : 'Nothing new to suggest from what you have enjoyed so far.' });
    else body = el('div', { class: 'shelf' }, data.books.map((book) => el('div', { class: 'book' },
      el('div', { class: 'cover' + (book.cover ? ' has-img' : '') + titleSize(book.title),
          style: '--cv:' + coverColor(book.title) + (book.cover ? ';background-image:url(/api/covers/preview?' + qs({ url: book.cover }) + ')' : '') },
        el('span', { class: 'fmt', text: book.kind }), el('span', { class: 't', style: 'text-decoration:none', text: book.cover ? '' : book.title })),
      el('div', { class: 'card-title', title: book.title, text: book.title }),
      el('div', { class: 'small dim card-line', text: [book.status, book.score ? book.score + '% liked' : ''].filter(Boolean).join(' · ') }),
      el('div', { class: 'card-tags', title: book.tags.concat(book.genres).join(' · ') }, el('span', { class: 'lab',
          text: (book.matched.length ? book.matched : book.genres).slice(0, 3).join(' · ') })),
      el('div', { class: 'small card-line', title: book.reason, text: book.reason }),
      el('div', { class: 'card-foot' },
        data.series && canRequest() ? el('button', { class: 'btn sm pri', type: 'button', 'aria-label': 'Find ' + book.title + ' on the reading sites', text: 'Find on reading sites',
          onclick: () => { searchBox.value = book.title; setScope(true, false); search(); window.scrollTo(0, 0); } }) : null,
        el('div', { class: 'row gap6' },
          book.link ? el('a', { class: 'small', href: book.link, target: '_blank', rel: 'noopener noreferrer', text: 'On AniList' }) : null,
          el('button', { class: 'btn sm', type: 'button', 'aria-label': 'Not for me: ' + book.title, text: 'Not for me',
            onclick: () => api('POST', '/api/recommendations/manga/dismiss', { id: book.id }).then(() => loadManga(false)).catch(oops) }))))));
    fill(mangaBox, head('Manga and manhwa you might like', data.on && data.liked ? again : null),
      el('p', { class: 'small dim', text: 'What AniList readers recommend after the series you rated or have read a good way into, best match first. Only series titles are sent to AniList.' }),
      data.error ? el('p', { class: 'small warn', role: 'status', text: data.error }) : null, body);
  }
  function loadManga(look) {
    return api('GET', '/api/recommendations/manga' + (look ? '?look=1' : '')).then((data) => {
      drawManga(data);
      // A few liked series are asked about at a time; keep going while some are still to ask about.
      if (data.on && data.waiting && data.asked && !data.error && document.body.contains(mangaBox)) setTimeout(() => loadManga(true), 4000);
    }).catch(oops);
  }
  loadManga(true);

  // Books the library does not have, picked once a week from what this person has enjoyed.
  const recBox = el('section', { class: 'panel cut' });
  function drawRecs(data) {
    const top = head('Suggested for you this week', data.ready && data.on ? el('button', { class: 'btn', type: 'button',
        text: 'Suggest again', onclick: (event) => { event.target.disabled = true; event.target.textContent = 'Asking Open Library…'; api('POST',
        '/api/recommendations/refresh').then(drawRecs).catch((err) => { oops(err); drawRecs(data); }); } }) : null);
    let body;
    if (!data.ready) body = el('p', { class: 'small dim', text: 'Finish or rate ' + plural(data.need - data.have,
        'more book') + ' and Family Hub will suggest books the library does not have yet. You have ' + data.have + ' so far.' });
    else if (!data.on) body = el('p', { class: 'small dim', text: 'Suggestions come from Open Library, and looking things up outside is switched off under Connections.' });
    else if (!data.books.length) body = el('p', { class: 'small dim',
        text: data.updated ? 'Nothing new this week. Rating more books gives Family Hub more to go on.' : 'Your first suggestions arrive within the hour, or press Suggest again.' });
    else body = el('div', { class: 'shelf' }, data.books.map((book) => el('div', { class: 'book' },
      el('div', { class: 'cover' + (book.cover_id ? ' has-img' : '') + titleSize(book.title),
          style: '--cv:' + coverColor(book.title) + (book.cover_id ? ';background-image:url(/api/covers/preview?' + qs({ url: 'https://covers.openlibrary.org/b/id/' + book.cover_id + '-M.jpg' }) + ')' : '') },
        el('span', { class: 'fmt', text: 'Not in library' }), el('span', { class: 't', style: 'text-decoration:none', text: book.title })),
      el('div', { class: 'small dim', text: book.author + (book.year ? ' · ' + book.year : '') }),
      el('div', { class: 'small', text: book.reason }),
      canRequest() ? askFor({ title: book.title, author: book.author, year: book.year, cover: book.cover_id ? 'https://covers.openlibrary.org/b/id/' + book.cover_id + '-M.jpg' : '' },
        () => loadQueue().catch(oops), appState.discover_configured ? (picked) => { searchBox.value = findQuery(picked); setScope(false, false); window.scrollTo(0, 0); searchReleases(findQuery(picked)); } : null) : null,
      el('button', { class: 'btn', type: 'button', 'aria-label': 'Not for me: ' + book.title, text: 'Not for me', onclick: () => api('POST',
          '/api/recommendations/dismiss', { key: book.key }).then(() => api('GET', '/api/recommendations')).then(drawRecs).catch(oops) }),
      book.author ? el('button', { class: 'btn sm', type: 'button', 'aria-label': 'No more books by ' + book.author,
          text: 'Not this author', onclick: () => setAuthor(book.author.split(' & ')[0], 'dislike').catch(oops) }) : null)));
    fill(recBox, top,
      el('p', { class: 'small dim',
          text: 'Books the library does not have, by authors and on subjects you have rated highly. A new list is made each week' + (data.updated ? '; this one is from ' + niceDate(data.updated) + '.' : '.') }),
          body);
  }

  const simBox = el('div', { class: 'stack' });
  const read = (await api('GET', '/api/books?filter=read')).books;
  let pick = read[0];
  async function drawSimilar() {
    if (!pick) { fill(simBox, el('p', { class: 'small dim', text: 'Finish a book and it will appear here.' })); return; }
    const data = await api('GET', '/api/similar-by-key?' + qs({ key: pick.key }));
    fill(simBox, el('div', { class: 'row', role: 'group', 'aria-label': "Books you've read" }, read.slice(0, 12).map((book) =>
      el('button', { class: 'chip', type: 'button', 'aria-pressed': String(book.key === pick.key), text: book.title, onclick: () => { pick = book; drawSimilar().catch(oops); } }))),
      similarList('Like ' + pick.title, data.books.filter((book) => !book.already_read)));
  }

  const watchBox = el('div', { class: 'stack' }), newBox = el('div', { class: 'stack' });
  const wKind = el('select', {}, el('option', { value: 'author', text: 'Author' }), el('option', { value: 'tag', text: 'Genre or tag' }));
  const wValue = el('input', { type: 'text' });
  async function loadWatch(refresh) {
    const [watching, news] = await Promise.all([api('GET', '/api/watch'), api('GET', '/api/discover/new' + (refresh ? '?refresh=1' : ''))]);
    fill(watchBox, watching.watch.length ? el('div', { class: 'list' }, watching.watch.map((watched) => el('div', { class: 'row between' },
      el('span', {}, el('strong', { text: watched.value }), el('span', { class: 'small dim', text: watched.kind === 'author' ? ' · author' : ' · tag' })),
      el('button', { class: 'btn', type: 'button', text: 'Stop following', 'aria-label': 'Stop following ' + watched.value,
          onclick: () => api('DELETE', '/api/watch/' + watched.id).then(() => loadWatch(true)).catch(oops) }))))
      : el('p', { class: 'small dim', text: 'Follow an author or a tag to get suggestions here.' }));
    fill(newBox, news.items.length ? el('div', { class: 'list' }, news.items.slice(0, 12).map((item) => el('div', { class: 'row between' },
      el('div', {}, el('strong', { text: item.title }), el('div', { class: 'small dim', text: item.reason + (item.author && !item.release ? ' · ' + item.author : '') })),
      item.in_library ? el('a', { class: 'btn', href: '#/book/' + item.id, text: 'Open in library' })
        : (canRequest() ? el('button', { class: 'btn pri', type: 'button', text: 'Find it',
            onclick: () => { searchBox.value = item.release ? item.title : item.title + ' ' + item.author; setScope(false, false); search(); window.scrollTo(0,
            0); } }) : null))))
      : el('p', { class: 'small dim', text: 'Nothing new right now.' }));
  }

  if (!appState.discover_configured) {
    searchBox.setAttribute('aria-describedby', 'discover-off');
  }
  setMain(
    pageHead('Discover', canRequest() ? 'Look a book up, ask for it, and the hub finds a copy. Follow authors and tags for more.'
      : 'What to read next: books like the ones you enjoyed, and the authors and tags you follow.'),
    canRequest() ? el('section', { class: 'panel cut' }, head('Find a book'),
      appState.discover_configured ? null : el('p', { class: 'small dim', id: 'discover-off' }, 'Books can be looked up, but not asked for: downloading is not set up yet. ', isAdmin() ? el('a',
          { href: '#/admin',
          text: 'Add the Prowlarr address and API key under Admin, Hub, Connections.' }) : 'An admin can switch it on.'),
      withSites && !onlySites ? scope : null,
      // With nothing to search, the box and button say so rather than failing when pressed (reading sites still work without it).
      el('form', { class: 'row end', onsubmit: (event) => { event.preventDefault(); search(); } }, field('Title or author', searchBox, 'wide'),
        el('button', { class: 'btn pri', type: 'submit', text: 'Search',
          'aria-describedby': appState.discover_configured ? null : 'discover-off' })),
      sites, results, releases) : el('p', { class: 'dim', text: 'This profile can browse suggestions but cannot download new books. Ask an admin to find one for you.' }),
    canRequest() ? queue : null,
    canRequest() ? popularBox : null,
    likeBox, authorBox, recBox, mangaBox,
    el('section', { class: 'panel cut' }, head("Similar to books you've read"), el('p', { class: 'small dim', text: 'Matches share tags or an author with the book you pick.' }), simBox),
    el('section', { class: 'panel cut' }, head('New for you', el('button', { class: 'btn', type: 'button', text: 'Check again', onclick: () => loadWatch(true).catch(oops) })), newBox),
    el('section', { class: 'panel cut' }, head('Your watchlist'), watchBox,
      el('form', { class: 'row end', onsubmit: async (event) => { event.preventDefault(); try { await api('POST', '/api/watch',
          { kind: wKind.value, value: wValue.value }); wValue.value = ''; loadWatch(true); } catch (err) { oops(err); } } },
        field('Follow', wKind), field('Name', wValue), el('button', { class: 'btn', type: 'submit', text: 'Follow' }))));
  drawSimilar().catch(oops);
  api('GET', '/api/recommendations').then(drawRecs).catch(oops);
  loadWatch().catch(oops);
  if (canRequest()) {
    loadQueue().catch(oops);
    if (prefill) { setScope(false, false); search(); }  // every link that brings a search here is after a book
    else if (discoverKept && discoverKept.q && Date.now() - (discoverKept.at || 0) < DISCOVER_KEEP_MS) {
      // Back on Discover: the last search as it was, in the place it was made, without asking the sites again.
      searchBox.value = discoverKept.q;
      if (discoverKept.where) setScope(discoverKept.where === 'sites', false);
      if (discoverKept.books && !useSites) drawBooks(discoverKept.books, discoverKept.q);
      if (discoverKept.data && !useSites) drawResults(discoverKept.data, discoverKept.dataFor);
      if (discoverKept.sites && useSites) { sites.hidden = false; drawSites(discoverKept.sites); }
      requestAnimationFrame(() => { scrollTo(0, backTo); keepDiscover({ scroll: backTo }); });
    }
  }
}
