const m = require('mithril');
const rs = require('rswebui');
const util = require('files/files_util');
const widget = require('widgets');
const { createTransferState, RS_FILE_HINTS_UPLOAD } = require('files/transfer_state');

const Uploads = createTransferState({ listPath: '/rsFiles/FileUploads', hintFlags: RS_FILE_HINTS_UPLOAD });

function averageOf(peers) {
  return peers.length ? peers.reduce((s, e) => s + e.transfered.xint64, 0) / peers.length : 0;
}

const Component = () => {
  let stopRefreshing;
  return {
    oninit: () => {
      stopRefreshing = rs.setBackgroundTask(Uploads.loadStatus, 1000, () => {
        return m.route.get() === '/files/files';
      });
    },
    onremove: () => stopRefreshing?.(),
    view: () => [
      Uploads.error && m(widget.ListError, { message: Uploads.error, onretry: Uploads.loadStatus }),
      Uploads.hashes.length > 0
        ? m('.widget', [
            m('h3', 'Uploads (' + Uploads.hashes.length + ' files)'),
            m('hr'),
            Object.keys(Uploads.statusMap).map((hash) =>
              m(util.File, {
                key: hash,
                info: Uploads.statusMap[hash],
                direction: 'up',
                transferred: averageOf(Uploads.statusMap[hash].peers),
                parts: Uploads.statusMap[hash].peers.reduce(
                  (a, e) => [...a, e.transfered.xint64],
                  []
                ),
              })
            ),
          ])
        : null,
    ],
  };
};

module.exports = {
  Component,
  list: Uploads.statusMap,
};
