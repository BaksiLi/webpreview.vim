import * as pdfjs from './pdfjs/build/pdf.min.mjs';
import { EventBus, FindState, PDFFindController, PDFLinkService, PDFViewer } from './pdfjs/web/pdf_viewer.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('./pdfjs/build/pdf.worker.min.mjs', import.meta.url).href;
const $ = selector => document.querySelector(selector);
const container = $('#pages'), status = $('#status'), stateButton = $('#state'), sourceButton = $('#source');
const sourceLabel = $('#source .label');
const findBar = $('#find-bar'), query = $('#query'), detail = $('#change-detail');
const bus = new EventBus();
const links = new PDFLinkService({ eventBus: bus, externalLinkTarget: 2, externalLinkRel: 'noopener noreferrer' });
const find = new PDFFindController({ eventBus: bus, linkService: links });
const viewer = new PDFViewer({
  container, eventBus: bus, linkService: links, findController: find, annotationEditorMode: pdfjs.AnnotationEditorType.DISABLE,
  imageResourcesPath: './pdfjs/web/images/',
});
links.setViewer(viewer);

// Everything the toolbar shows derives from this model. A transition changes the
// model and ends in render(), so no control can disagree with another about the
// session, the displayed revision or the reading mode.
const model = {
  connection: 'connecting',  // connecting → online ↔ offline → ended
  sync: false,               // an editor owns this reader and answers locates
  name: '',
  shown: '',                 // revision PDF.js displays; '' between documents
  shownMode: 'original',
  wantedMode: 'original',    // the author's choice; an explicit locate returns to original
  latest: '',                // newest complete original the reader has
  error: '',                 // reader-side build or watch error
  loading: false,
  diff: undefined,           // comparison state, with the digest of its PDF
  review: [],
  build: null,               // {continuous} once a host publishes build control
  buildPending: false,
  detail: '',                // '' | session | build | diff | review
  armed: false,
  position: null,            // {id, page, x, y, revision, follow} from the editor
  drawn: 0,                  // last position marked on a page
  seen: 0,                   // last position received, including before a reload
};
const views = {};            // reading position per mode, kept while the tab lives
const back = [];             // return places after internal citation links
const DETAIL_ORIGIN = { session: '#session', build: '#state', diff: '#changes', review: '#review' };
const SESSION_LABEL = { connecting: 'connecting', online: 'connected', offline: 'disconnected', ended: 'ended' };
const TITLE_PREFIX = { offline: 'Offline · ', ended: 'Ended · ' };
let restore = null;          // view handed to pagesinit for the document being loaded
let savedView = null;        // position and mode saved by this tab's previous page
let noticeTimer = 0, findOrigin = null, manualScale = 1, reviewKey = '';
try { savedView = JSON.parse(sessionStorage.getItem(location.pathname)); } catch { /* An old tab may have invalid saved state. */ }
if (savedView?.version === 'changes') model.wantedMode = 'changes';
let diffRequest = savedView?.request || 0;
model.seen = savedView?.position ?? 0;
// Presence belongs to this page, not to the lifetime of its reader process.
const client = Math.random().toString(36).slice(2);
let pollTimer, polling = false, paused = false, known = '';
window.addEventListener('pagehide', () => {
  paused = true;
  clearTimeout(pollTimer);
  navigator.sendBeacon('./leave', JSON.stringify({ client }));
  sessionStorage.setItem(location.pathname, JSON.stringify({ ...currentView(), version: model.shownMode,
    request: diffRequest, position: model.seen }));
});
window.addEventListener('pageshow', () => { paused = false; poll(); });
// The browser knows about a lost network before a long poll times out.
window.addEventListener('offline', () => connect('offline'));
window.addEventListener('online', () => poll());
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

function selection() {
  const selected = window.getSelection();
  if (!selected?.rangeCount || selected.isCollapsed) return null;
  const range = selected.getRangeAt(0);
  const element = node => node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element(range.startContainer)?.closest('.textLayer') || !element(range.endContainer)?.closest('.textLayer')) return null;
  return { range, text: selected.toString().trim() };
}

