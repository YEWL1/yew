// Builds a key set away from the page, so the page stays responsive for the second or two it takes.
// In: { master: hex, epoch }. Out: { progress } messages, then { seed, root, leaves } (hex) or { error }.
import { tree, bytes, hex, rootOfTree } from '/hashsig.js';

self.onmessage = (e) => {
  try {
    const { master, epoch } = e.data, t = tree(bytes(master), epoch, (p) => self.postMessage({ progress: p }));
    self.postMessage({ seed: hex(t.seed), root: hex(rootOfTree(t.levels)), leaves: hex(t.levels[0]) });
  } catch (x) {
    self.postMessage({ error: x.message });
  }
};
