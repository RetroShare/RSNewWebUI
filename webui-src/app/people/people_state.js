const m = require('mithril');
const rs = require('rswebui');
const Data = require('network/network_data');
const peopleUtil = require('people/people_util');
const toast = require('toast');

const State = {
  searchString: '',
  selectedId: null, // GXS ID of the selected identity
  mainTab: 'people', // 'people' | 'chats'
  activeFilter: 'contacts', // 'all' | 'contacts' | 'own'
  gxsIdToDetailsMap: {},
  ownGxsIds: [],
  gpgToGxsIdMap: {},
  chatHistoryMap: {}, // gxsId -> { lastMsg, lastTime }
  historyDiscoveryLoading: false,
  historyDiscoveryHasMore: true,
  unreadChatCount: {}, // gxsId -> new incoming messages not yet opened
  showMailCompose: false,
  activeTab: 'details',
  mobilePane: 'list', // Phone master/detail navigation: 'list' | 'detail'
  selectedOwnGxsIdForChat: '',
  chatPid: null,
  chatMessages: [],
  chatInputMsg: '',
  attachedImage: null,
  distantChatStatus: null,
  statusPollInterval: null,
  chatDisconnected: false,
  activeDistantChats: {}, // gxsId -> { pid, status, messages, inputMsg, disconnected }
  activeMenu: null,
  showHistoryModal: false,
  historySearchQuery: '',
  fullHistoryMessages: [],
  isHistoryLoading: false,
  pendingChatOpen: null, // gxsId a chat was explicitly asked for from another page
  chatCloseFoundNothing: false, // the core had no connection left to close
  chatEndedByPoll: false, // the status poll saw the tunnel go, we did not close it
  statusPollFailures: 0, // consecutive getDistantChatStatus answers of false
  showEmojiPicker: false,
  attachPath: '', // file being hashed for a retroshare:// link
  isHashing: false,
  attachError: '',
};

function getDistantChatSession(gxsId) {
  if (!gxsId) return null;
  if (!State.activeDistantChats[gxsId]) {
    State.activeDistantChats[gxsId] = {
      pid: null,
      status: null,
      messages: [],
      msgKeys: new Set(),
      inputMsg: '',
      attachedImage: null,
      disconnected: false,
    };
  }
  const session = State.activeDistantChats[gxsId];
  //  Sessions created by an older build of this file have no key set.
  if (!session.msgKeys) session.msgKeys = new Set();
  return session;
}

//  The chat view renders `State.chatMessages`, while the live event handler and
//  the history loader work on the per peer `session.messages`. Those two MUST
//  remain the very same array: the moment one side is *reassigned* instead of
//  mutated, the other one becomes an orphan and the messages written into it
//  are never displayed: a history answer that rebinds `State.chatMessages` to
//  a fresh array leaves every incoming message in the now invisible
//  `session.messages`, and the conversation reads as one-way.
//  Everything below therefore mutates the session array in
//  place, and `State.chatMessages` is only ever re-pointed *at* it.
function chatMessageKey(msg) {
  const text = msg.msg || msg.message || '';
  //  System notices are identified by their text alone: they are re-emitted on
  //  every status poll and must not pile up.
  if (msg.isSystem) return 'sys_' + text;
  const time = msg.sendTime || msg.recvTime || 0;
  return (msg.incoming ? 'in_' : 'out_') + time + '_' + text;
}

//  The text being typed belongs to the conversation it is being typed in. A
//  single State.chatInputMsg is not cleared when the selected peer changes: a
//  message written to one contact then stays in the box when the next
//  conversation opens, one Enter away from the wrong recipient.
function setChatDraft(text) {
  State.chatInputMsg = text;
  const session = State.selectedId ? getDistantChatSession(State.selectedId) : null;
  if (session) session.inputMsg = text;
}

function scrollChatToBottom() {
  setTimeout(() => {
    const element = document.querySelector('.chat-messages');
    if (element) element.scrollTop = element.scrollHeight;
  }, 100);
}

//  Returns true when at least one message was really new, so callers can skip
//  the redraw/scroll when the core just replayed something already displayed.
function addSessionMessages(session, msgs) {
  if (!session || !msgs || msgs.length === 0) return false;
  let added = false;
  msgs.forEach((msg) => {
    if (!msg) return;
    const key = chatMessageKey(msg);
    if (session.msgKeys.has(key)) return;
    session.msgKeys.add(key);
    session.messages.push(msg);
    added = true;
  });
  if (!added) return false;
  session.messages.sort(
    (a, b) => (a.sendTime || a.recvTime || 0) - (b.sendTime || b.recvTime || 0)
  );
  return true;
}

function resetSessionMessages(session, msgs) {
  if (!session) return;
  session.messages.length = 0;
  session.msgKeys.clear();
  addSessionMessages(session, msgs);
}

function addSessionSystemMessage(session, text) {
  return addSessionMessages(session, [{
    incoming: true,
    isSystem: true,
    msg: text,
    sendTime: Math.floor(Date.now() / 1000),
  }]);
}

//  Messages received while the People tab was not mounted -- or before its
//  event handler was installed -- are still sitting in the rswebui event queue
//  buffer, keyed by chat type and distant chat id.
function drainBufferedChatMessages(session) {
  if (!session || !session.pid) return false;
  const owner = rs.events && rs.events[15];
  const buckets = owner && owner.messages ? owner.messages[2] : null;
  const buffered = buckets ? buckets[session.pid] : null;
  if (!buffered || buffered.length === 0) return false;
  return addSessionMessages(session, buffered);
}


//  Details are fetched once and kept for good, which is what makes the lists
//  cheap. The identity being *looked at* is another matter: its reputation,
//  its usage record and its avatar move while the pane is open, so that one is
//  allowed to go stale and be asked again.
const SELECTED_DETAILS_TTL_MS = 60 * 1000;
const detailsFetchedAt = {};
const detailsInFlight = new Set();
const detailsRetryTimers = new Map();
let detailsSelection;

