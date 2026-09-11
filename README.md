# Tree Style Tabs for Chrome

A tab tree in Chrome's side panel, in the spirit of [piroor/treestyletab](https://github.com/piroor/treestyletab).
Tabs you open from another tab nest underneath it, branches fold, and dragging a
tab in the sidebar re-parents it.

This is a fresh implementation, not a port. Tree Style Tab is a large Firefox
extension built on APIs Chrome doesn't have, so the parts that could carry over
are the ideas rather than the code.

## Install

1. Go to `chrome://extensions`
2. Turn on **Developer mode** (top right)
3. Click **Load unpacked** and pick this folder
4. Click the toolbar icon, or press <kbd>Alt</kbd>+<kbd>T</kbd>, to open the panel

Chrome 116 or newer.

## Using it

| Action | Result |
| --- | --- |
| Click a row | Switch to that tab |
| Click the chevron | Fold or unfold a branch; the badge counts what's hidden |
| Middle-click, or <kbd>Delete</kbd> | Close the tab |
| Drag onto a row's middle | Make it a child of that row |
| Drag onto a row's top or bottom edge | Drop it above or below as a sibling |
| Right-click | New child tab, pin, mute, unload, close branch, move branch to a new window |
| Type in the filter box | Flat list of matches; <kbd>Enter</kbd> jumps to the first |
| <kbd>↑</kbd> <kbd>↓</kbd> | Move focus without switching tabs |
| <kbd>←</kbd> <kbd>→</kbd> | Fold, unfold, or jump to the parent |

The extension keeps the real tab strip in the same depth-first order as the tree,
so the sidebar and the strip never disagree about where a tab sits. Dragging a
tab in the native strip is read as "I want it here", so that tab is lifted out to
the top level rather than snapped back.

## What Chrome won't let it do

These are platform limits, not missing work:

- **The horizontal tab strip stays.** Firefox users hide it with `userChrome.css`.
  Chrome has no supported equivalent, so you get the tree *and* the strip.
- **Folded tabs stay visible in the strip.** Collapsing hides children in the
  sidebar only — Chrome has no `tabs.hide()`.
- **The tree resets when you quit.** Parent links live in session storage,
  because restored tabs come back with new ids that can't be matched to the old
  structure. Tabs restored after a restart come back flat.
- **Tab groups aren't shown.** Group membership and the tree are separate ideas;
  reordering for the tree can pull a tab out of its group.
- No Firefox-style tree state in bookmarks or session sync.

## Layout

```
manifest.json    permissions and the side panel entry point
background.js    the tree model: parent links, ordering, all tab events
sidepanel.html   panel markup
sidepanel.css    Chrome-native palette, indent guides, drop indicators
sidepanel.js     rendering, drag and drop, context menu, keyboard
test/run.mjs     tree logic against a simulated tab strip
```

`background.js` is the only writer of tree state. The panel reads a flattened
view from it and calls `chrome.tabs` directly for anything Chrome already models
(activate, close, pin, discard).

Run the tests with `node test/run.mjs` — no dependencies, it stubs the parts of
the `chrome` API the service worker touches.