// Notices float below the toolbar and clear themselves: confirmations quickly,
// problems after a longer read. They never move the page.
function notice(message, ms = 6000) {
  clearTimeout(noticeTimer);
  status.textContent = message;
  if (ms) noticeTimer = setTimeout(() => { if (!model.armed) status.textContent = ''; }, ms);
}
function clearNotice() { clearTimeout(noticeTimer); status.textContent = ''; }

const currentRevision = () => model.shownMode === 'changes' ? model.diff?.sha256 : model.latest;
function isCurrent() {
  return model.shownMode === 'original' ? model.shown === model.latest
    : Boolean(model.diff?.sync && model.shown === model.diff.sha256 && model.diff.source_revision === model.latest && model.diff.status !== 'needs-build');
}
const canLocate = () => model.connection === 'online' && model.sync && Boolean(model.shown) && isCurrent() && !model.loading;
const canRefresh = () => model.connection === 'online' && Boolean(currentRevision()) && currentRevision() !== model.shown && !model.loading;
// While reading Original, Changes only asks for attention when its comparison is
// being prepared or no longer describes the current build.
function needsAttention() {
  const diff = model.diff;
  return model.sync && Boolean(diff?.base) && (['building', 'needs-build'].includes(diff.status)
    || Boolean(diff.error) || Boolean(diff.sha256 && diff.source_revision !== model.latest));
}

// Status belongs to the document on display: a stale comparison must not make a
// current original read as "Needs build".
function documentStatus() {
  if (model.loading) return ['Loading…', 'Loading a complete PDF.'];
  if (model.connection === 'ended') return ['Session ended', sessionText()];
  if (model.connection === 'offline') return ['Offline', sessionText()];
  if (model.connection === 'connecting') return ['Connecting…', sessionText()];
  if (model.shownMode === 'changes') {
    const [label, text] = diffStatus();
    if (label) return [label, text];
    if (currentRevision() && currentRevision() !== model.shown) return ['New comparison', 'Load the newer completed comparison.'];
    return [model.shown ? 'Up to date' : 'Waiting', text];
  }
  if (model.error) return [model.shown ? 'Build unavailable' : 'Waiting', model.error];
  if (model.latest && model.latest !== model.shown) return ['New PDF', 'Load the newer completed build.'];
  return [model.shown ? 'Up to date' : 'Waiting', model.shown
    ? 'Showing the latest completed PDF. Source edits need a build in the editor.'
    : 'Waiting for a complete PDF.'];
}

function currentView() {
  if (!viewer.pagesCount) return { scale: 'page-width' };
  const page = viewer.currentPageNumber, view = viewer.getPageView(page - 1);
  const rect = view.div.getBoundingClientRect(), bounds = container.getBoundingClientRect();
  const [x, y] = view.viewport.convertToPdfPoint(Math.max(0, bounds.left - rect.left), bounds.top - rect.top);
  return { page, x, y, scale: viewer.currentScaleValue };
}

