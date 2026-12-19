const fontCache = new Map();
const activeFonts = new WeakMap();
const mounted = new WeakMap();
let fontId = 0;
let fontBytes = 0;

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function image(src, className, alt = '') {
  const element = node('img', className);
  element.src = src;
  element.alt = alt;
  element.draggable = false;
  return element;
}

function wrap(container, kind) {
  const element = node('div', 'rich-preview-wrap is-' + kind);
  container.append(element);
  return element;
}

function bar(parent, label, subtitle, badgeClass = '') {
  const element = node('div', 'rich-preview-bar');
  const meta = node('div', 'rich-preview-bar-meta');
  meta.append(node('span', 'type-badge ' + badgeClass, label), node('span', '', subtitle));
  element.append(meta);
  parent.append(element);
  return element;
}

function forgetFont(url, entry) {
  if (fontCache.get(url) !== entry) return;
  entry.cached = false;
  if (!entry.users) document.fonts.delete(entry.face);
  fontCache.delete(url);
  fontBytes -= url.length * 2;
}

function releaseFont(container) {
  const active = activeFonts.get(container);
  if (!active) return;
  activeFonts.delete(container);
  const { entry } = active;
  if (--entry.users === 0 && !entry.cached) document.fonts.delete(entry.face);
}

// Loads the font file as a FontFace. A failed load is dropped from the cache
// right away so the next preview retries it, and onFail lets the caller stop
// presenting system-font text as if it were this font.
function useFont(container, element, url, onFail) {
  releaseFont(container);
  if (!url || !window.FontFace) {
    if (url) onFail?.();
    return;
  }
  let entry = fontCache.get(url);
  if (entry) fontCache.delete(url);
  else {
    const family = 'av-font-' + ++fontId;
    let face;
    try { face = new FontFace(family, 'url("' + url + '")'); } catch {
      onFail?.();
      return;
    }
    entry = { face, users: 0, cached: true, loaded: face.load().then(loaded => loaded, () => null) };
    fontBytes += url.length * 2;
    const current = entry;
    current.loaded.then(loaded => { if (!loaded) forgetFont(url, current); });
  }
  const active = { entry };
  activeFonts.set(container, active);
  entry.users++;
  fontCache.set(url, entry);
  while (fontCache.size > 60 || fontBytes > 48 * 1024 * 1024) {
    const oldest = fontCache.keys().next().value;
    forgetFont(oldest, fontCache.get(oldest));
  }
  entry.loaded.then(face => {
    if (activeFonts.get(container) !== active) return;
    if (!face || !element.isConnected) {
      releaseFont(container);
      if (!face && element.isConnected) onFail?.();
      return;
    }
    document.fonts.add(face);
    element.style.setProperty('--specimen-font', face.family + ', sans-serif');
  });
}

function fontName(result, t) {
  return result.familyUnknown ? t('글꼴 이름 확인 불가') : result.family;
}

