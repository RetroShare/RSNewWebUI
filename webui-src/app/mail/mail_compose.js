const m = require('mithril');
const { sanitize, escapeText } = require('rich_text');
const select = require('select');
const motion = require('motion');
const rs = require('rswebui');
const peopleUtil = require('people/people_util');
const chatEmoji = require('chat/chat_emoji');
const renderIdentityTooltip = require('mail/mail_identity_tooltip');
const icon = require('icon');
const toast = require('toast');
const widget = require('widgets');
const mailApi = require('mail/mail_api');
const composerData = require('mail/composer_data');

const UserAvatarsCache = {};
const RecipientDetailsCache = {};
const { MAX_RECIPIENTS } = composerData;
const RecipientField = require('mail/mail_recipients');
const createAttachments = require('mail/mail_attachments');

//  Set by the open composer so the popup's close button can ask it whether
//  there is a draft worth keeping. One composer is open at a time.
let requestComposerClose = null;

const Layout = () => {
  let showCc = false;
  let showBcc = false;
  const ownAvatars = {};
  let pending = false;
  let imagePending = false;
  let imageReader;
  let active = true;
  const attachments = createAttachments(() => m.redraw());
  let initializationError = '';
  let ready = false;
  let closeHandler;

  async function removeOldDraft(id) {
    if (!id) return;
    try { if (await mailApi.deleteMessage(id)) return; }
    catch (error) { console.error('Could not remove old draft:', error); }
    toast.warning('The old draft could not be removed.');
  }
  let showEmojiPicker = false;
  let hoveredRecipient = null;

  function showRecipientTooltip(item, element) {
    hoveredRecipient = {
      id: item.mGroupId,
      name: item.mGroupName,
      rect: (element.querySelector('.mail-recipient-result__id') || element).getBoundingClientRect(),
    };

    if (!RecipientDetailsCache[item.mGroupId]) {
      rs.rsJsonApiRequest('/rsIdentity/getIdDetails', { id: item.mGroupId }, (data) => {
        if (data && data.details) {
          RecipientDetailsCache[item.mGroupId] = data.details;
          UserAvatarsCache[item.mGroupId] = data.details.mAvatar;
          m.redraw();
        }
      });
    }
  }

  function renderRecipientTooltip() {
    if (!hoveredRecipient) return null;
    const details = RecipientDetailsCache[hoveredRecipient.id];
    if (!details) return null;

    return renderIdentityTooltip({
      details,
      gxsId: hoveredRecipient.id,
      name: hoveredRecipient.name,
      rect: hoveredRecipient.rect,
      belowAnchor: true,
    });
  }

  const Data = {
    allUsers: [],
    ownId: [],
    subject: '',
    identity: null,
    bodyHtml: '',
    recipients: {
      to: {
        inputVal: '',
        inputList: [],
        sendList: [],
      },
      cc: {
        inputVal: '',
        inputList: [],
        sendList: [],
      },
      bcc: {
        inputVal: '',
        inputList: [],
        sendList: [],
      },
    },
  };

  function insertContentIntoMailBody(content) {
    if (!active || pending) return;
    if (typeof content === 'string') content = sanitize(content);
    const mailBody = document.querySelector('#composerMailBody');
    if (!mailBody) return;
    mailBody.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      if (mailBody.contains(range.commonAncestorContainer)) {
        range.deleteContents();
        if (typeof content === 'string') {
          const temp = document.createElement('div');
          temp.innerHTML = content;
          const frag = document.createDocumentFragment();
          let node, lastNode;
          while ((node = temp.firstChild)) {
            lastNode = frag.appendChild(node);
          }
          range.insertNode(frag);
          if (lastNode) {
            range.setStartAfter(lastNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        } else if (content instanceof Node) {
          range.insertNode(content);
          range.setStartAfter(content);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        return;
      }
    }
    if (typeof content === 'string') {
      mailBody.innerHTML += content;
    } else if (content instanceof Node) {
      mailBody.appendChild(content);
    }
  }

  function insertEmoji(emoji) {
    insertContentIntoMailBody(document.createTextNode(emoji));
  }
  async function loadMailUserDetails(msgType, senderId, recipientList, isDirectMail, ccList, bccList) {
    Data.allUsers = await peopleUtil.sortUsers(rs.userList.users);

    // Wrap ownIds in a Promise
    const gxsIds = await new Promise((resolve) => {
      peopleUtil.ownIds((ids) => {
        resolve(ids || []);
      });
    });

    Data.ownId = gxsIds.filter((id) => id && id !== '0000000000000000' && Number(id) !== 0);

    Data.ownId.forEach((id) => {
      if (!ownAvatars[id]) {
        rs.rsJsonApiRequest(
          '/rsIdentity/getIdDetails',
          { id },
          (data) => {
            if (data?.details) {
              ownAvatars[id] = data.details.mAvatar;
            }
          }
        );
      }
    });

    // Fetch own Node GPG ID
    const netStatus = await new Promise((resolve) => {
      rs.rsJsonApiRequest('/rsConfig/getConfigNetStatus', {}, (res) => {
        resolve(res || null);
      });
    });

    if (netStatus && netStatus.status) {
      const ownNodeId = netStatus.status.ownId;
      if (ownNodeId && !Data.ownId.includes(ownNodeId)) {
        rs.userList.userMap[ownNodeId] = {
          name: (netStatus.status.ownName || 'Node') + ' (Node GPG Key)',
          isContact: false,
        };
        Data.ownId.push(ownNodeId);
      }
      if (msgType === 'compose' && isDirectMail) {
        Data.identity = ownNodeId;
      }
    }

    const resolvedSenderId = await senderId;

    if (msgType === 'reply' || msgType === 'replyAll') {
      Data.allUsers.forEach((user) => {
        if (user.mGroupId === resolvedSenderId) {
          Data.recipients.to.sendList.push(user);
          if (!UserAvatarsCache[resolvedSenderId]) {
            rs.rsJsonApiRequest(
              '/rsIdentity/getIdDetails',
              { id: resolvedSenderId },
              (data) => {
                if (data?.details) {
                  UserAvatarsCache[resolvedSenderId] = data.details.mAvatar;
                }
              }
            );
          }
        }
      });
      if (resolvedSenderId && !Data.recipients.to.sendList.length) {
        Data.recipients.to.sendList.push({ mGroupId: resolvedSenderId, mGroupName: rs.userList.username(resolvedSenderId) });
      }
    }

    if (msgType === 'draft' || msgType === 'replyAll') {
      // Add other "To" recipients
      if (recipientList) {
        Object.keys(recipientList).forEach((recip) => {
          if (msgType === 'draft' || (recip !== resolvedSenderId && !Data.ownId.includes(recip))) {
            const user = Data.allUsers.find((u) => u.mGroupId === recip) || { mGroupId: recip, mGroupName: rs.userList.username(recip) };
            if (user && !Data.recipients.to.sendList.some((item) => item.mGroupId === recip)) {
              Data.recipients.to.sendList.push(user);
              if (!UserAvatarsCache[recip]) {
                rs.rsJsonApiRequest(
                  '/rsIdentity/getIdDetails',
                  { id: recip },
                  (data) => {
                    if (data?.details) {
                      UserAvatarsCache[recip] = data.details.mAvatar;
                    }
                  }
                );
              }
            }
          }
        });
      }
      // Add other "Cc" recipients
      if (ccList) {
        Object.keys(ccList).forEach((recip) => {
          if (msgType === 'draft' || (recip !== resolvedSenderId && !Data.ownId.includes(recip))) {
            const user = Data.allUsers.find((u) => u.mGroupId === recip) || { mGroupId: recip, mGroupName: rs.userList.username(recip) };
            if (user && !Data.recipients.cc.sendList.some((item) => item.mGroupId === recip)) {
              Data.recipients.cc.sendList.push(user);
              if (!UserAvatarsCache[recip]) {
                rs.rsJsonApiRequest(
                  '/rsIdentity/getIdDetails',
                  { id: recip },
                  (data) => {
                    if (data?.details) {
                      UserAvatarsCache[recip] = data.details.mAvatar;
                    }
                  }
                );
              }
            }
          }
        });
      }
      if (msgType === 'draft') {
        Data.recipients.bcc.sendList = Object.keys(bccList || {}).map((id) =>
          Data.allUsers.find((user) => user.mGroupId === id) || { mGroupId: id, mGroupName: rs.userList.username(id) });
      }
    }

    if (msgType === 'reply' || msgType === 'replyAll' || msgType === 'forward') {
      Data.identity = Data.ownId.filter((id) =>
        Object.prototype.hasOwnProperty.call(recipientList || {}, id)
      )[0];
    }

    //  A draft was written BY you, so the identity is its sender, not one of
    //  its recipients.
    if (msgType === 'draft') {
      Data.identity = Data.ownId.includes(resolvedSenderId) ? resolvedSenderId : Data.ownId[0];
    }
  }
  async function loadDetails(attrs) {
    const { msgType, senderId, recipientList, ccList, bccList, isDirectMail } = await attrs;
    await loadMailUserDetails(msgType, senderId, recipientList, isDirectMail, ccList, bccList);
    if (!active) return;

    Object.keys(Data.recipients).forEach((item) => {
      Data.recipients[item].inputList = Data.allUsers;
    });

    if (Data.recipients.cc.sendList.length > 0) showCc = true;
    if (Data.recipients.bcc.sendList.length > 0) showBcc = true;

    if (msgType === 'compose') {
      if (!isDirectMail) {
        Data.identity = Data.ownId[0];
      }
      if (attrs.toId) {
        const matchingUser = Data.allUsers.find((user) => user.mGroupId === attrs.toId);
        if (matchingUser) {
          Data.recipients.to.sendList.push(matchingUser);
        } else {
          // If toId is a GPG ID (not in GXS list), add it manually as a GPG recipient
          const friendName = attrs.friendName || 'Unknown Friend';
          Data.recipients.to.sendList.push({
            mGroupId: attrs.toId,
            mGroupName: friendName + ' (Node GPG Key)',
          });
        }
      }
    }

    if (msgType === 'draft') {
      const { subject, replyMessage } = await attrs;
      const tmb = document.querySelector('#composerMailBody');
      Data.bodyHtml = sanitize(replyMessage);
      if (tmb) tmb.innerHTML = Data.bodyHtml;
      Data.subject = subject || '';
      return;
    }

    if (msgType === 'reply' || msgType === 'replyAll' || msgType === 'forward') {
      const { subject, replyMessage, timeStamp } = await attrs;
      const tmb = document.querySelector('#composerMailBody');
      const time = timeStamp.toLocaleTimeString('UTC', { hour: '2-digit', minute: '2-digit' });
      const dateLong = timeStamp.toLocaleDateString('UTC', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      });
      const headerTitle = msgType === 'forward' ? 'Forwarded Message' : 'Original Message';
      const replyMessageHeader = `
        -----${headerTitle}-----
        <br>
        <b>From: </b>
        <a href="retroshare://message?id=${encodeURIComponent(senderId)}">${escapeText(rs.userList.username(senderId))}</a>
        <br>
        <b>To: </b>
        ${recipientList ? Object.keys(recipientList).map(
          (recip) => `
          <a href="retroshare://message?id=${encodeURIComponent(recip)}">
             ${escapeText(rs.userList.username(recipientList[recip]._addr_string) || 'Unknown')},
          </a>
        `
        ).join('') : ''}
        <br>
        <br>
        <b>Sent: </b>
        <span>${dateLong} ${time}</span>
        <br>
        <b>Subject: </b>
        <span>${escapeText(subject)}</span>
        <br>
        <br>
        ${msgType !== 'forward' ? `
        <span>
          On ${timeStamp.toLocaleDateString()} ${time},
            <a href="retroshare://message?id=${encodeURIComponent(senderId)}">${escapeText(rs.userList.username(senderId))}</a>
          wrote:
        </span>
        ` : ''}
      `;
      const bodyHtml = sanitize(`
        <br>
        <br>
        <div>
          ${replyMessageHeader}
          <blockquote>
            ${replyMessage}
          </blockquote>
        </div>
      `);
      if (tmb) {
        tmb.innerHTML = bodyHtml;
      }
      Data.bodyHtml = bodyHtml;
      if (msgType === 'forward') {
        Data.subject = subject.substring(0, 5) === 'Fwd: ' ? subject : `Fwd: ${subject}`;
      } else {
        Data.subject = subject.substring(0, 4) === 'Re: ' ? subject : `Re: ${subject}`;
      }
    }
  }
  return {
    oninit: async (v) => {
      try { attachments.restore(v.attrs.files || []); await loadDetails(v.attrs); }
      catch (error) {
        console.error('Could not open composer:', error);
        initializationError = 'Could not open this message. Close it and try again.';
      } finally { ready = true; m.redraw(); }
    },
    onremove: () => {
      active = false;
      attachments.dispose();
      imageReader?.abort();
      if (requestComposerClose === closeHandler) requestComposerClose = null;
    },
    view: (v) => {
      // get recipientType from the function call to handle events for all recipient types
      function matchUsers(query) {
        const q = (query || '').trim().toLowerCase();
        if (!q) return Data.allUsers;
        return Data.allUsers.filter((item) =>
          (item.mGroupName || '').toLowerCase().includes(q)
          || (item.mGroupId || '').toLowerCase().includes(q)
        );
      }
      function handleInput(e, recipientType) {
        Data.recipients[recipientType].inputVal = e.target.value;
        Data.recipients[recipientType].inputList = matchUsers(e.target.value);
      }
      //  Focusing the field lists everyone; typing narrows it. The list used
      //  to stay empty until a keystroke, so an empty field showed "No Item"
      //  and there was no way to browse.
      function handleFocus(recipientType) {
        Data.recipients[recipientType].inputList = matchUsers(Data.recipients[recipientType].inputVal);
      }
      function totalRecipients() {
        return Data.recipients.to.sendList.length +
               Data.recipients.cc.sendList.length +
               Data.recipients.bcc.sendList.length;
      }
      function handleClick(item, recipientType) {
        if (totalRecipients() >= MAX_RECIPIENTS) return;
        if (Data.recipients[recipientType].sendList.some((recipient) => recipient.mGroupId === item.mGroupId)) return;
        Data.recipients[recipientType].sendList.push(item);
        if (item.mGroupId && !UserAvatarsCache[item.mGroupId]) {
          rs.rsJsonApiRequest(
            '/rsIdentity/getIdDetails',
            { id: item.mGroupId },
            (data) => {
              if (data?.details) {
                UserAvatarsCache[item.mGroupId] = data.details.mAvatar;
              }
            }
          );
        }
        // reset current input values after a sender is selected
        Data.recipients[recipientType].inputVal = '';
        Data.recipients[recipientType].inputList = Data.allUsers;
      }
      function removeSelectedItem(recipient, recipientType) {
        Data.recipients[recipientType].sendList = Data.recipients[recipientType].sendList.filter(
          (item) => item.mGroupId !== recipient.mGroupId
        );
      }
      const recipientActions = {
        input: handleInput, focus: handleFocus, select: handleClick, remove: removeSelectedItem,
        hover: showRecipientTooltip, leave: () => { hoveredRecipient = null; },
      };
      const recipientField = (kind, children) => m(RecipientField, {
        kind, field: Data.recipients[kind], avatars: UserAvatarsCache, actions: recipientActions,
        disabled: pending || !ready,
        full: totalRecipients() >= MAX_RECIPIENTS,
      }, children);
      //  Words that promise a file. Whole words only -- "detached" and
      //  "attaching a note" should not both trip it, and \b on each side keeps
      //  it out of the middle of longer ones.
      const ATTACH_WORDS = /\b(attach|attached|attaching|attachment|attachments)\b/i;

      //  What YOU wrote, with the quoted original taken out. A reply to a mail
      //  that mentioned an attachment would otherwise trip the reminder on
      //  every send, which is the fastest way to teach someone to click
      //  through a warning without reading it.
      //
      //  Two shapes of quote: a <blockquote>, which is what a rich reply
      //  produces, and the "-----Original Message-----" separator RetroShare
      //  itself writes into a plain-text reply.
      function composedText() {
        const body = document.querySelector('#composerMailBody');
        if (!body) return Data.subject || '';

        const copy = body.cloneNode(true);
        copy.querySelectorAll('blockquote, .mail-quote').forEach((q) => q.remove());

        let text = copy.innerText || '';
        const separator = text.search(/-{2,}\s*Original Message\s*-{2,}/i);
        if (separator !== -1) text = text.slice(0, separator);

        //  A plain-text reply quotes with a leading ">" per line.
        text = text.split('\n').filter((line) => !line.trimStart().startsWith('>')).join('\n');

        return `${Data.subject || ''} ${text}`;
      }

      function promisesAnAttachment() {
        return ATTACH_WORDS.test(composedText());
      }

      function hasContent() {
        const body = document.querySelector('#composerMailBody');
        const text = body ? (body.innerText || '').trim() : '';
        return Boolean(
          (Data.subject || '').trim() ||
          text ||
          body?.querySelector('img[src]') ||
          attachments.items.length ||
          Data.recipients.to.sendList.length ||
          Data.recipients.cc.sendList.length ||
          Data.recipients.bcc.sendList.length
        );
      }

      //  Everything the composer holds, in the shape MessageInfo serialises.
      function draftInfo() {
        const body = document.querySelector('#composerMailBody');
        return composerData.draftInfo({
          identity: Data.identity, subject: Data.subject, html: body ? sanitize(body.innerHTML) : '',
          recipients: composerData.resolveRecipients(Data.recipients, Data.allUsers),
          attachments: attachments.serialize(),
        });
      }

      //  MessageToDraft always mints a NEW message id -- it ignores the one
      //  you hand it (p3msgservice.cc: getNewUniqueMsgId). So re-saving a
      //  draft you opened means deleting the one it came from, or the box
      //  fills with copies of the same unfinished mail. A failed save keeps
      //  the composer open: closing it would discard the text the toast just
      //  said could not be kept.
      async function saveDraft(onDone) {
        if (pending || imagePending || !ready || initializationError) return;
        if (attachments.busy || attachments.hasErrors) { toast.warning('Retry, remove, or wait for pending attachments before saving.'); return; }
        if (!hasContent()) {
          if (onDone) onDone();
          return;
        }
        const previousId = v.attrs.draftMsgId;
        pending = true;
        try {
          const ok = await mailApi.saveDraft(draftInfo());
          if (!ok) { toast.error('Could not save the draft'); return; }
          await removeOldDraft(previousId);
          toast.success('Saved to drafts');
          if (active && onDone) onDone();
        } catch (error) {
          console.error('Could not save draft:', error);
          toast.error('Could not save the draft');
        } finally { pending = false; m.redraw(); }
      }

      //  Closing a composer with something in it. Three answers, because
      //  silently discarding and silently saving are both wrong: one loses
      //  work, the other fills the drafts box with things nobody wanted.
      function requestClose() {
        if (pending || imagePending || attachments.busy) {
          toast.info('Wait for the current operation to finish, or remove pending attachments');
          return;
        }
        if (initializationError || !hasContent()) {
          v.attrs.setShowCompose(false);
          return;
        }
        widget.confirmMessage({
          title: 'Save this message as a draft?',
          message: 'You can finish it later from the Drafts folder.',
          cancelLabel: 'Discard',
          confirmLabel: 'Save draft',
          onConfirm: () => saveDraft(() => v.attrs.setShowCompose(false)),
          onCancel: () => v.attrs.setShowCompose(false),
        });
      }

      closeHandler = requestClose;
      requestComposerClose = closeHandler;

      function sendMail() {
        if (pending || imagePending || !ready || initializationError) return;
        if (attachments.busy || attachments.hasErrors) { toast.warning('Retry, remove, or wait for pending attachments before sending.'); return; }
        try {
          const recipients = composerData.resolveRecipients(Data.recipients, Data.allUsers);
          composerData.RECIPIENT_KINDS.forEach((kind) => {
            Data.recipients[kind].sendList = recipients[kind];
            Data.recipients[kind].inputVal = '';
          });
        } catch (error) { toast.warning(error.message); return; }

        const to = Data.recipients.to.sendList.map((toItem) => toItem.mGroupId);

        let from = Data.identity;
        if (!from && Data.ownId && Data.ownId.length > 0) {
          from = Data.ownId[0];
          Data.identity = from;
        }

        if (to.length === 0) {
          toast.warning('Select at least one recipient', {
            description: 'Add someone in the "To" field before sending.',
          });
          return;
        }

        if (!from) {
          toast.warning('Choose an identity to send from');
          return;
        }

        //  Last guard before delivery: the message says it carries a file and
        //  nothing is attached. Asking is cheap; a mail that has already gone
        //  cannot be recalled.
        const body = document.querySelector('#composerMailBody');
        if (!attachments.items.length && !body?.querySelector('img[src], a[href^="retroshare://file"]') && promisesAnAttachment()) {
          widget.confirmMessage({
            title: 'No file is attached',
            message: 'This message mentions an attachment, but nothing is attached to it.',
            description: 'Attach a file, insert an image or a RetroShare file link, or send the message as it is.',
            cancelLabel: 'Go back',
            confirmLabel: 'Send anyway',
            onConfirm: deliverMail,
          });
          return;
        }

        deliverMail();
      }

      async function deliverMail() {
        if (pending || imagePending || attachments.busy || attachments.hasErrors || !active) return;
        pending = true;
        showEmojiPicker = false;
        const to = Data.recipients.to.sendList.map((toItem) => toItem.mGroupId);
        const cc = Data.recipients.cc.sendList.map((ccItem) => ccItem.mGroupId);
        const bcc = Data.recipients.bcc.sendList.map((bccItem) => bccItem.mGroupId);
        const from = Data.identity;

        const subject = Data.subject || '(No Subject)';
        const mailBodyElement = document.querySelector('#composerMailBody');
        const fullMailBody = mailBodyElement ? mailBodyElement.innerHTML : '';
        const mailBody = sanitize(`<div>${fullMailBody}</div>`);

        try {
          const isOk = await mailApi.sendMessage({ from, subject, mailBody, to, cc, bcc, attachments: attachments.serialize() });
          if (isOk) {
            //  The draft has become a sent mail; leaving it in the box would
            //  show the same message twice.
            await removeOldDraft(v.attrs.draftMsgId);
            Object.keys(Data.recipients).forEach((recipientType) => {
              Data.recipients[recipientType].sendList = [];
            });
            Data.subject = '';
            if (active && mailBodyElement) mailBodyElement.innerHTML = '';
            if (active) v.attrs.setShowCompose(false);
          }
          toast.result(isOk, 'Mail sent', 'Failed to send mail. Your message is still here.');
        } catch (error) {
          console.error('Could not send mail:', error);
          toast.error('Failed to send mail. Your message is still here.');
        } finally { pending = false; m.redraw(); }
      }
      return m('.widget', [
        m('.widget__heading', m('h3', 'Compose a mail')),
        initializationError && m('p[role=alert]', initializationError),
        m('fieldset.widget__body.compose-mail', { disabled: pending || !ready || Boolean(initializationError), 'aria-label': 'Compose message', 'aria-busy': String(pending) }, [
          m('.compose-mail__from', [
            m('label[for=idtags].bold', 'From: '),
            Data.identity && m(peopleUtil.UserAvatar, {
              avatar: ownAvatars[Data.identity],
              firstLetter: rs.userList.userMap[Data.identity] && typeof rs.userList.userMap[Data.identity] === 'string'
                ? rs.userList.userMap[Data.identity].slice(0, 1).toUpperCase()
                : (rs.userList.username(Data.identity) || '').slice(0, 1).toUpperCase(),
              identityId: Data.identity,
              size: 24,
            }),
            select(
              'select[id=idtags]',
              {
                'aria-label': 'Sender identity',
                value: Data.identity,
                onchange: (e) => {
                  Data.identity = Data.ownId[e.target.selectedIndex];
                },
              },
               Data.ownId &&
                Data.ownId.map((id) =>
                  m(
                    'option',
                    {
                      value: id,
                      selected: id === Data.identity,
                    },
                    rs.userList.userMap[id]
                      ? (rs.userList.userMap[id].name || id) + ' (' + id.slice(0, 12) + '...)'
                       : id
                  )
                )
            ),
          ]),
          m('.compose-mail__recipients', [
            recipientField('to', m('.compose-mail__recipients__toggles', [
                m('button.compose-mail__field-toggle[type=button]', {
                  class: showCc ? 'is-on' : '',
                  'aria-pressed': String(showCc),
                  onclick: () => showCc = !showCc
                }, 'Cc'),
                m('button.compose-mail__field-toggle[type=button]', {
                  class: showBcc ? 'is-on' : '',
                  'aria-pressed': String(showBcc),
                  onclick: () => showBcc = !showBcc
                }, 'Bcc')
              ])),
            ['cc', 'bcc'].map((recipientType) => {
              const isVisible = recipientType === 'cc' ? showCc : showBcc;
              return isVisible && recipientField(recipientType);
            }),
            totalRecipients() >= MAX_RECIPIENTS && m('.compose-mail__recipient-limit',
              `Maximum of ${MAX_RECIPIENTS} recipients reached. Remove a recipient to add more.`),
            renderRecipientTooltip(),
          ]),
          m('input.compose-mail__subject[type=text][placeholder=Subject]', {
            'aria-label': 'Subject',
            value: Data.subject,
            oninput: (e) => (Data.subject = e.target.value),
          }),

          m('input#mail-file-attach[type=file]', {
            hidden: true, multiple: true,
            onchange: (event) => {
              if (!pending && ready) attachments.add(Array.from(event.target.files || []));
              event.target.value = '';
            },
          }),
          m('input#mail-image-attach[type=file]', {
            hidden: true,
            accept: 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp',
            onchange: (e) => {
              if (pending || imagePending) return;
              const file = e.target.files && e.target.files[0];
              if (file) {
                if (!/^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(file.type)) {
                  toast.error('Choose a PNG, JPEG, GIF, WebP, AVIF or BMP image');
                  return;
                }
                imagePending = true;
                imageReader = new FileReader();
                imageReader.onload = (event) => {
                  const src = event.target.result;
                  insertContentIntoMailBody(`<img src="${src}" alt="Attached image" />`);
                };
                imageReader.onerror = () => toast.error('Could not read this image');
                imageReader.onloadend = () => { imagePending = false; m.redraw(); };
                imageReader.readAsDataURL(file);
              }
              e.target.value = '';
              m.redraw();
            },
          }),

          m('p.hint#mail-file-support', 'Files are shared anonymously by hash for 30 days once uploaded. Keep your node online for downloads.'),
          attachments.items.length > 0 && m('ul.mail-attachments[aria-label=Attachments]', attachments.items.map((item) =>
            m('li.mail-attachments__item', { key: item.id }, [
              icon('paperclip'),
              m('.mail-attachments__details', [
                m('span.mail-attachments__name', item.name),
                m('small', `${rs.formatBytes(item.size)} · ${item.status === 'ready' ? 'Ready' : item.status === 'queued' ? 'Queued' : item.status === 'error' ? 'Upload failed' : `Uploading ${item.size ? Math.floor(item.received / item.size * 100) : 0}%`}`),
                item.error && m('span.mail-attachments__error[role=alert]', item.error),
              ]),
              item.status === 'error' && m('button[type=button]', { onclick: () => attachments.retry(item) }, 'Retry'),
              m('button.is-glyph[type=button]', { 'aria-label': `Remove attachment ${item.name}`, onclick: () => attachments.remove(item) }, icon('times')),
            ]))),

          m('.compose-mail__message', [
            m('.compose-mail__message-body[placeholder=Message][contenteditable]#composerMailBody', {
              contenteditable: pending || !ready || initializationError ? 'false' : 'true',
              role: 'textbox',
              'aria-label': 'Message',
              'aria-multiline': 'true',
              onpaste: (event) => {
                event.preventDefault();
                const clipboard = event.clipboardData;
                if (!clipboard) return;
                const html = clipboard.getData('text/html');
                insertContentIntoMailBody(html || document.createTextNode(clipboard.getData('text/plain')));
              },
              ondragover: (event) => event.preventDefault(),
              ondrop: (event) => {
                event.preventDefault();
                if (!event.dataTransfer) return;
                insertContentIntoMailBody(document.createTextNode(event.dataTransfer.getData('text/plain')));
              },
              oncreate: (vnode) => {
                if (Data.bodyHtml) {
                  vnode.dom.innerHTML = Data.bodyHtml;
                }
              }
            }),
          ]),

          //  Attach, image, emoji -- the same order as the chat composer.
          m('.mail-compose-toolbar', [
            m('.toolbar-left', [
              m('button.mail-tool-btn[type=button]', {
                title: 'Attach files', 'aria-label': 'Attach files',
                onclick: () => document.getElementById('mail-file-attach')?.click(),
              }, icon('paperclip')),
              m('button.mail-tool-btn[type=button]', {
                title: 'Insert image',
                disabled: imagePending,
                onclick: () => {
                  const input = document.getElementById('mail-image-attach');
                  if (input) input.click();
                },
              }, icon('image')),
              m('.mail-tool-btn__anchor', [
                m('button.mail-tool-btn[type=button]', {
                  title: 'Insert emoji',
                  class: showEmojiPicker ? 'active' : '',
                  'aria-pressed': String(showEmojiPicker),
                  onclick: (e) => {
                    e.stopPropagation();
                    showEmojiPicker = !showEmojiPicker;
                  },
                }, icon('smile')),
                showEmojiPicker && m('.emoji-picker__anchor', { onbeforeremove: motion.exit },
                  m(chatEmoji.EmojiPicker, {
                    onSelect: insertEmoji,
                    onClose: () => { showEmojiPicker = false; },
                  })),
              ]),
            ]),

            m('button.mail-compose-send-btn.is-primary[type=button]', {
              onclick: sendMail,
              disabled: pending || imagePending || attachments.busy || attachments.hasErrors,
            }, [icon('paper-plane'), m('span', pending ? 'Sending…' : imagePending ? 'Reading image…' : attachments.busy ? 'Uploading…' : 'Send')]),
          ]),
        ]),
      ]);
    },
  };
};

//  Called by whatever renders the popup's close button. Falls back to closing
//  when no composer has registered a guard.
Layout.requestClose = (fallback) => {
  if (requestComposerClose) requestComposerClose();
  else if (fallback) fallback();
};

module.exports = Layout;
