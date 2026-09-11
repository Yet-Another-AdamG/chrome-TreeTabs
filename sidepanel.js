'use strict';

const tree = document.getElementById('tree');
const empty = document.getElementById('empty');
const filterInput = document.getElementById('filter');
const foldBtn = document.getElementById('fold');
const menu = document.getElementById('menu');
const tpl = document.getElementById('row-tpl');

let windowId = null;
let rows = [];
let filterText = '';
let allFolded = false;
let dragId = null;

const FALLBACK_ICON =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none" ' +
    'stroke="%239aa0a6" stroke-width="1.3"><circle cx="8" cy="8" r="5.6"/>' +
    '<path d="M2.4 8h11.2M8 2.4c1.5 1.7 2.2 3.6 2.2 5.6S9.5 12 8 13.6C6.5 12 5.8 10 5.8 8S6.5 4.1 8 2.4z"/></svg>'
  );

function send(cmd, data = {}) {
  return chrome.runtime.sendMessage({ cmd, windowId, ...data }).catch(() => null);
}

/* ---------------------------------------------------------------- favicons */

function faviconFor(row) {
  const u = row.favIconUrl;
  if (u && (u.startsWith('http') || u.startsWith('data:') || u.startsWith('blob:'))) return u;
  if (row.url && row.url.startsWith('http')) {
    const url = new URL(chrome.runtime.getURL('/_favicon/'));
    url.searchParams.set('pageUrl', row.url);
    url.searchParams.set('size', '32');
    return url.toString();
  }
  return FALLBACK_ICON;
}

/* ------------------------------------------------------------------ render */

async function refresh() {
  const res = await send('getTree');
  if (!res || !res.rows) return;
  rows = res.rows;
  paint();
}

function visibleRows() {
  if (!filterText) return rows;
  const q = filterText.toLowerCase();
  return rows.filter((r) =>
    r.title.toLowerCase().includes(q) || r.url.toLowerCase().includes(q)
  );
}

function paint() {
  const scroll = tree.scrollTop;
  const list = visibleRows();
  const flat = !!filterText;

  tree.textContent = '';
  for (const r of list) {
    const li = tpl.content.firstElementChild.cloneNode(true);
    li.dataset.id = String(r.id);
    li.dataset.level = String(flat ? 0 : r.level);
    li.style.setProperty('--level', flat ? 0 : r.level);
    li.classList.toggle('active', r.active);
    li.classList.toggle('pinned', r.pinned);
    li.classList.toggle('parent', r.hasChildren && !flat);
    li.classList.toggle('folded', r.collapsed);
    li.classList.toggle('loading', r.loading);
    li.classList.toggle('discarded', r.discarded);
    li.classList.toggle('audible', r.audible || r.muted);
    li.classList.toggle('muted', r.muted);
    li.setAttribute('aria-selected', String(r.active));
    li.tabIndex = r.active ? 0 : -1;
    li.draggable = !flat;
    if (r.hasChildren) li.setAttribute('aria-expanded', String(!r.collapsed));
    li.title = r.title + (r.url ? '\n' + r.url : '');

    const icon = li.querySelector('.icon');
    icon.src = faviconFor(r);
    icon.addEventListener('error', () => { icon.src = FALLBACK_ICON; }, { once: true });

    li.querySelector('.label').textContent = r.pinned ? (r.title || 'Pinned') : r.title;
    li.querySelector('.count').textContent = r.hidden ? String(r.hidden) : '';

    tree.append(li);
  }

  empty.hidden = list.length > 0;
  tree.scrollTop = scroll;

  const act = tree.querySelector('.row.active');
  if (act && !filterText) act.scrollIntoView({ block: 'nearest' });
}

/* ----------------------------------------------------------------- clicks */

function rowIdFrom(target) {
  const li = target.closest('.row');
  return li ? Number(li.dataset.id) : null;
}

tree.addEventListener('click', async (e) => {
  const id = rowIdFrom(e.target);
  if (id == null) return;

  if (e.target.closest('.twisty')) {
    await send('toggleCollapse', { tabId: id });
    return;
  }
  if (e.target.closest('.close')) {
    chrome.tabs.remove(id).catch(() => {});
    return;
  }
  chrome.tabs.update(id, { active: true }).catch(() => {});
});

