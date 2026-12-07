const assert = require('node:assert/strict');
const { test } = require('node:test');
const { withBrowser } = require('./harness.cjs');

test('built Mithril application security boundaries (offline Core fixtures)', async (t) => {
  await withBrowser(async ({ evaluate, waitFor, call, reset, requests, exceptions, unexpected, fixture }) => {
    await t.test('rich text strips active markup, remote resources and unsafe URLs', async () => {
      const result = await evaluate(`(() => {
        window.attacked = 0;
        const rich = require('rich_text');
        const payload = '<script>attacked++<\/script>' +
          '<img src="/leak" srcset="/leak 2x" onerror="attacked++">' +
          '<iframe src="/leak"></iframe><object data="/leak"></object>' +
          '<video poster="/leak"><source src="/leak"></video>' +
          '<svg onload="attacked++"><a href="javascript:attacked++">svg</a></svg>' +
          '<form action="/leak"><input autofocus name="username"></form>' +
          '<style>@import url(/leak);</style><link rel="stylesheet" href="/leak">' +
          '<a href="jav&#x61;script:attacked++">unsafe</a>' +
          '<a href="data:text/html,bad">data link</a>' +
          '<span style="background:url(/leak)" id="main" onclick="attacked++">Text</span>' +
          '<img src="data:image/svg+xml;base64,PHN2Zz4=">' +
          '<b>Bold</b><em>Emphasis</em><blockquote>Quote</blockquote>' +
          '<a href="https://example.org">Web</a>' +
          '<a href="retroshare://file?name=file&hash=abc">File</a>' +
          '<img alt="Embedded" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII=">';
        const root = document.getElementById('main');
        const m = require('mithril');
        m.render(root, m(rich.RichText, { html: payload }));
        const bold = root.querySelector('b');
        m.render(root, m(rich.RichText, { html: payload }));
        return {
          active: root.querySelectorAll('script,style,iframe,object,video,source,svg,form,input,link,[style],[onclick],[onerror],[srcset],[id]').length,
          sources: [...root.querySelectorAll('[src]')].map(node => node.getAttribute('src').split(',')[0]),
          links: [...root.querySelectorAll('a[href]')].map(node => node.getAttribute('href')),
          unsafeLink: root.querySelector('a').hasAttribute('href'),
          semantics: ['b','em','blockquote'].every(tag => root.querySelector(tag)),
          sameNode: root.querySelector('b') === bold,
          attacked: window.attacked,
        };
      })()`);
      assert.equal(result.active, 0);
      assert.deepEqual(result.sources, ['data:image/png;base64']);
      assert.deepEqual(result.links, ['https://example.org', 'retroshare://file?name=file&hash=abc']);
      assert.equal(result.unsafeLink, false);
      assert.equal(result.semantics, true);
      assert.equal(result.sameNode, true);
      assert.equal(result.attacked, 0);
      assert.equal(requests.some((url) => url.startsWith('/leak')), false);
    });

    await t.test('sanitizer stays inert after repeated HTML parsing', async () => {
      const result = await evaluate(`(() => {
        const rich = require('rich_text');
        const payloads = [
          '<math><mtext><table><mglyph><style><!--</style><img title="--><img src=/leak onerror=attacked++>">',
          '<svg><p><style><g title="</style><img src=/leak onerror=attacked++>">',
          '<a href="java\\nscript:attacked++">Bad</a>',
          '<a href="&#106;avascript:attacked++">Bad</a>',
          '<img src="//127.0.0.1/leak"><img src="blob:bad"><img src="file:///private">',
          '<meta http-equiv="refresh" content="0;url=/leak"><base href="https://example.org">',
        ];
        const root = document.getElementById('main');
        for (const payload of payloads) {
          let safe = rich.sanitize(payload);
          for (let i = 0; i < 3; i++) {
            root.innerHTML = safe;
            safe = rich.sanitize(root.innerHTML);
          }
          if (root.querySelector('script,style,svg,math,meta,base,[onerror],[onload],[src],[href]')) return false;
        }
        return window.attacked === 0;
      })()`);
      assert.equal(result, true);
      assert.equal(requests.some((url) => url.startsWith('/leak')), false);
    });

    await t.test('real composer sanitizes quoted metadata and pasted HTML', async () => {
      await reset();
      await evaluate(`(() => {
        window.attacked = 0;
        const m = require('mithril');
        const rs = require('rswebui');
        rs.setKeys('webui', 'fixture', location.origin);
        window.composerAttrs = {
          msgType: 'reply', senderId: 'abcdef1234567890', recipientList: {},
          subject: '<img src=/leak onerror=attacked++>',
          replyMessage: '<b>Quoted content</b><img src="/leak" onerror="attacked++">',
          timeStamp: new Date(), setShowCompose() {},
        };
        rs.userList.userMap.abcdef1234567890 = { name: '<img src=/leak onerror=attacked++>' };
        m.mount(document.getElementById('main'), { view: () => m(require('mail/mail_compose'), composerAttrs) });
      })()`);
      await waitFor('document.getElementById("composerMailBody")?.textContent.includes("Quoted content")');
      const result = await evaluate(`(() => {
        const body = document.getElementById('composerMailBody');
        body.focus();
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/html', '<b>Pasted</b><img src="/leak" onerror="attacked++"><script>attacked++<\/script>');
        body.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        return {
          bad: body.querySelectorAll('script,[onerror],img[src],style').length,
          pasted: body.textContent.includes('Pasted'),
          metadata: body.textContent.includes('<img src=/leak onerror=attacked++>'),
          label: body.getAttribute('aria-label'), attacked: window.attacked,
        };
      })()`);
      assert.equal(result.bad, 0);
      assert.equal(result.pasted, true);
      assert.equal(result.metadata, true);
      assert.equal(result.label, 'Message');
      assert.equal(result.attacked, 0);
      assert.equal(requests.some((url) => url.startsWith('/leak')), false);
    });

    await t.test('actual mail, forum and channel readers use the rich-text boundary', async () => {
      fixture.mail = {
        msgId: 'mail', from: {}, title: 'Fixture message', ts: 1, destinations: [], files: [], msgflags: 0,
        msg: '<b>Reader content</b><img src="/leak" onerror="attacked++">',
      };
      for (const feature of ['mail', 'forum', 'channel']) {
        await reset();
        await evaluate(`(() => {
          window.attacked = 0;
          const m = require('mithril');
          m.route.get = () => '/${feature}/All';
          const rs = require('rswebui');
          rs.setKeys('webui', 'fixture', location.origin);
          const html = '<b>Reader content</b><img src="/leak" onerror="attacked++">';
          const root = document.getElementById('main');
          if (${JSON.stringify(feature)} === 'channel') {
            require('channels/channels_util').Data.Posts.channel = { post: { post: {
              mMeta: { mMsgName: 'Fixture post' }, mMsg: html, mFiles: [], mAttachmentCount: 0,
            } } };
            m.mount(root, { view: () => m('.node-panel', m('.widget', m(require('channels/channel_view').PostView, { channelId: 'channel', msgId: 'post' }))) });
          } else if (${JSON.stringify(feature)} === 'forum') {
            const data = require('forums/forums_util').Data;
            const meta = { mMsgId: 'post', mOrigMsgId: 'post', mMsgName: 'Fixture post', mMsgStatus: 0 };
            data.Threads.forum = { post: { thread: { mMeta: meta, mMsg: html }, replies: {} } };
            data.ParentThreads.forum = { post: meta };
            data.DisplayForums.forum = { name: 'Fixture forum', description: 'Description', isSubscribed: false };
            m.mount(root, { view: () => m('.node-panel', m('.widget.forums-detail-widget.has-selection', m(require('forums/forum_view').ForumView, { id: 'forum', msgId: 'post' }))) });
          } else {
            m.mount(root, { view: () => m(require('mail/mail_util').MessageView, { msgId: 'mail' }) });
          }
        })()`);
        const selector = feature === 'mail' ? '.mail-body-container' : feature === 'forum' ? '.forum-post-content' : '.post-description__text';
        await waitFor(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes('Reader content')`);
        for (const appearance of ['light', 'dark']) {
          for (const width of [320, 1280]) {
            await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
            const result = await evaluate(`(() => {
              document.documentElement.dataset.appearance = ${JSON.stringify(appearance)};
              const body = document.querySelector(${JSON.stringify(selector)});
              return { active: body.querySelectorAll('[src],[onerror],script').length, bold: !!body.querySelector('b'), attacked: window.attacked, width: body.getBoundingClientRect().width };
            })()`);
            assert.equal(result.active, 0);
            assert.equal(result.bold, true);
            assert.equal(result.attacked, 0);
            assert.ok(result.width <= width);
          }
        }
      }
      assert.equal(requests.some((url) => url.startsWith('/leak')), false);
    });

    await t.test('plain mail keeps line breaks and literal comparison characters', async () => {
      fixture.mail.msg = 'First line\n2 < 3 & 4 > 1';
      await reset();
      await evaluate(`(() => {
        const m = require('mithril');
        require('rswebui').setKeys('webui', 'fixture', location.origin);
        m.mount(document.getElementById('main'), { view: () => m(require('mail/mail_util').MessageView, { msgId: 'mail' }) });
      })()`);
      await waitFor('document.querySelector(".mail-body-container")?.textContent.includes("First line")');
      assert.equal(await evaluate('document.querySelector(".mail-body-container").textContent'), 'First line2 < 3 & 4 > 1');
      assert.equal(await evaluate('document.querySelectorAll(".mail-body-container br").length'), 1);
    });

    await t.test('rich content fits narrow/wide layouts in light/dark appearances', async () => {
      await reset();
      for (const appearance of ['light', 'dark']) {
        for (const width of [320, 1280]) {
          await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
          const result = await evaluate(`(() => {
            document.documentElement.dataset.appearance = ${JSON.stringify(appearance)};
            const m = require('mithril');
            const html = '<h2>Message</h2><p>Readable content</p><pre>' + 'Long code sample '.repeat(200) + '</pre><table><tr>' + '<td>Column content</td>'.repeat(20) + '</tr></table>';
            m.render(document.getElementById('main'), m('.mail-body-container', m(require('rich_text').RichText, { html })));
            const body = document.querySelector('.mail-body-container');
            const code = body.querySelector('pre');
            return { overflow: document.documentElement.scrollWidth > innerWidth, localScroll: code.scrollWidth > code.clientWidth, color: getComputedStyle(body).color };
          })()`);
          assert.equal(result.overflow, false, appearance + ' ' + width);
          assert.equal(result.localScroll, true);
          assert.ok(result.color);
        }
      }
    });

    await t.test('invalid feature sections recover without data requests or render failures', async () => {
      await reset();
      const requestCount = requests.filter((url) => url.startsWith('/rs')).length;
      for (const appearance of ['light', 'dark']) {
        for (const width of [320, 1280]) {
          await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
          for (const [module, href] of [
            ['files/files_resolver', '/files/files'], ['boards/boards', '/boards/MyBoards'],
            ['channels/channels', '/channels/MyChannels'], ['forums/forums', '/forums/MyForums'],
          ]) {
            for (const tab of ['missing', 'constructor', '__proto__']) {
              const result = await evaluate(`(() => {
                const m = require('mithril');
                m.route.get = () => '/invalid';
                document.documentElement.dataset.appearance = ${JSON.stringify(appearance)};
                m.render(document.getElementById('main'), m(require(${JSON.stringify(module)}), { tab: ${JSON.stringify(tab)} }));
                const links = [...document.querySelectorAll('.widget__body a')];
                return { found: document.body.textContent.includes('Section not found'), href: links.at(-1)?.getAttribute('href'), overflow: document.documentElement.scrollWidth > innerWidth };
              })()`);
              assert.equal(result.found, true, module + ' ' + tab);
              assert.ok(result.href.endsWith(href));
              assert.equal(result.overflow, false);
            }
          }
        }
      }
      assert.equal(requests.filter((url) => url.startsWith('/rs')).length, requestCount);
    });

    await t.test('login handles split stream greetings and logout clears credentials', async () => {
      await reset();
      fixture.greetingDelay = 200;
      await evaluate(`(() => {
        sessionStorage.clear();
        history.replaceState(null, '', '?Password=fixture');
        const m = require('mithril');
        m.route.set = () => {};
        m.mount(document.getElementById('main'), require('login'));
        const password = document.getElementById('password');
        password.value = 'fixture';
        password.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      for (const appearance of ['light', 'dark']) {
        for (const width of [320, 1280]) {
          await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
          assert.equal(await evaluate(`(() => {
            document.documentElement.dataset.appearance = ${JSON.stringify(appearance)};
            return document.documentElement.scrollWidth <= innerWidth && document.getElementById('password').getAttribute('aria-label') === 'Password';
          })()`), true);
        }
      }
      const streamCount = requests.filter((url) => url === '/rsEvents/registerEventsHandler').length;
      const pending = await evaluate(`(() => {
        const form = document.querySelector('form');
        for (let i = 0; i < 2; i++) form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        require('mithril').redraw.sync();
        return form.getAttribute('aria-busy') === 'true' && document.getElementById('loginBtn').disabled;
      })()`);
      assert.equal(pending, true);
      await waitFor('require("rswebui").loginKey.isVerified');
      assert.equal(requests.filter((url) => url === '/rsEvents/registerEventsHandler').length, streamCount + 1);
      assert.equal(await evaluate('location.search.includes("Password")'), false);
      assert.equal(await evaluate('sessionStorage.getItem("rs_passwd")'), 'fixture');
      await evaluate('window.privateFeatureCacheProbe = "private"');
      await evaluate('require("rswebui").logout()');
      await waitFor('typeof require === "function" && typeof privateFeatureCacheProbe === "undefined"');
      assert.equal(await evaluate('sessionStorage.getItem("rs_passwd")'), null);
      assert.equal(await evaluate('require("rswebui").loginKey.isVerified'), false);
      fixture.status = 401;
      await evaluate(`(() => {
        const m = require('mithril');
        m.route.set = () => {};
        m.mount(document.getElementById('main'), require('login'));
      })()`);
      await evaluate('document.querySelector("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))');
      await waitFor('document.getElementById("error").textContent.includes("Incorrect login/password")');
      assert.equal(await evaluate('require("rswebui").loginKey.isVerified'), false);
      await waitFor('!document.getElementById("loginBtn").disabled');
      const count = requests.length;
      await evaluate(`(() => {
        document.querySelector('.login-options').click();
        require('mithril').redraw.sync();
        const url = document.getElementById('url');
        url.value = 'javascript:alert(1)';
        url.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`);
      await waitFor('document.getElementById("error").textContent.includes("HTTP or HTTPS")');
      assert.equal(requests.length, count);
    });

    assert.deepEqual(exceptions, []);
    assert.deepEqual(unexpected, []);
  });
});
