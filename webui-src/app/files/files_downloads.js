const m = require('mithril');
const rs = require('rswebui');
const util = require('files/files_util');
const widget = require('widgets');
const icon = require('icon');
const toast = require('toast');
const { createTransferState, requestTransfer, RS_FILE_HINTS_DOWNLOAD } = require('files/transfer_state');

const strategies = {};
const chunksMap = {};
const Downloads = createTransferState({
  listPath: '/rsFiles/FileDownloads',
  hintFlags: RS_FILE_HINTS_DOWNLOAD,
  loadExtra: async (hash) => {
    const chunks = await requestTransfer('/rsFiles/FileDownloadChunksDetails', { hash });
    if (!Array.isArray(chunks.info?.chunks)) throw new Error('Could not load download chunks. Try again.');
    chunksMap[hash] = chunks.info;
    if (!Object.prototype.hasOwnProperty.call(strategies, hash)) {
      const strategy = await requestTransfer('/rsFiles/getChunkStrategy', { hash });
      if (strategy.s !== undefined) strategies[hash] = strategy.s;
    }
  },
  removeExtra: (hash) => {
    delete strategies[hash];
    delete chunksMap[hash];
  },
});
Downloads.strategies = strategies;
Downloads.chunksMap = chunksMap;
Downloads.resetSearch = () => {
  Object.values(Downloads.statusMap).forEach((info) => { info.isSearched = true; });
};

function InvalidFileMessage() {
  toast.info('Error: could not add file');
}

const pendingFiles = new Set();
async function addFile(value) {
  let details;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'retroshare:' || url.hostname !== 'file') throw new Error('Invalid file link');
    details = Object.fromEntries(url.searchParams);
    if (!details.name || !/^\d+$/.test(details.size || '') || !/^[a-f\d]{40}$/i.test(details.hash || '')) {
      throw new Error('Invalid file link');
    }
  } catch (_) {
    InvalidFileMessage();
    return false;
  }
  const hash = details.hash.toLowerCase();
  if (pendingFiles.has(hash)) return false;
  pendingFiles.add(hash);
  try {
    const result = await rs.rsJsonApiRequest('/rsFiles/FileRequest', {
      fileName: details.name,
      hash: details.hash,
      flags: util.RS_FILE_REQ_ANONYMOUS_ROUTING,
      size: {
        xstr64: details.size,
      },
    });
    if (result?.status === 200 && result.body?.retval === true) {
      widget.closePopupMessage();
      toast.success('Successfully added file!');
      return true;
    }
    toast.error('Could not add this file. Check the link and try again.');
    return false;
  } catch (error) {
    console.error('Could not add file:', error);
    toast.error('Could not add this file. Try again.');
    return false;
  } finally {
    pendingFiles.delete(hash);
  }
}

const NewFileDialog = () => {
  let url = '';
  let pending = false;
  return {
    view: () =>
      m(
        'form.add-file-dialog',
        {
          onsubmit: async (event) => {
            event.preventDefault();
            if (pending) return;
            pending = true;
            try { await addFile(url); }
            finally { pending = false; m.redraw(); }
          },
        },
        [
          m('label[for=new-file-url]', 'Enter the file link:'),
          m('input#new-file-url[type=text][name=fileurl]', {
            placeholder: 'retroshare://file?name=...',
            value: url,
            disabled: pending,
            oninput: (e) => (url = e.target.value),
          }),
          m('.modal__foot', [
            m('button[type=button]', { onclick: () => widget.closePopupMessage() }, [icon('times'), 'Cancel']),
            m('button[type=submit]', { disabled: pending }, pending ? 'Adding…' : 'Add file'),
          ]),
        ]
      ),
  };
};

const Component = () => {
  let stopRefreshing;
  let clearing = false;
  async function clearFileCompleted() {
    if (clearing) return;
    clearing = true;
    try {
      const result = await rs.rsJsonApiRequest('/rsFiles/FileClearCompleted');
      if (result?.status === 200 && result.body?.retval === true) await Downloads.loadStatus();
      else toast.error('Could not clear completed downloads');
    } catch (error) {
      console.error('Could not clear downloads:', error);
      toast.error('Could not clear completed downloads');
    } finally { clearing = false; m.redraw(); }
  }
  return {
    oninit: () => {
      stopRefreshing = rs.setBackgroundTask(Downloads.loadStatus, 1000, () => m.route.get() === '/files/files');
      Downloads.resetSearch();
    },
    onremove: () => stopRefreshing?.(),
    view: () => [
      //  Title left, actions right: the inline flex-column above stacked the
      //  buttons over the heading, so they read as loose page furniture
      //  rather than as the actions belonging to this section.
      m('.widget__body-heading', [
        m('h3', `Downloads (${Downloads.hashes ? Downloads.hashes.length : 0} files)`),
        m('.action', [
          m(
            'button.is-primary',
            { onclick: () => widget.popupMessage(m(NewFileDialog), 'add-file-modal', { title: 'Add a file' }) },
            [icon('plus'), 'Add new file']
          ),
          m('button', { onclick: clearFileCompleted, disabled: clearing }, [icon('eraser'), 'Clear completed']),
        ]),
      ]),
      Downloads.error && m(widget.ListError, { message: Downloads.error, onretry: Downloads.loadStatus }),
      Downloads.loading && !Downloads.hashes.length && m(widget.Loading, { label: 'Loading downloads…' }),
      m('.widget__body-content', [
        Downloads.statusMap &&
        Object.keys(Downloads.statusMap).map((hash) =>
          m(util.File, {
            key: hash,
            info: Downloads.statusMap[hash],
            strategy: Downloads.strategies[hash],
            onStrategyChange: (value) => { Downloads.strategies[hash] = value; },
            direction: 'down',
            transferred: Downloads.statusMap[hash].transfered.xint64,
            chunksInfo: Downloads.chunksMap[hash],
          })
        ),
      ]),
    ],
  };
};

module.exports = {
  addFile,
  Component,
  Downloads,
  list: Downloads.statusMap,
};
