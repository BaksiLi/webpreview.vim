import MarkdownIt from 'markdown-it';
import texmath from 'markdown-it-texmath';
import footnote from 'markdown-it-footnote';
import tasks from 'markdown-it-task-lists';
import katex from 'katex';
import { reviewComment, reviewLabel, reviewProperties } from './review.mjs';
import { isCjk } from './cjk.mjs';
import extend from 'webpreview:extensions';

const md = new MarkdownIt({ html: false, linkify: true });
md.use(texmath, { engine: katex, delimiters: ['dollars', 'brackets'], katexOptions: { trust: false, throwOnError: false } });
md.use(footnote).use(tasks);
extend(md);

// Review comments are source syntax: an inline rule lifts <!-- TODO... --> and
// <!-- FIXME... --> out of plain text while code spans and fences stay literal.
// Other author HTML keeps markdown-it's html:false behavior and stays escaped.
md.inline.ruler.push('review_comment', (state, silent) => {
  if (!state.src.startsWith('<!--', state.pos)) return false;
  const end = state.src.indexOf('-->', state.pos + 4);
  if (end < 0) return false;
  const source = state.src.slice(state.pos, end + 3);
  if (!reviewComment(source)) return false;
  if (!silent) {
    const token = state.push('review_comment', '', 0);
    token.content = source;
    token.markup = source;
    // Locate the comment inside this block's source lines.
    token.meta = { offset: state.pos };
  }
  state.pos = end + 3;
  return true;
});
md.core.ruler.push('cjk_breaks', state => {
  for (const token of state.tokens) {
    const children = token.children || [];
    children.forEach((child, i) => {
      if (child.type !== 'softbreak') return;
      const before = children[i - 1], after = children[i + 1];
      if (before?.type === 'text' && after?.type === 'text'
        && isCjk([...before.content].at(-1)) && isCjk([...after.content][0])) {
        child.type = 'text';
        child.content = '';
      }
    });
  }
});
md.core.ruler.push('review_comment_lines', state => {
  for (const token of state.tokens) {
    if (!token.map || !token.children) continue;
    for (const child of token.children) {
      if (child.type !== 'review_comment') continue;
      const start = token.map[0]
        + token.content.slice(0, child.meta.offset).split('\n').length - 1;
      const lines = child.content.split('\n').length;
      child.map = [start, start + lines - 1];
    }
  }
});
md.renderer.rules.review_comment = (tokens, i) => {
  const token = tokens[i], comment = reviewComment(token.content);
  if (!comment || !token.map) return md.utils.escapeHtml(token.content);
  const properties = reviewProperties(comment, token.content,
    token.map[0] + 1, token.map[1] + 1);
  const attributes = Object.entries(properties).map(([name, value]) =>
    ` ${name === 'className' ? 'class' : name.toLowerCase()}="${md.utils.escapeHtml(Array.isArray(value) ? value.join(' ') : String(value))}"`).join('');
  return `<span${attributes}><strong>${md.utils.escapeHtml(reviewLabel(comment))}</strong> ${md.utils.escapeHtml(comment.text)}</span>`;
};
// Keep the parser's source ranges on rendered blocks, including custom math/code.
const render = md.renderer.render.bind(md.renderer);
md.renderer.render = (tokens, options, env) => {
  let headings = new Map();
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.type === 'heading_open') {
      const label = tokens[i + 1].content.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').trim().replace(/\s+/g, '-');
      const count = headings.get(label) || 0;
      headings.set(label, count + 1);
      token.attrSet('id', label + (count ? '-' + count : ''));
    }
  }
  return render(tokens, options, env);
};
for (const type of new Set([...Object.keys(md.renderer.rules), 'paragraph_open', 'heading_open', 'blockquote_open',
  'bullet_list_open', 'ordered_list_open', 'list_item_open', 'tr_open'])) {
  const original = md.renderer.rules[type] || ((tokens, i, options, env, renderer) => renderer.renderToken(tokens, i, options));
  md.renderer.rules[type] = (tokens, i, options, env, renderer) => {
    const token = tokens[i], html = original(tokens, i, options, env, renderer);
    return token.map && token.block && token.nesting >= 0
      ? html.replace(/^<(\w+)/, `<$1 data-line="${token.map[0] + 1}" data-end-line="${token.map[1]}"`) : html;
  };
}
const image = md.renderer.rules.image;
md.renderer.rules.image = (tokens, i, options, env, renderer) => {
  const token = tokens[i], source = token.attrGet('src');
  if (!/^(?:[a-z][\w+.-]*:|\/\/|\/)/i.test(source)) token.attrSet('src', './media/' + source);
  return image(tokens, i, options, env, renderer);
};
const link = md.renderer.rules.link_open || ((tokens, i, options, env, renderer) => renderer.renderToken(tokens, i, options));
md.renderer.rules.link_open = (tokens, i, options, env, renderer) => {
  const token = tokens[i], href = token.attrGet('href');
  if (/^(?:https?:|mailto:)/i.test(href)) {
    token.attrSet('target', '_blank'); token.attrSet('rel', 'noopener noreferrer');
  } else if (!/^(?:[a-z][\w+.-]*:|\/|#)/i.test(href)) {
    token.attrSet('data-file', href.split('#')[0]);
  }
  return link(tokens, i, options, env, renderer);
};
export function renderMarkdown(text) { return md.render(text); }
export function parseMarkdown(text) { return md.parse(text, {}); }
export const engine = 'markdown-it';
