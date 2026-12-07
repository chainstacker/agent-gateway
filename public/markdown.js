// Minimal, safe Markdown parser for agent replies.
//
// It returns a plain tree of objects; the console turns that tree into DOM
// nodes with textContent. Nothing here ever produces HTML strings, so text from
// the model (which may echo attacker-controlled web pages) can't become markup.
//
// Supported: paragraphs, headings, bold, italic, strikethrough, inline code,
// fenced code blocks, bullet/numbered lists (nested), blockquotes, tables,
// horizontal rules, links (http/https/mailto only) and bare URLs.
// Images are never loaded: an auto-loading image URL is a classic way for an
// injected prompt to exfiltrate data, so they render as a text placeholder.
(function (root) {
  'use strict';

  const MAX_INPUT = 50000;
  const SAFE_URL = /^(https?:\/\/|mailto:)/i;

  // ---------- Inline ----------
  function parseInline(src) {
    const out = [];
    let buf = '';
    const flush = () => {
      if (buf) out.push({ type: 'text', text: buf });
      buf = '';
    };
    let i = 0;
    while (i < src.length) {
      const rest = src.slice(i);
      const prev = i > 0 ? src[i - 1] : '';
      let m;

      if (rest[0] === '\\' && /[\\`*_{}[\]()#+\-.!~|>]/.test(rest[1] || '')) {
        buf += rest[1];
        i += 2;
        continue;
      }
      if ((m = /^`([^`\n]+)`/.exec(rest))) {
        flush();
        out.push({ type: 'code', text: m[1] });
        i += m[0].length;
        continue;
      }
      if ((m = /^!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) {
        flush();
        out.push({ type: 'image', alt: m[1], href: m[2] });
        i += m[0].length;
        continue;
      }
      if ((m = /^\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/.exec(rest))) {
        flush();
        out.push(SAFE_URL.test(m[2]) ? { type: 'link', href: m[2], children: parseInline(m[1]) } : { type: 'text', text: m[1] });
        i += m[0].length;
        continue;
      }
      if ((m = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/.exec(rest)) && !(m[1] === '__' && /\w/.test(prev))) {
        flush();
        out.push({ type: 'strong', children: parseInline(m[2]) });
        i += m[0].length;
        continue;
      }
      if ((m = /^~~(?=\S)([\s\S]*?\S)~~/.exec(rest))) {
        flush();
        out.push({ type: 'del', children: parseInline(m[1]) });
        i += m[0].length;
        continue;
      }
      if ((m = /^\*(?=[^\s*])([\s\S]*?[^\s*])\*(?!\*)/.exec(rest)) || (!/\w/.test(prev) && (m = /^_(?=\S)([\s\S]*?\S)_(?!\w)/.exec(rest)))) {
        flush();
        out.push({ type: 'em', children: parseInline(m[1]) });
        i += m[0].length;
        continue;
      }
      if (!/\w/.test(prev) && (m = /^https?:\/\/[^\s<>()[\]]*[^\s<>()[\].,;:!?'"]/.exec(rest))) {
        flush();
        out.push({ type: 'link', href: m[0], children: [{ type: 'text', text: m[0] }] });
        i += m[0].length;
        continue;
      }
      buf += rest[0];
      i += 1;
    }
    flush();
    return out;
  }

  // ---------- Blocks ----------
  const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)\s*$/;
  const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
  const HR = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
  const QUOTE = /^ {0,3}>\s?/;
  const LIST_ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
  const TABLE_SEP_RE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
  const isTableSep = (line) => line.includes('|') && TABLE_SEP_RE.test(line);

  const indentOf = (line) => line.match(/^\s*/)[0].replace(/\t/g, '    ').length;

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
    return s.split(/(?<!\\)\|/).map((c) => parseInline(c.trim().replace(/\\\|/g, '|')));
  }

  function startsBlock(line, next) {
    return (
      FENCE.test(line) || HEADING.test(line) || HR.test(line) || QUOTE.test(line) || LIST_ITEM.test(line) ||
      (line.includes('|') && next !== undefined && isTableSep(next))
    );
  }

  function parseBlocks(lines) {
    const blocks = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      let m;

      if (!line.trim()) {
        i += 1;
        continue;
      }

      if ((m = FENCE.exec(line))) {
        const fence = m[1];
        const body = [];
        i += 1;
        while (i < lines.length && !(lines[i].trim().startsWith(fence[0].repeat(fence.length)) && !lines[i].trim().slice(fence.length).trim())) {
          body.push(lines[i]);
          i += 1;
        }
        i += 1; // closing fence (or EOF)
        blocks.push({ type: 'code', lang: m[2] || '', text: body.join('\n') });
        continue;
      }

      if ((m = HEADING.exec(line))) {
        blocks.push({ type: 'heading', level: m[1].length, children: parseInline(m[2]) });
        i += 1;
        continue;
      }

      if (HR.test(line)) {
        blocks.push({ type: 'hr' });
        i += 1;
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const header = splitRow(line);
        const align = lines[i + 1].trim().replace(/^\||\|$/g, '').split('|').map((c) => {
          const t = c.trim();
          return t.startsWith(':') && t.endsWith(':') ? 'center' : t.endsWith(':') ? 'right' : 'left';
        });
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        blocks.push({ type: 'table', header, align, rows });
        continue;
      }

      if (QUOTE.test(line)) {
        const body = [];
        while (i < lines.length && (QUOTE.test(lines[i]) || (lines[i].trim() && body.length && !startsBlock(lines[i], lines[i + 1])))) {
          body.push(lines[i].replace(QUOTE, ''));
          i += 1;
        }
        blocks.push({ type: 'quote', children: parseBlocks(body) });
        continue;
      }

      if ((m = LIST_ITEM.exec(line))) {
        const base = indentOf(line);
        const ordered = /\d/.test(m[2]);
        const list = { type: 'list', ordered, start: ordered ? parseInt(m[2], 10) : 1, items: [] };
        while (i < lines.length) {
          const im = LIST_ITEM.exec(lines[i]);
          if (!im || indentOf(lines[i]) !== base || /\d/.test(im[2]) !== ordered) break;
          const body = [im[3]];
          i += 1;
          // Continuation: indented lines, or a blank line followed by an indented line.
          while (i < lines.length) {
            const l = lines[i];
            if (l.trim() && indentOf(l) > base) {
              body.push(l.slice(Math.min(indentOf(l), base + 2)));
              i += 1;
            } else if (!l.trim() && i + 1 < lines.length && lines[i + 1].trim() && indentOf(lines[i + 1]) > base) {
              body.push('');
              i += 1;
            } else break;
          }
          list.items.push(parseBlocks(body));
        }
        blocks.push(list);
        continue;
      }

      // Paragraph: until a blank line or the start of another block.
      const para = [line.trim()];
      i += 1;
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) {
        para.push(lines[i].trim());
        i += 1;
      }
      blocks.push({ type: 'paragraph', children: parseInline(para.join('\n')) });
    }
    return blocks;
  }

  function parse(text) {
    const src = String(text ?? '').slice(0, MAX_INPUT).replace(/\r\n?/g, '\n');
    return parseBlocks(src.split('\n'));
  }

  const api = { parse, parseInline, SAFE_URL };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.AgentMarkdown = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