export function renderFontPreview(container, result, mode, { t } = {}) {
  if (mode === 'thumb') {
    const card = node('div', 'font-thumb');
    const family = node('span', 'font-thumb-family', fontName(result, t));
    if (result.familyUnknown && result.family) family.title = result.family;
    const sample = node('span', 'font-thumb-sample', 'Aa 가나');
    sample.setAttribute('aria-hidden', 'true');
    card.append(sample, family);
    container.append(card);
    useFont(container, card, result.dataUrl, () => {
      card.classList.add('is-font-failed');
      card.title = t('이 글꼴로 견본을 표시할 수 없습니다.');
    });
    return;
  }
  const element = wrap(container, 'font');
  const info = [fontName(result, t), result.subfamily];
  if (result.glyphCount != null) info.push(t('글리프 {0}개', result.glyphCount.toLocaleString()));
  bar(element, result.format, info.filter(Boolean).join(' · '), result.format.toLowerCase());
  const controls = node('div', 'font-specimen-controls');
  const input = node('input', 'font-specimen-input');
  input.type = 'text';
  input.placeholder = t('미리 볼 문구를 입력하세요');
  input.setAttribute('aria-label', input.placeholder);
  controls.append(input);
  const list = node('div', 'font-specimen-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', t('글꼴 견본'));
  const sample = t('다람쥐 헌 쳇바퀴에 타고파');
  const lines = [14, 18, 24, 34, 48].map(size => {
    const row = node('div', 'font-specimen-row');
    const line = node('div', 'font-sample-line', sample);
    row.append(node('span', 'font-size-tag', size + 'px'), line);
    list.append(row);
    return line;
  });
  input.addEventListener('input', () => {
    for (const line of lines) line.textContent = input.value || sample;
  });
  list.append(node('div', 'font-specimen-charset', 'ABCDEFGHIJKLMNOPQRSTUVWXYZ abcdefghijklmnopqrstuvwxyz 0123456789 가나다라 あいうえお 中文'));
  element.append(controls, list);
  useFont(container, element, result.dataUrl, () => {
    element.classList.add('is-font-failed');
    input.disabled = true;
    list.replaceWith(node('p', 'rich-empty-note font-failed-note', t('이 글꼴로 견본을 표시할 수 없습니다.')));
  });
}

function withoutNote(note, ...remove) {
  let text = note || '';
  for (const sentence of remove) if (sentence) text = text.replace(sentence, '');
  return text.replace(/\s{2,}/g, ' ').trim();
}

export function renderAudioPreview(container, result, mode, { t, streamUrl } = {}) {
  const waveform = image(result.waveformDataUrl, 'audio-waveform', t('오디오 파형'));
  if (mode === 'thumb') {
    const thumb = node('div', 'audio-thumb');
    const duration = node('span', 'audio-duration-pill', result.durationText);
    if (result.durationText) duration.setAttribute('aria-label', t('재생 시간 {0}', result.durationText));
    thumb.append(waveform, duration);
    container.append(thumb);
    return;
  }
  const stage = node('div', 'audio-preview-stage');
  wrap(container, 'audio').append(stage);
  const card = node('div', 'audio-waveform-card');
  card.append(waveform);
  stage.append(card);
  // A streamed URL plays and seeks files of any size; the embedded data URL is
  // only present for files up to 16MB.
  const playbackSrc = streamUrl || result.audioDataUrl;
  const sizeNote = '16MB를 초과하는 오디오는 파형만 표시합니다.';
  // The waveform-only note contradicts a working player, so hide it while one exists.
  const note = playbackSrc ? withoutNote(result.note, sizeNote, t(sizeNote)) : result.note;
  const noteElement = node('p', 'rich-empty-note', note);
  noteElement.setAttribute('aria-live', 'polite');
  noteElement.hidden = !note;
  if (playbackSrc) {
    const player = node('audio', 'audio-player');
    player.controls = true;
    player.preload = 'metadata';
    player.setAttribute('aria-label', t('오디오 재생기'));
    player.onerror = () => {
      if (!player.getAttribute('src')) return; // cleared by disposeCreatorPreview
      if (streamUrl && result.audioDataUrl && player.getAttribute('src') === streamUrl) {
        player.src = result.audioDataUrl;
        return;
      }
      player.hidden = true;
      noteElement.textContent = [t('오디오를 재생할 수 없어 파형만 표시합니다.'), note].filter(Boolean).join(' ');
      noteElement.hidden = false;
    };
    player.src = playbackSrc;
    stage.append(player);
  }
  const meta = node('div', 'audio-meta-row');
  meta.setAttribute('role', 'group');
  meta.setAttribute('aria-label', t('오디오 정보'));
  meta.append(node('span', 'is-codec', result.codec), node('span', '', result.durationText));
  if (result.sampleRate) meta.append(node('span', '', result.sampleRate.toLocaleString() + ' Hz'));
  if (result.channels) meta.append(node('span', '', t('{0}채널', result.channels)));
  stage.append(meta, noteElement);
}