function refreshSelectedIdDetails() {
  const gxsId = State.selectedId;
  if (!peopleUtil.isUsableIdentityId(gxsId)) return;
  const at = detailsFetchedAt[gxsId] || 0;
  if (Date.now() - at < SELECTED_DETAILS_TTL_MS) return;

  //  Asked again over what is already displayed, never by clearing it first:
  //  the entry is what the pane renders, and emptying it would blank the whole
  //  profile for the length of a round trip.
  detailsFetchedAt[gxsId] = Date.now();
  const login = rs.loginKey.generation;
  peopleUtil.loadIdentityDetails(gxsId, true).then((details) => {
    if (rs.loginKey.generation !== login) return;
    if (details && peopleUtil.isUsableIdentityId(String(details.mId || ''))) {
      State.gxsIdToDetailsMap[gxsId] = details;
      m.redraw();
    }
  });
}

function fetchIdDetails(gxsId, attempt = 0) {
  //  A failed lookup is asked again when the user selects the identity again.
  //  Only State.selectedId is a selection: the chat tab also asks for the
  //  "Chatting as" identity in the same render, and comparing with the last
  //  caller's id turned every render into a new selection, which re-sent a
  //  failing lookup at every redraw.
  const isSelected = gxsId === State.selectedId;
  const selectionChanged = attempt === 0 && isSelected && detailsSelection !== gxsId;
  if (attempt === 0 && isSelected) detailsSelection = gxsId;
  if (!peopleUtil.isUsableIdentityId(gxsId)) return;
  const retryFailed = selectionChanged && State.gxsIdToDetailsMap[gxsId] === null && !detailsInFlight.has(gxsId);
  if (retryFailed) State.gxsIdToDetailsMap[gxsId] = undefined;
  if (State.gxsIdToDetailsMap[gxsId] === undefined) {
    const login = rs.loginKey.generation;
    clearTimeout(detailsRetryTimers.get(gxsId));
    detailsRetryTimers.delete(gxsId);
    detailsInFlight.add(gxsId);
    detailsFetchedAt[gxsId] = Date.now();
    State.gxsIdToDetailsMap[gxsId] = null; // Mark as loading
    peopleUtil.loadIdentityDetails(gxsId, attempt > 0 || retryFailed).then((details) => {
      detailsInFlight.delete(gxsId);
      if (rs.loginKey.generation !== login) return;
      const detailsId = details && String(details.mId || '');
      if (details && peopleUtil.isUsableIdentityId(detailsId)) {
        State.gxsIdToDetailsMap[gxsId] = details;
        const pgpId = details.mPgpId;
        if (pgpId && pgpId !== '0000000000000000') {
          State.gpgToGxsIdMap[pgpId.toLowerCase()] = gxsId;
        }
        m.redraw();
      } else if (attempt < 5) {
        //  Bounded retries for every id: the core answers false until it has
        //  loaded an identity into its cache, the "Chatting as" one included.
        const timer = setTimeout(() => {
          detailsRetryTimers.delete(gxsId);
          if (rs.loginKey.generation !== login) return;
          State.gxsIdToDetailsMap[gxsId] = undefined;
          fetchIdDetails(gxsId, attempt + 1);
        }, 250 * (attempt + 1));
        detailsRetryTimers.set(gxsId, timer);
      } else {
        State.gxsIdToDetailsMap[gxsId] = null;
      }
    });
  }
}

function loadGxsIdentities() {
  rs.rsJsonApiRequest('/rsIdentity/getIdentitiesSummaries', {}, (data) => {
    if (data && data.ids) {
      m.redraw();
    }
  });
}

function loadOwnGxsIds() {
  return new Promise((resolve) => {
    peopleUtil.ownIds((ids) => {
      State.ownGxsIds = ids || [];
      if (State.ownGxsIds.length > 0 && !State.selectedOwnGxsIdForChat) {
        State.selectedOwnGxsIdForChat = State.ownGxsIds[0];
      }
      m.redraw();
      resolve();
    });
  });
}

function get64Num(val) {
  if (!val) return 0;
  if (typeof val === 'object') {
    return val.xint64 || parseInt(val.xstr64) || 0;
  }
  return Number(val) || 0;
}

//  RsIdentityUsage::mServiceId is an RsServiceType (rsserviceids.h), a 16 bit
//  service number -- 0x0215 for the forums, 0x0217 for the channels. Matching it
//  against 1..8 can never succeed -- every line reads "Unknown (533)".
const SERVICE_NAMES = {
  0x0012: 'Chat',
  0x0022: 'Mail',
  0x0023: 'Direct mail',
  0x0024: 'Distant mail',
  0x0027: 'Distant chat',
  0x0028: 'GXS tunnels',
  0x0211: 'Identities',
  0x0213: 'Wiki',
  0x0214: 'Wire',
  0x0215: 'Forums',
  0x0216: 'Boards',
  0x0217: 'Channels',
  0x0218: 'Circles',
  0x0219: 'Reputation',
  0x0221: 'Calendar',
  0x0230: 'Distant messages',
};

function getServiceName(serviceId) {
  const id = Number(serviceId);
  return SERVICE_NAMES[id] || ('Unknown (0x' + id.toString(16) + ')');
}

