import { renderMarkdown } from './markdown/vendor.mjs';
const $ = selector => document.querySelector(selector);
const body = $('#document'), source = $('#source'), notice = $('#notice');
let revision = 0, filename = '', draft = '', armed = false, connection = 'connecting', cursor = 1, polling = false, paused = false, timer;
let pending = false;
let reviewing = false;
const client = Math.random().toString(36).slice(2);
function element(node) { return node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement; }
function block(node) { return element(node)?.closest('[data-line]'); }
function sourceText(range) {
  const fragment = range.cloneContents();
  const enclosing = element(range.commonAncestorContainer)?.closest('[data-source]');
  if (enclosing && enclosing.textContent === fragment.textContent) return enclosing.dataset.source;
  let mapped = false;
  for (const node of fragment.querySelectorAll('[data-source]')) {
    const original = [...body.querySelectorAll('[data-source]')].find(original =>
      original.dataset.source === node.dataset.source && original.textContent === node.textContent);
    if (original) { node.replaceWith(node.dataset.source); mapped = true; }
  }
  if (!mapped) return range.toString().trim();
  for (const node of fragment.querySelectorAll('[data-line], br')) node.append('\n');
  return fragment.textContent.trim();
}
function selected() {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0), first = block(range.startContainer), last = block(range.endContainer);
  if (!first || !last || !body.contains(first) || !body.contains(last)) return null;
  return { line: Number(first.dataset.line), end_line: Number(last.dataset.endLine), text: sourceText(range) };
}
// The toolbar is a projection of the draft, session and locate state.
function render() {
  $('#source .label').textContent = selected()?.text ? 'Select in source' : armed ? 'Cancel locate' : 'Locate in source';
  source.disabled = !online() || !revision;
  source.title = !online() ? 'Source navigation resumes when the preview reconnects'
    : !revision ? 'Waiting for a draft from the editor'
    : 'Select text to select it in the editor, or locate a passage in the draft';
  const state = connection === 'ended' ? 'Session ended · reopen from Vim' : connection === 'connecting' ? 'Connecting…'
    : connection === 'offline' ? 'Offline · retrying' : pending ? 'Update pending · clear selection to load' : 'Live draft';
  if ($('#state').textContent !== state) $('#state').textContent = state;
}
function arm(value) {
  armed = value;
  source.setAttribute('aria-pressed', String(value));
  body.classList.toggle('locating', value);
  render();
}
// connecting → online ↔ offline → ended. Only a new preview from Vim leaves ended.
const SESSION = {
  online: ['connected', 'Connected to Vim · live draft'],
  offline: ['disconnected', 'Disconnected · keeping the last draft, retrying'],
  ended: ['ended', 'The editor closed this preview · the last draft stays readable; open a new preview from Vim'],
};
const online = () => connection === 'online';
function connect(next) {
  if (connection === next || connection === 'ended') return;
  connection = next;
  if (!online()) arm(false);
  const [label, message] = SESSION[next];
  $('#session').dataset.state = label;
  $('#session').title = message;
  $('#session').setAttribute('aria-label', `Preview session: ${label}`);
  document.title = ({ offline: 'Offline · ', ended: 'Ended · ' }[next] || '') + (filename || 'Markdown') + ' · WebPreview';
  render();
}
function near(line) {
  return [...body.querySelectorAll('[data-line]')].filter(node => Number(node.dataset.line) <= line
    && Number(node.dataset.endLine) >= line).at(-1);
}
function showCursor() {
  body.querySelector('[data-current]')?.removeAttribute('data-current');
  const node = near(cursor);
  if (!node) return;
  node.setAttribute('data-current', '');
  const bounds = node.getBoundingClientRect();
  if ($('#follow').checked && (bounds.top < $('header').offsetHeight || bounds.bottom > innerHeight)) {
    node.scrollIntoView({ block: 'center' });
  }
}
async function inverse(position) {
  try {
    const response = await fetch('./inverse', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...position, revision }), signal: AbortSignal.timeout(5000) });
    flash(await response.text(), response.ok ? 2000 : 6000);
  } catch { flash('Connection lost · this page will retry'); }
}
let flashTimer = 0;
function flash(message, ms = 6000) {
  clearTimeout(flashTimer);
  notice.textContent = message;
  flashTimer = setTimeout(() => { if (!armed) notice.textContent = ''; }, ms);
}
source.onpointerdown = event => { if (selected()) event.preventDefault(); };
source.onclick = () => {
  const passage = selected();
  if (passage?.text) {
    arm(false); inverse(passage);
  } else {
    arm(!armed);
    notice.textContent = armed ? 'Tap a passage to locate it in Vim · Esc cancels' : '';
  }
};
body.addEventListener('click', event => {
  const node = block(event.target);
  if (armed && online() && node) {
    event.preventDefault(); event.stopPropagation(); arm(false);
    inverse({ line: Number(node.dataset.line) });
  } else {
    const comment = event.target.closest('.review-comment');
    if (comment && reviewing && online()) {
      event.preventDefault();
      inverse({ line: Number(comment.dataset.line), end_line: Number(comment.dataset.endLine),
        text: comment.dataset.source });
      return;
    }
    const link = event.target.closest('a[data-file]');
    if (link) {
      event.preventDefault(); inverse({ path: link.dataset.file });
    }
  }
}, true);
$('#follow').onchange = showCursor;
function updateReview() {
  const count = body.querySelectorAll('.review-comment').length;
  if (!count) reviewing = false;
  document.body.classList.toggle('reviewing', reviewing);
  $('#review').hidden = !count;
  $('#review').setAttribute('aria-pressed', String(reviewing));
  $('#review-count').textContent = count || '';
}
$('#review').onclick = () => { reviewing = !reviewing; updateReview(); };
$('#export-source').onclick = () => {
  const url = URL.createObjectURL(new Blob([draft], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'draft.md';
  link.click();
  $('#export').open = false;
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
$('#print').onclick = () => { $('#export').open = false; print(); };
$('#session').onclick = () => flash($('#session').title + '. Quitting Vim ends this session.');
document.addEventListener('selectionchange', render);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if ($('#options').open) {
      $('#options').open = false;
      $('#options > summary').focus();
    } else if ($('#export').open) {
      $('#export').open = false;
      $('#export > summary').focus();
    } else if (armed) {
      arm(false);
      source.focus({ preventScroll: true });
      notice.textContent = '';
    } else notice.textContent = '';
  } else if ((event.key === 'Enter' || event.key === ' ') && event.target.classList?.contains('review-comment')) {
    event.preventDefault();
    event.target.click();
  }
});
document.addEventListener('pointerdown', event => {
  if (!event.target.closest('#options')) $('#options').open = false;
  if (!event.target.closest('#export')) $('#export').open = false;
});

