const MAX_FRAME_LENGTH = 16 * 1024 * 1024;

function createEventStream(onData, maxFrameLength = MAX_FRAME_LENGTH) {
  let pending = '';
  const checkLength = (length) => {
    if (length > maxFrameLength) {
      pending = '';
      throw new RangeError('Event frame exceeds the size limit');
    }
  };
  return {
    push(chunk) {
      pending += chunk;
      let boundary;
      while ((boundary = /\r\n\r\n|\n\n|\r\r/.exec(pending))) {
        checkLength(boundary.index);
        const frame = pending.slice(0, boundary.index);
        pending = pending.slice(boundary.index + boundary[0].length);
        const data = frame.split(/\r\n|\r|\n/)
          .filter((line) => line === 'data' || line.startsWith('data:'))
          .map((line) => line === 'data' ? '' : line.slice(5).replace(/^ /, ''));
        if (data.length) onData(data.join('\n'));
      }
      checkLength(pending.length);
    },
    get hasPending() { return pending.length > 0; },
  };
}

module.exports = createEventStream;