function summaryCard(subtype, badge, title, subtitle) {
  const card = node('div', 'asset-thumb-card');
  card.dataset.subtype = subtype;
  card.append(node('span', 'asset-thumb-badge', badge), node('span', 'asset-thumb-title', title), node('span', 'asset-thumb-sub', subtitle));
  return card;
}

export function assetLabel(subtype, t) {
  switch (subtype) {
    case 'unitypackage': return t('Unity 패키지');
    case 'epub': return t('전자책');
    case 'live2d': return 'Live2D';
    case 'spine': return 'Spine';
    default: return t('에셋');
  }
}

function sameItems(items, entries) {
  return items.length && items.length === entries.length && items.every((item, index) => item === entries[index].label);
}

function chapterReader(t, onOpenChapter) {
  const reader = node('section', 'epub-chapter-reader');
  reader.hidden = true;
  reader.setAttribute('aria-live', 'polite');
  let request = 0;
  async function open(entry, button, list) {
    const id = ++request;
    for (const sibling of list.querySelectorAll('.epub-toc-btn')) sibling.setAttribute('aria-pressed', String(sibling === button));
    reader.hidden = false;
    reader.dataset.state = 'loading';
    reader.replaceChildren(node('h4', 'epub-chapter-title', entry.label), node('p', 'rich-empty-note', t('장 본문을 불러오는 중…')));
    try {
      const chapter = await onOpenChapter(entry.href);
      if (id !== request || !reader.isConnected) return;
      const text = typeof chapter?.text === 'string' ? chapter.text : '';
      const body = node('div', 'epub-chapter-text', text || t('이 장에는 표시할 본문이 없습니다.'));
      reader.dataset.state = 'ready';
      reader.replaceChildren(node('h4', 'epub-chapter-title', chapter?.title || entry.label), body);
      if (chapter?.truncated) reader.append(node('p', 'rich-empty-note', t('장 본문이 길어 앞부분만 표시합니다.')));
      reader.scrollIntoView?.({ block: 'nearest' });
    } catch {
      if (id !== request || !reader.isConnected) return;
      reader.dataset.state = 'error';
      reader.replaceChildren(node('h4', 'epub-chapter-title', entry.label), node('p', 'rich-empty-note', t('장 본문을 열 수 없습니다.')));
    }
  }
  return { reader, open };
}

// Chapters can only be opened from a standalone EPUB through the app's
// epub-chapter request. Inside an archive (or without a loader) the table of
// contents is a plain read-only list with an honest note instead of buttons
// that cannot work.
function chapterLoader(result, onOpenChapter) {
  return !result.archiveEntry && typeof onOpenChapter === 'function' ? onOpenChapter : null;
}

function readOnlyTocNote(result, t) {
  return result.archiveEntry
    ? t('압축 파일 안의 전자책은 표지와 목차만 표시합니다.')
    : t('이 화면에서는 전자책의 표지와 목차만 표시합니다.');
}

