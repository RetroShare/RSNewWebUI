const m = require('mithril');
const createDOMPurify = require('dompurify');

const EMBEDDED_IMAGE = /^data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,[a-z\d+/=\s]+$/i;
const LINK = /^(?:https?:\/\/|mailto:|retroshare:\/\/|#)/i;
let purifier;

function sanitize(html) {
  if (!purifier) {
    purifier = createDOMPurify(window);
    purifier.addHook('uponSanitizeAttribute', (node, attribute) => {
      if (attribute.attrName === 'src' && !EMBEDDED_IMAGE.test(attribute.attrValue.trim())) {
        attribute.keepAttr = false;
      }
      if (attribute.attrName === 'href' && !LINK.test(attribute.attrValue.trim())) {
        attribute.keepAttr = false;
      }
    });
    purifier.addHook('afterSanitizeAttributes', (node) => {
      if (node.nodeName === 'A') node.setAttribute('rel', 'noopener noreferrer');
      if (node.nodeName === 'IMG') {
        node.setAttribute('referrerpolicy', 'no-referrer');
        if (!node.hasAttribute('src')) node.setAttribute('alt', '[Image not loaded]');
      }
    });
  }
  return purifier.sanitize(String(html ?? ''), {
    ALLOWED_TAGS: [
      'a', 'b', 'blockquote', 'br', 'code', 'dd', 'del', 'div', 'dl', 'dt', 'em',
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img', 'li', 'ol', 'p',
      'pre', 's', 'small', 'span', 'strong', 'sub', 'sup', 'table', 'tbody', 'td',
      'th', 'thead', 'tr', 'u', 'ul',
    ],
    ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    ALLOWED_URI_REGEXP: LINK,
  });
}

function escapeText(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;',
  })[character]);
}

const RichText = () => {
  let source;
  let safe;
  return {
    view: ({ attrs }) => {
      if (attrs.html !== source || safe === undefined) {
        source = attrs.html;
        safe = sanitize(source);
      }
      return m.trust(safe);
    },
  };
};

module.exports = { sanitize, escapeText, RichText };
