/* MathKit · 核心：错误上报、TeX 排版、重绘调度、控件、实时读数、动画、持久化存储、自检
 * 依赖：mathkit.num.js（MK.num / MK.parse）、KaTeX（可选，缺失时公式以源码显示）
 */
(function (root) {
  'use strict';
  var MK = root.MK = root.MK || {};
  var doc = root.document;
  MK.version = '1.0.0';

  // ------------------------------------------------------------------ 小工具
  var isFn = function (v) { return typeof v === 'function'; };
  /** 取值：参数既可以是常量，也可以是返回常量的函数（每次重绘时重新求值）。 */
  MK.val = function (v) { return isFn(v) ? v() : v; };

  MK.colors = {
    blue: '#2563eb', red: '#dc2626', green: '#16a34a', orange: '#ea580c', purple: '#9333ea',
    teal: '#0d9488', pink: '#db2777', yellow: '#ca8a04', gray: '#6b7280', black: '#111827',
    lightblue: '#93c5fd', lightred: '#fca5a5', lightgreen: '#86efac', lightgray: '#d1d5db'
  };
  MK.palette = ['#2563eb', '#dc2626', '#16a34a', '#ea580c', '#9333ea', '#0d9488', '#db2777', '#ca8a04'];
  MK.color = function (c, i) {
    if (c === undefined || c === null) return MK.palette[(i || 0) % MK.palette.length];
    if (typeof c === 'number') return MK.palette[c % MK.palette.length];
    return MK.colors[c] || c;
  };

  function el(target, what) {
    if (target && target.nodeType === 1) return target;
    if (typeof target === 'string') {
      var found = null;
      try { found = doc.querySelector(target); } catch (e) { found = null; }
      if (!found && /^[A-Za-z][\w-]*$/.test(target)) found = doc.getElementById(target);
      if (found) return found;
      throw new Error('MathKit：找不到元素 “' + target + '”' + (what ? '（' + what + '）' : '') +
        '。请确认页面里有这个 id 的元素，并且它写在调用它的 <script> 之前。');
    }
    throw new Error('MathKit：' + (what || '目标元素') + ' 必须是选择器字符串（如 "#plot"）或 DOM 元素。');
  }
  MK.$ = el;

  function isPlainObject(v) { return v && typeof v === 'object' && !v.nodeType && !Array.isArray(v); }

  function h(tag, cls, html) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined && html !== null) e.innerHTML = html;
    return e;
  }
  MK._h = h;

  function escapeHtml(s) {
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  MK.escape = escapeHtml;

  // ------------------------------------------------------------------ 错误与警告
  MK._errors = [];
  MK._warnings = [];
  var seenErr = {};
  var banner = null;

  function showBanner() {
    if (!doc || !doc.body) return;
    if (!banner) {
      banner = h('div', 'mk-error-banner');
      doc.body.insertBefore(banner, doc.body.firstChild);
    }
    var n = MK._errors.length, last = MK._errors[n - 1];
    banner.innerHTML = '<b>这个页面的脚本出了点问题</b>（' + n + ' 处）：' + escapeHtml(last.message) +
      (last.where ? ' <span class="mk-error-where">· ' + escapeHtml(last.where) + '</span>' : '') +
      '<div class="mk-error-tip">页面可能显示不完整。可以让助手“修复这个页面”。</div>';
  }

  /** 记录并上报一个运行时错误（同一条消息只报一次）。 */
  MK.reportError = function (err, where) {
    var message = err && err.message ? err.message : String(err);
    var key = (where || '') + '|' + message;
    if (seenErr[key]) return;
    seenErr[key] = true;
    var item = { message: message, where: where || '' };
    if (err && err.stack) {
      var m = /<anonymous>:(\d+):(\d+)|:(\d+):(\d+)\)?\s*$/m.exec(String(err.stack).split('\n').slice(0, 3).join('\n'));
      if (m) item.line = parseInt(m[1] || m[3], 10);
    }
    if (err && err._line) item.line = err._line;
    MK._errors.push(item);
    showBanner();
    if (root.console && console.error) console.error('[MathKit] ' + (where ? where + ': ' : '') + message);
    post({ type: 'mk-report', kind: 'error', error: item });
    if (MK._selfTested) sendReport('error');
  };

  MK.warn = function (message) {
    if (MK._warnings.indexOf(message) < 0) MK._warnings.push(message);
  };

  /** 把回调包一层：出错时上报而不是让整页挂掉。 */
  MK._safe = function (fn, where) {
    return function () {
      try { return fn.apply(this, arguments); }
      catch (e) { MK.reportError(e, where); }
    };
  };

  if (root.addEventListener) {
    root.addEventListener('error', function (ev) {
      if (ev && ev.target && ev.target !== root && ev.target.tagName) {
        // 资源加载失败（图片 / 脚本 / 样式）
        var src = ev.target.src || ev.target.href || '';
        if (src) MK.reportError(new Error('资源加载失败：' + src + '（页面只能使用内置的 MathKit 与 KaTeX，不能引用外部链接）'), '资源');
        return;
      }
      var e = ev.error || new Error(ev.message || '脚本错误');
      if (ev.lineno) e._line = ev.lineno;
      MK.reportError(e, ev.lineno ? '第 ' + ev.lineno + ' 行附近' : '脚本');
    }, true);
    root.addEventListener('unhandledrejection', function (ev) {
      MK.reportError(ev.reason || new Error('Promise 被拒绝'), '异步代码');
    });
    root.addEventListener('securitypolicyviolation', function (ev) {
      var what = ev.blockedURI || ev.violatedDirective || '';
      if (ev.violatedDirective && ev.violatedDirective.indexOf('script-src') === 0 && ev.blockedURI === 'eval') {
        MK.reportError(new Error('页面不允许使用 eval / new Function。解析用户输入的表达式请用 MK.parse(expr, vars)。'), '安全策略');
      } else {
        MK.reportError(new Error('被安全策略拦截：' + what + '（页面不能加载外部资源或访问外部网络，只能使用内置的 MathKit）'), '安全策略');
      }
    });
  }

  function post(msg) {
    try {
      if (root.parent && root.parent !== root) {
        msg.artifact = MK._cfg ? MK._cfg.id : null;
        root.parent.postMessage(msg, '*');
      }
    } catch (e) { /* ignore */ }
  }
  MK._post = post;

  // ------------------------------------------------------------------ TeX
  // 修复“JS 普通字符串吃掉反斜杠”的常见事故：
  //   "\frac" 里的 \f 变成换页符、"\theta" 的 \t 变成制表符、"\nabla" 的 \n 变成换行、"\beta" 的 \b 变成退格 ……
  //   而 "\alpha" "\sin" 这类则是反斜杠被直接丢掉，只剩裸单词。
  function wordSet(list) { var o = Object.create(null); list.forEach(function (w) { o[w] = 1; }); return o; }
  var T_SET = wordSet(['theta', 'tau', 'times', 'text', 'textbf', 'textit', 'textrm', 'to', 'tan', 'tanh', 'tilde', 'top', 'triangle',
    'tfrac', 'tbinom', 'therefore', 'tag', 'thinspace', 'triangleq', 'triangleleft', 'triangleright', 'textstyle', 'thicksim',
    'thickapprox', 'tiny', 'textcolor', 'textsf', 'texttt']);
  var N_SET = wordSet(['nabla', 'neq', 'ne', 'nu', 'not', 'notin', 'neg', 'ni', 'nmid', 'nleq', 'ngeq', 'nless', 'ngtr', 'nsubseteq',
    'nsupseteq', 'nexists', 'nparallel', 'nearrow', 'nwarrow', 'nolimits', 'nonumber', 'normalsize', 'notag', 'nRightarrow',
    'nLeftarrow', 'nleftarrow', 'nrightarrow', 'natural', 'ncong', 'nsim', 'nprec', 'nsucc', 'ntriangleleft', 'ntriangleright']);
  // A 类：不带参数、单独出现也能正确渲染的命令（希腊字母、函数名、常见符号）
  var BARE_A = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta', 'vartheta', 'iota', 'kappa',
    'lambda', 'rho', 'sigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega', 'Gamma', 'Delta', 'Theta', 'Lambda',
    'Sigma', 'Phi', 'Psi', 'Omega', 'infty', 'partial', 'nabla', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos',
    'arctan', 'sinh', 'cosh', 'tanh', 'log', 'exp', 'lim', 'limsup', 'liminf', 'max', 'min', 'sup', 'inf', 'det', 'dim', 'ker',
    'gcd', 'cdot', 'cdots', 'ldots', 'times', 'leq', 'geq', 'neq', 'approx', 'equiv', 'subset', 'subseteq', 'supseteq', 'forall',
    'exists', 'notin', 'rightarrow', 'Rightarrow', 'leftarrow', 'Leftarrow', 'leftrightarrow', 'Leftrightarrow', 'mapsto',
    'quad', 'qquad', 'emptyset', 'varnothing', 'setminus', 'langle', 'rangle', 'lfloor', 'rfloor', 'lceil', 'rceil', 'oplus',
    'otimes', 'implies', 'displaystyle'];
  // B 类：需要参数的命令，只有后面紧跟 { 或 [ 时才补反斜杠
  var BARE_B = ['frac', 'dfrac', 'tfrac', 'sqrt', 'mathbb', 'mathbf', 'mathrm', 'mathcal', 'mathfrak', 'mathit', 'mathsf',
    'boldsymbol', 'operatorname', 'text', 'textbf', 'overline', 'underline', 'hat', 'bar', 'vec', 'tilde', 'dot', 'ddot',
    'widehat', 'widetilde', 'binom', 'dbinom', 'begin', 'end', 'color', 'underbrace', 'overbrace', 'stackrel', 'substack',
    'pmod', 'boxed', 'overrightarrow'];
  var byLen = function (a, b) { return b.length - a.length; };
  var BARE_A_RE = new RegExp('(^|[^\\\\A-Za-z])(' + BARE_A.slice().sort(byLen).join('|') + ')(?![A-Za-z])', 'g');
  var BARE_B_RE = new RegExp('(^|[^\\\\A-Za-z])(' + BARE_B.slice().sort(byLen).join('|') + ')(?=\\s*[{\\[])', 'g');
  var BARE_OP_RE = /(^|[^\\A-Za-z])(sum|prod|int|iint|oint|bigcup|bigcap|bigoplus)(?=\s*[_^])/g;
  var BARE_LEFT_RE = /(^|[^\\A-Za-z])left(?=\s*[(\[|.<]|\s*\\[{|])/g;
  var BARE_RIGHT_RE = /(^|[^\\A-Za-z])right(?=\s*[)\]|.>]|\s*\\[}|])/g;

  MK._texRepaired = [];
  MK._fixTex = function (src) {
    if (typeof src !== 'string') return src;
    var orig = src, s = src;
    // 控制字符：换页 / 垂直制表 / 退格 在数学公式里没有任何合法含义，直接还原成反斜杠 + 字母
    s = s.replace(/\f/g, '\\f').replace(/\v/g, '\\v').replace(/[\b]/g, '\\b');
    // 回车符后面紧跟字母时还原（\rho \right \rangle \rightarrow ...）；真正的 CRLF 换行后面是 \n，不受影响
    s = s.replace(/\r(?=[A-Za-z])/g, '\\r');
    // 制表符：后面的字母拼出已知命令、且不是行首缩进时才还原
    s = s.replace(/\t([A-Za-z]+)/g, function (m, w, off, str) {
      var word = 't' + w;
      if (!T_SET[word]) return m;
      if (/\n[ \t]*$/.test(str.slice(0, off))) return m;
      return '\\' + word;
    });
    // 换行符：多行公式里行首的 u / e / i 是合法内容（否则会被误改成 \nu \ne \ni），只对更长的命令名放心还原
    var multiLine = /^\s*\n|\n\s*$/.test(s);
    s = s.replace(/\n([A-Za-z]+)/g, function (m, w) {
      var word = 'n' + w;
      if (!N_SET[word]) return m;
      if (word.length <= 2 && multiLine) return m;
      return '\\' + word;
    });
    var accident = s !== orig;
    // 裸命令名：只有在“已经发现上面的事故”或“整条公式里一个反斜杠命令都没有”时才补
    if (accident || !/\\[A-Za-z]/.test(s)) {
      s = s.replace(BARE_B_RE, '$1\\$2').replace(BARE_OP_RE, '$1\\$2')
        .replace(BARE_LEFT_RE, '$1\\left').replace(BARE_RIGHT_RE, '$1\\right')
        .replace(BARE_A_RE, '$1\\$2');
    }
    if (s !== orig && MK._texRepaired.indexOf(orig) < 0 && MK._texRepaired.length < 20) MK._texRepaired.push(orig);
    return s;
  };

  var KATEX_OPTS = { throwOnError: false, strict: 'ignore', trust: false, output: 'htmlAndMathml' };

  /** 把一段 TeX 源码渲染成 HTML 字符串。display=true 为行间公式。 */
  MK.tex = function (src, display) {
    src = MK._fixTex(String(src));
    if (!root.katex) return '<span class="mk-tex-raw">' + escapeHtml(src) + '</span>';
    try {
      return root.katex.renderToString(src, { throwOnError: false, strict: 'ignore', displayMode: !!display, output: 'htmlAndMathml' });
    } catch (e) {
      return '<span class="katex-error" title="' + escapeHtml(e.message) + '">' + escapeHtml(src) + '</span>';
    }
  };

  var DELIMS = [
    { left: '$$', right: '$$', display: true },
    { left: '\\[', right: '\\]', display: true },
    { left: '\\(', right: '\\)', display: false },
    { left: '$', right: '$', display: false }
  ];

  /** 把元素内 $...$ / $$...$$ 排版成公式。 */
  MK.typeset = function (target) {
    var node = target ? el(target) : doc.body;
    if (!root.renderMathInElement || !root.katex) return node;
    try {
      root.renderMathInElement(node, {
        delimiters: DELIMS,
        throwOnError: KATEX_OPTS.throwOnError, strict: KATEX_OPTS.strict, trust: false,
        ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option', 'canvas', 'input', 'select'],
        ignoredClasses: ['katex', 'mk-notex'],
        preProcess: MK._fixTex
      });
    } catch (e) { MK.reportError(e, '公式排版'); }
    return node;
  };

  /** 设置元素内容（HTML 字符串，可含 $...$），并排版公式。 */
  MK.html = function (target, html) {
    var node = el(target);
    node.innerHTML = html === undefined || html === null ? '' : String(html);
    MK.typeset(node);
    return node;
  };

  // ------------------------------------------------------------------ 重绘调度
  MK._plots = [];
  MK._lives = [];
  MK._updaters = [];
  MK._controls = [];
  var raf = root.requestAnimationFrame ? root.requestAnimationFrame.bind(root) : function (f) { return setTimeout(f, 16); };
  var pending = false;

  /** 同步执行一次完整更新：onUpdate 回调 → 实时读数 → 所有图。 */
  MK._flush = function () {
    pending = false;
    var i;
    for (i = 0; i < MK._updaters.length; i++) {
      try { MK._updaters[i](); } catch (e) { MK.reportError(e, 'MK.onUpdate 回调'); }
    }
    for (i = 0; i < MK._lives.length; i++) MK._lives[i]._update();
    for (i = 0; i < MK._plots.length; i++) {
      try { MK._plots[i].draw(); } catch (e2) { MK.reportError(e2, '绘图'); }
    }
  };

  /** 请求重绘（合并到下一帧）。任何控件变化都会自动调用；自己改了状态变量后手动调用它。 */
  MK.redraw = function () {
    if (pending) return;
    pending = true;
    raf(MK._flush);
  };
  MK.update = MK.redraw;

  /** 注册一个在每次重绘前执行的回调（用来计算派生量）。 */
  MK.onUpdate = function (fn) {
    if (!isFn(fn)) throw new Error('MK.onUpdate 需要一个函数');
    MK._updaters.push(fn);
    MK.redraw();
    return fn;
  };

  /** 实时读数：fn 返回 HTML 字符串（可含 $...$），每次重绘时更新。 */
  MK.live = function (target, fn) {
    if (isFn(target) && fn === undefined) { fn = target; target = MK._autoBox('mk-readout'); }
    var node = el(target, 'MK.live 的目标');
    if (!isFn(fn)) { var fixed = fn; fn = function () { return fixed; }; }
    var last = null;
    var live = {
      el: node,
      _update: function () {
        var out;
        try { out = fn(); } catch (e) { MK.reportError(e, 'MK.live(' + (node.id ? '#' + node.id : '…') + ')'); return; }
        if (out === undefined || out === null) out = '';
        out = String(out);
        if (out === last) return;
        last = out;
        node.innerHTML = out;
        MK.typeset(node);
      }
    };
    MK._lives.push(live);
    live._update();
    return live;
  };

  // 没给目标容器时自动创建一个
  MK._autoBox = function (cls) {
    var page = doc.querySelector('.mk-page') || doc.body;
    if (cls === 'mk-controls') {
      var existing = doc.querySelector('.mk-controls');
      if (existing) return existing;
    }
    var box = h('div', cls);
    page.appendChild(box);
    return box;
  };

  function splitTarget(args, what) {
    // 允许 MK.slider('#box', {...}) 与 MK.slider({...}) 两种写法
    var target = args[0], opts = args[1];
    if (isPlainObject(target) && opts === undefined) { opts = target; target = null; }
    var node = target ? el(target, what + ' 的容器') : MK._autoBox('mk-controls');
    return { node: node, opts: opts || {} };
  }

  function labelHtml(label) { return label === undefined || label === null ? '' : String(label); }

  function decimalsOf(step) {
    if (!isFinite(step) || step <= 0) return 2;
    var s = String(step);
    if (s.indexOf('e-') >= 0) return Math.min(10, parseInt(s.split('e-')[1], 10));
    var i = s.indexOf('.');
    return i < 0 ? 0 : Math.min(10, s.length - i - 1);
  }

  // ------------------------------------------------------------------ 控件：滑块
  /** MK.slider(container, {label, min, max, step, value, digits, format, unit, play, playSpeed, playMode, onChange})
   *  返回对象：.value 可读可写；.el；.onChange(fn)；.play() / .pause() */
  MK.slider = function () {
    var a = splitTarget(arguments, 'MK.slider'), o = a.opts;
    var min = o.min !== undefined ? +o.min : 0, max = o.max !== undefined ? +o.max : 1;
    if (!(max > min)) throw new Error('MK.slider：max 必须大于 min（收到 min=' + o.min + ', max=' + o.max + '）');
    var step = o.step !== undefined ? +o.step : (max - min) / 100;
    if (!(step > 0)) step = (max - min) / 100;
    var digits = o.digits !== undefined ? o.digits : decimalsOf(step);
    var format = isFn(o.format) ? o.format : function (v) { return MK.num.fmt(v, digits); };
    var value = o.value !== undefined ? +o.value : (min + max) / 2;
    if (!isFinite(value)) value = (min + max) / 2;
    value = MK.num.clamp(value, min, max);
    var listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);

    var wrap = h('div', 'mk-ctl mk-slider');
    var head = h('div', 'mk-ctl-head');
    var lab = h('span', 'mk-ctl-label', labelHtml(o.label));
    var valEl = h('span', 'mk-ctl-value');
    head.appendChild(lab); head.appendChild(valEl);
    var rowEl = h('div', 'mk-slider-row');
    var input = h('input');
    input.type = 'range'; input.min = min; input.max = max; input.step = step; input.value = value;
    if (o.label) input.setAttribute('aria-label', String(o.label).replace(/[$\\{}]/g, ''));
    rowEl.appendChild(input);
    wrap.appendChild(head); wrap.appendChild(rowEl);
    a.node.appendChild(wrap);
    MK.typeset(lab);

    function show() { valEl.textContent = format(value) + (o.unit ? ' ' + o.unit : ''); }
    function setValue(v, silent) {
      v = +v;
      if (!isFinite(v)) return;
      v = MK.num.clamp(v, min, max);
      // 吸附到步长网格，消除浮点误差
      v = min + Math.round((v - min) / step) * step;
      v = MK.num.clamp(parseFloat(v.toFixed(Math.min(12, digits + 6))), min, max);
      value = v;
      input.value = v;
      show();
      if (!silent) {
        for (var i = 0; i < listeners.length; i++) {
          try { listeners[i](v); } catch (e) { MK.reportError(e, '滑块“' + (o.label || '') + '”的 onChange'); }
        }
      }
      MK.redraw();
    }
    input.addEventListener('input', function () { setValue(parseFloat(input.value)); });

    var ctl = {
      type: 'slider', el: wrap, input: input, min: min, max: max, step: step, label: o.label || '',
      onChange: function (fn) { listeners.push(fn); return ctl; },
      set: function (v) { setValue(v); return ctl; },
      // 自检时走一遍两端和中点，最后回到原值（否则用户看到的初始状态会被自检改掉）
      _probeValues: function () { return [min, max, min + Math.round((max - min) / 2 / step) * step, value]; },
      _set: setValue
    };
    Object.defineProperty(ctl, 'value', { get: function () { return value; }, set: function (v) { setValue(v); } });

    // 播放按钮
    if (o.play) {
      var btn = h('button', 'mk-play', '▶');
      btn.type = 'button'; btn.title = '播放 / 暂停';
      rowEl.appendChild(btn);
      var speed = o.playSpeed || (max - min) / 6; // 每秒走多少
      var mode = o.playMode || 'bounce';          // bounce | loop | once
      var dir = 1, playing = false, lastT = 0, acc = value;
      var tick = function (ts) {
        if (!playing) return;
        var dt = lastT ? Math.min(0.1, (ts - lastT) / 1000) : 0;
        lastT = ts;
        acc += dir * speed * dt;
        if (acc >= max) {
          if (mode === 'loop') acc = min;
          else if (mode === 'once') { acc = max; ctl.pause(); }
          else { acc = max; dir = -1; }
        } else if (acc <= min) {
          if (mode === 'bounce') { acc = min; dir = 1; } else acc = min;
        }
        setValue(acc);
        if (playing) raf(tick);
      };
      ctl.play = function () {
        if (playing) return;
        playing = true; lastT = 0; acc = value >= max && mode !== 'bounce' ? min : value;
        btn.textContent = '❚❚'; btn.classList.add('on');
        raf(tick);
      };
      ctl.pause = function () { playing = false; btn.textContent = '▶'; btn.classList.remove('on'); };
      btn.addEventListener('click', function () { playing ? ctl.pause() : ctl.play(); });
      Object.defineProperty(ctl, 'playing', { get: function () { return playing; } });
    } else {
      ctl.play = ctl.pause = function () {};
    }

    show();
    MK._controls.push(ctl);
    return ctl;
  };

  // ------------------------------------------------------------------ 控件：复选框
  MK.checkbox = function () {
    var a = splitTarget(arguments, 'MK.checkbox'), o = a.opts;
    var value = !!o.value, listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);
    var wrap = h('label', 'mk-ctl mk-checkbox');
    var input = h('input'); input.type = 'checkbox'; input.checked = value;
    var lab = h('span', 'mk-ctl-label', labelHtml(o.label));
    wrap.appendChild(input); wrap.appendChild(lab);
    a.node.appendChild(wrap);
    MK.typeset(lab);
    function setValue(v, silent) {
      value = !!v; input.checked = value;
      if (!silent) for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](value); } catch (e) { MK.reportError(e, '复选框“' + (o.label || '') + '”的 onChange'); }
      }
      MK.redraw();
    }
    input.addEventListener('change', function () { setValue(input.checked); });
    var ctl = {
      type: 'checkbox', el: wrap, input: input, label: o.label || '',
      onChange: function (fn) { listeners.push(fn); return ctl; },
      _probeValues: function () { return [!value, value]; },
      _set: setValue
    };
    Object.defineProperty(ctl, 'value', { get: function () { return value; }, set: function (v) { setValue(v); } });
    MK._controls.push(ctl);
    return ctl;
  };

  // ------------------------------------------------------------------ 控件：单选（下拉或按钮组）
  /** MK.select(container, {label, options:['a','b'] 或 [{value,label}], value, buttons:true}) */
  MK.select = function () {
    var a = splitTarget(arguments, 'MK.select'), o = a.opts;
    var options = (o.options || []).map(function (op) {
      return isPlainObject(op) ? { value: op.value, label: op.label !== undefined ? op.label : String(op.value) } : { value: op, label: String(op) };
    });
    if (!options.length) throw new Error('MK.select：options 不能为空');
    var value = o.value !== undefined ? o.value : options[0].value;
    if (!options.some(function (op) { return op.value === value; })) value = options[0].value;
    var listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);
    var useButtons = o.buttons !== undefined ? !!o.buttons : options.length <= 4;
    var wrap = h('div', 'mk-ctl mk-select');
    if (o.label) { var lab = h('span', 'mk-ctl-label', labelHtml(o.label)); wrap.appendChild(lab); MK.typeset(lab); }
    var sel = null, btns = [];
    if (useButtons) {
      var group = h('div', 'mk-seg');
      options.forEach(function (op) {
        var b = h('button', '', op.label); b.type = 'button';
        b.addEventListener('click', function () { setValue(op.value); });
        group.appendChild(b); btns.push(b);
      });
      wrap.appendChild(group);
      MK.typeset(group);
    } else {
      sel = h('select');
      options.forEach(function (op, i) {
        var e = h('option'); e.value = String(i);
        e.textContent = String(op.label).replace(/\$/g, '');
        sel.appendChild(e);
      });
      sel.addEventListener('change', function () { setValue(options[parseInt(sel.value, 10)].value); });
      wrap.appendChild(sel);
    }
    a.node.appendChild(wrap);
    function paint() {
      var idx = 0;
      options.forEach(function (op, i) { if (op.value === value) idx = i; });
      if (sel) sel.value = String(idx);
      btns.forEach(function (b, i) { b.classList.toggle('on', i === idx); });
    }
    function setValue(v, silent) {
      if (!options.some(function (op) { return op.value === v; })) return;
      value = v; paint();
      if (!silent) for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](value); } catch (e) { MK.reportError(e, '选择框“' + (o.label || '') + '”的 onChange'); }
      }
      MK.redraw();
    }
    var ctl = {
      type: 'select', el: wrap, label: o.label || '', options: options,
      onChange: function (fn) { listeners.push(fn); return ctl; },
      _probeValues: function () {
        var cur = value, vals = options.map(function (op) { return op.value; }).filter(function (v) { return v !== cur; });
        vals.push(cur);
        return vals;
      },
      _set: setValue
    };
    Object.defineProperty(ctl, 'value', { get: function () { return value; }, set: function (v) { setValue(v); } });
    paint();
    MK._controls.push(ctl);
    return ctl;
  };
  MK.choice = function () {
    var a = splitTarget(arguments, 'MK.choice');
    a.opts.buttons = true;
    return MK.select(a.node, a.opts);
  };

  // ------------------------------------------------------------------ 控件：按钮
  MK.button = function () {
    var a = splitTarget(arguments, 'MK.button'), o = a.opts;
    var b = h('button', 'mk-btn' + (o.primary ? ' mk-btn-primary' : ''), labelHtml(o.label || '按钮'));
    b.type = 'button';
    var handler = isFn(o.onClick) ? o.onClick : function () {};
    b.addEventListener('click', function () {
      try { handler(); } catch (e) { MK.reportError(e, '按钮“' + (o.label || '') + '”的 onClick'); }
      MK.redraw();
    });
    a.node.appendChild(b);
    MK.typeset(b);
    return { type: 'button', el: b, click: function () { b.click(); }, setLabel: function (s) { b.innerHTML = s; MK.typeset(b); } };
  };

  // ------------------------------------------------------------------ 控件：数字输入 / 文本输入
  MK.number = function () {
    var a = splitTarget(arguments, 'MK.number'), o = a.opts;
    var value = o.value !== undefined ? +o.value : 0, listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);
    var wrap = h('label', 'mk-ctl mk-number');
    var lab = h('span', 'mk-ctl-label', labelHtml(o.label));
    var input = h('input'); input.type = 'number'; input.value = value;
    if (o.min !== undefined) input.min = o.min;
    if (o.max !== undefined) input.max = o.max;
    if (o.step !== undefined) input.step = o.step;
    if (o.width) input.style.width = typeof o.width === 'number' ? o.width + 'px' : o.width;
    wrap.appendChild(lab); wrap.appendChild(input);
    a.node.appendChild(wrap);
    MK.typeset(lab);
    function setValue(v, silent) {
      v = +v;
      if (!isFinite(v)) return;
      if (o.min !== undefined) v = Math.max(+o.min, v);
      if (o.max !== undefined) v = Math.min(+o.max, v);
      value = v;
      if (doc.activeElement !== input || silent) input.value = v;
      if (!silent) for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](value); } catch (e) { MK.reportError(e, '输入框“' + (o.label || '') + '”的 onChange'); }
      }
      MK.redraw();
    }
    input.addEventListener('input', function () { if (input.value !== '') setValue(parseFloat(input.value)); });
    input.addEventListener('blur', function () { input.value = value; });
    var ctl = {
      type: 'number', el: wrap, input: input, label: o.label || '',
      onChange: function (fn) { listeners.push(fn); return ctl; },
      _probeValues: function () {
        var out = [];
        if (o.min !== undefined) out.push(+o.min);
        if (o.max !== undefined) out.push(+o.max);
        out.push(value);
        return out;
      },
      _set: function (v, silent) { setValue(v, silent); input.value = value; }
    };
    Object.defineProperty(ctl, 'value', { get: function () { return value; }, set: function (v) { setValue(v); input.value = value; } });
    MK._controls.push(ctl);
    return ctl;
  };

  MK.input = function () {
    var a = splitTarget(arguments, 'MK.input'), o = a.opts;
    var value = o.value !== undefined ? String(o.value) : '', listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);
    var wrap = h('label', 'mk-ctl mk-input');
    var lab = h('span', 'mk-ctl-label', labelHtml(o.label));
    var input = h('input'); input.type = 'text'; input.value = value;
    input.spellcheck = false; input.autocomplete = 'off';
    if (o.placeholder) input.placeholder = o.placeholder;
    if (o.width) input.style.width = typeof o.width === 'number' ? o.width + 'px' : o.width;
    wrap.appendChild(lab); wrap.appendChild(input);
    a.node.appendChild(wrap);
    MK.typeset(lab);
    function setValue(v, silent) {
      value = String(v);
      if (input.value !== value) input.value = value;
      if (!silent) for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](value); } catch (e) { MK.reportError(e, '输入框“' + (o.label || '') + '”的 onChange'); }
      }
      MK.redraw();
    }
    input.addEventListener('input', function () { setValue(input.value); });
    var ctl = { type: 'input', el: wrap, input: input, label: o.label || '', onChange: function (fn) { listeners.push(fn); return ctl; }, _set: setValue };
    Object.defineProperty(ctl, 'value', { get: function () { return value; }, set: function (v) { setValue(v); } });
    return ctl;
  };

  /** 函数输入框：用户输入表达式（如 x^2 + sin(x)），自动编译成函数。
   *  MK.fnInput(container, {label:'$f(x)=$', value:'sin(x)', vars:['x'], examples:['x^2','e^(-x^2)']})
   *  返回对象：.f（最近一次合法的函数）、.expr（当前文本）、.error（当前错误信息或 null） */
  MK.fnInput = function () {
    var a = splitTarget(arguments, 'MK.fnInput'), o = a.opts;
    var vars = o.vars || ['x'];
    if (typeof vars === 'string') vars = [vars];
    var listeners = [];
    if (isFn(o.onChange)) listeners.push(o.onChange);
    var wrap = h('div', 'mk-ctl mk-fninput');
    var rowEl = h('label', 'mk-fn-row');
    var lab = h('span', 'mk-ctl-label', labelHtml(o.label !== undefined ? o.label : '$f(' + vars.join(',') + ')=$'));
    var input = h('input'); input.type = 'text'; input.spellcheck = false; input.autocomplete = 'off';
    input.value = o.value !== undefined ? String(o.value) : 'x';
    if (o.width) input.style.width = typeof o.width === 'number' ? o.width + 'px' : o.width;
    rowEl.appendChild(lab); rowEl.appendChild(input);
    var msg = h('div', 'mk-fn-msg');
    wrap.appendChild(rowEl); wrap.appendChild(msg);
    if (o.examples && o.examples.length) {
      var ex = h('div', 'mk-fn-examples', '试试：');
      o.examples.forEach(function (s) {
        var b = h('button', 'mk-chip'); b.type = 'button'; b.textContent = s;
        b.addEventListener('click', function () { apply(s); });
        ex.appendChild(b);
      });
      wrap.appendChild(ex);
    }
    a.node.appendChild(wrap);
    MK.typeset(lab);
    var f = null, error = null, expr = input.value;
    function apply(text, silent) {
      expr = String(text);
      if (input.value !== expr) input.value = expr;
      var r = MK.tryParse(expr, vars);
      if (r.f) { f = r.f; error = null; msg.textContent = ''; wrap.classList.remove('bad'); }
      else { error = r.error; msg.textContent = '表达式有问题：' + r.error; wrap.classList.add('bad'); }
      if (!silent && !error) for (var i = 0; i < listeners.length; i++) {
        try { listeners[i](f, expr); } catch (e) { MK.reportError(e, '函数输入框的 onChange'); }
      }
      MK.redraw();
    }
    input.addEventListener('input', function () { apply(input.value); });
    apply(input.value, true);
    if (!f) {
      f = function () { return NaN; };
      MK.warn('MK.fnInput 的初始表达式 “' + expr + '” 无法解析：' + error);
    }
    var ctl = {
      type: 'fnInput', el: wrap, input: input, label: o.label || '', vars: vars,
      onChange: function (fn) { listeners.push(fn); return ctl; },
      set: function (s) { apply(s); return ctl; },
      _probeValues: function () { return (o.examples || []).slice(0, 4).concat([expr]); },
      _set: function (v, silent) { apply(v, silent); }
    };
    Object.defineProperty(ctl, 'f', { get: function () { return f; } });
    Object.defineProperty(ctl, 'expr', { get: function () { return expr; }, set: function (s) { apply(s); } });
    Object.defineProperty(ctl, 'value', { get: function () { return expr; }, set: function (s) { apply(s); } });
    Object.defineProperty(ctl, 'error', { get: function () { return error; } });
    MK._controls.push(ctl);
    return ctl;
  };

  // ------------------------------------------------------------------ 动画
  /** MK.animate((t, dt) => {...}, {paused:false, duration:秒, loop:true})
   *  t 为已播放的秒数。返回 {start, stop, toggle, reset, running, t}。每帧之后自动重绘。 */
  MK._anims = [];
  MK.animate = function (fn, opts) {
    if (!isFn(fn)) throw new Error('MK.animate 需要一个函数 (t, dt) => {...}');
    opts = opts || {};
    var running = false, t = 0, last = 0, dead = false;
    function frame(ts) {
      if (!running || dead) return;
      var dt = last ? Math.min(0.05, (ts - last) / 1000) : 0;
      last = ts; t += dt;
      if (opts.duration && t >= opts.duration) {
        if (opts.loop === false) { t = opts.duration; running = false; } else t = t % opts.duration;
      }
      try { fn(t, dt); } catch (e) { MK.reportError(e, 'MK.animate 回调'); running = false; return; }
      MK.redraw();
      if (running) raf(frame);
    }
    var ctl = {
      start: function () { if (!running && !dead) { running = true; last = 0; raf(frame); } return ctl; },
      stop: function () { running = false; return ctl; },
      toggle: function () { return running ? ctl.stop() : ctl.start(); },
      reset: function () { t = 0; try { fn(0, 0); } catch (e) { MK.reportError(e, 'MK.animate 回调'); } MK.redraw(); return ctl; },
      destroy: function () { dead = true; running = false; },
      // 自检用：不等真实时间，直接推进若干帧
      _step: function (n, dt) {
        for (var i = 0; i < n; i++) { t += dt; fn(t, dt); }
      }
    };
    Object.defineProperty(ctl, 'running', { get: function () { return running; } });
    Object.defineProperty(ctl, 't', { get: function () { return t; }, set: function (v) { t = +v || 0; } });
    MK._anims.push(ctl);
    if (!opts.paused) ctl.start();
    return ctl;
  };

  // ------------------------------------------------------------------ 持久化存储（给打卡表、错题本、计划清单这类页面用）
  // 在助手界面里：数据存到本地服务器（按页面隔离）；单独导出的 HTML：存到浏览器 localStorage。
  var storeCache = null, storeLoading = null, mem = {};
  function storeUrl() {
    var c = MK._cfg;
    return c && c.api ? c.api + '/store?t=' + encodeURIComponent(c.token || '') : null;
  }
  function lsKey(k) { return 'mk:' + ((MK._cfg && MK._cfg.id) || root.location.pathname) + ':' + k; }
  function loadAll() {
    if (storeCache) return Promise.resolve(storeCache);
    if (storeLoading) return storeLoading;
    var url = storeUrl();
    if (!url || !root.fetch) {
      storeCache = {};
      try {
        var prefix = lsKey('');
        for (var i = 0; i < root.localStorage.length; i++) {
          var k = root.localStorage.key(i);
          if (k.indexOf(prefix) === 0) storeCache[k.slice(prefix.length)] = JSON.parse(root.localStorage.getItem(k));
        }
      } catch (e) { for (var m in mem) storeCache[m] = mem[m]; }
      return Promise.resolve(storeCache);
    }
    storeLoading = root.fetch(url).then(function (r) { return r.ok ? r.json() : { data: {} }; })
      .then(function (j) { storeCache = j.data || {}; return storeCache; })
      .catch(function () { storeCache = {}; MK._storeOffline = true; return storeCache; });
    return storeLoading;
  }
  var writeChain = Promise.resolve();
  MK.store = {
    /** 读取：await MK.store.get('key', 默认值) */
    get: function (key, def) {
      return loadAll().then(function (all) {
        return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : def;
      });
    },
    /** 写入（值必须能 JSON 序列化）：MK.store.set('key', value) */
    set: function (key, value) {
      var json;
      try { json = JSON.stringify(value); } catch (e) { return Promise.reject(new Error('MK.store.set：值无法序列化为 JSON')); }
      if (json === undefined) json = 'null';
      return loadAll().then(function (all) {
        all[key] = JSON.parse(json);
        var url = storeUrl();
        if (!url || !root.fetch || MK._storeOffline) {
          try { root.localStorage.setItem(lsKey(key), json); } catch (e) { mem[key] = all[key]; }
          return true;
        }
        writeChain = writeChain.then(function () {
          return root.fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ key: key, value: all[key] }) })
            .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return true; })
            .catch(function (e) { MK.warn('保存失败（' + e.message + '），本次修改只在当前页面有效'); return false; });
        });
        return writeChain;
      });
    },
    all: function () { return loadAll().then(function (all) { return JSON.parse(JSON.stringify(all)); }); },
    remove: function (key) { return MK.store.set(key, null); }
  };

  // ------------------------------------------------------------------ 启动与自检
  MK._cfg = null;
  MK._selfTested = false;

  function sendReport(kind) {
    var c = MK._cfg;
    if (!c || !c.api || !root.fetch) return;
    try {
      root.fetch(c.api + '/report?t=' + encodeURIComponent(c.token || ''), {
        method: 'POST', headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(Object.assign({ kind: kind, v: c.v }, MK._lastReport || { errors: MK._errors, warnings: MK._warnings }, { errors: MK._errors }))
      }).catch(function () {});
    } catch (e) { /* ignore */ }
  }

  function findStrayDollars() {
    // 排版之后仍留在文本里的 $ 往往意味着：公式里写了 "<" 被当成 HTML 标签，或者 $ 不成对
    var out = [];
    if (!doc.createTreeWalker) return out;
    var walker = doc.createTreeWalker(doc.body, 4, null);
    var n;
    while ((n = walker.nextNode())) {
      var p = n.parentNode;
      if (!p || !p.closest) continue;
      if (p.closest('script,style,textarea,pre,code,.katex,.mk-notex,.mk-error-banner,option')) continue;
      var txt = n.nodeValue;
      if (txt.indexOf('$') >= 0 && out.length < 5) out.push(txt.trim().slice(0, 80));
    }
    return out;
  }

  /** 页面自检：遍历控件取值、检查每张图是否画出了东西、公式是否渲染成功。返回报告对象。 */
  MK._selfTest = function () {
    var report = { errors: MK._errors, warnings: MK._warnings, stats: {}, snapshots: [] };
    try { MK._flush(); } catch (e) { MK.reportError(e, '首次绘制'); }

    // 1) 初始状态下每张图的可见性
    MK._plots.forEach(function (p, i) {
      try {
        var w = p._diagnose ? p._diagnose() : [];
        w.forEach(function (m) { MK.warn('图 ' + (p.el.id ? '#' + p.el.id : i + 1) + '：' + m); });
      } catch (e) { MK.reportError(e, '图自检'); }
    });

    // 2) 逐个控件走一遍取值范围（会触发所有回调与重绘），最后恢复原值
    MK._probing = true;
    MK._controls.forEach(function (c) {
      if (!c._probeValues) return;
      var vals;
      try { vals = c._probeValues(); } catch (e) { return; }
      vals.forEach(function (v) {
        try { c._set(v); MK._flush(); }
        catch (e) { MK.reportError(e, '控件“' + String(c.label || c.type).replace(/[$\\]/g, '') + '”取值 ' + v + ' 时'); }
      });
    });
    // 动画：直接推进几帧，看回调会不会抛错
    MK._anims.forEach(function (an) {
      try { an._step(3, 1 / 30); MK._flush(); } catch (e) { MK.reportError(e, 'MK.animate 回调'); }
    });
    MK._probing = false;

    // 3) 公式
    var texErr = doc.querySelectorAll('.katex-error');
    for (var i = 0; i < texErr.length && i < 6; i++) {
      MK.warn('公式渲染失败：' + (texErr[i].textContent || '').slice(0, 80) + ' —— ' + (texErr[i].getAttribute('title') || '').replace(/^ParseError: /, '').slice(0, 120));
    }
    if (MK._texRepaired.length) {
      MK.warn('有 ' + MK._texRepaired.length + ' 处公式的反斜杠被 JS 字符串吃掉了（已自动修复，但请在 JS 里用 String.raw`...` 写 TeX）。例：' +
        JSON.stringify(MK._texRepaired[0]).slice(0, 90));
    }
    var stray = findStrayDollars();
    if (stray.length) {
      MK.warn('有未被识别的 $：“' + stray[0] + '”。常见原因：公式里直接写了 < 或 >（请改用 \\lt \\gt \\le \\ge），或 $ 没有成对。');
    }

    // 4) 版面
    var de = doc.documentElement;
    if (de.scrollWidth > de.clientWidth + 8) {
      MK.warn('页面出现了横向滚动（内容宽 ' + de.scrollWidth + 'px，可视宽 ' + de.clientWidth + 'px）。请不要给元素写死过大的宽度。');
    }
    if (!MK._plots.length && !MK._controls.length && !(MK._widgets && MK._widgets.length)) {
      MK.warn('页面里没有任何图或交互控件——如果本意是做交互页面，请检查脚本是否执行。');
    }

    report.stats = {
      plots: MK._plots.length, controls: MK._controls.length, lives: MK._lives.length,
      widgets: (MK._widgets || []).length, formulas: doc.querySelectorAll('.katex').length,
      height: de.scrollHeight, textLength: (doc.body.innerText || '').length
    };

    // 5) 给有视觉能力的模型看的快照（最多两张图）
    MK._plots.slice(0, 2).forEach(function (p) {
      try { if (p._snapshot) report.snapshots.push({ plot: p.el.id || '', dataUrl: p._snapshot(560) }); } catch (e) { /* ignore */ }
    });

    report.ok = MK._errors.length === 0;
    MK._lastReport = report;
    MK._selfTested = true;
    return report;
  };

  /** 由外壳页面调用：排版全文、首次绘制、然后自检并上报。 */
  MK._boot = function (cfg) {
    MK._cfg = cfg || {};
    var go = function () {
      try { MK.typeset(doc.body); } catch (e) { MK.reportError(e, '公式排版'); }
      try { MK._flush(); } catch (e2) { MK.reportError(e2, '首次绘制'); }
      var run = function () {
        var report = MK._selfTest();
        sendReport('selftest');
        post({
          type: 'mk-report', kind: 'selftest',
          report: { ok: report.ok, errors: report.errors, warnings: report.warnings, stats: report.stats }
        });
      };
      var fontsReady = doc.fonts && doc.fonts.ready ? doc.fonts.ready : Promise.resolve();
      var waited = false;
      var kick = function () { if (waited) return; waited = true; setTimeout(run, 120); };
      fontsReady.then(kick, kick);
      setTimeout(kick, 1500);
    };
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', go);
    else go();
    // 把内容高度告诉外层，方便自适应
    if (root.ResizeObserver) {
      try {
        new ResizeObserver(function () { post({ type: 'mk-size', height: doc.documentElement.scrollHeight }); }).observe(doc.body);
      } catch (e) { /* ignore */ }
    }
  };

  /** DOM 就绪后执行。 */
  MK.ready = function (fn) {
    var run = MK._safe(fn, 'MK.ready 回调');
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', run);
    else run();
  };
})(window);
