/**
 * Tree Style Tabs — service worker.
 *
 * Owns two pieces of state that Chrome itself does not store:
 *   parents[tabId]   -> parent tab id
 *   collapsed[tabId] -> true when a subtree is folded in the panel
 *
 * Everything else (titles, order, favicons) is read live from chrome.tabs.
 * The real tab strip is kept in depth-first tree order so that the sidebar
 * and the native strip never disagree about where a tab lives.
 */

const SESSION = chrome.storage.session;

const state = { parents: {}, collapsed: {} };
let hydrating = null;
let saveTimer = null;

// Depth counter. While > 0 we are the ones moving tabs, so onMoved is ignored.
let internalOps = 0;

/* ------------------------------------------------------------------ state */

function hydrate() {
  if (!hydrating) {
    hydrating = SESSION.get(['parents', 'collapsed']).then((got) => {
      state.parents = got.parents || {};
      state.collapsed = got.collapsed || {};
    });
  }
  return hydrating;
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    SESSION.set({ parents: state.parents, collapsed: state.collapsed });
  }, 120);
}

function getParent(id) {
  const v = state.parents[id];
  return typeof v === 'number' ? v : null;
}

function setParent(id, parentId) {
  if (parentId == null) delete state.parents[id];
  else state.parents[id] = parentId;
  persist();
}

function forget(id) {
  delete state.parents[id];
  delete state.collapsed[id];
  persist();
}

/* ------------------------------------------------------------------- model */

/**
 * Read the window and resolve it into a clean tree.
 * Parent links that point at a missing tab, a pinned tab, a tab in another
 * window, or that form a cycle are dropped rather than trusted.
 */
async function getModel(windowId) {
  await hydrate();
  const tabs = (await chrome.tabs.query({ windowId })).sort((a, b) => a.index - b.index);
  const byId = new Map(tabs.map((t) => [t.id, t]));

  const parentOf = new Map();
  for (const t of tabs) {
    let p = getParent(t.id);
    if (p == null || !byId.has(p) || t.pinned || byId.get(p).pinned) p = null;
    parentOf.set(t.id, p);
  }

  for (const t of tabs) {
    const seen = new Set([t.id]);
    let p = parentOf.get(t.id);
    while (p != null) {
      if (seen.has(p)) { parentOf.set(t.id, null); break; }
      seen.add(p);
      p = parentOf.get(p) ?? null;
    }
  }

  const children = new Map(tabs.map((t) => [t.id, []]));
  const roots = [];
  const pinned = [];
  for (const t of tabs) {
    if (t.pinned) { pinned.push(t.id); continue; }
    const p = parentOf.get(t.id);
    if (p == null) roots.push(t.id);
    else children.get(p).push(t.id);
  }

  return { windowId, tabs, byId, parentOf, children, roots, pinned };
}

function descendants(model, id, out = []) {
  for (const c of model.children.get(id) || []) {
    out.push(c);
    descendants(model, c, out);
  }
  return out;
}

function ancestors(model, id) {
  const out = [];
  let p = model.parentOf.get(id);
  while (p != null) { out.push(p); p = model.parentOf.get(p) ?? null; }
  return out;
}

/** Depth-first order: pinned tabs first, then each root followed by its subtree. */
function flatten(model) {
  const out = [];
  for (const id of model.pinned) out.push({ id, level: 0, pinned: true });
  const walk = (id, level) => {
    out.push({ id, level, pinned: false });
    for (const c of model.children.get(id)) walk(c, level + 1);
  };
  for (const r of model.roots) walk(r, 0);
  return out;
}

/**
 * Rewrite the native tab strip so its order matches the tree.
 * Moves are simulated locally first so we only issue the moves that
 * actually change something.
 */
async function applyOrder(model) {
  const desired = flatten(model).map((n) => n.id);
  const current = model.tabs.map((t) => t.id);
  internalOps++;
  try {
    for (let i = 0; i < desired.length; i++) {
      const id = desired[i];
      const at = current.indexOf(id);
      if (at === i || at === -1) continue;
      current.splice(at, 1);
      current.splice(i, 0, id);
      try {
        await chrome.tabs.move(id, { index: i });
      } catch (e) {
        // Tab closed mid-flight, or user is dragging it right now. Skip it.
      }
    }
  } finally {
    internalOps--;
  }
}

