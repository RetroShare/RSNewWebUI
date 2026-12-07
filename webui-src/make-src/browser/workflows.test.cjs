const assert = require('node:assert/strict');
const { test } = require('node:test');
const { withBrowser } = require('./harness.cjs');

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const message = (id) => ({ msgId: id, from: {}, title: `Message ${id}`, msg: `Body ${id}`, ts: 1, destinations: [], files: [], msgflags: 0 });

test('critical workflow regressions (offline Core fixtures)', { timeout: 60000 }, async (t) => {
  await withBrowser(async ({ evaluate, waitFor, call, reset, payloads, exceptions, consoleErrors, unexpected, fixture }) => {
    const key = async (name, code = name, virtual = undefined) => {
      await call('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: virtual,
        text: name === 'Enter' ? '\r' : undefined, unmodifiedText: name === 'Enter' ? '\r' : undefined });
      await call('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: virtual });
    };
    const composer = async (attrs = {}) => {
      fixture.entry = false;
      await reset();
      await evaluate(`(() => {
        const m = require('mithril'), rs = require('rswebui');
        rs.setKeys('webui', 'fixture', location.origin);
        rs.userList.users = [{ mGroupId: '11111111111111111111111111111111', mGroupName: 'Alice' }, { mGroupId: '22222222222222222222222222222222', mGroupName: 'Bob' }];
        window.closedComposer = 0;
        window.composerAttrs = { msgType: 'compose', timeStamp: new Date(), ...${JSON.stringify(attrs)}, setShowCompose(open) { if (!open) closedComposer++; } };
        m.mount(document.getElementById('main'), { view: () => m(require('mail/mail_compose'), composerAttrs) });
      })()`);
      await waitFor('document.getElementById("composerMailBody") && document.querySelector("fieldset.compose-mail") && !document.querySelector("fieldset.compose-mail").getAttribute("aria-busy").includes("true") && document.querySelector("#idtags option")');
      await waitFor('!document.querySelector("fieldset.compose-mail").disabled');
    };

    await t.test('production entry, real router, navigation and logout', async () => {
      fixture.entry = true;
      const before = payloads.length;
      await reset();
      await waitFor('document.querySelector(".login-page")');
      assert.equal(payloads.length, before, 'No feature API requests before login');
      await evaluate(`(() => {
        const input = document.getElementById('password'); input.value = 'incorrect';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`);
      await waitFor('document.getElementById("error").textContent.includes("Incorrect login/password")');
      assert.equal(await evaluate('!!document.querySelector(".content")'), false);
      await evaluate(`(() => {
        const input = document.getElementById('password'); input.value = 'fixture';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`);
      await waitFor('require("mithril").route.get() === "/home" && document.querySelector(".homepage")');
      await waitFor('require("rswebui").apiStats.pending === 0');
      await evaluate('document.querySelector(\'.nav-menu a[href="#!/mail/inbox"]\').click()');
      await waitFor('require("mithril").route.get() === "/mail/inbox" && document.querySelector(".mail-reading-pane, .mail-list-pane")');
      await evaluate('require("mithril").route.set("/files/missing")');
      await waitFor('document.body.textContent.includes("Section not found")');
      await evaluate('require("rswebui").logout()');
      await waitFor('document.querySelector(".login-page") && !document.querySelector(".content")');
      assert.equal(await evaluate('sessionStorage.getItem("rs_passwd")'), null);
      fixture.entry = false;
    });

    await t.test('mail selection rejects late reads and failed reads can retry', async () => {
      const a = deferred(), b = deferred(), receivedA = deferred(), receivedB = deferred();
      fixture.respond = (path, input) => {
        if (path !== '/rsMail/getMessage') return;
        if (input.msgId === 'A') { receivedA.resolve(); return a.promise; }
        if (input.msgId === 'B') { receivedB.resolve(); return b.promise; }
        return { body: { retval: false } };
      };
      await reset();
      await evaluate(`(() => {
        const m = require('mithril'); require('rswebui').setKeys('webui', 'fixture', location.origin);
        window.selectedMessage = 'A'; window.deletedMessages = [];
        m.mount(document.getElementById('main'), { view: () => m(require('mail/mail_util').MessageView, { msgId: selectedMessage, onDeleted: id => deletedMessages.push(id) }) });
      })()`);
      await receivedA.promise;
      await evaluate('selectedMessage = "B"; require("mithril").redraw.sync()');
      await receivedB.promise;
      b.resolve({ body: { retval: true, msg: message('B') } });
      await waitFor('document.querySelector(".msg-view__title")?.textContent === "Message B"');
      a.resolve({ body: { retval: true, msg: message('A') } });
      await waitFor('require("rswebui").apiStats.pending === 0');
      assert.equal(await evaluate('document.querySelector(".msg-view__title").textContent'), 'Message B');
      assert.equal(await evaluate('require("mail/mail_util").MessageCache.A === undefined'), true);
      await evaluate('selectedMessage = "C"; require("mithril").redraw.sync()');
      await waitFor('document.querySelector(".group-list-error")');
      fixture.respond = (path) => path === '/rsMail/getMessage' ? { body: { retval: true, msg: message('C') } } : undefined;
      await evaluate('document.querySelector(".group-list-error button").click()');
      await waitFor('document.querySelector(".msg-view__title")?.textContent === "Message C"');
    });

    await t.test('failed mail mutations do not change flags, navigate or remove the message', async () => {
      fixture.respond = (path) => {
        if (path === '/rsMail/getMessage') return { body: { retval: true, msg: message('C') } };
        if (path === '/rsMail/MessageToTrash') return { body: { retval: true } };
        if (['/rsMail/MessageStar', '/rsMail/MessageJunk', '/rsMail/MessageDelete'].includes(path)) return { body: { retval: false } };
      };
      await waitFor('!document.querySelector("fieldset.msg-view-nav__action").disabled');
      const before = payloads.filter((item) => item.path === '/rsMail/MessageStar').length;
      await evaluate('document.querySelector(\'button[title="Star"]\').click(); document.querySelector(\'button[title="Star"]\').click()');
      await waitFor('document.getElementById("notification-container").textContent.includes("Could not update")');
      assert.equal(payloads.filter((item) => item.path === '/rsMail/MessageStar').length, before + 1);
      assert.equal(await evaluate('Boolean(require("mail/mail_util").MessageCache.C.msgflags & 512)'), false);
      await evaluate('document.querySelector(\'button[title="Delete mail"]\').click()');
      await waitFor('document.querySelector("#modal-container dialog[open]")');
      await evaluate('document.querySelector("#modal-container button.is-danger").click()');
      await waitFor('document.getElementById("notification-container").textContent.includes("Could not delete")');
      assert.deepEqual(await evaluate('deletedMessages'), []);
      assert.equal(await evaluate('document.querySelector(".msg-view__title").textContent'), 'Message C');
      fixture.respond = (path) => {
        if (path === '/rsMail/getMessage') return { body: { retval: true, msg: message('D') } };
        if (path === '/rsMail/MessageToTrash' || path === '/rsMail/MessageDelete') return { body: { retval: true } };
      };
      await evaluate('document.querySelector(\'button[title="Delete mail"]\').click()');
      await waitFor('document.querySelector("#modal-container button.is-danger")');
      await evaluate('selectedMessage = "D"; require("mithril").redraw.sync()');
      await waitFor('document.querySelector(".msg-view__title")?.textContent === "Message D"');
      await evaluate('document.querySelector("#modal-container button.is-danger").click()');
      await waitFor('require("rswebui").apiStats.pending === 0');
      assert.equal(payloads.filter((item) => item.path === '/rsMail/MessageDelete').at(-1).body.msgId, 'C');
      assert.deepEqual(await evaluate('deletedMessages'), []);
      assert.equal(await evaluate('document.querySelector(".msg-view__title").textContent'), 'Message D');
    });

    await t.test('send is guarded while pending and failures preserve the entire message', async () => {
      const sending = deferred(), received = deferred();
      fixture.respond = (path) => {
        if (path === '/rsMail/sendMail') { received.resolve(); return sending.promise; }
      };
      await composer({ toId: '11111111111111111111111111111111' });
      assert.equal(await evaluate('!!document.getElementById("mail-file-attach")'), true);
      assert.equal(await evaluate('!!document.querySelector(\'button[aria-label="Attach files"]\')'), true);
      const before = payloads.filter((item) => item.path === '/rsMail/sendMail').length;
      await evaluate(`(() => {
        document.getElementById('composerMailBody').textContent = 'Keep this message';
        const subject = document.querySelector('.compose-mail__subject'); subject.value = 'Keep this subject'; subject.dispatchEvent(new Event('input', { bubbles: true }));
        const send = document.querySelector('.mail-compose-send-btn'); send.click(); send.click();
      })()`);
      await received.promise;
      assert.equal(payloads.filter((item) => item.path === '/rsMail/sendMail').length, before + 1);
      await waitFor('document.querySelector("fieldset.compose-mail").disabled');
      sending.resolve({ body: { retval: false } });
      await waitFor('!document.querySelector("fieldset.compose-mail").disabled');
      assert.equal(await evaluate('document.getElementById("composerMailBody").textContent'), 'Keep this message');
      assert.equal(await evaluate('document.querySelector(".compose-mail__subject").value'), 'Keep this subject');
      assert.equal(await evaluate('closedComposer'), 0);
      fixture.respond = (path) => path === '/rsMail/sendMail' ? { body: { retval: true } } : undefined;
      await evaluate(`(() => {
        const bytes = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jL1sAAAAASUVORK5CYII='), character => character.charCodeAt(0));
        const transfer = new DataTransfer(); transfer.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
        const input = document.getElementById('mail-image-attach'); input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })()`);
      await waitFor(`document.querySelector('#composerMailBody img[src^="data:image/png"]') && !document.querySelector('.mail-compose-send-btn').disabled`);
      await evaluate('document.querySelector(".mail-compose-send-btn").click()');
      await waitFor('closedComposer === 1');
      assert.ok(payloads.filter((item) => item.path === '/rsMail/sendMail').at(-1).body.mailBody.includes('data:image/png;base64,'));
    });

    await t.test('drafts keep unknown To/Cc/Bcc recipients and failed saves keep the original', async () => {
      const saving = deferred(), received = deferred();
      fixture.respond = (path) => {
        if (path === '/rsMail/MessageToDraft') { received.resolve(); return saving.promise; }
      };
      await composer({ msgType: 'draft', toId: undefined, draftMsgId: 'original', senderId: 'abcdef1234567890',
        recipientList: { unknownTo: { _addr_string: 'unknownTo' } }, ccList: { unknownCc: { _addr_string: 'unknownCc' } }, bccList: { unknownBcc: { _addr_string: 'unknownBcc' } },
        subject: 'Draft subject', replyMessage: '<b>Draft body</b><img src="/leak" onerror="window.attacked=1">' });
      assert.equal(await evaluate('document.querySelectorAll("#composerMailBody [src], #composerMailBody [onerror]").length'), 0);
      await evaluate('require("mail/mail_compose").requestClose()');
      await waitFor('document.querySelector("#modal-container button.is-primary")');
      await evaluate('document.querySelector("#modal-container button.is-primary").click()');
      await received.promise;
      await evaluate('require("mail/mail_compose").requestClose()');
      assert.equal(payloads.filter((item) => item.path === '/rsMail/MessageToDraft').length, 1);
      const draft = payloads.filter((item) => item.path === '/rsMail/MessageToDraft').at(-1).body.info;
      assert.deepEqual(draft.destinations.map((item) => item._mode), [1, 2, 3]);
      assert.deepEqual(draft.destinations.map((item) => item._addr_string), ['unknownTo', 'unknownCc', 'unknownBcc']);
      const deletes = payloads.filter((item) => item.path === '/rsMail/MessageDelete').length;
      saving.resolve({ body: { retval: false } });
      await waitFor('!document.querySelector("fieldset.compose-mail").disabled');
      assert.equal(payloads.filter((item) => item.path === '/rsMail/MessageDelete').length, deletes);
      assert.equal(await evaluate('closedComposer'), 0);
      assert.equal(await evaluate('document.querySelector("#composerMailBody b").textContent'), 'Draft body');
      fixture.respond = (path) => {
        if (path === '/rsMail/MessageToDraft' || path === '/rsMail/MessageToTrash') return { body: { retval: true } };
        if (path === '/rsMail/MessageDelete') return { body: { retval: false } };
      };
      await evaluate('require("mail/mail_compose").requestClose()');
      await waitFor('document.querySelector("#modal-container button.is-primary")');
      await evaluate('document.querySelector("#modal-container button.is-primary").click()');
      await waitFor('closedComposer === 1');
      await waitFor('document.getElementById("notification-container").textContent.includes("old draft could not be removed")');
      for (const msgType of ['draft', 'forward']) {
        fixture.respond = (path) => path === '/rsMail/MessageToDraft' ? { body: { retval: true } } : undefined;
        const original = { hash: '0123456789012345678901234567890123456789', fname: 'important.txt', size: { xstr64: '123' } };
        await composer({ msgType, senderId: 'abcdef1234567890', recipientList: {}, subject: 'Files', replyMessage: 'Body', files: [original] });
        assert.equal(await evaluate('document.querySelector("fieldset.compose-mail").disabled'), false);
        assert.equal(await evaluate('document.querySelector(".mail-attachments__name").textContent'), 'important.txt');
        await evaluate('require("mail/mail_compose").requestClose()');
        await waitFor('document.querySelector("#modal-container button.is-primary")');
        await evaluate('document.querySelector("#modal-container button.is-primary").click()');
        await waitFor('closedComposer === 1');
        assert.deepEqual(payloads.filter((item) => item.path === '/rsMail/MessageToDraft').at(-1).body.info.files, [original]);
      }
    });

    await t.test('failed file requests retain the dialog and cannot announce success', async () => {
      fixture.respond = (path) => path === '/rsFiles/FileRequest' ? { body: { retval: false } } : undefined;
      await reset();
      await evaluate(`(() => {
        const m = require('mithril'); m.route.get = () => '/files/files';
        require('rswebui').setKeys('webui', 'fixture', location.origin);
        m.mount(document.getElementById('main'), require('files/files_downloads').Component);
        document.querySelector('.widget__body-heading button.is-primary').click();
      })()`);
      await waitFor('document.getElementById("new-file-url")');
      const link = 'retroshare://file?name=audit.txt&size=12&hash=0123456789012345678901234567890123456789';
      await evaluate(`(() => {
        const field = document.getElementById('new-file-url'); field.value = ${JSON.stringify(link)};
        field.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('.add-file-dialog').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      })()`);
      await waitFor('document.getElementById("notification-container").textContent.includes("Could not add this file")');
      assert.equal(await evaluate('document.getElementById("new-file-url").value'), link);
      assert.equal(await evaluate('document.getElementById("notification-container").textContent.includes("Successfully added")'), false);
      fixture.respond = (path) => path === '/rsFiles/FileRequest' ? { body: { retval: true } } : undefined;
      await evaluate('document.querySelector(".add-file-dialog").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))');
      await waitFor('!document.querySelector(".add-file-dialog")');
    });

    await t.test('To/Cc/Bcc choices and removal work with keys in both themes and sizes', async () => {
      fixture.respond = undefined;
      for (const appearance of ['light', 'dark']) {
        for (const width of [320, 1280]) {
          await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
          await composer({ toId: undefined });
          await evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}; document.querySelectorAll('.compose-mail__field-toggle').forEach(button => button.click()); require('mithril').redraw.sync()`);
          for (const kind of ['to', 'cc', 'bcc']) {
            await evaluate(`document.getElementById('mail-recipient-${kind}').focus()`);
            await waitFor('document.querySelector(".mail-recipient-options button")');
            await key('ArrowDown');
            await waitFor('document.activeElement.matches(".mail-recipient-options button")');
            await key('Enter', 'Enter', 13);
            const label = kind === 'to' ? 'To' : kind === 'cc' ? 'Cc' : 'Bcc';
            await waitFor(`document.querySelector('button[aria-label="Remove Alice from ${label}"]')`);
            assert.equal(await evaluate(`document.getElementById('mail-recipient-${kind}').labels[0].textContent.trim()`), label + ':');
            await evaluate(`document.querySelector('button[aria-label="Remove Alice from ${label}"]').focus()`);
            await key('Enter', 'Enter', 13);
            await waitFor(`!document.querySelector('button[aria-label="Remove Alice from ${label}"]')`);
          }
          await evaluate('document.getElementById("mail-recipient-to").focus()');
          await waitFor('document.querySelector(".mail-recipient-options")');
          const bounds = await evaluate('(() => { const r = document.querySelector(".mail-recipient-options").getBoundingClientRect(); return { left:r.left, right:r.right, top:r.top, bottom:r.bottom, overflow:document.documentElement.scrollWidth > innerWidth }; })()');
          assert.ok(bounds.left >= 0 && bounds.right <= width + 1 && bounds.top >= 0 && bounds.bottom <= 801);
          assert.equal(bounds.overflow, false);
          if (width === 320) {
            await call('Emulation.setTouchEmulationEnabled', { enabled: true });
            const point = await evaluate('(() => { const r = document.querySelectorAll(".mail-recipient-options button")[1].getBoundingClientRect(); return { x:r.x+r.width/2, y:r.y+r.height/2 }; })()');
            await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
            await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
            await waitFor('document.querySelector(\'button[aria-label="Remove Bob from To"]\')');
            await call('Emulation.setTouchEmulationEnabled', { enabled: false });
          }
          await key('Escape', 'Escape', 27);
          await waitFor('!document.querySelector(".mail-recipient-options")');
        }
      }
    });

    await t.test('populated transfers render safely before chunks arrive and failed cancel stays visible', async () => {
      for (const direction of ['downloads', 'uploads']) {
        const chunks = deferred();
        fixture.respond = (path, body) => {
          if (path === '/rsFiles/FileDownloads' || path === '/rsFiles/FileUploads') return { body: { hashs: ['0123456789012345678901234567890123456789'] } };
          if (path === '/rsFiles/FileDetails') return { body: { retval: true, info: { hash: body.hash, fname: 'Example transfer', size: { xint64: 10 }, transfered: { xint64: 2 }, peers: [], tfRate: 0, downloadStatus: 3 } } };
          if (path === '/rsFiles/FileDownloadChunksDetails') return chunks.promise;
          if (path === '/rsFiles/getChunkStrategy') return { body: { retval: true, s: 0 } };
          if (path === '/rsFiles/FileCancel') return { body: { retval: false } };
        };
        await reset();
        await evaluate(`(() => {
          const m = require('mithril'); m.route.get = () => '/files/files';
          require('rswebui').setKeys('webui', 'fixture', location.origin);
          m.mount(document.getElementById('main'), require('files/files_${direction}').Component);
        })()`);
        await waitFor('document.querySelector(".file-view")');
        assert.equal(await evaluate('document.body.textContent.includes("NaN")'), false);
        if (direction === 'downloads') {
          assert.equal(await evaluate('document.querySelector(".progress-bar-row__percent").textContent'), '20.0%');
          chunks.resolve({ body: { retval: true, info: { chunks: [1, 2] } } });
          await waitFor('document.querySelector(".file-view__heading-chunk")');
        }
        for (const appearance of ['light', 'dark']) {
          for (const width of [320, 1280]) {
            await call('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: width === 320 });
            await evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}`);
            assert.equal(await evaluate('document.documentElement.scrollWidth <= innerWidth'), true);
          }
        }
        await evaluate('document.querySelector(\'button[title="Cancel download"]\').click()');
        await waitFor('document.querySelector("#modal-container button.is-danger")');
        await evaluate('document.querySelector("#modal-container button.is-danger").click()');
        await waitFor('document.getElementById("notification-container").textContent.includes("Could not cancel the transfer")');
        assert.equal(await evaluate('!!document.querySelector(".file-view")'), true);
      }
    });

    await t.test('history is a focus-managed native dialog and nickname colors meet AA', async () => {
      await reset();
      await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await evaluate(`(() => {
        const m = require('mithril');
        window.historyFixture = { showHistoryModal:false, fullHistoryMessages:Array.from({length:100}, (_, index) => ({incoming:true,peerName:'Alice',msg:'Past message '+index,sendTime:1})) };
        m.mount(document.getElementById('main'), { view: () => [m('button#open-history', { onclick: () => historyFixture.showHistoryModal = true }, 'History'), m(require('people/people_history'), { state: historyFixture, name:'Alice' })] });
      })()`);
      for (const appearance of ['light', 'dark']) {
        for (const width of [320, 1280]) {
          const height = width === 320 ? 350 : 800;
          await call('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width === 320 });
          await evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}; document.getElementById('open-history').focus(); document.getElementById('open-history').click()`);
          await waitFor('document.querySelector("dialog:modal")');
          assert.equal(await evaluate('!!document.activeElement.closest("dialog")'), true);
          const bounds = await evaluate('(() => { const r = document.querySelector(".history-modal").getBoundingClientRect(); return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,scrolls:document.querySelector(".history-list").scrollHeight > document.querySelector(".history-list").clientHeight}; })()');
          assert.ok(bounds.left >= 0 && bounds.right <= width + 1 && bounds.top >= 0 && bounds.bottom <= height + 1);
          assert.equal(bounds.scrolls, true);
          for (let i = 0; i < 4; i++) { await key('Tab', 'Tab', 9); assert.equal(await evaluate('!!document.activeElement.closest("dialog")'), true); }
          await key('Escape', 'Escape', 27);
          await waitFor('!document.querySelector("dialog[open]") && document.activeElement.id === "open-history"');
        }
      }
      for (const appearance of ['light', 'dark']) {
        const ratios = await evaluate(`(() => {
          document.documentElement.dataset.appearance = ${JSON.stringify(appearance)};
          const m = require('mithril'), chat = require('chat/chat_state'), rs = require('rswebui');
          m.mount(document.getElementById('main'), null);
          chat.ChatLobbyModel.currentLobby = {chatType:3};
          const colors = new Map();
          for(let i=1;i<200;i++){ const id=i.toString(16).padStart(32,'0'); colors.set(chat.getNicknameColor(id,''),id); rs.userList.userMap[id]={name:'Nickname'}; }
          m.render(document.getElementById('main'), m('.messages.compact-container', [...colors.values()].map(id => m(chat.Message,{key:id,lobby_peer_gxs_id:id,msg:'Hello',sendTime:1}))));
          const lum=rgb=>{const c=rgb.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;});return c[0]*.2126+c[1]*.7152+c[2]*.0722;};
          const bg=lum(getComputedStyle(document.querySelector('.messages')).backgroundColor);
          return [...document.querySelectorAll('.username')].map(node=>{const fg=lum(getComputedStyle(node).color);return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);});
        })()`);
        assert.equal(ratios.length, 6);
        assert.ok(ratios.every((ratio) => ratio >= 4.5), JSON.stringify(ratios));
      }
    });

    assert.deepEqual(unexpected, []);
    assert.deepEqual(exceptions, []);
    assert.deepEqual(consoleErrors, []);
  });
});
