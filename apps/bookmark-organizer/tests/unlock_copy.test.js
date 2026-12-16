import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { unlockPageCopyInMainWorld, toggleUnlockCopyOnTab } from "../src/background/index.js";

describe("Unlock Copy & Selection Command", () => {
  beforeEach(() => {
    delete globalThis.window;
    delete globalThis.document;
  });

  it("unlockPageCopyInMainWorld toggles style, capture listeners, and inline blockers cleanly", () => {
    const addedListeners = [];
    const removedListeners = [];
    let styleNode = null;

    const fakeDoc = {
      oncopy: () => false,
      oncontextmenu: () => false,
      head: {
        appendChild(el) {
          styleNode = el;
        }
      },
      documentElement: { onselectstart: () => false },
      body: { oncopy: () => false },
      createElement(tag) {
        return {
          tagName: tag.toUpperCase(),
          id: "",
          textContent: "",
          remove() {
            styleNode = null;
          }
        };
      },
      getElementById(id) {
        return styleNode && styleNode.id === id ? styleNode : null;
      },
      addEventListener(evt, fn, capture) {
        addedListeners.push({ target: "document", evt, fn, capture });
      },
      removeEventListener(evt, fn, capture) {
        removedListeners.push({ target: "document", evt, fn, capture });
      }
    };

    const fakeWin = {
      oncopy: () => false,
      addEventListener(evt, fn, capture) {
        addedListeners.push({ target: "window", evt, fn, capture });
      },
      removeEventListener(evt, fn, capture) {
        removedListeners.push({ target: "window", evt, fn, capture });
      }
    };

    globalThis.window = fakeWin;
    globalThis.document = fakeDoc;

    // First toggle -> enables unlock
    const first = unlockPageCopyInMainWorld();
    assert.deepEqual(first, { unlocked: true });
    assert.ok(styleNode, "Must inject user-select override style");
    assert.match(styleNode.textContent, /user-select:\s*text\s*!important/);
    assert.equal(fakeDoc.oncopy, null);
    assert.equal(fakeDoc.oncontextmenu, null);
    assert.equal(fakeDoc.body.oncopy, null);
    assert.equal(fakeWin.oncopy, null);
    assert.equal(addedListeners.length, 10, "Must register 5 capture listeners on window and document");

    // Second toggle -> disables unlock cleanly
    const second = unlockPageCopyInMainWorld();
    assert.deepEqual(second, { unlocked: false });
    assert.equal(styleNode, null, "Must remove injected style on toggle off");
    assert.equal(removedListeners.length, 10, "Must remove all 10 capture listeners on toggle off");
    assert.equal(fakeWin.__POWERLESS_TOY_UNLOCK_COPY__, undefined);
  });

  it("toggleUnlockCopyOnTab injects into MAIN world and rejects restricted URLs", async () => {
    const calls = [];
    globalThis.chrome = {
      tabs: {
        get: async (id) => ({ id, url: id === 10 ? "https://example.com/doc" : "chrome://settings" })
      },
      scripting: {
        executeScript: async (opts) => {
          calls.push(opts);
          return [{ result: { unlocked: true } }];
        }
      }
    };

    const okRes = await toggleUnlockCopyOnTab(10);
    assert.deepEqual(okRes, { success: true, unlocked: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].world, "MAIN");
    assert.equal(calls[0].func, unlockPageCopyInMainWorld);

    const restrictedRes = await toggleUnlockCopyOnTab(20);
    assert.equal(restrictedRes.success, false);
    assert.equal(calls.length, 1, "Must NOT inject into restricted chrome:// URL");
  });
});