// Middle-click closes, matching the native tab strip.
tree.addEventListener('auxclick', (e) => {
  if (e.button !== 1) return;
  const id = rowIdFrom(e.target);
  if (id == null) return;
  e.preventDefault();
  chrome.tabs.remove(id).catch(() => {});
});

tree.addEventListener('mousedown', (e) => {
  if (e.button === 1) e.preventDefault(); // suppress autoscroll
});

/* ------------------------------------------------------------ drag & drop */

tree.addEventListener('dragstart', (e) => {
  const li = e.target.closest('.row');
  if (!li || li.classList.contains('pinned')) { e.preventDefault(); return; }
  dragId = Number(li.dataset.id);
  li.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/plain', String(dragId));
});

tree.addEventListener('dragend', () => {
  dragId = null;
  clearDropHints();
  tree.querySelectorAll('.dragging').forEach((n) => n.classList.remove('dragging'));
});

function clearDropHints() {
  tree.querySelectorAll('.drop-into, .drop-before, .drop-after')
    .forEach((n) => n.classList.remove('drop-into', 'drop-before', 'drop-after'));
}

/** Top quarter inserts above, bottom quarter below, the middle nests inside. */
function dropZone(li, clientY) {
  const box = li.getBoundingClientRect();
  const p = (clientY - box.top) / box.height;
  if (p < 0.28) return 'before';
  if (p > 0.72) return 'after';
  return 'into';
}

tree.addEventListener('dragover', (e) => {
  if (dragId == null) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  clearDropHints();
  const li = e.target.closest('.row');
  if (!li || li.classList.contains('pinned')) return;
  li.classList.add('drop-' + dropZone(li, e.clientY));
});

tree.addEventListener('dragleave', (e) => {
  if (!tree.contains(e.relatedTarget)) clearDropHints();
});

tree.addEventListener('drop', async (e) => {
  if (dragId == null) return;
  e.preventDefault();
  clearDropHints();

  const li = e.target.closest('.row');
  const moving = dragId;
  dragId = null;

  // Dropped on blank space below the list: send it to the top level, last.
  if (!li || li.classList.contains('pinned')) {
    await send('reparent', { tabId: moving, parentId: null, beforeId: null });
    return;
  }

  const targetId = Number(li.dataset.id);
  if (targetId === moving) return;

  const zone = dropZone(li, e.clientY);
  const target = rows.find((r) => r.id === targetId);
  if (!target) return;

  if (zone === 'into') {
    await send('reparent', { tabId: moving, parentId: targetId, beforeId: null });
    return;
  }

  // Sibling drop: adopt the target's parent, land either side of it.
  const parentId = parentOf(targetId);
  const beforeId = zone === 'before' ? targetId : nextSiblingOf(targetId);
  await send('reparent', { tabId: moving, parentId, beforeId });
});

function parentOf(id) {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const level = rows[i].level;
  if (level === 0 || rows[i].pinned) return null;
  for (let j = i - 1; j >= 0; j--) {
    if (rows[j].level < level) return rows[j].id;
  }
  return null;
}

function nextSiblingOf(id) {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const level = rows[i].level;
  for (let j = i + 1; j < rows.length; j++) {
    if (rows[j].level === level) return rows[j].id;
    if (rows[j].level < level) return null;
  }
  return null;
}

/* ----------------------------------------------------------- context menu */

const MENU_ITEMS = [
  { label: 'New child tab', run: (id) => send('newChild', { tabId: id }) },
  { label: 'Reload', run: (id) => chrome.tabs.reload(id) },
  { label: 'Duplicate', run: (id) => chrome.tabs.duplicate(id) },
  { separator: true },
  { label: 'Pin tab', run: (id, r) => chrome.tabs.update(id, { pinned: !r.pinned }),
    labelFor: (r) => (r.pinned ? 'Unpin tab' : 'Pin tab') },
  { label: 'Mute tab', run: (id, r) => chrome.tabs.update(id, { muted: !r.muted }),
    labelFor: (r) => (r.muted ? 'Unmute tab' : 'Mute tab') },
  { label: 'Unload tab', run: (id) => chrome.tabs.discard(id) },
  { separator: true },
  { label: 'Move branch to new window', run: (id) => send('subtreeToNewWindow', { tabId: id }) },
  { separator: true },
  { label: 'Close tab', run: (id) => chrome.tabs.remove(id) },
  { label: 'Close branch', run: (id) => send('closeSubtree', { tabId: id }),
    onlyParents: true },
];

