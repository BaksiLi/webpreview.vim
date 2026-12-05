// Review comments keep the author's ordinary source syntax and coordinates.
export function reviewComment(source) {
  const match = /^<!--\s*(TODO|FIXME)(?:\(([^)\r\n]*)\))?\s*:?\s*([\s\S]*?)-->$/.exec(source.trim());
  if (!match?.[3].trim()) return null;
  return { kind: match[1], owner: match[2]?.trim() || '', text: match[3].trim() };
}

export function reviewLabel(comment) {
  return comment.kind + (comment.owner ? ` · ${comment.owner}` : '');
}

export function reviewProperties(comment, source, line, endLine = line) {
  return {
    className: ['review-comment'], 'data-source': source,
    'data-line': line, 'data-end-line': endLine,
    tabIndex: 0, role: 'button',
    'aria-label': `Locate ${reviewLabel(comment)} in source: ${comment.text}`,
    title: 'Locate this source comment in Vim',
  };
}