function render() {
  const [label, explanation] = documentStatus();
  const locateLabel = selection()?.text ? 'Select in source' : model.armed ? 'Cancel locate' : 'Locate in source';
  $('#name').textContent = model.name || 'PDF';
  $('#name').title = model.name;
  document.title = (TITLE_PREFIX[model.connection] || '') + (model.name || 'PDF') + ' · WebPreview';
  $('#state').textContent = label;
  $('#state').title = explanation;
  stateButton.dataset.action = canRefresh() ? 'refresh' : 'details';
  stateButton.setAttribute('aria-label', canRefresh() ? `${label}: load the newer completed PDF` : `${label}: explain this status`);
  $('#session').dataset.state = SESSION_LABEL[model.connection];
  $('#session').title = sessionText();
  $('#session').setAttribute('aria-label', `Preview session: ${SESSION_LABEL[model.connection]}`);
  sourceLabel.textContent = locateLabel;
  sourceButton.setAttribute('aria-label', locateLabel);
  sourceButton.setAttribute('aria-pressed', String(model.armed));
  container.classList.toggle('locating', model.armed);
  sourceButton.disabled = !canLocate();
  sourceButton.title = model.connection !== 'online' ? 'Source navigation resumes when the preview reconnects'
    : !model.sync ? 'Open this preview from an editor to navigate to source'
    : !canLocate() ? 'Source navigation needs the latest completed build'
    : model.shownMode === 'changes' ? 'Locate surviving text in the manuscript; removed passages locate nearby source'
    : 'Select text to select it in the editor, or locate a place in the PDF';
  $('#original').setAttribute('aria-pressed', String(model.shownMode === 'original'));
  $('#changes').setAttribute('aria-pressed', String(model.shownMode === 'changes'));
  $('#changes').setAttribute('aria-busy', String(model.diff?.status === 'building'));
  $('#changes').toggleAttribute('data-attention', needsAttention());
  $('#changes').title = diffStatus()[1];
  $('#diff-log').hidden = !model.diff?.base;
  $('#download').href = model.shownMode === 'changes' ? './diff-download' : './download';
  $('#download .label').textContent = model.shownMode === 'changes' ? 'Changes PDF' : 'Original PDF';
  $('#review').hidden = !model.review.length;
  $('#review-count').textContent = model.review.length || '';
  $('#build').hidden = model.build === null;
  // The host answers a checkbox request with the state it applied; until then the
  // checkbox shows the request instead of flickering back to the previous state.
  if (!model.buildPending) $('#live').checked = Boolean(model.build?.continuous);
  for (const [kind, selector] of Object.entries(DETAIL_ORIGIN)) $(selector).setAttribute('aria-expanded', String(model.detail === kind));
  renderDetail(explanation);
  renderReview();
}

function renderDetail(explanation) {
  detail.hidden = model.detail === '';
  if (model.detail === '') return;
  const [title, text] = model.detail === 'session' ? ['Preview session', sessionText()]
    : model.detail === 'build' ? ['PDF status', explanation]
    : model.detail === 'diff' ? ['Revision comparison', diffStatus()[1]] : ['Source comments', ''];
  $('#change-title').textContent = title;
  $('#change-text').textContent = text;
  $('#change-text').hidden = model.detail === 'review';
  $('#review-list').hidden = model.detail !== 'review';
}
function openDetail(kind) { model.detail = kind; render(); }
function closeDetail(returnFocus = detail.contains(document.activeElement)) {
  const wasOpen = model.detail !== '', origin = $(DETAIL_ORIGIN[model.detail]);
  model.detail = '';
  render();
  if (returnFocus && wasOpen) origin.focus({ preventScroll: true });
}
$('#change-close').onclick = () => closeDetail(true);

function renderReview() {
  const key = JSON.stringify(model.review);
  if (key === reviewKey) return;
  reviewKey = key;
  $('#review-list').replaceChildren(...model.review.map(item => {
    const button = document.createElement('button');
    const label = document.createElement('strong');
    label.textContent = `${item.kind}${item.owner ? ' · ' + item.owner : ''} · ${item.name}:${item.line}`;
    const text = document.createElement('span');
    text.textContent = item.text;
    button.append(label, text);
    button.title = 'Locate this TODO or FIXME in Vim';
    button.onclick = () => inverse({ review: item.id });
    return button;
  }));
}
$('#review').onclick = () => (model.detail === 'review' ? closeDetail() : openDetail('review'));

function connect(next) {
  if (model.connection === next || model.connection === 'ended') return;
  const reconnected = model.connection === 'offline' && next === 'online';
  model.connection = next;
  if (next !== 'online' && model.armed) arm(false);
  if (reconnected) clearNotice();
  render();
}
function sessionText() {
  if (model.connection === 'ended') return 'The editor closed this preview. The last PDF stays readable; open a new preview from Vim.';
  if (model.connection === 'offline') return 'Connection lost. The last PDF stays readable while this tab retries. Refresh and source navigation resume when the connection returns. If the editor has closed, open a new preview from the editor.';
  if (model.connection === 'connecting') return 'Connecting to the reader…';
  return model.sync
    ? 'Connected. This reader belongs to the source editor: it follows completed builds, and Locate in source returns to the editor.'
    : 'Connected to the PDF reader. Completed builds refresh here; source navigation requires an editor session.';
}
$('#session').onclick = () => (model.detail === 'session' ? closeDetail() : openDetail('session'));
stateButton.onclick = () => (canRefresh() ? load() : model.detail === 'build' ? closeDetail() : openDetail('build'));

