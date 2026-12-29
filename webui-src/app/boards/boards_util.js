const m = require('mithril');
const rs = require('rswebui');
const peopleUtil = require('people/people_util');
const widget = require('widgets');
const toast = require('toast');
const icon = require('icon');

const GROUP_SUBSCRIBE_ADMIN = 0x01; // means: you have the admin key for this group
const GROUP_SUBSCRIBE_PUBLISH = 0x02; // means: you have the publish key for thiss group. Typical use: publish key in channels are shared with specific friends.
const GROUP_SUBSCRIBE_SUBSCRIBED = 0x04; // means: you are subscribed to a group, which makes you a source for this group to your friend nodes.
const GROUP_SUBSCRIBE_NOT_SUBSCRIBED = 0x08;

//  mSubscribeFlags is a set of bits, so it is tested, never compared: a group
//  whose publish key another node shared with this one reads publish +
//  subscribed (6), which is neither 4 nor admin + publish + subscribed (7).
//  "Mine" follows the Qt client: subscribed and holding the admin key.
const isSubscribed = (flags) => (flags & GROUP_SUBSCRIBE_SUBSCRIBED) !== 0;
const isMine = (flags) => isSubscribed(flags) && (flags & GROUP_SUBSCRIBE_ADMIN) !== 0;
const GXS_VOTE_DOWN = 0x0001;
const GXS_VOTE_UP = 0x0002;
// rsgxscommon.h: vote flags belong to this node, not the selected identity.
const POST_VOTE_MASK = 0x00030000;
const POST_VOTE_UP = 0x00010000;
const POST_VOTE_DOWN = 0x00020000;
const postVoteStates = new Map();
let postVoteLogin;

// rsgxscircles.h:50
const PUBLIC = 1; // Public distribution
const EXTERNAL = 2; // Restricted to an external circle, based on GxsIds
const NODES_GROUP = 3;

const Data = {
  DisplayBoards: {}, // boardID -> board info
  Posts: {}, // boardID, PostID -> {post, isSearched}
  Comments: {}, // threadID, msgID -> {Comment, showReplies}
  loading: new Set(),
  errors: {},
};