const plain = node => node.outerHTML.replace(/ data-(?:(?:end-)?line="\d+"|current="")/g, '');
// Replace only changed top-level blocks: unchanged math, images and diagrams
// keep their DOM, so typing does not reflow the page or reset its scroll.
function patch(html) {
  const next = document.createElement('template');
  next.innerHTML = html;
  const before = [...body.children], after = [...next.content.children];
  let start = 0, end = 0;
  while (start < before.length && start < after.length && plain(before[start]) === plain(after[start])) start++;
  while (end < before.length - start && end < after.length - start
    && plain(before[before.length - 1 - end]) === plain(after[after.length - 1 - end])) end++;
  // Text above a kept block may have moved its source lines.
  for (let i = 1; i <= end; i++) {
    const kept = before[before.length - i], fresh = after[after.length - i];
    const pairs = [[kept, fresh], ...[...kept.querySelectorAll('[data-line]')].map((node, n) =>
      [node, fresh.querySelectorAll('[data-line]')[n]])];
    for (const [node, source] of pairs) {
      for (const name of ['data-line', 'data-end-line']) {
        if (source?.hasAttribute(name)) node.setAttribute(name, source.getAttribute(name));
      }
    }
  }
  const following = before[before.length - end] || null;
  before.slice(start, before.length - end).forEach(node => node.remove());
  for (const node of after.slice(start, after.length - end)) body.insertBefore(node, following);
}

let known = '';
async function poll() {
  if (polling || paused) return;
  clearTimeout(timer); polling = true;
  let delay = 0;
  try {
    // The reader answers as soon as the draft or cursor changes.
    const response = await fetch(`./state?client=${client}&revision=${revision}&wait=${known}`,
      { cache: 'no-store', signal: AbortSignal.timeout(25000) });
    // Another reader now owns this port, or this one is shutting down.
    if (response.status === 403 || response.status === 404) { connect('ended'); return; }
    if (!response.ok) throw Error('Reader unavailable');
    const state = await response.json();
    known = response.headers.get('X-State') || '';
    if (state.ended) { connect('ended'); return; }
    pending = state.revision !== revision && Boolean(selected());
    connect('online');
    if (state.revision !== revision && !selected() && 'text' in state) {
      const same = filename === state.name;
      draft = state.text;
      if (same) patch(renderMarkdown(state.text));
      else { body.innerHTML = renderMarkdown(state.text); window.scrollTo(0, 0); }
      updateReview();
      revision = state.revision;
      pending = false;
      $('#name').textContent = state.name;
      $('#name').title = state.name;
      filename = state.name;
      document.title = state.name + ' · WebPreview';
    } else if (pending) known = '';
    if (!selected() && (cursor !== state.cursor.line || state.revision === revision)) {
      cursor = state.cursor.line; showCursor();
    }
    render();
    // Wait briefly while a selection holds back an update.
    if (pending) delay = 400;
  } catch { connect('offline'); delay = 1000; known = ''; }
  finally {
    polling = false;
    if (!paused && connection !== 'ended') timer = setTimeout(poll, delay);
  }
}
window.addEventListener('pagehide', () => {
  paused = true; clearTimeout(timer);
  navigator.sendBeacon('./leave', JSON.stringify({ client }));
});
window.addEventListener('pageshow', () => { paused = false; poll(); });
window.addEventListener('offline', () => connect('offline'));
window.addEventListener('online', () => poll());
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
poll();