function createUsageString(u) {
  if (!u) return '[Unknown]';
  const serviceName = getServiceName(u.mServiceId);
  const usageCode = u.mUsageCode;

  switch (usageCode) {
    case 0:
      return '[Unknown]';
    case 1:
      return `Admin signature in service ${serviceName}`;
    case 2:
      return `Admin signature verification in service ${serviceName}`;
    case 3:
      return `Creation of author signature in service ${serviceName}`;
    case 4:
    case 7:
      return `Group author for group ${u.mGrpId || 'Unknown'} in service ${serviceName}`;
    case 5:
      return `Message signature creation in group ${u.mGrpId || 'Unknown'} of service ${serviceName}`;
    case 6:
    case 8:
      return `Vote/comment in ${serviceName} service (Group: ${u.mGrpId || 'Unknown'}, Msg: ${u.mMsgId || 'Unknown'})`;
    case 9:
      return `Message in chat room (Id: ${get64Num(u.mAdditionalId)})`;
    case 10:
      return 'Distant message signature validation.';
    case 11:
      return 'Distant message signature creation.';
    case 12:
      return 'Signature validation in distant tunnel system.';
    case 13:
      return 'Signature in distant tunnel system.';
    case 14:
      return 'Received from GXS sync.';
    case 15:
      return 'Received from GXS discovery.';
    case 16:
      return 'Explicit request to friend.';
    case 17:
      return 'Generic signature validation.';
    case 18:
      return 'Generic signature creation.';
    case 19:
      return 'Generic encryption.';
    case 20:
      return 'Generic decryption.';
    case 21:
      return 'Circle membership check.';
    default:
      return `Usage code ${usageCode} in service ${serviceName}`;
  }
}

function getSafeAvatar(details) {
  return details && details.mAvatar ? details.mAvatar : undefined;
}

function getOnlineSslId(gpgId) {
  if (!gpgId) return null;
  const friend = Data.gpgDetails[gpgId.toLowerCase()];
  if (friend && friend.locations) {
    const onlineLoc = friend.locations.find((loc) => loc.isOnline);
    return onlineLoc ? onlineLoc.id : null;
  }
  return null;
}

function isIdentityOnline(gxsId) {
  fetchIdDetails(gxsId);
  const details = State.gxsIdToDetailsMap[gxsId];
  if (details && details.mPgpId && details.mPgpId !== '0000000000000000') {
    const friend = Data.gpgDetails[details.mPgpId.toLowerCase()];
    return friend ? friend.isOnline : false;
  }
  return false;
}

function syncFilter(tab) {
  let newFilter = 'all';
  if (tab === 'OwnIdentity') {
    newFilter = 'own';
  } else if (tab === 'MyContacts') {
    newFilter = 'contacts';
  }

  if (State.activeFilter !== newFilter) {
    State.activeFilter = newFilter;
  }
}

//  The tunnel light, in the product's own status colours rather than the
//  Tailwind palette these were written in.
function getStatusColor(status) {
  switch (status) {
    case 1: return 'var(--warn-ink)';
    case 2: return 'var(--up-ink)';
    case 3: return 'var(--down-ink)';
    default: return 'var(--ink-faint)';
  }
}

function getStatusTooltip(status) {
  switch (status) {
    case 1: return 'Tunnel is pending. Please wait...';
    case 2: return 'End-to-end encrypted conversation established. You can talk!';
    case 3: return 'Your partner closed the conversation.';
    default: return 'Remote status unknown.';
  }
}

function pollDistantChatStatus() {
  if (!State.chatPid) return;
  //  Captured now: the answer lands seconds later on a slow link, and by then
  //  the user may be on another contact, or the page on another tunnel. An
  //  answer about a stale pid must not mark the new conversation as ended.
  const pid = State.chatPid;
  const askedFor = State.selectedId;
  const session = askedFor ? getDistantChatSession(askedFor) : null;

  rs.rsJsonApiRequest(
    '/rsChats/getDistantChatStatus',
    {
      pid,
    },
    (detail, success) => {
      if (State.chatPid !== pid || State.selectedId !== askedFor) return;
      //  getDistantChatStatus answers false once the tunnel is gone from the
      //  core -- died of inaction, closed by the peer, closed by us. Ignoring
      //  that answer left the last known status on screen for good: a dead
      //  conversation kept its green dot and its "You can talk", and the Leave
      //  button then had nothing left to close.
      if (!success || !detail || !detail.retval) {
        State.statusPollFailures += 1;
        if (State.statusPollFailures >= 2) {
          if (session) {
            addSessionSystemMessage(session, 'The distant chat tunnel is gone.');
            session.disconnected = true;
          }
          State.distantChatStatus = null;
          State.chatDisconnected = true;
          State.chatCloseFoundNothing = false;
          State.chatEndedByPoll = true;
          stopStatusPolling();
          m.redraw();
        }
        return;
      }

      State.statusPollFailures = 0;
      State.distantChatStatus = detail.info;
      if (session) {
        session.status = detail.info;

        //  A status line is a message like any other: when one really lands
        //  (the helper drops what is already there) the pane has to follow it,
        //  or "You can talk" sits below the fold and the tunnel looks stuck.
        let statusLineAdded = false;
        if (detail.info.status === 2) {
          statusLineAdded = addSessionSystemMessage(session, 'Tunnel is secured. You can talk!');
          //  The tunnel just went up: anything the peer sent while it was still
          //  pending is waiting in the event buffer.
          drainBufferedChatMessages(session);
        } else if (detail.info.status === 3) {
          statusLineAdded = addSessionSystemMessage(session, 'Your partner closed the conversation.');
        }
        if (statusLineAdded && State.selectedId === askedFor) scrollChatToBottom();
      }
      m.redraw();
    }
  );
}

function startStatusPolling() {
  stopStatusPolling();
  pollDistantChatStatus();
  State.statusPollInterval = setInterval(pollDistantChatStatus, 3000);
}

function stopStatusPolling() {
  if (State.statusPollInterval) {
    clearInterval(State.statusPollInterval);
    State.statusPollInterval = null;
  }
}

function isSystemMsg(msgText) {
  if (!msgText || typeof msgText !== 'string') return true;
  const lower = msgText.toLowerCase();
  return (
    lower.includes('starting distant chat') ||
    lower.includes('please wait for secure tunnel') ||
    lower.includes('tunnel is secured') ||
    lower.includes('chat initiated') ||
    lower.includes('closed the conversation')
  );
}