function arm(value) {
  model.armed = value;
  if (value) notice('Tap a place in the PDF to locate it in the source editor · Esc cancels', 0);
  else clearNotice();
  render();
}

/** Whether a viewport point on this page is comfortably inside the visible reader. */
function inView(view, top) {
  const page = view.div.getBoundingClientRect(), bounds = container.getBoundingClientRect();
  const at = page.top + page.height * top / view.viewport.height, margin = bounds.height / 8;
  return at > bounds.top + margin && at < bounds.bottom - margin;
}

function locate() {
  if (model.shownMode !== 'original' || selection() || !model.position || model.position.revision !== model.shown
      || model.position.id === model.drawn || !viewer.pagesCount) return;
  const view = viewer.getPageView(model.position.page - 1);
  if (!view?.pdfPage) {
    viewer.currentPageNumber = model.position.page;
    return;
  }
  const y = view.pdfPage.view[3] - model.position.y;
  const [left, top] = view.viewport.convertToViewportPoint(model.position.x, y);
  if (!(model.position.follow && inView(view, top))) {
    viewer.scrollPageIntoView({
      pageNumber: model.position.page, destArray: [null, { name: 'XYZ' }, model.position.x, y, null],
      ignoreDestinationZoom: true,
    });
    container.scrollTop = Math.max(0, container.scrollTop - container.clientHeight / 4);
  }
  document.querySelector('.sync-target')?.remove();
  const marker = document.createElement('span');
  marker.className = model.position.follow ? 'sync-target is-follow' : 'sync-target';
  marker.style.left = `${100 * left / view.viewport.width}%`;
  marker.style.top = `${100 * top / view.viewport.height}%`;
  view.div.append(marker);
  model.drawn = model.position.id;
}

bus.on('pagesinit', () => {
  viewer.currentScaleValue = restore.scale;
  if (restore.page) {
    viewer.scrollPageIntoView({
      pageNumber: Math.min(restore.page, viewer.pagesCount),
      destArray: [null, { name: 'XYZ' }, restore.x, restore.y, null], ignoreDestinationZoom: true,
    });
  }
  $('#page').value = viewer.currentPageNumber;
  $('#count').textContent = `/ ${viewer.pagesCount}`;
  $('#page').max = viewer.pagesCount;
  if (!findBar.hidden && query.value) search();
  locate();
});
bus.on('pagerendered', locate);
bus.on('pagechanging', event => { $('#page').value = event.pageNumber; });
$('#page').onchange = event => {
  if (!viewer.pdfDocument) return;
  viewer.currentPageNumber = Math.min(viewer.pagesCount, Math.max(1, Math.trunc(Number(event.target.value) || 1)));
  event.target.value = viewer.currentPageNumber;
};
$('#smaller').onclick = () => viewer.pdfDocument && viewer.decreaseScale();
$('#larger').onclick = () => viewer.pdfDocument && viewer.increaseScale();
// Fit is a switch: on, the page keeps refitting as the window changes; off, the
// last manual zoom returns.
function fitState() {
  const fitting = viewer.currentScaleValue === 'page-width';
  $('#fit').setAttribute('aria-pressed', String(fitting));
  if (!fitting && Number(viewer.currentScaleValue) > 0) manualScale = Number(viewer.currentScaleValue);
}
bus.on('scalechanging', fitState);
$('#fit').onclick = () => {
  if (viewer.pdfDocument) viewer.currentScaleValue = viewer.currentScaleValue === 'page-width' ? manualScale : 'page-width';
};
new ResizeObserver(() => {
  if (viewer.pdfDocument && viewer.currentScaleValue === 'page-width') viewer.currentScaleValue = 'page-width';
}).observe(container);

