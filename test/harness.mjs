// Minimal in-memory stand-in for the slice of the chrome API background.js uses.

export const strip = { tabs: [], nextId: 1 };
export const events = {};

function evt(name) {
  events[name] = [];
  return {
    addListener: (f) => events[name].push(f),
    async fire(...args) { for (const f of events[name]) await f(...args); },
  };
}

function reindex() { strip.tabs.forEach((t, i) => { t.index = i; }); }

export function order() { return strip.tabs.map((t) => t.id); }

const store = {};

globalThis.chrome = {
  storage: {
    session: {
      get: async (keys) => {
        const out = {};
        for (const k of [].concat(keys)) if (k in store) out[k] = store[k];
        return out;
      },
      set: async (obj) => { Object.assign(store, obj); },
    },
  },
  tabs: {
    query: async ({ windowId }) =>
      strip.tabs.filter((t) => windowId == null || t.windowId === windowId).map((t) => ({ ...t })),
    get: async (id) => {
      const t = strip.tabs.find((x) => x.id === id);
      if (!t) throw new Error('no tab ' + id);
      return { ...t };
    },
    move: async (id, { index }) => {
      const at = strip.tabs.findIndex((t) => t.id === id);
      if (at === -1) throw new Error('no tab ' + id);
      const [t] = strip.tabs.splice(at, 1);
      strip.tabs.splice(index, 0, t);
      reindex();
    },
    remove: async (ids) => {
      for (const id of [].concat(ids)) {
        const at = strip.tabs.findIndex((t) => t.id === id);
        if (at >= 0) strip.tabs.splice(at, 1);
      }
      reindex();
    },
    create: async () => {},
    duplicate: async () => {}, reload: async () => {}, discard: async () => {}, update: async () => {},
    onCreated: evt('created'), onRemoved: evt('removed'), onMoved: evt('moved'),
    onUpdated: evt('updated'), onActivated: evt('activated'),
    onAttached: evt('attached'), onDetached: evt('detached'), onReplaced: evt('replaced'),
  },
  windows: { getCurrent: async () => ({ id: 1 }), create: async () => ({ id: 2 }) },
  runtime: {
    onMessage: { addListener: (f) => { globalThis.__msg = f; } },
    onInstalled: evt('installed'), onStartup: evt('startup'),
    sendMessage: async () => {},
    getURL: (p) => 'chrome-extension://x' + p,
  },
  commands: { onCommand: evt('command') },
  sidePanel: { setPanelBehavior: async () => {}, open: async () => {} },
};

/** Insert a tab the way Chrome would, then fire onCreated. */
export async function openTab({ pinned = false, openerTabId, windowId = 1, title } = {}) {
  const tab = {
    id: strip.nextId++, windowId, pinned, openerTabId,
    title: title || 't', url: 'https://example.com/', active: false, status: 'complete',
  };
  if (pinned) {
    strip.tabs.splice(strip.tabs.filter((t) => t.pinned).length, 0, tab);
  } else if (openerTabId != null) {
    const at = strip.tabs.findIndex((t) => t.id === openerTabId);
    strip.tabs.splice(at + 1, 0, tab);
  } else {
    strip.tabs.push(tab);
  }
  reindex();
  await chrome.tabs.onCreated.fire({ ...tab });
  return tab.id;
}

export async function closeTab(id) {
  const t = strip.tabs.find((x) => x.id === id);
  await chrome.tabs.remove(id);
  await chrome.tabs.onRemoved.fire(id, { windowId: t.windowId, isWindowClosing: false });
}

export function cmd(name, data = {}) {
  return new Promise((resolve) => globalThis.__msg({ cmd: name, windowId: 1, ...data }, {}, resolve));
}