function initializeDistantChat(force = false) {
  if (!State.selectedId || !State.selectedOwnGxsIdForChat) return;

  const session = getDistantChatSession(State.selectedId);

  // If chat session is already established/initiating for this peer and not forced/disconnected:
  if (!force && session.pid && !session.disconnected) {
    State.chatPid = session.pid;
    State.chatMessages = session.messages;
    State.distantChatStatus = session.status;
    State.chatDisconnected = session.disconnected;
    State.chatInputMsg = session.inputMsg || '';

    drainBufferedChatMessages(session);
    loadChatMessages();
    pollDistantChatStatus();
    startStatusPolling();
    return;
  }

  //  A live tunnel to this peer may exist without this page knowing: opened
  //  from the desktop window, or by the peer, possibly under another of our
  //  identities. Its id is sha1(sorted(own || peer)), so every candidate can
  //  be asked for by id. When one is up, chat as that identity: asking the
  //  core for any other pair digs a second tunnel, and the page then sat on
  //  "Connecting" beside a green tunnel in the desktop UI.
  //
  //  Only a tunnel that can talk (status 2) counts. The core also keeps
  //  entries for tunnels that died -- a peer-opened one it cannot re-dig
  //  itself -- and settling on one of those left the page waiting for good.
  //  Either way the conversation is then opened through
  //  initiateDistantChatConnexion: for an existing pair the core just hands
  //  back the same tunnel id, and its notify pops the desktop window as it
  //  always did. Explicit identity switches (force) skip the probe.
  if (!force) {
    const askedFor = State.selectedId;
    findLiveTunnelIdentity(askedFor, (ownId) => {
      //  The answers come back later; the user may have moved on.
      if (State.selectedId !== askedFor) return;
      if (ownId) State.selectedOwnGxsIdForChat = ownId;
      openDistantChat(session);
    });
    return;
  }

  openDistantChat(session);
}

//  Ask the core about every tunnel id we could share with this peer, one per
//  own identity, and answer with the identity of the one that can talk.
function findLiveTunnelIdentity(peerGxsId, done) {
  const candidates = (State.ownGxsIds || [])
    .map((ownId) => ({ ownId, pid: peopleUtil.distantChatPid(ownId, peerGxsId) }))
    .filter((c) => c.pid);
  if (candidates.length === 0) {
    done(null);
    return;
  }

  const found = [];
  let left = candidates.length;
  candidates.forEach((c) => {
    rs.rsJsonApiRequest('/rsChats/getDistantChatStatus', { pid: c.pid }, (detail, success) => {
      if (success && detail && detail.retval && detail.info) {
        found.push({ ...c, info: detail.info });
      }
      left -= 1;
      if (left > 0) return;
      const live = found.find((f) => f.info.status === 2);
      done(live ? live.ownId : null);
    });
  });
}

function openDistantChat(session) {
  //  Captured now: the initiate answer can land seconds later, after the
  //  user moved to another contact.
  const askedFor = State.selectedId;
  session.pid = null;
  session.status = null;
  resetSessionMessages(session, [
    {
      incoming: true,
      isSystem: true,
      msg: 'Starting distant chat... Please wait for secure tunnel.',
      sendTime: Math.floor(Date.now() / 1000),
    }
  ]);
  session.disconnected = false;

  State.chatPid = null;
  State.chatMessages = session.messages;
  State.distantChatStatus = null;
  State.chatDisconnected = false;
  State.chatCloseFoundNothing = false;
  State.chatEndedByPoll = false;
  State.statusPollFailures = 0;
  State.chatInputMsg = session.inputMsg || '';
  m.redraw();

  rs.rsJsonApiRequest(
    '/rsChats/initiateDistantChatConnexion',
    {
      to_pid: State.selectedId,
      from_pid: State.selectedOwnGxsIdForChat,
      notify: true,
    },
    (res) => {
      //  A refused initiate (unknown own identity, for one) answers with a
      //  null id: taking "000...0" for a tunnel makes the status poll chase
      //  it and declare the conversation gone.
      const hexPid = res && res.pid ? rs.idToHex(res.pid) : '';
      if (!hexPid || /^0+$/.test(hexPid)) {
        //  Refused (unknown own identity, for one). Without a terminal state
        //  the pane said "Please wait for secure tunnel" forever.
        session.disconnected = true;
        addSessionSystemMessage(session, 'The core refused to open the tunnel.');
        if (State.selectedId === askedFor) {
          State.chatDisconnected = true;
          State.chatEndedByPoll = true;
          m.redraw();
        }
        return;
      }
      {
        //  The session keeps its pid whatever is on screen by now; the
        //  page-wide state and the loads/polls belong to the conversation
        //  still being looked at. Without this, a late answer clobbers
        //  State.chatPid and every downstream guard that compares against
        //  it, merging one contact's tunnel into another's view.
        session.pid = hexPid;
        if (State.selectedId !== askedFor) return;

        State.chatPid = hexPid;
        State.distantChatStatus = null;
        drainBufferedChatMessages(session);
        loadChatMessages();
        pollDistantChatStatus();
        startStatusPolling();
      }
    }
  );
}


function loadHistorySlice(session, chatPeerId, count) {
  rs.rsJsonApiRequest('/rsHistory/getMessages', { chatPeerId, loadCount: count }, (data, success) => {
    if (!success || !data || !data.msgs || !session) return;
    if (addSessionMessages(session, data.msgs) && session.pid === State.chatPid) {
      State.chatMessages = session.messages;
      m.redraw();
    }
  });
}

