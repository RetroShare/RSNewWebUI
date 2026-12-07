const { uploadFile, fileInfo } = require('files/file_upload');

function createAttachments(onChange) {
  const items = [];
  let sequence = 0;
  let running = false;
  let disposed = false;
  const changed = () => { if (!disposed) onChange(); };

  async function pump() {
    if (running || disposed) return;
    running = true;
    try {
      let item;
      while (!disposed && (item = items.find((entry) => entry.status === 'queued'))) {
        item.status = 'uploading';
        item.controller = new AbortController();
        changed();
        try {
          const info = await uploadFile(item.file, {
            signal: item.controller.signal,
            onProgress: (received) => { if (!disposed && items.includes(item)) { item.received = received; changed(); } },
          });
          if (!disposed && items.includes(item)) { item.info = info; item.status = 'ready'; item.file = null; }
        } catch (error) {
          if (!disposed && items.includes(item)) {
            item.status = 'error';
            item.error = error.message || 'Could not upload this file.';
          }
        } finally { item.controller = null; changed(); }
      }
    } finally { running = false; }
  }

  return {
    items,
    get busy() { return items.some((item) => item.status === 'queued' || item.status === 'uploading'); },
    get hasErrors() { return items.some((item) => item.status === 'error'); },
    restore(files) {
      files.forEach((value) => {
        const info = fileInfo(value);
        items.push({ id: ++sequence, name: info.fname, size: Number(info.size.xstr64), received: Number(info.size.xstr64), status: 'ready', info });
      });
    },
    add(files) {
      if (disposed) return;
      files.forEach((file) => items.push({ id: ++sequence, name: file.name, size: file.size, file, received: 0, status: 'queued' }));
      changed();
      pump();
    },
    remove(item) {
      item.controller?.abort();
      const index = items.indexOf(item);
      if (index >= 0) items.splice(index, 1);
      changed();
    },
    retry(item) {
      if (disposed || !items.includes(item) || item.status !== 'error') return;
      item.status = 'queued'; item.received = 0; item.error = '';
      changed();
      pump();
    },
    serialize() {
      if (this.busy) throw new Error('Wait for attachment uploads to finish, or remove the pending files.');
      if (this.hasErrors) throw new Error('Retry or remove the failed attachments before sending or saving.');
      return items.map((item) => fileInfo(item.info));
    },
    dispose() {
      disposed = true;
      items.forEach((item) => item.controller?.abort());
    },
  };
}

module.exports = createAttachments;
