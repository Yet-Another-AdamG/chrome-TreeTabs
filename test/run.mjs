import { strip, order, openTab, closeTab, cmd } from './harness.mjs';
import '../background.js';

let failed = 0;
function check(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) console.log(`  ok   ${name}`);
  else { failed++; console.log(`  FAIL ${name}\n         got ${a}\n         exp ${e}`); }
}

const shape = async () => {
  const { rows } = await cmd('getTree');
  return rows.map((r) => '-'.repeat(r.level) + r.id).join(' ');
};

/* --------------------------------------------------------------------- */
console.log('\nbuilding a tree from openers');

const a = await openTab({ title: 'a' });          // root
const b = await openTab({ openerTabId: a });      // a > b
const c = await openTab({ openerTabId: a });      // a > c
const d = await openTab({ openerTabId: b });      // a > b > d
const e = await openTab({ title: 'e' });          // root

check('nesting', await shape(), '1 -2 --4 -3 5');
check('strip order matches tree', order(), [1, 2, 4, 3, 5]);

/* --------------------------------------------------------------------- */
console.log('\ncollapsing');

await cmd('toggleCollapse', { tabId: b });
check('folded subtree hides children', await shape(), '1 -2 -3 5');
const folded = (await cmd('getTree')).rows.find((r) => r.id === b);
check('hidden count', folded.hidden, 1);
await cmd('toggleCollapse', { tabId: b });
check('unfolds again', await shape(), '1 -2 --4 -3 5');

/* --------------------------------------------------------------------- */
console.log('\nreparenting by drag');

// Drop e onto c: e becomes a child of c.
await cmd('reparent', { tabId: e, parentId: c, beforeId: null });
check('drop into', await shape(), '1 -2 --4 -3 --5');
check('strip follows', order(), [1, 2, 4, 3, 5]);

// Drop the whole b branch under c, before e.
await cmd('reparent', { tabId: b, parentId: c, beforeId: e });
check('branch moves with its children', await shape(), '1 -3 --2 ---4 --5');
check('strip follows branch move', order(), [1, 3, 2, 4, 5]);

// Promote 4 to the top level.
await cmd('reparent', { tabId: d, parentId: null, beforeId: null });
check('promote to root', await shape(), '1 -3 --2 --5 4');

/* --------------------------------------------------------------------- */
console.log('\nrefusing impossible drops');

const before = await shape();
await cmd('reparent', { tabId: a, parentId: 2, beforeId: null }); // 2 is a descendant of 1
check('cannot drop a tab into its own subtree', await shape(), before);
await cmd('reparent', { tabId: a, parentId: a, beforeId: null });
check('cannot parent a tab to itself', await shape(), before);

/* --------------------------------------------------------------------- */
console.log('\nclosing');

// 1 > 3 > (2 > -, 5), and 4 at root. Close 3: its children rise to 1.
await closeTab(c);
check('children rise when their parent closes', await shape(), '1 -2 -5 4');

const f = await openTab({ openerTabId: a });
await cmd('closeSubtree', { tabId: a });
check('closing a branch takes the whole branch', order(), [4]);

/* --------------------------------------------------------------------- */
console.log('\npinned tabs');

const p = await openTab({ pinned: true, title: 'pinned' });
const g = await openTab({ openerTabId: 4 });
await cmd('reparent', { tabId: g, parentId: p, beforeId: null });
check('a tab cannot be parented under a pinned tab', await shape(), `${p} 4 ${g}`);
check('pinned tab keeps index 0', order()[0], p);

/* --------------------------------------------------------------------- */
console.log('\nnative drag detaches');

await chrome.tabs.move(g, { index: 1 });
await chrome.tabs.onMoved.fire(g, { windowId: 1 });
check('dragging in the strip lifts the tab to the top level', await shape(), `${p} ${g} 4`);

console.log(failed ? `\n${failed} failing\n` : '\nall passing\n');
process.exit(failed ? 1 : 0);