function loadChatMessages() {
  if (!State.chatPid) return;

  //  Captured now: the answer may come back after the user selected another
  //  peer, and it must then land in the session -- and the Chats preview
  //  line -- it was asked for.
  const askedFor = State.selectedId;
  const session = askedFor ? getDistantChatSession(askedFor) : null;
  //  The current tunnel first, then whatever else the core holds with this
  //  contact (other identities, direct chat), so the pane shows the whole
  //  conversation and not only the file of the tunnel just opened.
  const sources = historySourcesFor(State.selectedId);
  const chatPeerId = distantChatIdFor(State.chatPid);
  sources.forEach((other) => {
    if (other.distant_chat_id !== State.chatPid) loadHistorySlice(session, other, HISTORY_PAGE);
  });

  rs.rsJsonApiRequest(
    '/rsHistory/getMessages',
    {
      chatPeerId,
      loadCount: HISTORY_PAGE,
    },
    (data, success) => {
      if (success && data.msgs) {
        if (session) {
          //  Merge, never replace: the session array is the one the view and
          //  the live event handler share.
          addSessionMessages(session, data.msgs);
          if (session.pid === State.chatPid) State.chatMessages = session.messages;
        } else if (State.selectedId === askedFor) {
          State.chatMessages = data.msgs;
        }
        //  The preview line and the scroll belong to the contact this was
        //  asked for: a late answer after a switch must not write the old
        //  conversation's last message under the new contact's key -- nor
        //  delete the new contact's entry when the old query was empty.
        const realUserMsgs = data.msgs.filter(
          (m) => !m.isSystem && !isSystemMsg(m.message || m.msg)
        );
        if (realUserMsgs.length > 0 && askedFor) {
          const last = realUserMsgs[realUserMsgs.length - 1];
          State.chatHistoryMap[askedFor] = {
            lastMsg: last.message || last.msg || '',
            lastTime: last.sendTime || last.recvTime || Math.floor(Date.now() / 1000),
          };
        } else if (askedFor) {
          delete State.chatHistoryMap[askedFor];
        }
        m.redraw();
        if (State.selectedId === askedFor) scrollChatToBottom();
      }
    }
  );
}

function sendDistantChatMessage() {
  const text = (State.chatInputMsg || '').trim();
  const attached = State.attachedImage;
  if ((!text && !attached) || !State.chatPid || !State.selectedId) return;

  const fullMsg = attached
    ? (text ? `${text}\n${attached.imgTag}` : attached.imgTag)
    : text;

  // Capture the recipient and sender before the request can outlive this view.
  const recipientId = State.selectedId;
  const ownId = State.selectedOwnGxsIdForChat;
  const session = getDistantChatSession(recipientId);
  const chatPid = State.chatPid;
  const isCurrentChat = () => State.selectedId === recipientId
    && State.selectedOwnGxsIdForChat === ownId
    && State.chatPid === chatPid
    && State.activeDistantChats[recipientId] === session;
  const cid = {
    broadcast_status_peer_id: '00000000000000000000000000000000',
    type: 2, // TYPE_PRIVATE_DISTANT
    peer_id: '00000000000000000000000000000000',
    distant_chat_id: chatPid,
    lobby_id: { xstr64: '0' },
  };

  setChatDraft('');
  State.attachedImage = null;
  if (session) session.attachedImage = null;

  rs.rsJsonApiRequest(
    '/rsChats/sendChat',
    {
      id: cid,
      msg: fullMsg,
    },
    (data, success) => {
      if (success) {
        const echoMsg = {
          chat_id: cid,
          msg: fullMsg,
          sendTime: Math.floor(Date.now() / 1000),
          incoming: false,
          lobby_peer_gxs_id: ownId,
        };
        addSessionMessages(session, [echoMsg]);
        if (isCurrentChat()) State.chatMessages = session.messages;
        State.chatHistoryMap[recipientId] = {
          lastMsg: fullMsg,
          lastTime: echoMsg.sendTime,
        };
        m.redraw();
        if (isCurrentChat()) scrollChatToBottom();
      } else {
        console.error('[RS] Failed to send distant chat message:', data);
        //  No size limit is involved: getMaxMessageSecuritySize() answers 0,
        //  unlimited, for distant chat, and the core slices anything longer
        //  than 15000 characters and reassembles it on the other side. Blaming
        //  the payload was a guess, and a wrong one.
        toast.error('Message not sent', {
          description: 'The tunnel may have closed. Check the connection state above.',
        });
        // Restore only the saved conversation's draft, preserving newer typing.
        if (!session.inputMsg) session.inputMsg = text;
        if (isCurrentChat() && !State.chatInputMsg) State.chatInputMsg = session.inputMsg;
        m.redraw();
      }
    }
  );
}

//  Changing the identity we talk as means another tunnel: its id is
//  sha1(sorted(own || peer)), so the one built for the previous identity is a
//  different tunnel, and nothing but this closes it: without it the previous
//  one is left open and digging.
function switchChatIdentity(ownGxsId) {
  const previousPid = State.chatPid;
  State.selectedOwnGxsIdForChat = ownGxsId;

  if (!previousPid) {
    initializeDistantChat(true);
    return;
  }
  rs.rsJsonApiRequest(
    '/rsChats/closeDistantChatConnexion',
    { pid: previousPid },
    () => initializeDistantChat(true)
  );
}

//  Ending the conversation on our side. `closed` is what the core answered:
//  false means it had no connection left for that tunnel id, which the card
//  then says rather than claiming the user just closed something.
function leaveDistantChat(closed) {
  if (State.selectedId && State.activeDistantChats[State.selectedId]) {
    delete State.activeDistantChats[State.selectedId];
  }
  State.chatPid = null;
  State.chatMessages = [];
  State.distantChatStatus = null;
  State.chatDisconnected = true;
  State.chatCloseFoundNothing = !closed;
  State.chatEndedByPoll = false;
  State.statusPollFailures = 0;
  stopStatusPolling();
  m.redraw();
}

