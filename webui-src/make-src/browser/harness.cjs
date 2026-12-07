const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

async function withBrowser(run) {
  const executable = process.env.CHROMIUM_EXECUTABLE;
  assert.ok(executable, 'Set CHROMIUM_EXECUTABLE to a Chromium/Chrome executable.');
  const profile = await mkdtemp(path.join(process.env.BROWSER_TEST_TMPDIR || os.tmpdir(), 'rs-browser-'));
  const streams = new Set();
  const requests = [];
  const exceptions = [];
  const consoleErrors = [];
  const payloads = [];
  const unexpected = [];
  const fixture = { status: 200 };
  const authorization = 'Basic ' + Buffer.from('webui:fixture').toString('base64');
  const json = (response, status, body) => {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  };
  const server = http.createServer(async (request, response) => {
    requests.push(request.url);
    if (request.url === '/rsEvents/registerEventsHandler') {
      if (fixture.status !== 200 || request.headers.authorization !== authorization) {
        response.writeHead(fixture.status !== 200 ? fixture.status : 401, { 'Content-Type': 'text/html' });
        response.end('<h1>Authentication required</h1>');
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      response.write('data: {"retval":');
      setTimeout(() => { if (!response.destroyed) response.write('{"errorNumber":0}}\n\n'); }, fixture.greetingDelay || 25);
      streams.add(response);
      response.on('close', () => streams.delete(response));
      return;
    }
    if (request.method === 'POST') {
      if (request.headers.authorization !== authorization) { json(response, 401, { retval: false }); return; }
      let raw = '';
      for await (const chunk of request) raw += chunk;
      let input;
      try { input = JSON.parse(raw || '{}'); }
      catch (_) { json(response, 400, { retval: false }); return; }
      payloads.push({ path: request.url, body: input });
      const override = fixture.respond ? await fixture.respond(request.url, input) : undefined;
      if (override) { json(response, override.status ?? 200, override.body); return; }
      if (request.url === '/rsMail/getMessage' && fixture.mail) {
        json(response, 200, { retval: true, msg: fixture.mail });
        return;
      }
      const bodies = {
        '/rsIdentity/getOwnSignedIds': { ids: ['abcdef1234567890'] },
        '/rsIdentity/getOwnPseudonimousIds': { ids: [] },
        '/rsIdentity/getIdentitiesSummaries': { ids: [] },
        '/rsIdentity/getIdentitiesInfo': { idsInfo: [] },
        '/rsIdentity/getIdDetails': { retval: true, details: { mNickname: 'Fixture identity' } },
        '/rsConfig/getConfigNetStatus': { status: { ownId: 'abcdef1234567890', ownName: 'Fixture node', netLocalOk: true } },
        '/rsConfig/getNetState': { retval: 8 },
        '/rsConfig/getTotalBandwidthRates': { rates: { mRateIn: 0, mRateOut: 0, mTotalIn: 0, mTotalOut: 0 } },
        '/rsPeers/getFriendList': { sslIds: [] },
        '/rsPeers/getOnlineList': { sslIds: [] },
        '/rsPeers/getPeerDetails': { retval: true, det: { hiddenType: 0 } },
        '/rsPeers/GetShortInvite': { invite: 'retroshare://certificate?rsInvite=fixture-certificate' },
        '/rsAccounts/getCurrentAccountId': { retval: true, id: 'fixture-node' },
        '/rsMail/getMessageSummaries': { msgList: [] },
        '/rsMail/getMessageTagTypes': { tags: { types: [] } },
        '/rsMail/MessageRead': { retval: true },
        '/rsFiles/FileDownloads': { hashs: [] },
        '/rsFiles/FileUploads': { hashs: [] },
        '/rsgxsforums/getForumsInfo': { retval: true, forumsInfo: [] },
      };
      if (!Object.hasOwn(bodies, request.url)) {
        unexpected.push(request.url);
        json(response, 404, { retval: false, errorMessage: 'Unexpected fixture endpoint' });
      } else json(response, 200, bodies[request.url]);
      return;
    }
    if (request.url === '/' || request.url === '/index.html') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      if (fixture.entry) {
        response.end(await readFile(path.join(__dirname, '../../../webui/index.html')));
        return;
      }
      response.end('<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/styles.css"><script src="/app.js"></script></head><body><div id="main"></div><div id="notification-container"></div><div id="modal-container"></div></body></html>');
      return;
    }
    if (request.url === '/app.js' || request.url === '/styles.css') {
      try {
        const file = path.join(__dirname, '../../../webui', request.url.slice(1));
        response.writeHead(200, { 'Content-Type': request.url.endsWith('.js') ? 'text/javascript' : 'text/css' });
        response.end(await readFile(file));
      } catch (error) {
        response.writeHead(500);
        response.end(error.message);
      }
      return;
    }
    response.writeHead(404);
    response.end();
  });
  let chrome;
  let socket;
  const pending = new Map();
  try {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    chrome = spawn(executable, [
      '--headless', '--no-sandbox', '--disable-gpu', '--remote-debugging-port=0',
      `--user-data-dir=${profile}`, 'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    const browserURL = new URL(await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Browser startup timed out')), 15000);
      let output = '';
      chrome.stderr.on('data', (chunk) => {
        output += chunk;
        const match = output.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) { clearTimeout(timeout); resolve(match[1]); }
      });
      chrome.once('error', (error) => { clearTimeout(timeout); reject(error); });
      chrome.once('exit', (code) => { clearTimeout(timeout); reject(Error(`Browser exited: ${code}\n${output}`)); });
    }));
    const tabs = await (await fetch(`http://${browserURL.host}/json/list`)).json();
    socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    let sequence = 0;
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data);
      if (message.method === 'Runtime.exceptionThrown') {
        exceptions.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
      }
      if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        consoleErrors.push(message.params.args.map((argument) => argument.value || argument.description).join(' '));
      }
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      clearTimeout(entry.timeout);
      if (message.error) entry.reject(Error(JSON.stringify(message.error)));
      else entry.resolve(message.result);
    });
    const call = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timeout = setTimeout(() => { pending.delete(id); reject(Error(`CDP timeout: ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timeout });
      socket.send(JSON.stringify({ id, method, params }));
    });
    const evaluate = async (expression) => {
      const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const waitFor = (expression) => evaluate(`(async () => {
      const until = Date.now() + 5000;
      while (!(${expression})) {
        if (Date.now() > until) throw Error(${JSON.stringify('Timed out: ' + expression)});
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      return true;
    })()`);
    await call('Runtime.enable');
    await call('Page.enable');
    const reset = async () => {
      await call('Page.navigate', { url: origin + '/index.html' });
      await waitFor('typeof require === "function" && document.getElementById("main")');
      await call('Page.bringToFront');
    };
    await reset();
    await run({ origin, evaluate, waitFor, call, reset, requests, payloads, exceptions, consoleErrors, unexpected, fixture });
  } finally {
    for (const entry of pending.values()) clearTimeout(entry.timeout);
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      await new Promise((resolve) => { chrome.once('exit', resolve); chrome.kill(); });
    }
    for (const stream of streams) stream.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

module.exports = { withBrowser };
