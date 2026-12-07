const MAX_RECIPIENTS = 20;
const RECIPIENT_KINDS = ['to', 'cc', 'bcc'];
const ADDRESS_MODE = { to: 0x01, cc: 0x02, bcc: 0x03 };
const ADDRESS_TYPE_GXSID = 0x02;

function resolveRecipients(fields, users) {
  const recipients = {};
  RECIPIENT_KINDS.forEach((kind) => {
    const { sendList, inputVal } = fields[kind];
    const selected = new Map(sendList.map((item) => [item.mGroupId, item]));
    const query = inputVal.trim();
    if (query) {
      const match = users.find((item) => item.mGroupName?.toLowerCase() === query.toLowerCase() || item.mGroupId === query);
      if (!match && query.length <= 5) throw new Error(`Choose a recipient for ${kind.toUpperCase()}.`);
      const recipient = match || { mGroupId: query, mGroupName: query };
      selected.set(recipient.mGroupId, recipient);
    }
    recipients[kind] = [...selected.values()];
  });
  if (RECIPIENT_KINDS.reduce((count, kind) => count + recipients[kind].length, 0) > MAX_RECIPIENTS) {
    throw new Error(`Use no more than ${MAX_RECIPIENTS} recipients.`);
  }
  return recipients;
}

function draftInfo({ identity, subject, html, recipients, attachments = [], timestamp = Math.floor(Date.now() / 1000) }) {
  const destinations = RECIPIENT_KINDS.flatMap((kind) => recipients[kind].map((item) => ({
    _type: ADDRESS_TYPE_GXSID, _mode: ADDRESS_MODE[kind], _addr_string: item.mGroupId,
  })));
  return {
    msgId: '', from: { _type: ADDRESS_TYPE_GXSID, _mode: 0, _addr_string: identity || '' },
    to: destinations[0] || { _type: 0, _mode: 0, _addr_string: '' },
    destinations, msgflags: 0, title: subject || '', msg: html,
    attach_title: '', attach_comment: '', files: attachments, count: attachments.length, ts: timestamp,
  };
}

module.exports = { MAX_RECIPIENTS, RECIPIENT_KINDS, resolveRecipients, draftInfo };