function tocSection(result, t, onOpenChapter, heading, items) {
  const entries = Array.isArray(result.tocEntries) ? result.tocEntries.filter(entry => entry && entry.label) : [];
  const shown = entries.length || items.length;
  const total = Math.max(Number(result.totalTocCount) || 0, shown);
  const section = node('section', 'asset-section is-epub-toc');
  const caption = node('h4', 'asset-section-title', heading);
  const count = node('small', '', total > shown ? `${shown} / ${total}` : String(shown));
  if (total > shown) count.title = t('목차 {0}개 중 {1}개만 표시합니다.', total, shown);
  caption.append(count);
  section.append(caption);
  let reader;
  const openChapter = chapterLoader(result, onOpenChapter);
  if (entries.length && openChapter) {
    const list = node('ul', 'asset-path-list epub-toc-list');
    list.setAttribute('aria-label', t('목차'));
    const chapters = chapterReader(t, openChapter);
    reader = chapters.reader;
    for (const entry of entries) {
      const item = node('li');
      const button = node('button', 'epub-toc-btn', entry.label);
      button.type = 'button';
      button.title = entry.label;
      button.setAttribute('aria-pressed', 'false');
      if (!entry.href) button.disabled = true;
      else button.onclick = () => chapters.open(entry, button, list);
      item.append(button);
      list.append(item);
    }
    section.append(list);
  } else {
    const labels = entries.length ? entries.map(entry => entry.label) : items;
    const list = node('ul', 'asset-path-list epub-toc-list is-read-only');
    list.setAttribute('aria-label', t('목차'));
    for (const text of labels) {
      const entry = node('li', 'epub-toc-item', text);
      entry.title = text;
      list.append(entry);
    }
    section.dataset.readOnly = 'true';
    const note = node('p', 'rich-empty-note epub-read-only-note', readOnlyTocNote(result, t));
    note.setAttribute('role', 'note');
    section.append(note, list);
  }
  if (total > shown) section.append(node('p', 'rich-empty-note', t('목차 {0}개 중 {1}개만 표시합니다.', total, shown)));
  return { section, reader };
}

export function renderAssetPreview(container, result, mode, { t, onOpenChapter } = {}) {
  const { subtype, title, subtitle, gallery = [], thumbnailDataUrl } = result;
  const label = assetLabel(subtype, t);
  if (mode === 'thumb') {
    if (gallery.length >= 2) {
      const collage = node('div', 'asset-thumb-collage');
      for (const entry of gallery.slice(0, 4)) collage.append(image(entry.dataUrl));
      container.append(collage);
    } else if (thumbnailDataUrl) container.append(image(thumbnailDataUrl, '', title));
    else container.append(summaryCard(subtype, label, title, subtitle));
    return;
  }
  const element = wrap(container, 'asset');
  bar(element, label, [title, subtitle].filter(Boolean).join(' · '), subtype === 'live2d' ? 'model3' : subtype);
  const stage = node('div', 'asset-preview-stage');
  element.append(stage);
  const initial = thumbnailDataUrl || gallery[0]?.dataUrl;
  let heroImage;
  if (initial) {
    const hero = node('div', 'asset-hero');
    heroImage = image(initial, '', title);
    hero.append(heroImage);
    stage.append(hero);
  }
  if (result.meta?.length) {
    const grid = node('div', 'asset-meta-grid');
    grid.setAttribute('role', 'list');
    grid.setAttribute('aria-label', t('에셋 정보'));
    for (const entry of result.meta) {
      const item = node('div', 'asset-meta-item');
      item.setAttribute('role', 'listitem');
      item.append(node('span', 'asset-meta-label', entry.label), node('strong', 'asset-meta-value', entry.value));
      grid.append(item);
    }
    stage.append(grid);
  }
  if (gallery.length) {
    const strip = node('div', 'asset-gallery');
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', t('이미지 갤러리'));
    // Left/Right/Home/End move between gallery items without leaving the strip.
    strip.addEventListener('keydown', event => {
      const items = [...strip.children];
      const current = items.indexOf(document.activeElement);
      if (current < 0) return;
      const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: items.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      items[Math.max(0, Math.min(items.length - 1, next))].focus();
    });
    const selected = gallery.findIndex(entry => entry.dataUrl === initial);
    gallery.forEach((entry, index) => {
      const button = node('button', 'asset-gallery-item');
      button.type = 'button';
      button.title = entry.label;
      button.setAttribute('aria-label', entry.label || t('이미지 {0}', index + 1));
      button.setAttribute('aria-pressed', String(index === selected));
      button.append(image(entry.dataUrl, '', ''));
      button.onclick = () => {
        if (!heroImage) return;
        heroImage.src = entry.dataUrl;
        heroImage.alt = entry.label;
        for (const sibling of strip.children) sibling.setAttribute('aria-pressed', String(sibling === button));
      };
      strip.append(button);
    });
    stage.append(strip);
  }
  const sections = node('div', 'asset-sections');
  const epub = subtype === 'epub';
  const tocEntries = epub && Array.isArray(result.tocEntries) ? result.tocEntries : [];
  const sectionList = result.sections || [];
  // The parser lists the table of contents as a plain section; find it so it
  // can carry the honest count and the chapter buttons.
  let tocIndex = -1;
  if (epub) {
    tocIndex = sectionList.findIndex(({ items }) => sameItems(items || [], tocEntries));
    if (tocIndex < 0 && sectionList.length === 1) tocIndex = 0;
  }
  let reader;
  if (epub && tocIndex < 0 && tocEntries.length) {
    const toc = tocSection(result, t, onOpenChapter, t('목차'), []);
    sections.append(toc.section);
    reader = toc.reader;
  }
  sectionList.forEach(({ heading, items = [] }, index) => {
    if (index === tocIndex) {
      const toc = tocSection(result, t, onOpenChapter, heading, items);
      sections.append(toc.section);
      reader = toc.reader;
      return;
    }
    const section = node('section', 'asset-section');
    const caption = node('h4', 'asset-section-title', heading);
    caption.append(node('small', '', items.length));
    const paths = items.some(value => /[\\/]/.test(value) || value.length > 40);
    const list = node('ul', paths ? 'asset-path-list' : 'asset-pill-list');
    for (const text of items) {
      const entry = node('li', '', text);
      entry.title = text;
      list.append(entry);
    }
    section.append(caption, list);
    sections.append(section);
  });
  stage.append(sections);
  if (reader) stage.append(reader);
  if (result.note) stage.append(node('p', 'rich-empty-note', result.note));
}