function notify(windowId) {
  chrome.runtime.sendMessage({ type: 'tree-changed', windowId }).catch(() => {});
}

/* ------------------------------------------------------------------ events */

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  SESSION.set({ parents: {}, collapsed: {} });
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'toggle-panel') return;
  const win = await chrome.windows.getCurrent();
  chrome.sidePanel.open({ windowId: win.id }).catch(() => {});
});

chrome.tabs.onCreated.addListener(async (tab) => {
  await hydrate();

  let parentId = null;
  if (tab.openerTabId != null && !tab.pinned) {
    try {
      const parent = await chrome.tabs.get(tab.openerTabId);
      if (parent.windowId === tab.windowId && !parent.pinned) parentId = tab.openerTabId;
    } catch (e) { /* opener already gone */ }
  }

  if (parentId != null) {
    setParent(tab.id, parentId);
    delete state.collapsed[parentId];
    persist();
  }

  const model = await getModel(tab.windowId);

  // Chrome parks the new tab directly after its opener, which would sort it
  // ahead of children opened earlier. A new child belongs after its siblings.
  if (parentId != null) {
    const kids = model.children.get(parentId);
    const i = kids.indexOf(tab.id);
    if (i >= 0) { kids.splice(i, 1); kids.push(tab.id); }
  }

  await applyOrder(model);
  notify(tab.windowId);
});

chrome.tabs.onRemoved.addListener(async (tabId, info) => {
  await hydrate();
  if (info.isWindowClosing) { forget(tabId); return; }

  // Children rise to take the closed tab's place rather than being orphaned.
  const grandparent = getParent(tabId);
  for (const key of Object.keys(state.parents)) {
    if (state.parents[key] === tabId) {
      if (grandparent == null) delete state.parents[key];
      else state.parents[key] = grandparent;
    }
  }
  forget(tabId);

  const model = await getModel(info.windowId);
  await applyOrder(model);
  notify(info.windowId);
});

chrome.tabs.onMoved.addListener(async (tabId, info) => {
  if (internalOps > 0) return;
  // The user dragged this tab in the native strip. Honour the new position by
  // lifting the tab (and its subtree) out to the top level.
  await hydrate();
  setParent(tabId, null);
  const model = await getModel(info.windowId);
  await applyOrder(model);
  notify(info.windowId);
});

chrome.tabs.onDetached.addListener(async (tabId, info) => {
  await hydrate();
  const grandparent = getParent(tabId);
  for (const key of Object.keys(state.parents)) {
    if (state.parents[key] === tabId) {
      if (grandparent == null) delete state.parents[key];
      else state.parents[key] = grandparent;
    }
  }
  setParent(tabId, null);
  notify(info.oldWindowId);
});

chrome.tabs.onAttached.addListener(async (tabId, info) => {
  await hydrate();
  setParent(tabId, null);
  notify(info.newWindowId);
});

