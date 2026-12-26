// Carries requests to the extension, or to the demo library.
export const EXTENSION_ID = 'pgfmmdhggegelnioellcnoklcmoodkcl';

export const isDemo = new URLSearchParams(location.search).has('demo');
const inExtension = location.protocol === 'chrome-extension:';

export class BridgeError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

let demo;
export async function call(op, args = {}) {
  if (isDemo) {
    demo ??= (await import('./demo.js')).demoCall;
    return demo(op, args);
  }
  if (!globalThis.chrome?.runtime?.sendMessage) throw new BridgeError('The Photo Cleanup extension is not installed.', 'missing');
  let res;
  try {
    res = await (inExtension ? chrome.runtime.sendMessage({ op, args }) : chrome.runtime.sendMessage(EXTENSION_ID, { op, args }));
  } catch {
    throw new BridgeError('The Photo Cleanup extension did not answer.', 'missing');
  }
  if (!res) throw new BridgeError('The Photo Cleanup extension did not answer.', 'missing');
  if (!res.ok) throw new BridgeError(res.error, res.code);
  return res.data;
}