function findDistantChatSession(msgPid) {
  let session = null;
  let targetGxsId = null;
  Object.keys(State.activeDistantChats || {}).forEach((id) => {
    const candidate = State.activeDistantChats[id];
    if (candidate && candidate.pid === msgPid) {
      session = candidate;
      targetGxsId = id;
    }
  });

  //  The tunnel can be answered before `initiateDistantChatConnexion` has
  //  registered its pid on the session: adopt the visible conversation.
  if (!session && State.chatPid === msgPid && State.selectedId) {
    targetGxsId = State.selectedId;
    session = getDistantChatSession(targetGxsId);
    session.pid = msgPid;
  }
  return { session, targetGxsId };
}

//  The page-wide chat fields (pid, status, messages) belong to one contact at
//  a time. Selecting another one must not leave them pointing at the previous
//  tunnel: the mount-time poll then asked about a pid the core may have
//  dropped, and its "gone" answer ended the new conversation before it began.
function selectChatContact(gxsId) {
  stopStatusPolling();
  const session = gxsId ? getDistantChatSession(gxsId) : null;
  State.chatPid = session ? session.pid : null;
  State.chatMessages = session ? session.messages : [];
  State.distantChatStatus = session ? session.status : null;
  State.chatDisconnected = session ? Boolean(session.disconnected) : false;
  State.chatCloseFoundNothing = false;
  State.chatEndedByPoll = false;
  State.statusPollFailures = 0;
  State.chatInputMsg = session ? (session.inputMsg || '') : '';
  State.attachedImage = session ? (session.attachedImage || null) : null;
}

function isDistantChatActive(gxsId) {
  const session = gxsId && State.activeDistantChats[gxsId];
  return Boolean(
    session
      && session.pid
      && !session.disconnected
      && session.status
      && session.status.status === 2
  );
}

// A tunnel can survive a page reload, while activeDistantChats cannot. Resolve
// its deterministic id against the small set of identities we can actually be
// chatting with, so background messages still reach the People counter.
async function resolveDistantChatPeer(msgPid) {
  const ownIds = State.ownGxsIds.length > 0
    ? State.ownGxsIds
    : await peopleUtil.ownIds();
  if (State.ownGxsIds.length === 0) State.ownGxsIds = ownIds || [];

  const candidates = new Set([
    State.selectedId,
    ...Object.keys(State.chatHistoryMap || {}),
    ...Object.keys(State.activeDistantChats || {}),
  ].filter(peopleUtil.isUsableIdentityId));
  peopleUtil.contactlist(rs.userList.users || []).forEach((user) => {
    if (user && peopleUtil.isUsableIdentityId(user.mGroupId)) candidates.add(user.mGroupId);
  });

  for (const ownId of ownIds || []) {
    for (const peerId of candidates) {
      if (peopleUtil.distantChatPid(ownId, peerId) === msgPid) return peerId;
    }
  }
  return null;
}

function recordDistantChatMessage(chatMessage, msgPid, session, targetGxsId) {
  if (!session || !targetGxsId) return;

  if (!addSessionMessages(session, [chatMessage])) return;

  if (targetGxsId) {
    State.chatHistoryMap[targetGxsId] = {
      lastMsg: chatMessage.msg || chatMessage.message || '',
      lastTime: chatMessage.sendTime || chatMessage.recvTime || Math.floor(Date.now() / 1000),
    };
    const isOpenConversation = m.route.get().split('/')[1] === 'people'
      && State.activeTab === 'chat'
      && State.selectedId === targetGxsId
      && (window.innerWidth > 700 || State.mobilePane === 'detail');
    if (chatMessage.incoming === true && !isOpenConversation) {
      State.unreadChatCount[targetGxsId] = (State.unreadChatCount[targetGxsId] || 0) + 1;
    }
  }

  //  The view renders State.chatMessages, so it has to point at the session
  //  that just received the message when that session is the visible one.
  if (session.pid === State.chatPid) State.chatMessages = session.messages;

  m.redraw();
  if (State.selectedId === targetGxsId) scrollChatToBottom();
}

//  Live incoming distant chat message, coming from the rsEvents stream.
function receiveDistantChatMessage(chatMessage) {
  const msgCid = chatMessage && chatMessage.chat_id;
  if (!msgCid || msgCid.type !== 2) return;

  const msgPid = rs.idToHex(msgCid.distant_chat_id);
  if (!msgPid) return;

  const known = findDistantChatSession(msgPid);
  if (known.session) {
    recordDistantChatMessage(chatMessage, msgPid, known.session, known.targetGxsId);
    return;
  }

  resolveDistantChatPeer(msgPid).then((targetGxsId) => {
    if (!targetGxsId) return;
    const session = getDistantChatSession(targetGxsId);
    session.pid = msgPid;
    recordDistantChatMessage(chatMessage, msgPid, session, targetGxsId);
  });
}

function markDistantChatRead(gxsId) {
  if (gxsId) State.unreadChatCount[gxsId] = 0;
}

//  Two /rsHistory/getMessages per known identity, and a node knows hundreds of
//  them. Fired all at once they fill the browser's six sockets and the JSON
//  API's single service thread, so everything the user is actually waiting for
//  -- the chat room list, an avatar, a forum -- queues behind the preload. Run
//  them a few at a time: the same work gets done, but interactive requests keep
//  getting a slot.
const HISTORY_PRELOAD_CONCURRENCY = 4;

//  `newerOnly` keeps the previous behaviour of the two callers: the distant
//  history is the first answer and simply wins, the private one only replaces
//  it when it carries a more recent message.
function rememberLastHistoryMessage(gxsId, msgData, success, newerOnly) {
  if (!success || !msgData || !msgData.msgs) return;
  const userMsgs = msgData.msgs.filter(
    (m) => !m.isSystem && !isSystemMsg(m.message || m.msg)
  );
  if (userMsgs.length === 0) return;

  const last = userMsgs[userMsgs.length - 1];
  const lastTime = last.sendTime || last.recvTime || Math.floor(Date.now() / 1000);
  const existing = State.chatHistoryMap[gxsId];
  if (newerOnly && existing && lastTime <= existing.lastTime) return;

  State.chatHistoryMap[gxsId] = {
    lastMsg: last.message || last.msg || '',
    lastTime,
  };
  m.redraw();
}

