/* Markdown + LaTeX 渲染。
 *
 * 模型输出的是 Markdown，里面夹着 $...$ / $$...$$ / \(...\) / \[...\] 公式。直接交给 Markdown 解析器会把公式里的
 * 下划线、星号、反斜杠、小于号当成排版符号吃掉，所以流程是：
 *   1. 跳过代码（围栏代码块、行内代码），把其余文本里的公式摘出来，换成占位符；
 *   2. Markdown → HTML（marked），再过一遍 DOMPurify（模型输出是不可信内容）；
 *   3. 在文本节点里把占位符换成 KaTeX 渲染结果。
 */
(function (root) {
  'use strict';

  var OPEN = '', CLOSE = '';
  var PLACEHOLDER = /(\d+)/;
  var PLACEHOLDER_G = /(\d+)/g;
  // \$ 转义 | $$…$$ | \[…\] | \(…\) | $…$（两端不贴空白、不跨行、右侧不跟数字——避免把“$5 和 $10”当公式）
  var MATH = /\\\$|\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$(?!\s)((?:\\[\s\S]|[^$\\\n])+?)(?<!\s)\$(?!\d)/g;
  var INLINE_CODE = /(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g;

  var texCache = new Map();

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function renderTex(tex, display) {
    var key = (display ? 'D' : 'I') + tex;
    var hit = texCache.get(key);
    if (hit !== undefined) return hit;
    var html;
    try {
      html = root.katex.renderToString(tex, { displayMode: !!display, throwOnError: false, strict: 'ignore', trust: false });
    } catch (e) {
      html = '<code class="tex-error">' + escapeHtml(tex) + '</code>';
    }
    if (texCache.size > 4000) texCache.clear();
    texCache.set(key, html);
    return html;
  }

  /** 按行把源文本切成块 [{code: bool, text}]（块与块之间用换行连接）：围栏代码块原样保留，不在里面找公式。 */
  function splitCode(src) {
    var out = [], lines = src.split('\n'), buf = [], fence = null;
    function flush(code) {
      if (buf.length) out.push({ code: code, text: buf.join('\n') });
      buf = [];
    }
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];
      var m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      if (fence === null) {
        if (m) { flush(false); fence = m[1]; }
        buf.push(line);
      } else {
        buf.push(line);
        if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^ {0,3}(`{3,}|~{3,})\s*$/.test(line)) { flush(true); fence = null; }
      }
    }
    flush(fence !== null);
    return out;
  }

  /** 对一段非围栏文本：跳过行内代码，其余部分交给 fn 处理。 */
  function outsideInlineCode(text, fn) {
    var res = '', last = 0, m;
    INLINE_CODE.lastIndex = 0;
    while ((m = INLINE_CODE.exec(text))) {
      if (m.index > last) res += fn(text.slice(last, m.index));
      res += m[0];
      last = m.index + m[0].length;
    }
    if (last < text.length) res += fn(text.slice(last));
    return res;
  }

  function isSpace(c) { return c === '' || /\s/.test(c); }
  function isPunct(c) { return c !== '' && /[\p{P}\p{S}]/u.test(c); }

  /** 修正中文里的 **加粗**。
   *
   * CommonMark 判断一对 ** 能不能成对，要看它两侧是不是标点：`**标题：**正文` 里收尾的 ** 左边是标点、右边是文字，
   * 按规则不算“右侧定界符”，整段就不加粗、星号原样露出来；`这是**「重点」**内容` 的开头同理。英文里标点后面总有空格，
   * 所以规则没问题；中文不加空格，而这恰好是模型最常见的写法。
   *
   * 做法：在同一行内，按“** 后面不是空白就能开、前面不是空白就能合”给 ** 配对；其中按 CommonMark 规则配不上的那些，
   * 直接换成 <strong>…</strong>（里面的行内 Markdown 照常解析）。本来就能配上的原样留给 Markdown 解析器。
   * 只处理恰好两个星号的情况；行内代码里的、被反斜杠转义的不动。
   */
  function fixStrong(text) {
    if (text.indexOf('**') < 0) return text;
    var code = [], m;
    INLINE_CODE.lastIndex = 0;
    while ((m = INLINE_CODE.exec(text))) code.push([m.index, m.index + m[0].length]);
    function inCode(pos) {
      for (var i = 0; i < code.length; i++) if (pos >= code[i][0] && pos < code[i][1]) return true;
      return false;
    }
    var edits = [];               // [位置, 替换成什么]，每处都是把两个星号换掉
    var lineStart = 0;
    while (lineStart <= text.length) {
      var lineEnd = text.indexOf('\n', lineStart);
      if (lineEnd < 0) lineEnd = text.length;
      var line = text.slice(lineStart, lineEnd);
      if (line.indexOf('**') >= 0) {
        var runs = [], re = /\*+/g, r;
        while ((r = re.exec(line))) {
          if (r[0].length !== 2) continue;
          var pos = r.index, bs = 0;
          while (pos - bs - 1 >= 0 && line[pos - bs - 1] === '\\') bs++;
          if (bs % 2 === 1 || inCode(lineStart + pos)) continue;
          var prev = pos > 0 ? line[pos - 1] : '', next = pos + 2 < line.length ? line[pos + 2] : '';
          runs.push({
            pos: pos,
            open: !isSpace(next),
            close: !isSpace(prev),
            strictOpen: !isSpace(next) && (!isPunct(next) || isSpace(prev) || isPunct(prev)),
            strictClose: !isSpace(prev) && (!isPunct(prev) || isSpace(next) || isPunct(next))
          });
        }
        var opener = null;
        for (var i = 0; i < runs.length; i++) {
          var run = runs[i];
          if (opener && run.close && run.pos > opener.pos + 2) {
            if (!(opener.strictOpen && run.strictClose)) {
              edits.push([lineStart + opener.pos, '<strong>']);
              edits.push([lineStart + run.pos, '</strong>']);
            }
            opener = null;
          } else if (run.open) {
            opener = run;         // 离收尾最近的那个开头说了算，和 CommonMark 一致
          }
        }
      }
      lineStart = lineEnd + 1;
    }
    if (!edits.length) return text;
    var out = '', last = 0;
    for (var e = 0; e < edits.length; e++) {
      out += text.slice(last, edits[e][0]) + edits[e][1];
      last = edits[e][0] + 2;
    }
    return out + text.slice(last);
  }

  /** 摘出公式。返回 {text: 带占位符的文本, store: [{tex, display, raw}]}。 */
  function extractMath(src, streaming) {
    var store = [];
    var blocks = splitCode(src);
    if (streaming) {
      // 流式输出时，末尾可能有一个还没闭合的 $$ 或 \[：先不显示这半截，免得满屏反斜杠闪烁
      var lastBlock = blocks[blocks.length - 1];
      if (lastBlock && !lastBlock.code) {
        var t = lastBlock.text;
        var rest = outsideInlineCode(t, function (piece) { return piece.replace(MATH, ''); }).replace(INLINE_CODE, '');
        var a = rest.lastIndexOf('$$'), b = rest.lastIndexOf('\\[');
        if (a >= 0 || b >= 0) {
          var pos = t.lastIndexOf(a >= b ? '$$' : '\\[');
          if (pos >= 0) lastBlock.text = t.slice(0, pos) + '\n\n…';
        }
      }
    }
    var text = blocks.map(function (blk) {
      if (blk.code) return blk.text;
      return fixStrong(outsideInlineCode(blk.text, function (piece) {
        return piece.replace(MATH, function (all, d1, d2, i1, i2) {
          if (all === '\\$') return all;
          var display = d1 !== undefined || d2 !== undefined;
          var tex = d1 !== undefined ? d1 : d2 !== undefined ? d2 : i1 !== undefined ? i1 : i2;
          store.push({ tex: tex.trim(), display: display, raw: all });
          var ph = OPEN + (store.length - 1) + CLOSE;
          return ph;  // 独立公式也留在原位（常出现在列表项里），块级显示交给 CSS
        });
      }));
    }).join('\n');
    return { text: text.replace(/\n{4,}/g, '\n\n\n'), store: store };
  }

  var purifyReady = false;
  function setupPurify() {
    if (purifyReady || !root.DOMPurify) return;
    purifyReady = true;
    root.DOMPurify.addHook('afterSanitizeAttributes', function (node) {
      if (node.tagName === 'A') {
        var href = node.getAttribute('href') || '';
        if (!/^(https?:|mailto:)/i.test(href)) { node.removeAttribute('href'); }
        else { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
      }
      if (node.tagName === 'IMG') {
        var src = node.getAttribute('src') || '';
        if (!/^(https?:|data:image\/)/i.test(src)) node.removeAttribute('src');
        node.setAttribute('loading', 'lazy');
        node.setAttribute('referrerpolicy', 'no-referrer');
      }
    });
  }

  function fillMath(el, store) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var nodes = [];
    while (walker.nextNode()) {
      if (walker.currentNode.nodeValue.indexOf(OPEN) >= 0) nodes.push(walker.currentNode);
    }
    nodes.forEach(function (node) {
      var parts = node.nodeValue.split(PLACEHOLDER);
      var frag = document.createDocumentFragment();
      for (var i = 0; i < parts.length; i++) {
        if (i % 2 === 0) {
          if (parts[i]) frag.appendChild(document.createTextNode(parts[i]));
        } else {
          var m = store[+parts[i]];
          if (!m) continue;
          var span = document.createElement('span');
          span.className = m.display ? 'math-display' : 'math-inline';
          span.innerHTML = renderTex(m.tex, m.display);
          span.setAttribute('data-tex', m.tex);
          frag.appendChild(span);
        }
      }
      node.parentNode.replaceChild(frag, node);
    });
    // 占位符落进了属性里（例如链接地址）：还原成原文
    var all = el.querySelectorAll('*');
    for (var j = 0; j < all.length; j++) {
      var attrs = all[j].attributes;
      for (var a = 0; a < attrs.length; a++) {
        if (attrs[a].value.indexOf(OPEN) >= 0) {
          attrs[a].value = attrs[a].value.replace(PLACEHOLDER_G, function (_, n) { return store[+n] ? store[+n].raw : ''; });
        }
      }
    }
    // 只含一个独立公式的段落：去掉段落的上下边距感（由 CSS 处理）
    var ps = el.querySelectorAll('p');
    for (var p = 0; p < ps.length; p++) {
      if (ps[p].childNodes.length === 1 && ps[p].firstChild.nodeType === 1 && ps[p].firstChild.className === 'math-display') {
        ps[p].classList.add('math-block');
      }
    }
  }

  /** 把 Markdown（含公式）渲染进 el。opts.streaming=true 表示内容还在增长。 */
  function into(el, src, opts) {
    opts = opts || {};
    setupPurify();
    var ex = extractMath(String(src || ''), !!opts.streaming);
    var html;
    try {
      html = root.marked.parse(ex.text, { gfm: true, breaks: false, async: false });
    } catch (e) {
      html = '<pre>' + escapeHtml(ex.text) + '</pre>';
    }
    var clean = root.DOMPurify.sanitize(html, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'iframe', 'object', 'embed', 'audio', 'video', 'svg', 'math'],
      FORBID_ATTR: ['style', 'class', 'id', 'name']
    });
    var tpl = document.createElement('template');
    tpl.innerHTML = clean;
    fillMath(tpl.content, ex.store);
    var tables = tpl.content.querySelectorAll('table');
    for (var i = 0; i < tables.length; i++) {
      var wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      tables[i].parentNode.insertBefore(wrap, tables[i]);
      wrap.appendChild(tables[i]);
    }
    el.replaceChildren(tpl.content);
  }

  /** 只渲染行内公式的纯文本（卡片上的一句话）：不走 Markdown，其余全部按文本处理。 */
  function inline(el, src) {
    var s = String(src || ''), last = 0, m;
    el.textContent = '';
    MATH.lastIndex = 0;
    while ((m = MATH.exec(s))) {
      if (m[0] === '\\$') continue;
      if (m.index > last) el.appendChild(document.createTextNode(s.slice(last, m.index)));
      var tex = m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
      var span = document.createElement('span');
      span.className = 'math-inline';
      span.innerHTML = renderTex(tex.trim(), false);
      el.appendChild(span);
      last = m.index + m[0].length;
    }
    if (last < s.length) el.appendChild(document.createTextNode(s.slice(last)));
  }

  root.Render = { into: into, inline: inline, tex: renderTex, escapeHtml: escapeHtml,
                  _extractMath: extractMath, _splitCode: splitCode, _fixStrong: fixStrong };
})(window);
