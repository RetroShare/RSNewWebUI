const rs = require('rswebui');

function acknowledged(response) {
  return response?.status === 200 && response.body?.retval === true;
}

async function readMessage(msgId) {
  const response = await rs.rsJsonApiRequest('/rsMail/getMessage', { msgId });
  if (!acknowledged(response) || !response.body.msg || typeof response.body.msg !== 'object' || Array.isArray(response.body.msg)) {
    throw new Error('Could not load this message. Try again.');
  }
  return response.body.msg;
}

async function setFlag(path, msgId, mark) {
  return acknowledged(await rs.rsJsonApiRequest(path, { msgId, mark }));
}

async function markUnread(msgId, unreadByUser) {
  return acknowledged(await rs.rsJsonApiRequest('/rsMail/MessageRead', { msgId, unreadByUser }));
}

async function sendMessage(message) {
  const response = await rs.rsJsonApiRequest('/rsMail/sendMail', message);
  const body = response?.body;
  return response?.status === 200 && Boolean(body && (
    body.retval === true || (typeof body.retval === 'number' && body.retval > 0)
    || (Array.isArray(body.trackingIds) && body.trackingIds.length > 0)
  ));
}

async function saveDraft(info) {
  return acknowledged(await rs.rsJsonApiRequest('/rsMail/MessageToDraft', { info, msgParentId: '' }));
}

// Core cannot delete a draft until it is in Trash.
// A failed move may mean it is already there; a failed connection is different.
async function deleteMessage(msgId) {
  const moved = await rs.rsJsonApiRequest('/rsMail/MessageToTrash', { msgId, bTrash: true });
  if (moved?.status !== 200 || moved.stale) return false;
  return acknowledged(await rs.rsJsonApiRequest('/rsMail/MessageDelete', { msgId }));
}

module.exports = {
  readMessage,
  setStar: (msgId, mark) => setFlag('/rsMail/MessageStar', msgId, mark),
  setSpam: (msgId, mark) => setFlag('/rsMail/MessageJunk', msgId, mark),
  markUnread,
  sendMessage,
  saveDraft,
  deleteMessage,
};