function closeMenu() {
  menu.hidden = true;
  menu.textContent = '';
}

tree.addEventListener('contextmenu', (e) => {
  const id = rowIdFrom(e.target);
  if (id == null) return;
  const row = rows.find((r) => r.id === id);
  if (!row) return;
  e.preventDefault();

  menu.textContent = '';
  for (const item of MENU_ITEMS) {
    if (item.separator) { menu.append(document.createElement('hr')); continue; }
    if (item.onlyParents && !row.hasChildren) continue;
    const b = document.createElement('button');
    b.textContent = item.labelFor ? item.labelFor(row) : item.label;
    b.addEventListener('click', () => {
      closeMenu();
      Promise.resolve(item.run(id, row)).catch(() => {});
    });
    menu.append(b);
  }

  menu.hidden = false;
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  menu.style.left = Math.min(e.clientX, window.innerWidth - w - 6) + 'px';
  menu.style.top = Math.min(e.clientY, window.innerHeight - h - 6) + 'px';
});

document.addEventListener('click', (e) => {
  if (!menu.hidden && !menu.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
});
window.addEventListener('blur', closeMenu);

/* ---------------------------------------------------------------- keyboard */

// Arrows move focus without switching tabs; Enter commits. Left/Right fold and
// unfold, matching how tree views behave elsewhere in the browser.
tree.addEventListener('keydown', (e) => {
  const li = e.target.closest('.row');
  if (!li) return;
  const id = Number(li.dataset.id);
  const row = rows.find((r) => r.id === id);
  const all = [...tree.querySelectorAll('.row')];
  const i = all.indexOf(li);

  const focus = (n) => {
    if (!n) return;
    n.tabIndex = 0;
    li.tabIndex = -1;
    n.focus();
    n.scrollIntoView({ block: 'nearest' });
  };

  switch (e.key) {
    case 'ArrowDown': e.preventDefault(); focus(all[i + 1]); break;
    case 'ArrowUp': e.preventDefault(); focus(all[i - 1]); break;
    case 'Home': e.preventDefault(); focus(all[0]); break;
    case 'End': e.preventDefault(); focus(all[all.length - 1]); break;
    case 'ArrowRight':
      e.preventDefault();
      if (row && row.hasChildren && row.collapsed) send('toggleCollapse', { tabId: id });
      else focus(all[i + 1]);
      break;
    case 'ArrowLeft':
      e.preventDefault();
      if (row && row.hasChildren && !row.collapsed) send('toggleCollapse', { tabId: id });
      else {
        const p = parentOf(id);
        if (p != null) focus(tree.querySelector(`.row[data-id="${p}"]`));
      }
      break;
    case 'Enter':
    case ' ':
      e.preventDefault();
      chrome.tabs.update(id, { active: true }).catch(() => {});
      break;
    case 'Delete':
      e.preventDefault();
      focus(all[i + 1] || all[i - 1]);
      chrome.tabs.remove(id).catch(() => {});
      break;
  }
});

/* --------------------------------------------------------------- toolbar */

filterInput.addEventListener('input', () => {
  filterText = filterInput.value.trim();
  paint();
});

filterInput.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    filterInput.value = '';
    filterText = '';
    paint();
  }
  if (e.key === 'Enter') {
    const first = visibleRows()[0];
    if (first) chrome.tabs.update(first.id, { active: true }).catch(() => {});
  }
});

foldBtn.addEventListener('click', async () => {
  allFolded = !allFolded;
  foldBtn.classList.toggle('on', allFolded);
  foldBtn.title = allFolded ? 'Expand every branch' : 'Collapse every branch';
  await send('setAllCollapsed', { collapsed: allFolded });
});

document.getElementById('newtab').addEventListener('click', () => {
  chrome.tabs.create({ windowId }).catch(() => {});
});

/* ------------------------------------------------------------------- boot */

let pending = null;
chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || msg.type !== 'tree-changed') return;
  if (msg.windowId != null && msg.windowId !== windowId) return;
  clearTimeout(pending);
  pending = setTimeout(refresh, 30);
});

(async function init() {
  try {
    const win = await chrome.windows.getCurrent();
    windowId = win.id;
  } catch (e) {
    const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
    windowId = t ? t.windowId : chrome.windows.WINDOW_ID_CURRENT;
  }
  await refresh();
})();
