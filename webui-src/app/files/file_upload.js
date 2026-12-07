const rs = require('rswebui');

const CHUNK_SIZE = 256 * 1024;
const ENCODING_BLOCK_SIZE = 8192;
const MAX_FILE_SIZE = 1024 * 1024 * 1024;

function fileInfo(value) {
  const rawSize = value?.size?.xstr64 ?? value?.size?.xint64 ?? value?.size;
  if (typeof value?.fname !== 'string' || !value.fname || typeof value.hash !== 'string' || !/^[a-f\d]{40}$/i.test(value.hash) || /^0+$/.test(value.hash)
    || !/^\d+$/.test(String(rawSize)) || (typeof rawSize === 'number' && !Number.isSafeInteger(rawSize))
    || BigInt(rawSize) > BigInt('18446744073709551615')) {
    throw new Error('The node returned invalid attachment details.');
  }
  return { fname: value.fname, hash: value.hash.toLowerCase(), size: { xstr64: BigInt(rawSize).toString() } };
}

function encode(bytes) {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += ENCODING_BLOCK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + ENCODING_BLOCK_SIZE));
  }
  return btoa(binary);
}

function checkAbort(signal) {
  if (signal?.aborted) throw new DOMException('Attachment upload cancelled', 'AbortError');
}

async function uploadFile(file, { signal, onProgress = () => {} } = {}) {
  if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > MAX_FILE_SIZE) {
    throw new Error('Choose a file no larger than 1 GiB.');
  }
  const generation = rs.loginKey.generation;
  const checkContext = () => {
    checkAbort(signal);
    if (generation !== rs.loginKey.generation) throw new DOMException('Login changed during attachment upload', 'AbortError');
  };
  let uploadId = '';
  let complete = false;
  let offset = 0;
  try {
    do {
      checkContext();
      const end = Math.min(offset + CHUNK_SIZE, file.size);
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      checkContext();
      const response = await rs.rsJsonApiRequest('/rsFiles/uploadFileChunk', {
        request: { fileName: file.name, fileSize: { xstr64: String(file.size) }, offset: { xstr64: String(offset) }, base64Data: encode(bytes), uploadId, anonymous: true },
      });
      if (response?.status === 404) throw new Error('This Core needs the libretroshare file-upload update. Upgrade Core, then retry.');
      if (response?.status !== 200 || response.body?.retval !== true) {
        throw new Error(response?.body?.errorMessage || 'Could not upload this file. Retry or remove it.');
      }
      const result = response.body.result;
      if (typeof result?.uploadId !== 'string' || !result.uploadId || result.uploadId.length > 128) {
        throw new Error('The node did not return an upload token.');
      }
      uploadId = result.uploadId;
      complete = result.complete === true;
      const received = Number(result.received?.xstr64 ?? result.received?.xint64 ?? result.received);
      if (received !== end || complete !== (end === file.size)) throw new Error('The node did not acknowledge the complete file chunk.');
      checkContext();
      if (complete) {
        const info = fileInfo(result.info);
        if (info.fname !== file.name || Number(info.size.xstr64) !== file.size) throw new Error('Uploaded attachment details do not match the selected file.');
        onProgress(received, file.size);
        return info;
      }
      onProgress(received, file.size);
      offset = end;
    } while (!complete);
  } finally {
    if (uploadId && !complete && generation === rs.loginKey.generation) {
      try {
        const response = await rs.rsJsonApiRequest('/rsFiles/cancelFileUpload', { uploadId });
        if (response?.status !== 200) console.warn('Unfinished upload cleanup could not be confirmed; staging will expire.');
      } catch (error) { console.warn('Unfinished upload cleanup failed; it will expire.', error); }
    }
  }
}

module.exports = { uploadFile, fileInfo };
