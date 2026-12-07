const rs = require('rswebui');
const m = require('mithril');

const REFRESH_CONCURRENCY = 3;
const REQUEST_TIMEOUT_MS = 30000;
const RS_FILE_HINTS_DOWNLOAD = 0x10;
const RS_FILE_HINTS_UPLOAD = 0x20;

function byteCount(value) {
  const raw = value && typeof value === 'object' ? value.xint64 ?? value.xstr64 : value;
  const number = raw == null ? NaN : Number(raw);
  if (!Number.isFinite(number) || number < 0) throw new Error('The node returned invalid file details.');
  return { xint64: number };
}

function normalizeInfo(info, hash, hintFlags) {
  if (!info || typeof info !== 'object' || !Array.isArray(info.peers)) throw new Error('The node returned invalid file details.');
  return {
    ...info, hash, size: byteCount(info.size),
    transfered: hintFlags === RS_FILE_HINTS_DOWNLOAD ? byteCount(info.transfered) : info.transfered,
    peers: hintFlags === RS_FILE_HINTS_UPLOAD ? info.peers.map((peer) => ({ ...peer, transfered: byteCount(peer.transfered) })) : info.peers,
  };
}

async function requestTransfer(path, data = {}) {
  const response = await rs.rsJsonApiRequest(path, data, undefined, true, {}, JSON.parse, JSON.stringify, null, {
    timeout: REQUEST_TIMEOUT_MS,
  });
  if (response?.status !== 200 || !response.body || response.body.retval === false) {
    throw new Error('Could not refresh transfers. Try again.');
  }
  return response.body;
}

function createTransferState({ listPath, hintFlags, loadExtra, removeExtra }) {
  let inFlight;
  const state = { hashes: [], statusMap: {}, loading: false, error: '' };

  async function refresh() {
    state.loading = true;
    state.error = '';
    m.redraw();
    try {
      const body = await requestTransfer(listPath);
      if (!Array.isArray(body.hashs) || body.hashs.some((hash) => typeof hash !== 'string' || !hash)) {
        throw new Error('The node returned an invalid transfer list. Try again.');
      }
      const hashes = [...new Set(body.hashs)];
      const wanted = new Set(hashes);
      Object.keys(state.statusMap).forEach((hash) => {
        if (wanted.has(hash)) return;
        delete state.statusMap[hash];
      });
      state.hashes.filter((hash) => !wanted.has(hash)).forEach((hash) => removeExtra?.(hash));
      state.hashes = hashes;
      let next = 0;
      const worker = async () => {
        while (next < hashes.length) {
          const hash = hashes[next++];
          try {
            const details = await requestTransfer('/rsFiles/FileDetails', { hash, hintflags: hintFlags });
            const info = normalizeInfo(details.info, hash, hintFlags);
            info.isSearched = state.statusMap[hash]?.isSearched ?? true;
            state.statusMap[hash] = info;
            if (loadExtra) await loadExtra(hash);
          } catch (error) {
            state.error = error.message || 'Could not refresh a transfer. Try again.';
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(REFRESH_CONCURRENCY, hashes.length) }, worker));
      return !state.error;
    } catch (error) {
      state.error = error.message || 'Could not refresh transfers. Try again.';
      return false;
    } finally {
      state.loading = false;
      m.redraw();
    }
  }

  state.loadStatus = () => {
    if (!inFlight) inFlight = refresh().finally(() => { inFlight = null; });
    return inFlight;
  };
  return state;
}

module.exports = { createTransferState, requestTransfer, RS_FILE_HINTS_DOWNLOAD, RS_FILE_HINTS_UPLOAD };
