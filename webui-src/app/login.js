const m = require('mithril');
const rs = require('rswebui');
const icon = require('icon');
const brandLogo = require('brand_logo');
const LOGIN_TIMEOUT_MS = 15000;

function loginComponent() {
  const urlParams = new URLSearchParams(window.location.search);
  let uname = urlParams.get('Username') || 'webui';
  let passwd = urlParams.get('Password') || '';
  if (urlParams.has('Password')) {
    urlParams.delete('Password');
    const search = urlParams.toString();
    window.history.replaceState(window.history.state, '',
      window.location.pathname + (search ? '?' + search : '') + window.location.hash);
  }
  //  Parenthesised on purpose: === binds tighter than ||, so without them the
  //  test read `(Url || protocol === 'file:') ? default : origin`, and any
  //  ?Url= given was thrown away in favour of the hardcoded default -- the one
  //  case the parameter exists for.
  let url =
    urlParams.get('Url') ||
    (window.location.protocol === 'file:'
      ? 'http://127.0.0.1:9092'
      : window.location.protocol +
      '//' +
      window.location.host +
      window.location.pathname.replace('/index.html', ''));
  let withOptions = false;
  let pending = false;
  let error = '';
  let active = true;
  let authenticated = false;
  let cancelLogin;
  let loginTimer;

  const fail = (message) => {
    if (!active) return;
    clearTimeout(loginTimer);
    cancelLogin?.();
    pending = false;
    error = message;
    m.redraw();
  };

  const verifyLogin = (username, password, nodeUrl) => {
    if (pending) return;
    let parsed;
    let authorization;
    try {
      parsed = new URL(nodeUrl.trim());
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
        || parsed.search || parsed.hash) throw new Error('Invalid node URL');
      authorization = `Basic ${btoa(`${username}:${password}`)}`;
    } catch (_) {
      fail('Check the node URL and login details. Use an HTTP or HTTPS URL without credentials, a query or a fragment.');
      return;
    }
    const endpoint = parsed.href.replace(/\/$/, '');
    pending = true;
    authenticated = false;
    error = '';
    rs.setKeys('', '', endpoint, false);
    cancelLogin = rs.logon({ Authorization: authorization }, fail, fail, () => {
      if (!active) return;
      clearTimeout(loginTimer);
      pending = false;
      authenticated = true;
      rs.setKeys(username, password, endpoint);
      m.route.set('/home');
    });
    loginTimer = setTimeout(() => fail('The node did not respond. Check its address and try again.'), LOGIN_TIMEOUT_MS);
  };

  const logo = () =>
    m('img.login-logo', { src: brandLogo, alt: '', width: 200, height: 200 });

  const inputName = () =>
    m('input', {
      id: 'username',
      type: 'text',
      value: uname,
      placeholder: 'Enter your username',
      autocomplete: 'username',
      disabled: pending,
      oninput: (e) => (uname = e.target.value),
    });
  const buttonLogin = () =>
    m('button.is-primary[type=submit].submit-btn#loginBtn', { disabled: pending }, [
      icon('sign-in-alt'),
      pending ? 'Connecting…' : 'Login',
    ]);

  const inputPassword = (placeholder) =>
    m('input[autofocus]', {
      id: 'password',
      type: 'password',
      'aria-label': 'Password',
      placeholder,
      autocomplete: 'current-password',
      value: passwd,
      disabled: pending,
      oncreate: (e) => e.dom.focus(),
      oninput: (e) => (passwd = e.target.value),
    });

  const inputUrl = () =>
    m('input', {
      id: 'url',
      type: 'text',
      placeholder: 'Enter node URL',
      value: url,
      spellcheck: false,
      disabled: pending,
      oninput: (e) => (url = e.target.value),
    });

  const optionsButton = () =>
    m('button.login-options.is-quiet[type=button]', {
      'aria-expanded': String(withOptions),
      disabled: pending,
      onclick: () => (withOptions = !withOptions),
    }, [
      'Advanced options',
      icon(withOptions ? 'chevron-up' : 'chevron-down'),
    ]);

  const field = (id, label, input) =>
    m('.form-field', [m('label', { for: id }, label), input]);

  const textError = () => m('p.error[id=error][aria-live=polite]', error);

  return {
    oninit: () => {
      if (rs.loginKey.isVerified && rs.loginKey.username && rs.loginKey.passwd) {
        verifyLogin(rs.loginKey.username, rs.loginKey.passwd, rs.loginKey.url);
      }
    },
    onremove: () => {
      active = false;
      clearTimeout(loginTimer);
      if (!authenticated) cancelLogin?.();
    },
    view: () => {
      return m(
        'form.login-page',
        {
          'aria-busy': String(pending),
          onsubmit: (ev) => {
            ev.preventDefault();
            verifyLogin(uname, passwd, url);
          },
        },
        m(
          '.login-container',
          [
            m('.login-brand', [
              logo(),
              m('h1', 'RetroShare'),
              m('p', 'Connect to your node'),
            ]),
            m('.login-fields', [
              withOptions && field('username', 'Username', inputName()),
              withOptions
                ? field('password', 'Password', inputPassword('Enter your password'))
                : inputPassword('Password'),
              withOptions && field('url', 'Node URL', inputUrl()),
            ]),
            optionsButton(),
            buttonLogin(),
            textError(),
          ]
        )
      );
    },
  };
}

module.exports = loginComponent;
