/* WorkWithPriends – OCR for scanned admit packet pages (offscreen document).
 * background.js opens this page and forwards {target:'wwp-ocr', type:'ocr', image}
 * (a PNG data URL of one rendered PDF page). Tesseract.js runs here, from the files in
 * lib/tesseract/, so nothing is downloaded and no page image leaves this computer.
 * Answers {ok, text, confidence} or {ok:false, error}. */
(() => {
  const LIB = chrome.runtime.getURL('lib/tesseract/');
  let worker = null;
  async function getWorker() {
    if (!worker) {
      worker = Tesseract.createWorker('eng', 1, {          // 1 = LSTM only (the bundled model)
        workerPath: LIB + 'worker.min.js', corePath: LIB + 'tesseract-core-simd-lstm.wasm.js', langPath: LIB.replace(/\/$/, ''),
        workerBlobURL: false, cacheMethod: 'none', gzip: true,
      }).catch(e => { worker = null; throw e; });
    }
    return worker;
  }
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg?.target !== 'wwp-ocr' || sender.id !== chrome.runtime.id) return;
    if (msg.type === 'ocr') {
      (async () => {
        try {
          const w = await getWorker();
          const { data } = await w.recognize(msg.image);
          sendResponse({ ok: true, text: data.text || '', confidence: data.confidence });
        } catch (e) {
          sendResponse({ ok: false, error: String(e?.message || e) });
        }
      })();
      return true;
    }
  });
})();
