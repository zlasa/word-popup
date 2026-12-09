(() => {
  if (window.__wordPopupLoaded) return;
  window.__wordPopupLoaded = true;

  const WORD = /^\p{L}[\p{L}\p{M}'-]{0,44}$/u;
  const EDGE_PUNCTUATION = /^[^\p{L}]+|[^\p{L}]+$/gu;
  const TEXT_INPUT_TYPES = ['text', 'search'];
  const MESSAGES = {
    not_found: 'No definition found.',
    rate_limited: 'Too many lookups. Try again in a minute.',
    network: 'Couldn’t reach the dictionary.',
    reloaded: 'The extension was updated. Reload this page.',
  };

  const STYLES = `
    .card {
      box-sizing: border-box;
      width: max-content;
      min-width: 220px;
      max-width: 360px;
      max-height: 320px;
      overflow-y: auto;
      padding: 12px 14px;
      font: 14px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
        Helvetica, Arial, sans-serif;
      color: #1f2328;
      background: #fff;
      border: 1px solid #d0d7de;
      border-radius: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
      text-align: left;
    }
    .head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .word { font-size: 17px; font-weight: 650; }
    .ipa, .note, .example, .muted, .source, .close { color: #57606a; }
    button {
      font: inherit;
      font-size: 12px;
      color: inherit;
      cursor: pointer;
      padding: 1px 7px;
      border: 1px solid #d0d7de;
      border-radius: 6px;
      background: #f6f8fa;
    }
    button:hover { background: #eaeef2; }
    .close {
      margin-left: auto;
      padding: 0 2px;
      border: none;
      background: none;
      font-size: 18px;
      line-height: 1;
    }
    .note { margin-top: 4px; font-size: 12px; }
    .muted { margin-top: 6px; }
    .meaning { margin-top: 10px; }
    .pos { font-style: italic; font-size: 13px; color: #8250df; }
    ol { margin: 4px 0 0; padding-left: 20px; }
    li { margin: 2px 0; }
    .example { margin-top: 2px; font-style: italic; }
    .source { margin-top: 10px; font-size: 11px; }
    .source a { color: inherit; }
    @media (prefers-color-scheme: dark) {
      .card { color: #e6edf3; background: #161b22; border-color: #30363d; }
      .ipa, .note, .example, .muted, .source, .close { color: #8d96a0; }
      button { background: #21262d; border-color: #30363d; }
      button:hover { background: #30363d; }
      .pos { color: #d2a8ff; }
    }
  `;

  let host = null;
  let card = null;
  let anchor = null;
  let request = 0;

  document.addEventListener(
    'mousedown',
    event => {
      if (!isInPopup(event)) hide();
    },
    true,
  );

  document.addEventListener(
    'mouseup',
    event => {
      if (event.button !== 0 || isInPopup(event)) return;
      setTimeout(lookUpSelection, 0);
    },
    true,
  );

  document.addEventListener(
    'keydown',
    event => {
      if (event.key === 'Escape') hide();
    },
    true,
  );

  document.addEventListener(
    'scroll',
    event => {
      if (host && event.target !== document && !isInPopup(event)) hide();
    },
    true,
  );

  function isInPopup(event) {
    return host !== null && event.composedPath().includes(host);
  }

  function lookUpSelection() {
    const selected = readSelection();
    if (selected) show(selected.word, selected.rect);
  }

  function readSelection() {
    const field = document.activeElement;
    if (field?.tagName === 'INPUT' || field?.tagName === 'TEXTAREA') {
      if (field.tagName === 'INPUT' && !TEXT_INPUT_TYPES.includes(field.type)) {
        return null;
      }
      const text = field.value.slice(field.selectionStart, field.selectionEnd);
      return asWord(text, field.getBoundingClientRect());
    }
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
      return null;
    }
    return asWord(
      selection.toString(),
      selection.getRangeAt(0).getBoundingClientRect(),
    );
  }

  function asWord(text, rect) {
    const word = text.trim().replace(EDGE_PUNCTUATION, '').replace(/’/g, "'");
    if (!WORD.test(word) || (rect.width === 0 && rect.height === 0)) {
      return null;
    }
    return { word, rect };
  }

  async function show(word, rect) {
    const id = ++request;
    anchor = {
      top: rect.top + window.scrollY,
      bottom: rect.bottom + window.scrollY,
      left: rect.left + window.scrollX,
    };
    open();
    render([header(word), el('div', { class: 'muted' }, 'Looking up…')]);
    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'lookup', word });
    } catch {
      result = { ok: false, error: 'reloaded' };
    }
    if (id !== request) return;
    render(
      result?.ok
        ? definitionView(result.entry, word)
        : failureView(word, result?.error),
    );
  }

  function open() {
    if (host) return;
    host = document.createElement('word-popup-ext');
    host.style.cssText =
      'all: initial; position: absolute; top: 0; left: 0; z-index: 2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = STYLES;
    card = el('div', { class: 'card', role: 'dialog', 'aria-label': 'Dictionary' });
    shadow.append(style, card);
    document.documentElement.append(host);
  }

  function hide() {
    request++;
    host?.remove();
    host = null;
    card = null;
  }

  function render(nodes) {
    card.replaceChildren(...nodes.filter(Boolean));
    place();
  }

  function place() {
    const margin = 8;
    const { width, height } = card.getBoundingClientRect();
    const viewTop = window.scrollY;
    const viewLeft = window.scrollX;
    const viewWidth = document.documentElement.clientWidth;
    let top = anchor.bottom + margin;
    if (
      top + height > viewTop + window.innerHeight &&
      anchor.top - margin - height >= viewTop
    ) {
      top = anchor.top - margin - height;
    }
    const left = Math.max(
      viewLeft + margin,
      Math.min(anchor.left, viewLeft + viewWidth - width - margin),
    );
    host.style.top = `${top}px`;
    host.style.left = `${left}px`;
  }

  function header(word, phonetic = '', buttons = []) {
    return el(
      'div',
      { class: 'head' },
      el('span', { class: 'word' }, word),
      phonetic ? el('span', { class: 'ipa' }, phonetic) : null,
      ...buttons,
      el(
        'button',
        { class: 'close', title: 'Close', 'aria-label': 'Close', onclick: hide },
        '×',
      ),
    );
  }

  function definitionView(entry, selected) {
    const nodes = [header(entry.word, entry.phonetic, pronounceButtons(entry))];
    if (entry.word.toLowerCase() !== selected.toLowerCase()) {
      nodes.push(
        el('div', { class: 'note' }, `Showing results for “${entry.word}”`),
      );
    }
    for (const meaning of entry.meanings) {
      nodes.push(
        el(
          'div',
          { class: 'meaning' },
          el('div', { class: 'pos' }, meaning.partOfSpeech),
          el(
            'ol',
            {},
            ...meaning.definitions.map(d =>
              el(
                'li',
                {},
                d.definition,
                d.example
                  ? el('div', { class: 'example' }, `“${d.example}”`)
                  : null,
              ),
            ),
          ),
        ),
      );
    }
    if (entry.sourceUrl) {
      nodes.push(
        el(
          'div',
          { class: 'source' },
          el(
            'a',
            { href: entry.sourceUrl, target: '_blank', rel: 'noopener noreferrer' },
            'Wiktionary',
          ),
        ),
      );
    }
    return nodes;
  }

  function failureView(word, error) {
    return [
      header(word, '', error === 'not_found' ? [speakButton(word)] : []),
      el('div', { class: 'muted' }, MESSAGES[error] ?? MESSAGES.network),
    ];
  }

  function pronounceButtons(entry) {
    if (entry.audio.length === 0) return [speakButton(entry.word)];
    return entry.audio.map(audio =>
      el(
        'button',
        {
          class: 'play',
          title: `${audio.accent} ${audio.ipa}`.trim() || 'Play pronunciation',
          onclick: () => send({ type: 'play', audio, word: entry.word }),
        },
        audio.accent ? `🔊 ${audio.accent}` : '🔊',
      ),
    );
  }

  function speakButton(word) {
    return el(
      'button',
      {
        class: 'play',
        title: 'Read aloud (computer voice)',
        onclick: () => send({ type: 'speak', word }),
      },
      '🔊',
    );
  }

  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch {
      hide();
    }
  }

  function el(tag, attributes, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (name === 'onclick') node.addEventListener('click', value);
      else node.setAttribute(name, value);
    }
    node.append(...children.filter(child => child !== null && child !== undefined));
    return node;
  }
})();