// The only writer of the displayed document. It is one transaction across fetch,
// PDF.js teardown and pagesinit; `shown` is empty from teardown until the new
// revision is displayed.
async function load(mode = model.shownMode) {
  const expected = mode === 'changes' ? model.diff?.sha256 : model.latest;
  if (!expected || model.loading || model.shown === expected && model.shownMode === mode) return;
  model.loading = true;
  render();
  try {
    const response = await fetch(mode === 'changes' ? './diff' : './pdf', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw Error('PDF unavailable');
    const revision = response.headers.get('X-PDF-Revision');
    const data = new Uint8Array(await response.arrayBuffer());
    if (viewer.pagesCount) views[model.shownMode] = currentView();
    restore = views[mode] || (savedView && (savedView.version || 'original') === mode ? savedView : { scale: currentView().scale });
    if ((savedView?.version || 'original') === mode) savedView = null;
    const previous = viewer.pdfDocument;
    // PDF.js shares page bookkeeping between documents. Close the old one
    // before loading a revision, after its complete bytes have arrived.
    viewer.setDocument(null);
    links.setDocument(null);
    model.shown = '';
    back.length = 0;
    $('#back').hidden = true;
    if (previous) await previous.destroy();
    const next = await pdfjs.getDocument({
      data, isEvalSupported: false,
      cMapUrl: './pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: './pdfjs/standard_fonts/', wasmUrl: './pdfjs/wasm/',
    }).promise;
    model.shown = revision;
    model.shownMode = mode;
    arm(false);
    viewer.setDocument(next);
    links.setDocument(next);
  } catch (error) {
    notice(`Could not load PDF · ${error.message}`);
  } finally {
    model.loading = false;
    render();
  }
}
$('#auto').onchange = event => { if (event.target.checked) load(); };
$('#live').onchange = async event => {
  const requested = event.target.checked;
  model.buildPending = true;
  render();
  try {
    const response = await fetch('./build', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ continuous: requested }), signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw Error(await response.text());
    model.build = await response.json();
  } catch (error) {
    notice(`Build on save · ${error.message}`, 6000);
  } finally {
    model.buildPending = false;
    render();
  }
};