function historyPreloadTask(gxsId, chatPeerId, newerOnly, login) {
  return async () => {
    if (rs.loginKey.generation !== login || State.mainTab !== 'chats' || m.route.get().split('/')[1] !== 'people') {
      return;
    }
    const pid = chatPeerId.distant_chat_id;
    if (historyPreloadedPids.has(pid)) {
      return;
    }
    historyPreloadedPids.add(pid);
    historyAttemptedPids.set(pid, (historyAttemptedPids.get(pid) || 0) + 1);
    return rs.rsJsonApiRequest(
      '/rsHistory/getMessages',
      { chatPeerId, loadCount: 20 },
      (msgData, success) => {
        if (rs.loginKey.generation !== login) return;
        if (!success || !Array.isArray(msgData?.msgs)) historyPreloadedPids.delete(pid);
        rememberLastHistoryMessage(gxsId, msgData, success, newerOnly);
      },
      true, {}, JSON.parse, JSON.stringify, null, { timeout: HISTORY_DISCOVERY_TIMEOUT_MS }
    );
  };
}

function distantChatIdFor(pid) {
  return {
    broadcast_status_peer_id: '00000000000000000000000000000000',
    type: 2, // TYPE_PRIVATE_DISTANT
    peer_id: '00000000000000000000000000000000',
    distant_chat_id: pid,
    lobby_id: { xstr64: '0' },
  };
}

function privateChatIdFor(sslId) {
  return {
    broadcast_status_peer_id: '00000000000000000000000000000000',
    type: 1, // TYPE_PRIVATE
    peer_id: sslId,
    distant_chat_id: '00000000000000000000000000000000',
    lobby_id: { xstr64: '0' },
  };
}

//  Private chat history is keyed by the *location* (SSL) id of the friend, not
//  by their PGP id. A PGP id is half the length of an RsPeerId, so the core
//  cannot parse it: it builds a null id -- which happens to be the key of the
//  public/broadcast history -- and prints a stack trace for every single
//  request. One identity per known PGP key means hundreds of those per visit.
function locationIdsOf(gxsId) {
  const details = State.gxsIdToDetailsMap[gxsId];
  const pgpId = details?.mPgpId || rs.userList.userMap[gxsId]?.pgpId;
  if (!pgpId || pgpId === '0000000000000000') return [];
  const friend = Data.gpgDetails[pgpId.toLowerCase()];
  if (!friend || !friend.locations) return [];
  return friend.locations.map((loc) => loc && loc.id).filter(Boolean);
}

//  Only peers we can actually have a conversation with are probed. Sweeping
//  every identity the node ever saw -- tens of thousands on an old profile --
//  is what made the Chats badge climb for minutes at every visit, one tick per
//  answer, and start over at every click on the tab.
function chatPeerCandidates() {
  const ids = new Set();

  peopleUtil.contactlist(rs.userList.users || []).forEach((u) => {
    if (u && u.mGroupId) ids.add(u.mGroupId);
  });
  Object.keys(State.chatHistoryMap || {}).forEach((id) => ids.add(id));
  Object.keys(State.activeDistantChats || {}).forEach((id) => ids.add(id));

  //  Identities that belong to one of our own friends: their direct chat
  //  history is part of the same conversation as far as the user is concerned.
  (rs.userList.users || []).forEach((u) => {
    const gxsId = u && u.mGroupId;
    if (gxsId && !ids.has(gxsId) && locationIdsOf(gxsId).length > 0) ids.add(gxsId);
  });

  return Array.from(ids).filter(peopleUtil.isUsableIdentityId);
}

const HISTORY_DISCOVERY_BATCH_SIZE = 25;
const HISTORY_DISCOVERY_TIMEOUT_MS = 15000;
let historyPreloadRunning = false;
let historyPreloadLogin = null;
const historyPreloadedPids = new Set();
const historyAttemptedPids = new Map();
let historySourcesKey = '';
let historyCandidates = [];

function refreshPeopleHistoryDiscovery() {
  const login = rs.loginKey.generation;
  if (historyPreloadLogin !== login) {
    historyPreloadLogin = login;
    historyPreloadRunning = false;
    State.historyDiscoveryHasMore = true;
    historyPreloadedPids.clear();
    historyAttemptedPids.clear();
    historySourcesKey = '';
    historyCandidates = [];
  }
  const peers = chatPeerCandidates();
  const ownIds = State.ownGxsIds || [];
  const key = JSON.stringify([peers, ownIds]);
  if (key !== historySourcesKey) {
    const sources = new Map();
    peers.forEach((gxsId) => ownIds.forEach((ownId) => {
      const pid = peopleUtil.distantChatPid(ownId, gxsId);
      if (pid) sources.set(pid, { gxsId, pid });
    }));
    historyCandidates = Array.from(sources.values());
    historySourcesKey = key;
  }
  State.historyDiscoveryHasMore = historyCandidates.some(({ pid }) => !historyPreloadedPids.has(pid));
  return historyCandidates;
}

