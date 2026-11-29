const m = require('mithril');

const OVERSCAN = 3;

module.exports = () => {
  const heights = new Map();
  let root;
  let observer;
  let frame;
  let viewport = 0;
  let scrollTop = 0;
  let estimate = 0;
  let resetKey;

  const redraw = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!root) return;
      viewport = root.clientHeight;
      scrollTop = root.scrollTop;
      m.redraw();
    });
  };

  const observeRow = ({ dom }) => observer?.observe(dom);

  return {
    oncreate: ({ dom }) => {
      root = dom;
      estimate = parseFloat(getComputedStyle(dom).getPropertyValue('--virtual-row-estimate'));
      observer = new ResizeObserver((entries) => {
        let changed = false;
        entries.forEach(({ target }) => {
          if (target === root) {
            changed = changed || viewport !== root.clientHeight;
            return;
          }
          const height = target.getBoundingClientRect().height;
          const key = target.dataset.rowKey;
          if (height > 0 && heights.get(key) !== height) {
            heights.set(key, height);
            changed = true;
          }
        });
        if (changed) redraw();
      });
      observer.observe(root);
      redraw();
    },
    onbeforeupdate: ({ attrs }) => {
      if (attrs.resetKey !== resetKey) {
        resetKey = attrs.resetKey;
        scrollTop = 0;
        if (root) root.scrollTop = 0;
      }
    },
    onremove: () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
      root = null;
    },
    view: ({ attrs }) => {
      const items = attrs.items || [];
      const offsets = [0];
      items.forEach((item) => {
        offsets.push(offsets[offsets.length - 1] + (heights.get(String(attrs.itemKey(item))) || estimate));
      });
      let start = 0;
      let end = 0;
      if (viewport > 0 && estimate > 0) {
        while (start < items.length && offsets[start + 1] <= scrollTop) start++;
        end = start;
        while (end < items.length && offsets[end] < scrollTop + viewport) end++;
        start = Math.max(0, start - OVERSCAN);
        end = Math.min(items.length, end + OVERSCAN);
      }
      return m('.friends-scroll.virtual-list', {
        role: 'list',
        'aria-label': attrs.label,
        tabindex: 0,
        onscroll: redraw,
      }, items.length ? [
        m('.virtual-list__spacer', { key: 'before', 'aria-hidden': 'true', style: { height: `${offsets[start]}px` } }),
        ...items.slice(start, end).map((item, index) => m('.virtual-list__row', {
          key: `row-${attrs.itemKey(item)}`,
          'data-row-key': String(attrs.itemKey(item)),
          role: 'listitem',
          'aria-posinset': start + index + 1,
          'aria-setsize': items.length,
          oncreate: observeRow,
          onupdate: observeRow,
          onremove: ({ dom }) => observer?.unobserve(dom),
        }, attrs.renderItem(item))),
        m('.virtual-list__spacer', { key: 'after', 'aria-hidden': 'true', style: { height: `${offsets[items.length] - offsets[end]}px` } }),
      ] : attrs.empty);
    },
  };
};