function point(page, clientX, clientY) {
  const view = viewer.getPageView(Number(page.dataset.pageNumber) - 1);
  const rect = page.getBoundingClientRect();
  const [x, y] = view.viewport.convertToPdfPoint(clientX - rect.left, clientY - rect.top);
  return { page: view.id, x, y: view.pdfPage.view[3] - y };
}
async function inverse(request) {
  try {
    const response = await fetch('./inverse', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({ ...request, revision: model.shown, version: model.shownMode }),
    });
    notice(await response.text(), response.ok ? 2000 : 6000);
  } catch {
    notice('Connection lost · this tab will retry automatically');
  }
}
function sendSelection({ range, text }) {
  const rects = [...range.getClientRects()].filter(rect => rect.width && rect.height);
  if (!rects.length) return;
  const first = rects[0], last = rects.at(-1);
  const pageOf = node => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement).closest('.page');
  inverse({ ...point(pageOf(range.startContainer), first.left + 1, first.top + first.height / 2), text,
    end: point(pageOf(range.endContainer), last.right - 1, last.top + last.height / 2) });
  arm(false);
}
// Keep the native text selection when the author presses the toolbar action.
sourceButton.onpointerdown = event => { if (selection()) event.preventDefault(); };
sourceButton.onclick = () => {
  const selected = selection();
  if (selected?.text) sendSelection(selected);
  else arm(!model.armed);
};
document.addEventListener('selectionchange', render);
document.addEventListener('keydown', event => {
  const command = (event.metaKey || event.ctrlKey) && !event.altKey ? event.key.toLowerCase() : '';
  if (command === 'f') {
    event.preventDefault();
    openFind();
  } else if (command === 'g' && query.value) {
    event.preventDefault();
    if (findBar.hidden) openFind(true, event.shiftKey); else search(true, event.shiftKey);
  } else if (event.key === 'Escape') {
    if ($('#options').open) {
      $('#options').open = false;
      $('#options > summary').focus();
    } else if ($('#export').open) {
      $('#export').open = false;
      $('#export > summary').focus();
    } else if (model.armed) {
      arm(false);
      sourceButton.focus({ preventScroll: true });
    } else if (findBar.contains(document.activeElement) || (!model.detail && !findBar.hidden)) {
      closeFind();
    } else if (model.detail) {
      closeDetail();
    }
  }
});
// Desktop convention (Skim, LaTeX Workshop): a modified click locates without
// arming a mode first. Links keep their own behaviour.
container.addEventListener('click', event => {
  if (event.target.closest('.linkAnnotation') || !model.armed && !(event.metaKey || event.ctrlKey)) return;
  const page = event.target.closest('.page');
  if (!page || !canLocate()) return;
  event.preventDefault();
  event.stopPropagation();
  arm(false);
  const selected = selection();
  if (selected?.text) sendSelection(selected);
  else inverse(point(page, event.clientX, event.clientY));
}, true);
// Citation links keep a small return stack without changing the session URL.
container.addEventListener('click', event => {
  if (event.target.closest('.linkAnnotation a[href^="#"]')) {
    back.push(currentView());
    $('#back').hidden = false;
  }
}, true);
$('#back').onclick = () => {
  const view = back.pop();
  viewer.scrollPageIntoView({ pageNumber: view.page,
    destArray: [null, { name: 'XYZ' }, view.x, view.y, null], ignoreDestinationZoom: true });
  if (!back.length) {
    $('#back').hidden = true;
    container.focus({ preventScroll: true });
  }
};
// The options disclosures close like menus: outside, or after downloading.
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('#options')) $('#options').open = false;
  if (!event.target.closest('#export')) $('#export').open = false;
});
$('#options').addEventListener('click', event => {
  if (event.target.closest('a')) $('#options').open = false;
});
$('#export').addEventListener('click', event => {
  if (event.target.closest('a')) $('#export').open = false;
});
function search(again = false, previous = false) {
  bus.dispatch('find', { type: again ? 'again' : '', query: query.value,
    highlightAll: true, findPrevious: previous });
}
function openFind(again = false, previous = false, origin = document.activeElement) {
  if (findBar.hidden) findOrigin = origin;
  findBar.hidden = false;
  $('#find').setAttribute('aria-expanded', 'true');
  query.focus();
  query.select();
  if (query.value) search(again, previous);
}
function closeFind() {
  if (findBar.hidden) return;
  findBar.hidden = true;
  $('#find').setAttribute('aria-expanded', 'false');
  $('#matches').textContent = '';
  bus.dispatch('findbarclose', { source: null });
  const origin = findOrigin?.isConnected && findOrigin !== document.body ? findOrigin : container;
  origin.focus({ preventScroll: true });
}
$('#find').onclick = () => (findBar.hidden ? openFind(false, false, $('#find')) : closeFind());
$('#find-close').onclick = closeFind;
query.oninput = () => search();
query.onkeydown = event => {
  // Enter also confirms CJK input-method candidates; leave those alone.
  if (event.key === 'Enter' && !event.isComposing) {
    event.preventDefault();
    search(true, event.shiftKey);
  }
  // Search fields clear themselves on Escape; keep the query for next time.
  if (event.key === 'Escape') event.preventDefault();
};
$('#previous').onclick = () => search(true, true);
$('#next').onclick = () => search(true);
function showMatches({ current, total }, notFound) {
  $('#matches').textContent = !query.value || findBar.hidden ? ''
    : notFound ? 'No matches' : total ? `${current} / ${total}` : $('#matches').textContent;
}
bus.on('updatefindmatchescount', ({ matchesCount }) => showMatches(matchesCount, false));
bus.on('updatefindcontrolstate', ({ state, matchesCount }) => {
  if (state === FindState.PENDING) {
    $('#matches').textContent = query.value && !findBar.hidden ? '…' : '';
  } else {
    showMatches(matchesCount, state === FindState.NOT_FOUND);
  }
});