function preloadAllChatHistory(loadMore = false) {
  if (State.mainTab !== 'chats') return;
  refreshPeopleHistoryDiscovery();
  const login = rs.loginKey.generation;
  if (historyPreloadRunning) return;
  if (!loadMore && historyAttemptedPids.size) return;

  historyPreloadRunning = true;
  State.historyDiscoveryLoading = true;
  m.redraw();

  peopleUtil.ownIds((ownIds) => {
    if (rs.loginKey.generation !== login) return;
    State.ownGxsIds = ownIds || [];
    const tasks = refreshPeopleHistoryDiscovery()
      .filter(({ pid }) => !historyPreloadedPids.has(pid))
      .sort((a, b) => (historyAttemptedPids.get(a.pid) || 0) - (historyAttemptedPids.get(b.pid) || 0))
      .slice(0, HISTORY_DISCOVERY_BATCH_SIZE)
      .map(({ gxsId, pid }) => historyPreloadTask(gxsId, distantChatIdFor(pid), true, login));

    if (tasks.length === 0) {
      historyPreloadRunning = false;
      State.historyDiscoveryLoading = false;
      State.historyDiscoveryHasMore = false;
      m.redraw();
      return;
    }
    Data.runQueued(tasks, HISTORY_PRELOAD_CONCURRENCY).finally(() => {
      if (rs.loginKey.generation !== login) return;
      historyPreloadRunning = false;
      State.historyDiscoveryLoading = false;
      refreshPeopleHistoryDiscovery();
      m.redraw();
    });
  });
}

//  Everything the core may hold with this contact: one distant chat file per
//  own identity we could have talked as (the tunnel id is derived from the
//  pair), plus the direct chat file of every location of the friend behind
//  the identity. The conversation pane and the history browser read the same.
function historySourcesFor(gxsId) {
  const queries = [];
  const pids = new Set();
  (State.ownGxsIds || []).forEach((ownId) => {
    const pid = peopleUtil.distantChatPid(ownId, gxsId);
    if (pid) pids.add(pid);
  });
  pids.forEach((pid) => queries.push(distantChatIdFor(pid)));
  locationIdsOf(gxsId).forEach((sslId) => queries.push(privateChatIdFor(sslId)));
  return queries;
}

//  Reading further back. p3HistoryMgr::getMessages takes a count and always
//  answers with the newest ones -- no cursor -- so older text means asking
//  every source for a bigger slice and letting addSessionMessages() drop what
//  is already here. Same mechanism as the chat rooms (chat_state.js).
const HISTORY_PAGE = 50;

function loadOlderChatHistory(done) {
  const gxsId = State.selectedId;
  const session = gxsId ? getDistantChatSession(gxsId) : null;
  if (!session || session.historyLoading || session.historyExhausted) return false;

  const queries = historySourcesFor(gxsId);
  if (queries.length === 0) return false;

  session.historyLoading = true;
  const wanted = (session.historyLoaded || HISTORY_PAGE) + HISTORY_PAGE * 2;
  let left = queries.length;
  let anyFull = false;

  queries.forEach((chatPeerId) => {
    rs.rsJsonApiRequest('/rsHistory/getMessages', { chatPeerId, loadCount: wanted }, (data, success) => {
      if (success && data && data.msgs) {
        if (data.msgs.length >= wanted) anyFull = true;
        addSessionMessages(session, data.msgs);
      }
      left -= 1;
      if (left > 0) return;
      session.historyLoading = false;
      session.historyLoaded = wanted;
      //  Every source answered with fewer than asked: nothing older is left.
      if (!anyFull) session.historyExhausted = true;
      if (session.pid === State.chatPid) State.chatMessages = session.messages;
      m.redraw();
      //  done() restores a scroll position measured in the pane of the
      //  conversation that asked; fired after a switch it would perturb the
      //  new one (same rule as the rooms' loadOlderHistory).
      if (done && State.selectedId === gxsId) done();
    });
  });
  return true;
}

function loadAllHistoryForSelectedPeer(callback) {
  if (!State.selectedId) return;

  State.isHistoryLoading = true;
  State.fullHistoryMessages = [];
  m.redraw();

  const queries = historySourcesFor(State.selectedId);

  if (queries.length === 0) {
    State.isHistoryLoading = false;
    m.redraw();
    if (callback) callback();
    return;
  }

  let accumulatedMsgs = [];
  let completed = 0;

  queries.forEach((chatPeerId) => {
    rs.rsJsonApiRequest(
      '/rsHistory/getMessages',
      {
        chatPeerId,
        loadCount: 0, // 0 = load all messages in C++
      },
      (msgData, success) => {
        if (success && msgData && msgData.msgs) {
          accumulatedMsgs = accumulatedMsgs.concat(msgData.msgs);
        }
        completed++;
        if (completed === queries.length) {
          const map = new Map();
          accumulatedMsgs.forEach((mItem) => {
            const text = mItem.msg || mItem.message || '';
            const key = `${mItem.sendTime || mItem.recvTime}_${text}`;
            if (!map.has(key)) map.set(key, mItem);
          });
          const uniqueMsgs = Array.from(map.values());
          uniqueMsgs.sort((a, b) => (a.sendTime || a.recvTime) - (b.sendTime || b.recvTime));
          State.fullHistoryMessages = uniqueMsgs;
          State.isHistoryLoading = false;
          m.redraw();
          if (callback) callback();
        }
      }
    );
  });
}

module.exports = {
  State,
  getDistantChatSession,
  isDistantChatActive,
  addSessionMessages,
  drainBufferedChatMessages,
  receiveDistantChatMessage,
  markDistantChatRead,
  scrollChatToBottom,
  isSystemMsg,
  preloadAllChatHistory,
  refreshPeopleHistoryDiscovery,
  loadAllHistoryForSelectedPeer,
  loadOlderChatHistory,
  fetchIdDetails,
  loadGxsIdentities,
  loadOwnGxsIds,
  get64Num,
  getServiceName,
  createUsageString,
  getSafeAvatar,
  getOnlineSslId,
  isIdentityOnline,
  syncFilter,
  getStatusColor,
  getStatusTooltip,
  pollDistantChatStatus,
  startStatusPolling,
  stopStatusPolling,
  initializeDistantChat,
  loadChatMessages,
  sendDistantChatMessage,
  leaveDistantChat,
  selectChatContact,
  setChatDraft,
  switchChatIdentity,
  refreshSelectedIdDetails,
};
