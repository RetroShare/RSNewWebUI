const m = require('mithril');
const { Popover } = require('popover');
const people = require('people/people_util');
const RecipientResult = require('mail/mail_recipient_result');
const icon = require('icon');
const MAX_OPTIONS = 200;

module.exports = () => {
  let input;
  let open = false;
  let focusFirst = false;
  let focusIndex = 0;
  const move = (event) => {
    const buttons = [...event.currentTarget.parentElement.querySelectorAll('button')];
    const direction = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!direction && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    focusIndex = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (buttons.indexOf(event.currentTarget) + direction + buttons.length) % buttons.length;
    buttons[focusIndex]?.focus();
  };
  return {
    onbeforeupdate: ({ attrs }) => { if (attrs.disabled || attrs.full) open = false; },
    view: ({ attrs, children }) => {
      const { kind, field, actions, avatars, disabled, full } = attrs;
      const label = kind === 'bcc' ? 'Bcc' : kind === 'cc' ? 'Cc' : 'To';
      const id = `mail-recipient-${kind}`;
      const options = field.inputList.slice(0, MAX_OPTIONS);
      return m('.compose-mail__recipients__container', [
        m('label.bold', { for: id }, `${label}: `),
        m('.recipients', [
          field.sendList.map((recipient) => m('.recipients__selected', { key: recipient.mGroupId }, [
            m(people.UserAvatar, {
              avatar: avatars[recipient.mGroupId], identityId: recipient.mGroupId,
              firstLetter: (recipient.mGroupName || '').slice(0, 1).toUpperCase(), size: 'var(--icon-action)',
            }),
            m('span', recipient.mGroupName),
            m('button.is-glyph[type=button]', {
              disabled,
              'aria-label': `Remove ${recipient.mGroupName} from ${label}`,
              onclick: () => { actions.remove(recipient, kind); input.focus(); open = false; },
            }, icon('times')),
          ])),
          m('.recipients__input', [
            m('input.recipients__input-field[type=text]', {
              id, value: field.inputVal, disabled: disabled || full,
              role: 'combobox', autocomplete: 'off',
              'aria-autocomplete': 'list', 'aria-haspopup': 'dialog',
              'aria-expanded': String(open), 'aria-controls': open ? `${id}-choices` : undefined,
              placeholder: full ? 'Max recipients reached' : 'Name or identity ID',
              oncreate: ({ dom }) => { input = dom; },
              oninput: (event) => { open = true; focusIndex = 0; actions.input(event, kind); },
              onfocus: () => { open = true; focusFirst = false; actions.focus(kind); },
              onkeydown: (event) => {
                if (event.key !== 'ArrowDown' && event.key !== 'Escape') return;
                event.preventDefault();
                if (event.key === 'Escape') { open = false; return; }
                open = true; focusFirst = true;
                input.parentElement.querySelector('.mail-recipient-options button')?.focus();
              },
            }),
            open && !disabled && !full && m(Popover, {
              id: `${id}-choices`, class: 'menu__panel mail-recipient-options',
              anchor: () => input, align: 'start', focus: focusFirst,
              label: `Choose ${label} recipients`,
              onClose: () => { open = false; actions.leave(); },
            }, [
              options.length ? options.map((item, index) => m('button.menu__item[type=button]', {
                key: item.mGroupId, tabindex: index === focusIndex ? 0 : -1,
                onkeydown: move,
                onclick: () => {
                  actions.select(item, kind);
                  input.focus();
                  open = false;
                  actions.leave();
                },
                onmouseenter: (event) => actions.hover(item, event.currentTarget),
                onmouseleave: actions.leave,
              }, m(RecipientResult, { item }))) : m('p.hint', 'No matching recipients'),
              field.inputList.length > MAX_OPTIONS && m('p.hint', 'Refine your search to find more people.'),
            ]),
          ]),
        ]),
        children,
      ]);
    },
  };
};