chrome.tabs.onReplaced.addListener(async (addedTabId, removedTabId) => {
  await hydrate();
  const p = getParent(removedTabId);
  if (p != null) state.parents[addedTabId] = p;
  for (const key of Object.keys(state.parents)) {
    if (state.parents[key] === removedTabId) state.parents[key] = addedTabId;
  }
  forget(removedTabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  const interesting = ['title', 'url', 'favIconUrl', 'status', 'audible', 'mutedInfo', 'pinned', 'discarded'];
  if (interesting.some((k) => k in changeInfo)) notify(tab.windowId);
});

chrome.tabs.onActivated.addListener((info) => notify(info.windowId));

/* ---------------------------------------------------------------- commands */

const handlers = {
  async getTree({ windowId }) {
    const model = await getModel(windowId);

    // Never let the active tab hide inside a folded subtree.
    const active = model.tabs.find((t) => t.active);
    if (active) {
      let changed = false;
      for (const a of ancestors(model, active.id)) {
        if (state.collapsed[a]) { delete state.collapsed[a]; changed = true; }
      }
      if (changed) persist();
    }

    const rows = [];
    const push = (tab, level, hasChildren, collapsed, hidden) => {
      rows.push({
        id: tab.id,
        level,
        hasChildren,
        collapsed,
        hidden,
        title: tab.title || tab.url || 'Untitled',
        url: tab.url || '',
        favIconUrl: tab.favIconUrl || '',
        active: !!tab.active,
        pinned: !!tab.pinned,
        audible: !!tab.audible,
        muted: !!(tab.mutedInfo && tab.mutedInfo.muted),
        discarded: !!tab.discarded,
        loading: tab.status === 'loading',
      });
    };

    for (const id of model.pinned) push(model.byId.get(id), 0, false, false, 0);

    const walk = (id, level) => {
      const kids = model.children.get(id);
      const folded = kids.length > 0 && !!state.collapsed[id];
      push(model.byId.get(id), level, kids.length > 0, folded, folded ? descendants(model, id).length : 0);
      if (!folded) for (const c of kids) walk(c, level + 1);
    };
    for (const r of model.roots) walk(r, 0);

    return { rows };
  },

  async toggleCollapse({ tabId, windowId }) {
    await hydrate();
    if (state.collapsed[tabId]) delete state.collapsed[tabId];
    else state.collapsed[tabId] = true;
    persist();
    notify(windowId);
  },

  async setAllCollapsed({ windowId, collapsed }) {
    const model = await getModel(windowId);
    for (const t of model.tabs) {
      const hasKids = (model.children.get(t.id) || []).length > 0;
      if (collapsed && hasKids) state.collapsed[t.id] = true;
      else delete state.collapsed[t.id];
    }
    persist();
    notify(windowId);
  },

  /** Drop handler: move tabId under parentId, positioned before beforeId. */
  async reparent({ windowId, tabId, parentId, beforeId }) {
    const model = await getModel(windowId);
    if (!model.byId.has(tabId) || model.byId.get(tabId).pinned) return;

    // Refuse to drop a tab into its own subtree — that would orphan the branch.
    if (parentId != null) {
      if (parentId === tabId) return;
      if (ancestors(model, parentId).includes(tabId)) return;
      if (!model.byId.has(parentId) || model.byId.get(parentId).pinned) parentId = null;
    }

    const from = model.parentOf.get(tabId) == null ? model.roots : model.children.get(model.parentOf.get(tabId));
    const i = from.indexOf(tabId);
    if (i >= 0) from.splice(i, 1);

    const to = parentId == null ? model.roots : model.children.get(parentId);
    let at = to.length;
    if (beforeId != null) {
      const j = to.indexOf(beforeId);
      if (j >= 0) at = j;
    }
    to.splice(at, 0, tabId);

    model.parentOf.set(tabId, parentId);
    setParent(tabId, parentId);
    if (parentId != null) delete state.collapsed[parentId];
    persist();

    await applyOrder(model);
    notify(windowId);
  },

  async closeSubtree({ windowId, tabId }) {
    const model = await getModel(windowId);
    const ids = [tabId, ...descendants(model, tabId)];
    await chrome.tabs.remove(ids);
  },

  async newChild({ windowId, tabId }) {
    await chrome.tabs.create({ windowId, openerTabId: tabId, active: true });
  },

  async subtreeToNewWindow({ windowId, tabId }) {
    const model = await getModel(windowId);
    const ids = [tabId, ...descendants(model, tabId)];
    const win = await chrome.windows.create({ tabId: ids[0] });
    if (ids.length > 1) await chrome.tabs.move(ids.slice(1), { windowId: win.id, index: -1 });
    // Rebuild the same shape in the new window.
    await hydrate();
    for (const id of ids.slice(1)) {
      const p = model.parentOf.get(id);
      if (p != null && ids.includes(p)) state.parents[id] = p;
    }
    delete state.parents[tabId];
    persist();
    const rebuilt = await getModel(win.id);
    await applyOrder(rebuilt);
    notify(win.id);
  },
};

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.cmd || !handlers[msg.cmd]) return;
  handlers[msg.cmd](msg)
    .then((r) => sendResponse(r || { ok: true }))
    .catch((e) => sendResponse({ error: String(e) }));
  return true;
});