function diffStatus() {
  const name = path => path.split(/[\\/]/).pop();
  const diff = model.diff;
  const retained = diff?.sha256 ? `\nStill showing the previous comparison with ${name(diff.built_base)}.` : '';
  if (!model.sync) return ['Read only', 'Open this preview from a TeX editor to compare revisions.'];
  if (!diff) return ['New reader needed', 'Close and reopen preview from the source editor to use latexdiff.'];
  if (!diff.base) return ['', 'Choose a source snapshot or Git revision with :WebPreviewChanges [baseline].\n'
    + 'Or place paper.base.tex beside paper.tex; paper.review-base can name another source or Git ref. Unsaved edits are never included.'];
  if (diff.status === 'building') return [diff.sha256 ? 'Updating…' : 'Building…',
    `Building a typeset comparison with ${name(diff.base)}. The current PDF remains readable.${retained}`];
  if (diff.error) return [diff.status === 'needs-build' ? 'Needs build'
      : diff.sha256 ? 'Failed · showing older' : 'Build failed',
    `Comparison with ${name(diff.base)} failed: ${diff.error}${retained}`];
  if (diff.source_revision !== model.latest) return ['Outdated', `This comparison predates the latest original.\nBase: ${name(diff.base)}`];
  return ['', `Compared with ${name(diff.built_base)}. Additions are blue and underlined; deletions are red and struck through.\n`
    + 'Locate in source also works here. Removed passages locate the nearest surviving source line. Figures use the current files; their pixels are not compared.'];
}
$('#original').onclick = () => {
  model.wantedMode = 'original';
  if (model.detail === 'diff') closeDetail();
  load('original');
};
$('#changes').onclick = () => {
  model.wantedMode = 'changes';
  if (model.diff?.sha256 && model.shownMode !== 'changes') {
    load('changes');
    if (model.diff.error) openDetail('diff');
    else if (model.detail === 'diff') closeDetail();
  } else if (model.detail === 'diff') {
    closeDetail();
  } else {
    openDetail('diff');
  }
};

async function apply(state) {
  model.latest = state.sha256;
  model.error = state.error;
  model.sync = state.sync;
  model.name = state.name || model.name;
  model.position = state.position;
  model.diff = state.diff;
  model.review = state.review || [];
  if (state.build !== undefined) model.build = state.build;
  if (model.diff?.request > diffRequest) {
    diffRequest = model.diff.request;
    model.wantedMode = 'changes';
  }
  // An explicit source locate returns to Original; following never interrupts a revision read.
  if (model.position && model.position.id !== model.seen && !model.position.follow) model.wantedMode = 'original';
  model.seen = model.position?.id || model.seen;
  const mode = model.wantedMode === 'changes' && model.diff?.sha256 ? 'changes' : 'original';
  const revision = mode === 'changes' ? model.diff?.sha256 : model.latest;
  if (revision && !selection() && (mode !== model.shownMode || (!model.shown || revision !== model.shown
      && ($('#auto').checked || mode === 'original' && model.position?.revision === model.latest)))) await load(mode);
  locate();
  render();
}

async function poll() {
  if (polling || paused) return;
  clearTimeout(pollTimer);
  polling = true;
  try {
    // The reader answers as soon as a build, position or comparison changes.
    const response = await fetch(`./state?client=${client}&wait=${known}`, {
      cache: 'no-store', signal: AbortSignal.timeout(25000),
    });
    // Another reader now owns this port, or this one is shutting down.
    if (response.status === 403 || response.status === 404) { connect('ended'); return; }
    if (!response.ok) throw Error('Reader unavailable');
    const state = await response.json();
    known = response.headers.get('X-State') || '';
    if (state.ended) { connect('ended'); return; }
    connect('online');
    await apply(state);
  } catch {
    known = '';
    if (model.connection === 'online' || model.connection === 'connecting') {
      connect('offline');
      notice('Preview disconnected · keeping the last PDF');
    }
  } finally {
    polling = false;
    render();
    // A held selection defers loading; check again soon instead of waiting for news.
    if (selection()) known = '';
    if (!paused && model.connection !== 'ended') pollTimer = setTimeout(poll, model.connection === 'online' ? (selection() ? 400 : 0) : 1000);
  }
}
poll();