export function renderModel3dPreview(container, result, mode, { t } = {}) {
  const format = String(result.format || '3D').toUpperCase();
  const meta = result.meta || {};
  if (mode === 'thumb') {
    const source = result.thumbnailDataUrl || result.thumbDataUrl;
    if (source) {
      container.append(image(source, '', meta.title || format));
      return;
    }
    // app.js stores thumbDataUrl: null when WebGL rendering failed; say so
    // instead of showing a card that looks like an intentional placeholder.
    const failed = Boolean(result.thumbFailed) || Object.hasOwn(result, 'thumbDataUrl');
    const subtitle = [failed ? t('3D 썸네일 생성 실패') : '', meta.author].filter(Boolean).join(' · ');
    const card = summaryCard('model3d', format, meta.title || format, subtitle);
    if (failed) card.classList.add('is-thumb-failed');
    container.append(card);
    return;
  }
  const element = wrap(container, 'model3d');
  const toolbar = node('div', 'model3d-toolbar');
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', t('3D 보기 도구'));
  bar(element, format, [meta.title, meta.author, meta.version].filter(Boolean).join(' · '), result.format).append(toolbar);
  const stage = node('div', 'model3d-stage');
  stage.dataset.state = 'loading';
  const canvas = node('canvas', 'model3d-canvas');
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', t('3D 모델 보기'));
  const badge = node('div', 'model3d-meta-badge');
  const counts = node('span');
  badge.append(node('b', '', format), counts);
  stage.append(canvas, badge);
  const missing = Array.isArray(result.missingTextures)
    ? result.missingTextures.filter(name => typeof name === 'string' && name) : [];
  // The service lists at most 16 sample names; missingTexturesTotal is the
  // exact count for glTF, OBJ, PMX, PMD and FBX alike.
  const declared = Number(result.missingTexturesTotal);
  const total = Number.isSafeInteger(declared) && declared > 0 ? Math.max(declared, missing.length) : missing.length;
  if (total) {
    // Missing external textures render as transparent pixels; tell the user why.
    const notice = node('div', 'model3d-missing-textures', t('누락된 외부 텍스처 {0}개', total));
    const more = total - missing.length;
    notice.title = [missing.join(', '), more > 0 ? '+' + more : ''].filter(Boolean).join(' ');
    notice.dataset.missingTotal = String(total);
    notice.setAttribute('role', 'note');
    stage.append(notice);
  }
  stage.append(node('div', 'model3d-overlay-hint', t('드래그 회전 · 휠 확대 · 우클릭 이동')));
  element.append(stage);
  const controller = new AbortController();
  let viewer;
  let paused = false;
  // Follow the page theme live; the listener goes away with the AbortController.
  window.addEventListener('viewer-theme-change', event => {
    const theme = typeof event.detail === 'string' ? event.detail : document.documentElement.dataset.theme;
    viewer?.setTheme?.(theme);
  }, { signal: controller.signal });
  const observer = new ResizeObserver(() => viewer?.resize(stage.clientWidth, stage.clientHeight));
  function dispose() {
    controller.abort();
    observer.disconnect();
    viewer?.dispose();
    viewer = null;
  }
  mounted.set(container, {
    dispose,
    setPaused(on) {
      paused = !!on;
      stage.classList.toggle('is-paused', paused);
      viewer?.setPaused?.(paused);
    },
  });
  const buttons = [
    [t('와이어프레임'), 'setWireframe', false], [t('격자'), 'setGrid', true],
    [t('자동회전'), 'setAutoRotate', !matchMedia('(prefers-reduced-motion: reduce)').matches], [t('초기화'), 'resetCamera'],
  ];
  for (const [label, method, initial] of buttons) {
    const button = node('button', 'rich-mode-btn', label);
    button.type = 'button';
    button.disabled = true;
    button.title = label;
    if (initial !== undefined) button.setAttribute('aria-pressed', String(initial));
    button.onclick = () => {
      if (initial === undefined) viewer[method]();
      else {
        const on = button.getAttribute('aria-pressed') !== 'true';
        viewer[method](on);
        button.setAttribute('aria-pressed', String(on));
      }
    };
    toolbar.append(button);
  }
  async function mount() {
    try {
      const { mountModelViewer } = await import('./model3d-bundle.js');
      if (controller.signal.aborted) return;
      viewer = await mountModelViewer(canvas, result, {
        signal: controller.signal,
        theme: document.documentElement.dataset.theme,
        onInteract: () => stage.classList.add('is-interacted'),
        onStats: ({ vertices, faces }) => { counts.textContent = t('정점 {0} · 면 {1}', vertices.toLocaleString(), faces.toLocaleString()); },
      });
      if (controller.signal.aborted) { dispose(); return; }
      // The theme may have changed while the bundle and model were loading.
      viewer.setTheme?.(document.documentElement.dataset.theme);
      viewer.resize(stage.clientWidth, stage.clientHeight);
      if (paused) viewer.setPaused(true);
      observer.observe(stage);
      stage.dataset.state = 'ready';
      for (const button of toolbar.children) button.disabled = false;
    } catch {
      if (controller.signal.aborted) return;
      mounted.delete(container);
      dispose();
      stage.dataset.state = 'error';
      const failure = node('p', 'rich-empty-note', t('3D 모델을 표시할 수 없습니다.'));
      failure.setAttribute('role', 'alert');
      stage.append(failure);
    }
  }
  mount();
}

export function disposeCreatorPreview(container) {
  if (!container) return;
  releaseFont(container);
  const active = mounted.get(container);
  mounted.delete(container);
  active?.dispose();
  for (const player of container.querySelectorAll('audio, video')) {
    player.onerror = null;
    player.pause();
    player.removeAttribute('src');
    player.load();
  }
}

// Stops (paused = true) or resumes the 3D render loop and pauses media in a
// preview that is hidden but kept mounted, e.g. the detail pane under a modal.
export function setCreatorPreviewPaused(container, paused) {
  if (!container) return;
  mounted.get(container)?.setPaused(!!paused);
  if (paused) for (const player of container.querySelectorAll('audio, video')) player.pause();
}