// Older Qt clients store board notes as rich HTML. Render them as readable,
// inert text in the web UI instead of exposing the markup and embedded CSS.
function plainText(value) {
  if (value === null || value === undefined) return '';
  const text = String(value);
  if (!/<\/?[a-z][^>]*>/i.test(text)) return text.trim();
  return text
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(nbsp|#160);/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, '\'')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

const BOARD_POST_BATCH_SIZE = 25;
const BOARD_REQUEST_TIMEOUT_MS = 30000;

function requestBoardContent(path, data) {
  return rs.rsJsonApiRequest(path, data, undefined, true, {}, JSON.parse, JSON.stringify, null, {
    timeout: BOARD_REQUEST_TIMEOUT_MS,
  });
}

/**
 * How a content request ended. Only a cut answer is worth asking again in
 * smaller pieces: a slow core or an error would just fail again, slower.
 */
const BATCH_LOADED = 'loaded';
const BATCH_CUT = 'cut';
const BATCH_FAILED = 'failed';

async function updateContent(content, boardid) {
  const requested = Array.isArray(content) ? content : [content];
  const msgIds = requested
    .map((item) => item.mMsgId || item.msgId || item)
    .filter(Boolean);
  if (msgIds.length === 0) return BATCH_FAILED;
  try {
    const res = await requestBoardContent('/rsPosted/getBoardContent', {
      boardId: boardid,
      contentsIds: msgIds,
    });
    if (res && res.body && res.body.retval) {
      const posts = res.body.posts || res.body.postList || [];
      const comments = res.body.comments || res.body.commentList || [];
      const votes = res.body.votes || res.body.voteList || [];

      if (posts.length > 0) {
        if (!Data.Posts[boardid]) Data.Posts[boardid] = {};
        posts.forEach((post) => {
          const msgId = post.mMeta && post.mMeta.mMsgId;
          if (msgId) Data.Posts[boardid][msgId] = { post, isSearched: true };
        });
        m.redraw();
      } else if (comments.length > 0 && requested.length === 1) {
        const threadId = requested[0].mThreadId || comments[0].mMeta.mThreadId;
        if (Data.Comments[threadId] === undefined) {
          Data.Comments[threadId] = {};
        }
        Data.Comments[threadId][msgIds[0]] = comments[0];
        m.redraw();
      } else if (votes.length > 0) {
        const vote = votes[0];
        if (
          Data.Comments[vote.mMeta.mThreadId] &&
          Data.Comments[vote.mMeta.mThreadId][vote.mMeta.mParentId]
        ) {
          if (vote.mVoteType === GXS_VOTE_UP) {
            Data.Comments[vote.mMeta.mThreadId][vote.mMeta.mParentId].mUpVotes += 1;
          }
          if (vote.mVoteType === GXS_VOTE_DOWN) {
            Data.Comments[vote.mMeta.mThreadId][vote.mMeta.mParentId].mDownVotes += 1;
          }
          m.redraw();
        }
      }
      return BATCH_LOADED;
    }
    //  No answer at all: the core is gone, so stop loading the board.
    if (!res || (res.status === 0 && !res.timedOut)) {
      throw new Error('Could not load board posts. Please try again.');
    }
    //  The catch path of rsJsonApiRequest gives a cut 200 an empty body.
    return res.status === 200 && res.body?.retval === undefined ? BATCH_CUT : BATCH_FAILED;
  } catch (err) {
    console.warn('updateContent error:', err);
    throw err;
  }
}

// Same as the channel loader: a post can carry base64 media, and the JSON API
// cuts a response it cannot flush in time. Retry a cut batch as two smaller
// ones until the offending post is isolated, instead of dropping the 25 of them
// on a single console.warn. Any other failure is not split: against a slow or
// failing core one batch would turn into 2N-1 doomed requests.
async function updateContentBatch(contentIds, boardid) {
  const result = await updateContent(contentIds, boardid);
  if (result === BATCH_LOADED) return true;
  if (result !== BATCH_CUT || contentIds.length <= 1) {
    console.warn('Unable to load board content item', contentIds[0]);
    return false;
  }

  const middle = Math.ceil(contentIds.length / 2);
  const firstLoaded = await updateContentBatch(contentIds.slice(0, middle), boardid);
  const secondLoaded = await updateContentBatch(contentIds.slice(middle), boardid);
  return firstLoaded && secondLoaded;
}

const inFlightBoards = {};

async function updateDisplayBoards(keyid, details, retry = false) {
  if (!keyid) return Promise.resolve();

  // 1. Fast path: if posts for this board are already loaded in memory, render instantly and do not re-fetch
  if (!retry && Data.DisplayBoards[keyid] && Data.Posts[keyid] && Object.keys(Data.Posts[keyid]).length > 0) {
    m.redraw();
    return Promise.resolve();
  }

  // 2. Prevent duplicate concurrent HTTP requests for the same board ID
  if (inFlightBoards[keyid]) {
    return inFlightBoards[keyid];
  }

  Data.loading.add(keyid);
  delete Data.errors[keyid];
  m.redraw();
  inFlightBoards[keyid] = (async () => {
    try {
      // Fetch board info metadata if missing
      if (!Data.DisplayBoards[keyid]) {
        const res1 = await requestBoardContent('/rsPosted/getBoardsInfo', {
          boardsIds: [keyid],
        });
        if (res1 && res1.body && res1.body.boardsInfo && res1.body.boardsInfo.length > 0) {
          details = res1.body.boardsInfo[0];
          Data.DisplayBoards[keyid] = {
            name: details.mMeta.mGroupName,
            isSearched: true,
            description: details.mDescription,
            image: details.mGroupImage,
            author: details.mMeta.mAuthorId,
            subscribeFlags: details.mMeta.mSubscribeFlags,
            isSubscribed: isSubscribed(details.mMeta.mSubscribeFlags),
            posts: details.mMeta.mVisibleMsgCount,
            activity: details.mMeta.mLastPost,
            created: details.mMeta.mPublishTs,
            all: details,
          };
          m.redraw();
        } else {
          throw new Error('Could not load board details. Please try again.');
        }
      }

      if (!Data.Posts[keyid]) {
        Data.Posts[keyid] = {};
      }

      // Load lightweight post metadata first, then fetch complete posts newest
      // first in page-sized batches. The first page can render without waiting
      // for every image and older post in a large board.
      const summariesRes = await requestBoardContent('/rsPosted/getBoardPostSummaries', {
        boardId: keyid,
      });
      const summaries = summariesRes && summariesRes.body && summariesRes.body.retval
        && Array.isArray(summariesRes.body.summaries)
        ? summariesRes.body.summaries
        : null;
      if (summariesRes.status === 0 || summariesRes.status >= 400 && ![404, 405].includes(summariesRes.status)) {
        throw new Error('Could not load board posts. Please try again.');
      }

      if (summaries) {
        summaries.sort((a, b) => Number((b.mPublishTs && b.mPublishTs.xint64) || b.mPublishTs || 0)
          - Number((a.mPublishTs && a.mPublishTs.xint64) || a.mPublishTs || 0));
        for (let i = 0; i < summaries.length; i += BOARD_POST_BATCH_SIZE) {
          const batch = summaries.slice(i, i + BOARD_POST_BATCH_SIZE)
            .filter((summary) => !Data.Posts[keyid][summary.mMsgId]);
          if (batch.length && !await updateContentBatch(batch, keyid)) {
            Data.errors[keyid] = 'Some posts could not be loaded. Try again.';
          }
        }
      } else {
        // Compatibility fallback for RetroShare cores which do not yet expose
        // getBoardPostSummaries.
        const resAll = await requestBoardContent('/rsPosted/getBoardAllContent', {
          boardId: keyid,
        });
        if (!resAll?.body?.retval) throw new Error('Could not load board posts. Please try again.');
        const posts = resAll.body.posts || resAll.body.postList || [];
        posts.forEach((post) => {
          const msgId = (post.mMeta && post.mMeta.mMsgId) || post.mMsgId;
          if (msgId) Data.Posts[keyid][msgId] = { post, isSearched: true };
        });
        m.redraw();
      }
    } catch (err) {
      console.warn('updateDisplayBoards network error for board:', keyid, err);
      Data.errors[keyid] = err.message || 'Could not load board posts. Please try again.';
    } finally {
      delete inFlightBoards[keyid];
      Data.loading.delete(keyid);
      m.redraw();
    }
  })();

  return inFlightBoards[keyid];
}

const BoardSummary = () => {
  return {
    view: (vnode) => {
      const details = vnode.attrs.details;
      const bname = details.mGroupName || details.name || 'Unnamed board';
      const description = plainText(details.mDescription || details.description);

      return m(
        'tr.group-row',
        {
          key: details.mGroupId,
          class: details.isSearched === false ? 'hidden' : '',
          onclick: () => {
            m.route.set('/boards/:tab/:mGroupId', {
              tab: vnode.attrs.category,
              mGroupId: details.mGroupId,
            });
          },
        },
        [
          m('td.group-row__name', m('.group-row__inner', [
            m('.group-row__mark', icon('th-large')),
            m('.group-row__text', [
              m(m.route.Link, {
                class: 'group-row__title',
                href: `/boards/${vnode.attrs.category}/${details.mGroupId}`,
                onclick: (event) => event.stopPropagation(),
              }, bname),
              description ? m('span.group-row__desc', description) : null,
            ]),
          ])),
          m('td.group-row__posts', details.mVisibleMsgCount ?? 0),
          m('td.group-row__activity', rs.getTimestampValue(details.mLastPost)
            ? rs.formatTimestamp(details.mLastPost) : '—'),
        ]
      );
    },
  };
};

const BoardTable = () => {
  return {
    view: (vnode) =>
      m('table.group-table', [
        m('thead', [
          m('tr', [
            m('th[scope=col]', 'Board'),
            m('th.group-row__posts[scope=col]', 'Posts'),
            m('th.group-row__activity[scope=col]', 'Last post'),
          ]),
        ]),
        vnode.children,
      ]),
  };
};

//  Module level: the search field is gone while a board is open, and the list
//  refresh brings new objects. Both must still show the filter that applies.
let boardsSearchString = '';

function filterBoards(list, value) {
  const query = (value || '').toLowerCase();
  (list || []).forEach((board) => {
    const name = (board.mGroupName || board.name || '').toLowerCase();
    board.isSearched = !query || name.includes(query);
  });
}

const SearchBar = () => {
  return {
    view: (vnode) => {
      filterBoards(vnode.attrs.list, boardsSearchString);
      return m(widget.SearchField, {
        placeholder: 'Search boards',
        value: boardsSearchString,
        onclear: () => { boardsSearchString = ''; },
        oninput: (e) => { boardsSearchString = e.target.value; },
      });
    },
  };
};

function popupmessage(message, modalClass = '', options = {}) {
  widget.popupMessage(message, modalClass, options);
}

//  Replace the cached post only once the core's background tally has moved
//  past the pre-vote counts: a blind fixed-delay refetch could land BEFORE
//  the retally (one board per tick, asynchronous write), revert the
//  optimistic bump on screen, and stick -- updateDisplayBoards never
//  refreshes cached content. Bounded retries; on give-up the bump stays.
function refetchPostAfterRetally(postGrpId, postMsgId, baseline, attempt = 0, generation = rs.loginKey.generation) {
  setTimeout(async () => {
    if (rs.loginKey.generation !== generation) return;
    try {
      const res = await rs.rsJsonApiRequest('/rsPosted/getBoardContent', {
        boardId: postGrpId,
        contentsIds: [postMsgId],
      });
      if (rs.loginKey.generation !== generation) return;
      const post = res && res.body && res.body.retval
        && ((res.body.posts || res.body.postList || [])[0]);
      if (!post) return;
      const up = Number(post.mUpVotes || 0);
      const down = Number(post.mDownVotes || 0);
      if (up === baseline.up && down === baseline.down) {
        if (attempt < 3) refetchPostAfterRetally(postGrpId, postMsgId, baseline, attempt + 1, generation);
        return;
      }
      if (!Data.Posts[postGrpId]) Data.Posts[postGrpId] = {};
      Data.Posts[postGrpId][postMsgId] = { post, isSearched: true };
      m.redraw();
    } catch (e) { /* a failed refetch leaves the bump */ }
  }, 30000);
}

function getPostVoteState(boardId, msgId, post) {
  const login = JSON.stringify([rs.loginKey.url, rs.loginKey.username, rs.loginKey.generation]);
  if (postVoteLogin !== login) {
    postVoteStates.clear();
    postVoteLogin = login;
  }
  const key = JSON.stringify([boardId, msgId]);
  if (!postVoteStates.has(key)) postVoteStates.set(key, { pending: null, confirmed: null, hasVoted: false });
  const state = postVoteStates.get(key);
  const entry = Data.Posts[boardId]?.[msgId];
  const current = entry?.post || entry || post;
  const flags = Number(current?.mMeta?.mMsgStatus || 0) & POST_VOTE_MASK;
  if (flags === POST_VOTE_UP) state.confirmed = GXS_VOTE_UP;
  else if (flags === POST_VOTE_DOWN) state.confirmed = GXS_VOTE_DOWN;
  state.hasVoted = Boolean(state.hasVoted || state.confirmed || flags || current?.mHaveVoted);
  return state;
}

async function voteForPost(postGrpId, postMsgId, voteType, voterId = null) {
  const state = getPostVoteState(postGrpId, postMsgId);
  if (state.pending || state.hasVoted) return false;
  const generation = rs.loginKey.generation;
  state.pending = voteType;
  m.redraw();
  try {
    let authorId = voterId;
    if (!authorId) {
      //  Goes through people_util so the endpoints and their caching stay in
      //  one place: /rsIdentity/getOwnIds is deprecated and answers 404.
      const ownIds = await peopleUtil.ownIds();
      if (ownIds.length === 0) {
        toast.warning('Create an identity before voting');
        return false;
      }
      authorId = ownIds[0];
    }

    if (rs.loginKey.generation !== generation) return false;
    const res = await rs.rsJsonApiRequest('/rsPosted/voteForPost', {
      postGrpId,
      postMsgId,
      authorId,
      vote: voteType,
    });

    if (rs.loginKey.generation !== generation) return false;
    if (res && res.body && res.body.retval) {
      state.confirmed = voteType;
      state.hasVoted = true;
      //  No immediate refetch: a post's count lives in mMeta.mServiceString,
      //  retallied by the core's background pass -- one board per ~15 s tick,
      //  landing asynchronously -- so an immediate getBoardContent returns
      //  the OLD count and would replace the cached post object out from
      //  under the callers' optimistic +1. Callers bump the number they
      //  render; the refetch below waits for the retally to actually show.
      const entry = Data.Posts[postGrpId] && Data.Posts[postGrpId][postMsgId];
      const baseline = entry && entry.post
        ? { up: Number(entry.post.mUpVotes || 0), down: Number(entry.post.mDownVotes || 0) }
        : null;
      const post = entry?.post || entry;
      if (post) {
        post.mHaveVoted = true;
        if (!post.mMeta) post.mMeta = {};
        post.mMeta.mMsgStatus = (Number(post.mMeta.mMsgStatus || 0) & ~POST_VOTE_MASK)
          | (voteType === GXS_VOTE_UP ? POST_VOTE_UP : POST_VOTE_DOWN);
      }
      if (baseline) refetchPostAfterRetally(postGrpId, postMsgId, baseline);
      m.redraw();
      return true;
    }
    const error = res?.body?.errorMessage || res?.body?.error_message || '';
    if (/post has already been voted/i.test(error)) {
      state.hasVoted = true;
      const refreshed = await requestBoardContent('/rsPosted/getBoardContent', {
        boardId: postGrpId, contentsIds: [postMsgId],
      });
      if (rs.loginKey.generation !== generation) return false;
      const post = refreshed?.body?.retval && (refreshed.body.posts || refreshed.body.postList || [])[0];
      if (post) {
        if (!Data.Posts[postGrpId]) Data.Posts[postGrpId] = {};
        Data.Posts[postGrpId][postMsgId] = { post, isSearched: true };
        getPostVoteState(postGrpId, postMsgId);
      }
    }
  } catch (e) {
    console.error('voteForPost error:', e);
  } finally {
    state.pending = null;
    m.redraw();
  }
  return false;
}

async function voteForComment(boardId, postId, commentId, voteType, authorId) {
  if (!authorId) return false;
  try {
    const res = await rs.rsJsonApiRequest('/rsPosted/voteForComment', {
      boardId,
      postId,
      commentId,
      authorId,
      vote: voteType,
    });
    if (res && res.body && res.body.retval) {
      updateDisplayBoards(boardId);
      m.redraw();
      return true;
    }
    console.warn('voteForComment failed:', res && res.body && res.body.errorMessage);
  } catch (error) {
    console.error('voteForComment error:', error);
  }
  return false;
}

module.exports = {
  Data,
  updateDisplayBoards,
  updateContent,
  BoardSummary,
  BoardTable,
  SearchBar,
  popupmessage,
  voteForPost,
  getPostVoteState,
  voteForComment,
  plainText,
  GXS_VOTE_UP,
  GXS_VOTE_DOWN,
  GROUP_SUBSCRIBE_ADMIN,
  GROUP_SUBSCRIBE_PUBLISH,
  GROUP_SUBSCRIBE_SUBSCRIBED,
  GROUP_SUBSCRIBE_NOT_SUBSCRIBED,
  isSubscribed,
  isMine,
  PUBLIC,
  EXTERNAL,
  NODES_GROUP,
};
