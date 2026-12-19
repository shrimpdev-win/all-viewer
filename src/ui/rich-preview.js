function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function markdownDocument(markup, mode, onLinkClick) {
  const sheet = element('div', 'md-preview md-preview-' + mode);
  const template = document.createElement('template');
  template.innerHTML = markup;
  if (mode === 'thumb') {
    for (let i = 0; i < 24 && template.content.firstElementChild; i++) {
      sheet.append(template.content.firstElementChild);
    }
  } else {
    sheet.append(template.content);
  }
  for (const link of sheet.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    link.dataset.href = href;
    link.title = href;
    link.setAttribute('href', '#');
  }
  function preventNavigation(event) {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    if (event.type === 'click' && link.dataset.href) onLinkClick?.(link.dataset.href);
  }
  sheet.addEventListener('click', preventNavigation);
  sheet.addEventListener('auxclick', preventNavigation);
  return sheet;
}

function htmlFrame(markup, thumbnail, title, { onContextMenu } = {}) {
  const frame = element('iframe', thumbnail ? 'html-thumb-frame' : 'html-preview-frame');
  // Scripts stay blocked (no allow-scripts). The full preview keeps the app's origin only so the app
  // can hear keys, right-clicks and pointer activity inside the page.
  frame.setAttribute('sandbox', thumbnail ? '' : 'allow-same-origin');
  frame.referrerPolicy = 'no-referrer';
  frame.title = title;
  if (thumbnail) {
    frame.tabIndex = -1;
    frame.setAttribute('scrolling', 'no');
    frame.setAttribute('aria-hidden', 'true');
  } else {
    const escape = event => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (frame.ownerDocument.querySelector('.context-menu')) {
        event.preventDefault();
        frame.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        return;
      }
      const dialog = frame.closest('dialog[open]');
      if (!dialog) return;
      event.preventDefault();
      dialog.close();
    };
    const contextMenu = event => {
      if (!onContextMenu) return;
      event.preventDefault();
      event.stopPropagation();
      const rect = frame.getBoundingClientRect();
      onContextMenu({
        clientX: rect.left + event.clientX,
        clientY: rect.top + event.clientY,
        target: frame,
        preventDefault() {},
        stopPropagation() {},
      });
    };
    let lastForwardMove = 0;
    const forwardPointer = event => {
      if (event.type === 'pointermove') {
        const now = performance.now();
        if (now - lastForwardMove < 100) return;
        lastForwardMove = now;
      }
      const rect = frame.getBoundingClientRect();
      frame.dispatchEvent(new PointerEvent(event.type, {
        bubbles: true,
        cancelable: false,
        clientX: rect.left + event.clientX,
        clientY: rect.top + event.clientY,
        button: event.button,
        buttons: event.buttons,
        pointerType: event.pointerType,
      }));
    };
    frame.addEventListener('load', () => {
      let doc = null;
      try { doc = frame.contentDocument; } catch { doc = null; }
      doc?.addEventListener('keydown', escape);
      doc?.addEventListener('contextmenu', contextMenu);
      doc?.addEventListener('pointerdown', forwardPointer);
      doc?.addEventListener('pointermove', forwardPointer);
    });
  }
  frame.srcdoc = markup;
  return frame;
}

function renderDocument(container, result, mode, { t, initialMode = 'rendered', onModeChange, onLinkClick, onContextMenu } = {}) {
  const markdown = result.kind === 'markdown';
  const emptyText = markdown ? t('비어 있는 마크다운 파일입니다.') : t('비어 있는 HTML 파일입니다.');
  function renderedContent() {
    if (result.empty) return element('p', 'rich-empty-note', emptyText);
    if (markdown) return markdownDocument(result.html, mode, onLinkClick);
    const frame = htmlFrame(result.html, mode === 'thumb', t('HTML 화면'), { onContextMenu });
    if (mode === 'thumb') return frame;
    const stage = element('div', 'html-preview-frame-wrap');
    stage.append(frame);
    return stage;
  }
  if (mode === 'thumb') {
    const thumb = element('div', markdown ? 'md-thumb' : 'html-thumb-stage');
    if (markdown) thumb.inert = true;
    thumb.append(renderedContent());
    container.append(thumb);
    return;
  }

  const wrap = element('div', 'rich-preview-wrap is-' + result.kind);
  const bar = element('div', 'rich-preview-bar');
  const meta = element('div', 'rich-preview-bar-meta');
  const note = element('span', markdown ? '' : 'rich-info-badge', markdown ? t('서식 미리보기') : t('스크립트 차단됨'));
  if (!markdown) note.title = t('스크립트와 외부 요청을 차단한 안전한 미리보기입니다.');
  meta.append(element('span', markdown ? 'type-badge md' : 'type-badge html', markdown ? 'MD' : 'HTML'), note);
  const controls = element('div', 'rich-mode-switch');
  const rendered = element('button', 'rich-mode-btn', markdown ? t('렌더링') : t('화면 보기'));
  const source = element('button', 'rich-mode-btn', markdown ? t('원문') : t('소스 보기'));
  rendered.dataset.mode = 'rendered';
  source.dataset.mode = 'source';
  rendered.title = markdown ? t('서식을 적용한 화면으로 보기') : t('스크립트를 차단한 화면으로 보기');
  source.title = markdown ? t('마크다운 원문 보기') : t('HTML 소스 코드 보기');
  const stage = element('div', 'rich-preview-stage');
  function setMode(view) {
    if (wrap.dataset.viewMode === view) return;
    wrap.dataset.viewMode = view;
    rendered.setAttribute('aria-pressed', String(view === 'rendered'));
    source.setAttribute('aria-pressed', String(view === 'source'));
    stage.replaceChildren(view === 'rendered' ? renderedContent() : element('pre', 'text-preview plain-text', result.empty ? emptyText : result.text));
  }
  rendered.type = source.type = 'button';
  function choose(view) {
    if (wrap.dataset.viewMode === view) return;
    setMode(view);
    onModeChange?.(view);
  }
  rendered.addEventListener('click', () => choose('rendered'));
  source.addEventListener('click', () => choose('source'));
  controls.append(rendered, source);
  bar.append(meta, controls);
  wrap.append(bar, stage);
  setMode(initialMode === 'source' ? 'source' : 'rendered');
  container.append(wrap);
}

export { renderDocument as renderMarkdownPreview, renderDocument as renderHtmlPreview };
