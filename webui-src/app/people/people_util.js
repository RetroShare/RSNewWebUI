const rs = require('rswebui');
const m = require('mithril');
const jdenticon = require('jdenticon');

function checksudo(id) {
  return id === '0000000000000000';
}

//  Distant chat history is not stored under the peer's GXS id but under the
//  *tunnel* id, and the core builds that one as
//  RsGxsTunnelId(sha1(sorted(own_id || peer_id))) truncated to 16 bytes
//  (p3GxsTunnelService::makeGxsTunnelId). Asking `/rsHistory/getMessages` for a
//  GXS id therefore always answers an empty list. There is no API to derive it
//  remotely and no crypto.subtle outside a secure context -- the web UI is
//  served over plain HTTP on the LAN -- so the digest is computed here.
function sha1Hex(bytes) {
  const ml = bytes.length;
  const withPad = bytes.slice();
  withPad.push(0x80);
  while (withPad.length % 64 !== 56) withPad.push(0);
  const bits = ml * 8;
  //  Ids are 32 bytes at most, so the high word of the length is always zero.
  withPad.push(0, 0, 0, 0);
  withPad.push((bits >>> 24) & 0xff, (bits >>> 16) & 0xff, (bits >>> 8) & 0xff, bits & 0xff);

  let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
  const w = new Array(80);
  const rotl = (v, n) => ((v << n) | (v >>> (32 - n))) >>> 0;

  for (let i = 0; i < withPad.length; i += 64) {
    for (let j = 0; j < 16; j++) {
      w[j] = ((withPad[i + 4 * j] << 24) | (withPad[i + 4 * j + 1] << 16)
        | (withPad[i + 4 * j + 2] << 8) | withPad[i + 4 * j + 3]) >>> 0;
    }
    for (let j = 16; j < 80; j++) w[j] = rotl(w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16], 1);

    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let j = 0; j < 80; j++) {
      let f, k;
      if (j < 20) { f = (b & c) | (~b & d); k = 0x5A827999; }
      else if (j < 40) { f = b ^ c ^ d; k = 0x6ED9EBA1; }
      else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDC; }
      else { f = b ^ c ^ d; k = 0xCA62C1D6; }
      const t = (rotl(a, 5) + f + e + k + w[j]) >>> 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = t;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }

  return [h0, h1, h2, h3, h4].map((v) => ('0000000' + v.toString(16)).slice(-8)).join('');
}

function hexToBytes(hex) {
  const out = [];
  for (let i = 0; i + 1 < hex.length; i += 2) out.push(parseInt(hex.substr(i, 2), 16));
  return out;
}

//  Both ids are sorted first, so the two ends of a conversation compute the
//  same tunnel. The core sorts the raw bytes; on equal length lowercase hex,
//  a plain string comparison gives the same order.
function distantChatPid(ownGxsId, peerGxsId) {
  const own = String(ownGxsId || '').toLowerCase();
  const peer = String(peerGxsId || '').toLowerCase();
  if (own.length !== 32 || peer.length !== 32) return null;
  const joined = own < peer ? own + peer : peer + own;
  return sha1Hex(hexToBytes(joined)).slice(0, 32);
}

