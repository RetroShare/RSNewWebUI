const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');
const { withBrowser } = require('./harness.cjs');

const hash = (bytes) => createHash('sha1').update(bytes).digest('hex');

test('native mail attachments (Core upload protocol fixtures)', { timeout: 60000 }, async (t) => {
  await withBrowser(async ({ evaluate, waitFor, reset, call, payloads, exceptions, consoleErrors, unexpected, fixture }) => {
    let uploads = new Map();
    let sequence = 0;
    let sending;
    let failChunk = false;
    let hold;
    let seenUpload;
    fixture.respond = async (path, body) => {
      if (path === '/rsFiles/uploadFileChunk') {
        if (failChunk) return { body: { retval: false, errorMessage: 'Not enough disk space' } };
        const request = body.request;
        assert.equal(request.anonymous, true);
        const id = request.uploadId || `upload-${++sequence}`;
        const upload = uploads.get(id) || { name: request.fileName, size: Number(request.fileSize.xstr64), chunks: [], received: 0 };
        uploads.set(id, upload);
        assert.equal(Number(request.offset.xstr64), upload.received);
        const chunk = Buffer.from(request.base64Data, 'base64');
        upload.chunks.push(chunk); upload.received += chunk.length;
        assert.ok(upload.received <= upload.size);
        const result = { uploadId: id, received: { xstr64: String(upload.received) }, complete: upload.received === upload.size };
        if (result.complete) result.info = { fname: upload.name, hash: hash(Buffer.concat(upload.chunks)), size: { xstr64: String(upload.size) }, path: '/private/profile/uploads/file' };
        seenUpload?.();
        if (hold) await hold;
        return { body: { retval: true, result } };
      }
      if (path === '/rsFiles/cancelFileUpload') { uploads.delete(body.uploadId); return { body: { retval: true } }; }
      if (path === '/rsMail/sendMail') return { body: { retval: sending ? sending(body) : true } };
      if (path === '/rsMail/MessageToDraft') return { body: { retval: true } };
      if (path === '/rsFiles/FileRequest') return { body: { retval: true } };
    };

    async function mount(attrs = {}) {
      await reset();
      uploads = new Map();
      await evaluate(`(() => {
        const m = require('mithril'), rs = require('rswebui');
        rs.setKeys('webui', 'fixture', location.origin);
        rs.userList.users = [{ mGroupId:'11111111111111111111111111111111',mGroupName:'Alice' }];
        window.closedComposer = 0;
        const attrs = { msgType:'compose', toId:'11111111111111111111111111111111', timeStamp:new Date(), ...${JSON.stringify(attrs)}, setShowCompose(open) { if(!open) closedComposer++; } };
        m.mount(document.getElementById('main'), { view: () => m(require('mail/mail_compose'), attrs) });
      })()`);
      await waitFor('document.querySelector("fieldset.compose-mail") && !document.querySelector("fieldset.compose-mail").disabled');
    }

    async function pick(files) {
      await evaluate(`(() => {
        const transfer = new DataTransfer();
        for(const entry of ${JSON.stringify(files)}) {
          const bytes = Uint8Array.from(atob(entry.base64), character => character.charCodeAt(0));
          transfer.items.add(new File([bytes], entry.name, { type:'application/octet-stream' }));
        }
        const input = document.getElementById('mail-file-attach'); input.files = transfer.files;
        input.dispatchEvent(new Event('change', { bubbles:true }));
      })()`);
    }

    await t.test('browser files upload byte-for-byte, then send as native FileInfo attachments', async () => {
      await mount();
      const bytes = Buffer.alloc(256 * 1024 + 31);
      for(let i=0;i<bytes.length;i++) bytes[i] = i % 256;
      const other = Buffer.from('Second attachment\0with bytes');
      await pick([{ name:'binary.dat', base64:bytes.toString('base64') }, { name:'other.txt', base64:other.toString('base64') }]);
      await waitFor('document.querySelectorAll(".mail-attachments__item").length === 2 && !document.querySelector(".mail-compose-send-btn").disabled');
      const stored = [...uploads.values()];
      assert.deepEqual(Buffer.concat(stored[0].chunks), bytes);
      assert.deepEqual(Buffer.concat(stored[1].chunks), other);
      assert.equal(payloads.filter((item) => item.path === '/rsFiles/uploadFileChunk').length, 3);
      sending = () => false;
      await evaluate('document.getElementById("composerMailBody").textContent = "Please see the files"; document.querySelector(".mail-compose-send-btn").click()');
      await waitFor('document.getElementById("notification-container").textContent.includes("Failed to send")');
      assert.equal(await evaluate('document.querySelectorAll(".mail-attachments__item").length'), 2);
      assert.equal(await evaluate('closedComposer'), 0);
      const expected = [
        { fname:'binary.dat', hash:hash(bytes), size:{ xstr64:String(bytes.length) } },
        { fname:'other.txt', hash:hash(other), size:{ xstr64:String(other.length) } },
      ];
      assert.deepEqual(payloads.filter((item) => item.path === '/rsMail/sendMail').at(-1).body.attachments, expected);
      sending = () => true;
      await evaluate('document.querySelector(".mail-compose-send-btn").click()');
      await waitFor('closedComposer === 1');
      assert.equal(payloads.filter((item) => item.path === '/rsFiles/uploadFileChunk').length, 3, 'Mail retry must reuse uploaded files');
    });

    await t.test('failed uploads remain visible, block send/save and can be retried', async () => {
      await mount();
      failChunk = true;
      const before = payloads.filter((item) => item.path === '/rsMail/MessageToDraft').length;
      await pick([{ name:'retry.bin', base64:Buffer.from([0,255,42]).toString('base64') }]);
      await waitFor('document.querySelector(".mail-attachments__error")');
      assert.equal(await evaluate('document.querySelector(".mail-compose-send-btn").disabled'), true);
      await evaluate('require("mail/mail_compose").requestClose()');
      await waitFor('document.querySelector("#modal-container button.is-primary")');
      await evaluate('document.querySelector("#modal-container button.is-primary").click()');
      await waitFor('document.getElementById("notification-container").textContent.includes("attachments before saving")');
      assert.equal(payloads.filter((item) => item.path === '/rsMail/MessageToDraft').length, before);
      failChunk = false;
      await evaluate('document.querySelector(".mail-attachments__item button").click()');
      await waitFor('!document.querySelector(".mail-attachments__error") && !document.querySelector(".mail-compose-send-btn").disabled');
      await evaluate('require("mail/mail_compose").requestClose()');
      await waitFor('document.querySelector("#modal-container button.is-primary")');
      await evaluate('document.querySelector("#modal-container button.is-primary").click()');
      await waitFor('closedComposer === 1');
      const draft = payloads.filter((item) => item.path === '/rsMail/MessageToDraft').at(-1).body.info;
      assert.equal(draft.files[0].fname, 'retry.bin');
      assert.equal(draft.files[0].hash, hash(Buffer.from([0,255,42])));
    });

    await t.test('removing an in-flight attachment cancels staging and never sends it', async () => {
      await mount();
      let release;
      hold = new Promise((resolve) => { release = resolve; });
      const received = new Promise((resolve) => { seenUpload = resolve; });
      const before = payloads.filter((item) => item.path === '/rsFiles/uploadFileChunk').length;
      await pick([{ name:'cancel.bin', base64:Buffer.alloc(300000, 17).toString('base64') }]);
      await received;
      await evaluate('document.querySelector(\'button[aria-label="Remove attachment cancel.bin"]\').click()');
      release(); hold = undefined;
      seenUpload = undefined;
      await waitFor('require("rswebui").apiStats.pending === 0');
      assert.equal(payloads.filter((item) => item.path === '/rsFiles/uploadFileChunk').length, before + 1);
      assert.ok(payloads.some((item) => item.path === '/rsFiles/cancelFileUpload'));
      assert.equal(uploads.size, 0);
      await evaluate('document.getElementById("composerMailBody").textContent = "No files"; document.querySelector(".mail-compose-send-btn").click()');
      await waitFor('closedComposer === 1');
      assert.deepEqual(payloads.filter((item) => item.path === '/rsMail/sendMail').at(-1).body.attachments, []);
    });

    await t.test('large attachment lists fit narrow/wide light/dark composers and support removal', async () => {
      const files = Array.from({length:20}, (_,index) => ({ fname:`Long attachment filename ${index} ${'document '.repeat(5)}.txt`, hash:hash(Buffer.from(String(index))), size:{xstr64:'12'} }));
      for(const appearance of ['light','dark']) {
        for(const width of [320,1280]) {
          await call('Emulation.setDeviceMetricsOverride',{width,height:800,deviceScaleFactor:1,mobile:width===320});
          await mount({files});
          await evaluate(`document.documentElement.dataset.appearance = ${JSON.stringify(appearance)}`);
          const bounds = await evaluate('(() => { const send=document.querySelector(".mail-compose-send-btn").getBoundingClientRect(), list=document.querySelector(".mail-attachments"); return {overflow:document.documentElement.scrollWidth>innerWidth,bottom:send.bottom,scroll:list.scrollHeight>list.clientHeight}; })()');
          assert.equal(bounds.overflow,false);
          assert.ok(bounds.bottom<=801);
          assert.equal(bounds.scroll,true);
          await evaluate('document.querySelector(".mail-attachments__item button").click()');
          await waitFor('document.querySelectorAll(".mail-attachments__item").length === 19');
        }
      }
    });

    await t.test('received attachment downloads use exact native file sizes', async () => {
      await reset();
      await evaluate(`(() => {
        const m=require('mithril'); require('rswebui').setKeys('webui','fixture',location.origin);
        m.mount(document.getElementById('main'),{view:()=>m(require('mail/mail_util').AttachmentSection,{files:[{fname:'received.bin',hash:'0123456789012345678901234567890123456789',size:{xint64:123}}]})});
        document.querySelector('.btn-attachment-download').click();
      })()`);
      await waitFor('document.getElementById("notification-container").textContent.includes("Attachment download started")');
      assert.deepEqual(payloads.filter((item)=>item.path==='/rsFiles/FileRequest').at(-1).body.size,{xstr64:'123'});
    });

    assert.deepEqual(unexpected,[]);
    assert.deepEqual(exceptions,[]);
    assert.deepEqual(consoleErrors,[]);
  });
});
