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
  //  What the last render laid out: the row offsets and the window of rows it
  //  mounted. A scroll that stays inside that window changes nothing on screen.
  let offsets = [0];
  let shown = [0, 0];
  let pendingForce = false;

  const windowAt = () => {
    const count = offsets.length - 1;
    if (!(viewport > 0 && estimate > 0)) return [0, 0];
    let start = 0;
    while (start < count && offsets[start + 1] <= scrollTop) start++;
    let end = start;
    while (end < count && offsets[end] < scrollTop + viewport) end++;
    return [Math.max(0, start - OVERSCAN), Math.min(count, end + OVERSCAN)];
  };

  //  Every app redraw re-runs every view, so the list asks for one only when
  //  the mounted rows have to change: a new window, a new viewport height or a
  //  measured row height (force).
  const redraw = (force) => {
    if (force) pendingForce = true;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (!root) return;
      const resized = viewport !== root.clientHeight;
      viewport = root.clientHeight;
      scrollTop = root.scrollTop;
      const next = windowAt();
      const forced = pendingForce;
      pendingForce = false;
      if (forced || resized || next[0] !== shown[0] || next[1] !== shown[1]) m.redraw();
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
        if (changed) redraw(true);
      });
      observer.observe(root);
      redraw(true);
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
      offsets = [0];
      items.forEach((item) => {
        offsets.push(offsets[offsets.length - 1] + (heights.get(String(attrs.itemKey(item))) || estimate));
      });
      shown = windowAt();
      const [start, end] = shown;
      return m('.friends-scroll.virtual-list', {
        role: 'list',
        'aria-label': attrs.label,
        tabindex: 0,
        //  No automatic app redraw per scroll event: redraw() decides.
        onscroll: (event) => {
          event.redraw = false;
          redraw(false);
        },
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