function getAvatarColor(seed) {
  let hash = 0;
  if (seed) {
    for (let i = 0; i < seed.length; i++) {
      hash = seed.charCodeAt(i) + ((hash << 5) - hash);
    }
  }
  //  Enough saturation to read as a colour rather than a slate chip, and a
  //  lightness that holds white text at every hue. Kept well under a vivid
  //  fill: these sit in a list of a hundred, so the palette has to stay quiet
  //  as a group even though each chip is identifiable on its own.
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 42%, 45%)`;
}

//  jdenticon draws a fresh SVG on every call, and this runs in the view of every
//  avatar on screen -- so once per avatar per redraw, and a redraw happens on
//  every answer of every polling request. The drawing depends on nothing but the
//  id and the size.
const jdenticonCache = new Map();

function jdenticonSvg(identityId, pxSize) {
  const key = identityId + '|' + pxSize;
  let svg = jdenticonCache.get(key);
  if (svg === undefined) {
    svg = jdenticon.toSvg(identityId, pxSize);
    //  A node knows tens of thousands of identities: keep this to what a few
    //  lists can show rather than growing it for ever.
    if (jdenticonCache.size > 512) jdenticonCache.clear();
    jdenticonCache.set(key, svg);
  }
  return svg;
}

const UserAvatar = () => ({
  view: (v) => {
    const imageURI = v.attrs.avatar;
    const identityId = v.attrs.identityId || v.attrs.id;
    const rawSize = v.attrs.size || 48;
    const sizeStr = typeof rawSize === 'number' ? `${rawSize}px` : rawSize;
    const pxSize = typeof rawSize === 'number' ? rawSize : parseInt(rawSize) || 48;
    const isSquare = !!v.attrs.isSquare;

    if (imageURI && imageURI.mData && imageURI.mData.base64 !== '') {
      return m('img.avatar', {
        src: 'data:image/png;base64,' + imageURI.mData.base64,
        style: {
          width: sizeStr,
          height: sizeStr,
          minWidth: sizeStr,
          minHeight: sizeStr,
          flexShrink: '0',
          aspectRatio: '1',
          objectFit: 'cover',
          borderRadius: isSquare ? '0' : '50%',
        }
      });
    }

    if (identityId && identityId !== '0000000000000000') {
      const svgString = jdenticonSvg(identityId, pxSize);
      return m('div.jdenticon-avatar', {
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: sizeStr,
          height: sizeStr,
          minWidth: sizeStr,
          minHeight: sizeStr,
          flexShrink: '0',
          aspectRatio: '1',
          borderRadius: isSquare ? '0' : '50%',
          overflow: 'hidden',
          verticalAlign: 'middle',
          marginRight: '0.3em',
        },
        oncreate: (vnode) => {
          const svg = vnode.dom.querySelector('svg');
          if (svg) {
            svg.style.width = '100%';
            svg.style.height = '100%';
            svg.style.display = 'block';
          }
        }
      }, m.trust(svgString));
    }

    //  Callers hand over a whole name, and an unresolved sender arrives here
    //  as the stand-in '[Unknown]' -- whose first character is '[', which is
    //  what the mail cards were drawing. Only a letter or a digit is an
    //  initial; anything else means we do not know who this is.
    const rawInitial = (v.attrs.firstLetter || '').trim();
    const initial = /^[\p{L}\p{N}]/u.test(rawInitial) ? rawInitial.slice(0, 1).toUpperCase() : '?';
    const seed = v.attrs.seed || initial;
    const backgroundColor = getAvatarColor(seed);

    return m(
      'div.defaultAvatar',
      {
        style: {
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: sizeStr,
          height: sizeStr,
          minWidth: sizeStr,
          minHeight: sizeStr,
          flexShrink: '0',
          aspectRatio: '1',
          borderRadius: isSquare ? '0' : '50%',
          backgroundColor,
        }
      },
      m('p.avatar-initial', {
        style: { fontSize: `calc(${sizeStr} * 0.55)` }
      }, initial)
    );
  },
});

const identityDetailsCache = new Map();
let identityDetailsLogin;

function loadIdentityDetails(id, force = false) {
  if (!id || id === '0000000000000000') return Promise.resolve(null);
  const login = rs.loginKey?.generation;
  if (identityDetailsLogin !== login) {
    identityDetailsCache.clear();
    identityDetailsLogin = login;
  }
  const cached = identityDetailsCache.get(id);
  if (!force && cached && Object.prototype.hasOwnProperty.call(cached, 'details')) {
    return Promise.resolve(cached.details);
  }
  if (cached && cached.promise) return cached.promise;

  //  A forced refresh asks again over a good entry. The core answers false with
  //  zeroed details when the identity has left its cache, and a request can
  //  fail: neither replaces the good entry, which every other caller (avatars
  //  in chat, comments, mail) keeps getting, also while the request runs.
  const usable = (details) => Boolean(details && isUsableIdentityId(String(details.mId || '')));
  const previous = cached && usable(cached.details) ? cached.details : null;
  const store = (details) => {
    identityDetailsCache.set(id, { details: usable(details) || !previous ? details : previous });
  };

  const promise = rs.rsJsonApiRequest('/rsIdentity/getIdDetails', { id })
    .then((response) => {
      if (rs.loginKey?.generation !== login) return null;
      const details = response && response.body ? response.body.details : null;
      store(details);
      m.redraw();
      return details;
    })
    .catch(() => {
      if (rs.loginKey?.generation !== login) return null;
      store(null);
      return null;
    });

  identityDetailsCache.set(id, previous ? { promise, details: previous } : { promise });
  return promise;
}

const IdentityAvatar = () => ({
  oninit: (vnode) => loadIdentityDetails(vnode.attrs.identityId),
  onbeforeupdate: (vnode, old) => {
    if (vnode.attrs.identityId !== old.attrs.identityId) {
      loadIdentityDetails(vnode.attrs.identityId);
    }
  },
  view: (vnode) => {
    const id = vnode.attrs.identityId;
    const cached = identityDetailsCache.get(id);
    const details = cached && cached.details;
    const name = vnode.attrs.name || (details && details.mNickname) || '';

    return m(UserAvatar, {
      avatar: details && details.mAvatar,
      identityId: id,
      firstLetter: name.slice(0, 1).toUpperCase(),
      seed: id || name,
      size: vnode.attrs.size || 38,
    });
  },
});

function contactlist(list) {
  if (list === undefined) return [];
  return list.filter((id) => {
    const entry = rs.userList.userMap[id.mGroupId];
    return entry && entry.isContact;
  });
}

function sortUsers(list) {
  if (list === undefined) return list;
  //  Copied, not sorted in place: this is rs.userList.users, shared with every
  //  other page.
  return [...list].sort((a, b) => a.mGroupName.localeCompare(b.mGroupName));
}

function sortIds(list) {
  if (list !== undefined) {
    const result = [...list];

    result.sort((a, b) => {
      const nameA = rs.userList.username(a) || String(a);
      const nameB = rs.userList.username(b) || String(b);
      return nameA.localeCompare(nameB);
    });
    return result;
  }
  return list;
}

const OWN_IDS_CACHE_MS = 30000;
const ownIdsCache = {
  all: { ids: null, loadedAt: 0, promise: null },
  signed: { ids: null, loadedAt: 0, promise: null },
};
const OWN_IDS_CHANGED_EVENT = 'rs-own-identities-changed';
const OWN_ID_REFRESH_DELAYS = [0, 200, 500, 1000, 2000, 4000];

function isUsableIdentityId(id) {
  const value = String(id || '');
  return value !== '' && !/^0+$/.test(value);
}

function normalizeOwnIds(ids) {
  return sortIds(Array.from(new Set((ids || []).filter(isUsableIdentityId))));
}

function invalidateOwnIds() {
  Object.values(ownIdsCache).forEach((cache) => {
    cache.ids = null;
    cache.loadedAt = 0;
  });
}

async function refreshOwnIds(previousIds = null) {
  const previous = new Set(normalizeOwnIds(previousIds || []));
  const waitForNewIdentity = previousIds !== null;
  let ids = [];

  for (const delay of OWN_ID_REFRESH_DELAYS) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    ids = normalizeOwnIds(await loadOwnIds(false));
    if (!waitForNewIdentity || ids.some((id) => !previous.has(id))) break;
  }

  ownIdsCache.all.ids = ids;
  ownIdsCache.all.loadedAt = Date.now();
  ownIdsCache.signed.ids = null;
  ownIdsCache.signed.loadedAt = 0;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(OWN_IDS_CHANGED_EVENT, { detail: { ids } }));
  }
  return ids;
}

function watchOwnIds(consumer) {
  const listener = (event) => consumer([...(event.detail.ids || [])]);
  if (typeof window !== 'undefined') window.addEventListener(OWN_IDS_CHANGED_EVENT, listener);
  ownIds(consumer);
  return () => {
    if (typeof window !== 'undefined') window.removeEventListener(OWN_IDS_CHANGED_EVENT, listener);
  };
}

async function loadOwnIds(onlySigned) {
  if (onlySigned) {
    const response = await rs.rsJsonApiRequest('/rsIdentity/getOwnSignedIds', {});
    return (response && response.body && response.body.ids) || [];
  }

  // The complete list is these two calls put together. /rsIdentity/getOwnIds
  // is not an alternative to them: it is the deprecated one, it carries no
  // @jsonapi annotation, and the core answers 404.
  const [signedResponse, pseudonymousResponse] = await Promise.all([
    rs.rsJsonApiRequest('/rsIdentity/getOwnSignedIds', {}),
    rs.rsJsonApiRequest('/rsIdentity/getOwnPseudonimousIds', {}),
  ]);
  const signedIds = (signedResponse && signedResponse.body && signedResponse.body.ids) || [];
  const pseudonymousIds = (pseudonymousResponse && pseudonymousResponse.body && pseudonymousResponse.body.ids) || [];
  return pseudonymousIds.concat(signedIds);
}

async function ownIds(consumer = () => { }, onlySigned = false) {
  const cache = onlySigned ? ownIdsCache.signed : ownIdsCache.all;
  try {
    if (cache.ids && Date.now() - cache.loadedAt < OWN_IDS_CACHE_MS) {
      const cachedIds = [...cache.ids];
      consumer(cachedIds);
      return cachedIds;
    }

    if (!cache.promise) {
      cache.promise = loadOwnIds(onlySigned)
        .then((ids) => {
          cache.ids = normalizeOwnIds(ids);
          cache.loadedAt = Date.now();
          return cache.ids;
        })
        .finally(() => { cache.promise = null; });
    }

    const ids = [...await cache.promise];
    consumer(ids);
    return ids;
  } catch (error) {
    console.warn('Unable to load own identities', error);
    consumer([]);
    return [];
  }
}
module.exports = {
  sortUsers,
  sortIds,
  ownIds,
  invalidateOwnIds,
  refreshOwnIds,
  watchOwnIds,
  checksudo,
  UserAvatar,
  IdentityAvatar,
  contactlist,
  isUsableIdentityId,
  distantChatPid,
  loadIdentityDetails,
};
