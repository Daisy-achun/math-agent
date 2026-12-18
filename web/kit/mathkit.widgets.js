/* MathKit · 学习组件：分步讲解、小测、响应式表格、进度条、可持久化的清单 / 记忆卡片、时间线 */
(function (root) {
  'use strict';
  var MK = root.MK, doc = root.document;
  var h = MK._h, val = MK.val;
  var isFn = function (v) { return typeof v === 'function'; };
  MK._widgets = [];

  function box(target, cls, what) {
    var node = target ? MK.$(target, what) : MK._autoBox(cls);
    node.classList.add(cls);
    return node;
  }
  function arg(args) {
    // 允许 (target, opts) 与 (opts) 两种写法
    var t = args[0], o = args[1];
    if (t && typeof t === 'object' && !t.nodeType && o === undefined) { o = t; t = null; }
    return { target: t, opts: o || {} };
  }

  // ------------------------------------------------------------------ 分步讲解
  /** const st = MK.steps('#steps', [{title:'第一步', html:'…可含 $公式$…', enter(){…}}, …], {onChange(i){…}})
   *  st.index 是当前步（从 0 开始，可读可写）；在别处用 () => st.index >= 2 控制元素何时出现。 */
  MK.steps = function (target, steps, opts) {
    if (Array.isArray(target)) { opts = steps; steps = target; target = null; }
    opts = opts || {};
    if (!Array.isArray(steps) || !steps.length) throw new Error('MK.steps 需要一个非空的步骤数组 [{title, html}, …]');
    var node = box(target, 'mk-steps', 'MK.steps 的目标');
    node.innerHTML = '';
    var head = h('div', 'mk-steps-head'), title = h('div', 'mk-steps-title'), count = h('div', 'mk-steps-count');
    head.appendChild(title); head.appendChild(count);
    var body = h('div', 'mk-steps-body');
    var foot = h('div', 'mk-steps-foot');
    var prev = h('button', 'mk-btn', '← 上一步'), next = h('button', 'mk-btn mk-btn-primary', '下一步 →'), dots = h('div', 'mk-dots');
    prev.type = next.type = 'button';
    foot.appendChild(prev); foot.appendChild(dots); foot.appendChild(next);
    node.appendChild(head); node.appendChild(body); node.appendChild(foot);
    var dotEls = steps.map(function (s, i) {
      var d = h('button', 'mk-dot'); d.type = 'button'; d.title = '第 ' + (i + 1) + ' 步';
      d.addEventListener('click', function () { go(i); });
      dots.appendChild(d);
      return d;
    });
    var index = -1;
    function go(i, silent) {
      i = Math.max(0, Math.min(steps.length - 1, Math.round(i)));
      if (i === index) return;
      index = i;
      var s = steps[i];
      title.innerHTML = s.title !== undefined ? String(val(s.title)) : '第 ' + (i + 1) + ' 步';
      body.innerHTML = s.html !== undefined ? String(val(s.html)) : (s.text !== undefined ? MK.escape(val(s.text)) : '');
      count.textContent = (i + 1) + ' / ' + steps.length;
      MK.typeset(title); MK.typeset(body);
      prev.disabled = i === 0;
      next.disabled = i === steps.length - 1;
      dotEls.forEach(function (d, k) { d.classList.toggle('on', k === i); d.classList.toggle('done', k < i); });
      if (isFn(s.enter)) { try { s.enter(i); } catch (e) { MK.reportError(e, 'MK.steps 第 ' + (i + 1) + ' 步的 enter'); } }
      if (!silent && isFn(opts.onChange)) { try { opts.onChange(i); } catch (e2) { MK.reportError(e2, 'MK.steps 的 onChange'); } }
      MK.redraw();
    }
    prev.addEventListener('click', function () { go(index - 1); });
    next.addEventListener('click', function () { go(index + 1); });
    var ctl = { type: 'steps', el: node, count: steps.length, next: function () { go(index + 1); return ctl; }, prev: function () { go(index - 1); return ctl; }, go: function (i) { go(i); return ctl; } };
    Object.defineProperty(ctl, 'index', { get: function () { return index; }, set: function (i) { go(i); } });
    go(opts.start || 0, true);
    MK._widgets.push(ctl);
    MK._controls.push({
      type: 'steps', label: '分步讲解',
      _probeValues: function () { var cur = index, out = []; for (var i = 0; i < steps.length; i++) out.push(i); out.push(cur); return out; },
      _set: function (i) { go(i); }
    });
    return ctl;
  };

  // ------------------------------------------------------------------ 小测
  /** 选择题：MK.quiz('#q', {question:'…', options:[{text:'…', correct:true, explain:'…'}, {text:'…', explain:'为什么不对'}]})
   *  填空题：MK.quiz('#q', {question:'…', answer: 0.5, tolerance: 0.01, explain:'…'})
   *          MK.quiz('#q', {question:'…', check: s => s.trim() === 'e', explain:'…', placeholder:'填一个数'}) */
  MK.quiz = function () {
    var a = arg(arguments), o = a.opts;
    var node = box(a.target, 'mk-quiz', 'MK.quiz 的目标');
    node.innerHTML = '';
    var q = h('div', 'mk-quiz-q', o.question || '');
    node.appendChild(q);
    var fb = h('div', 'mk-quiz-fb');
    var state = { answered: false, correct: null, tries: 0 };
    function feedback(ok, html) {
      fb.className = 'mk-quiz-fb show';
      fb.innerHTML = '<span class="' + (ok ? 'mk-ok' : 'mk-bad') + '">' + (ok ? '✓ 对了。' : '✗ 再想想。') + '</span> ' + (html || '');
      MK.typeset(fb);
      state.tries++;
      if (!state.answered || ok) { state.answered = true; state.correct = ok; }
      if (isFn(o.onAnswer)) { try { o.onAnswer(ok, state); } catch (e) { MK.reportError(e, 'MK.quiz 的 onAnswer'); } }
      MK.redraw();
    }
    if (Array.isArray(o.options)) {
      if (!o.options.some(function (op) { return op && op.correct; })) MK.warn('MK.quiz：选择题“' + String(o.question || '').slice(0, 20) + '…”没有标记任何正确选项（correct:true）。');
      o.options.forEach(function (op) {
        var b = h('button', 'mk-quiz-opt', typeof op === 'string' ? op : op.text);
        b.type = 'button';
        b.addEventListener('click', function () {
          var ok = !!(op && op.correct);
          b.classList.add(ok ? 'right' : 'wrong');
          feedback(ok, (op && op.explain) || (ok ? (o.explain || '') : ''));
          if (ok) Array.prototype.forEach.call(node.querySelectorAll('.mk-quiz-opt'), function (x) { x.disabled = true; });
        });
        node.appendChild(b);
      });
    } else {
      var rowEl = h('div', 'mk-quiz-input'), input = h('input'), btn = h('button', 'mk-btn mk-btn-primary', '检查');
      input.type = 'text'; input.placeholder = o.placeholder || '输入答案'; btn.type = 'button';
      input.autocomplete = 'off'; input.spellcheck = false;
      rowEl.appendChild(input); rowEl.appendChild(btn);
      node.appendChild(rowEl);
      var check = function () {
        var s = input.value.trim(), ok = false;
        if (!s) return;
        try {
          if (isFn(o.check)) ok = !!o.check(s);
          else if (typeof o.answer === 'number') {
            var r = MK.tryParse(s, []);
            var v = r.f ? r.f() : parseFloat(s);
            var tol = o.tolerance !== undefined ? o.tolerance : Math.max(1e-6, Math.abs(o.answer) * 1e-3);
            ok = isFinite(v) && Math.abs(v - o.answer) <= tol;
          } else ok = s.replace(/\s+/g, '').toLowerCase() === String(o.answer).replace(/\s+/g, '').toLowerCase();
        } catch (e) { MK.reportError(e, 'MK.quiz 的 check'); }
        feedback(ok, ok ? (o.explain || '') : (o.hint || ''));
      };
      btn.addEventListener('click', check);
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') check(); });
    }
    node.appendChild(fb);
    MK.typeset(node);
    MK._widgets.push(state);
    return state;
  };

  // ------------------------------------------------------------------ 响应式表格
  /** MK.table('#t', {columns:['$n$', '$S_n$'], rows: () => [[1, 1], [2, 1.5]], digits: 4, highlight: i => i === 2}) */
  MK.table = function () {
    var a = arg(arguments), o = a.opts;
    var node = box(a.target, 'mk-table-wrap', 'MK.table 的目标');
    var last = null;
    var live = {
      el: node,
      _update: function () {
        var rows;
        try { rows = val(o.rows) || []; } catch (e) { MK.reportError(e, 'MK.table 的 rows'); return; }
        var cols = val(o.columns) || [], digits = o.digits === undefined ? 4 : o.digits;
        var max = o.maxRows || 200;
        var html = '<table><thead><tr>' + cols.map(function (c) { return '<th>' + c + '</th>'; }).join('') + '</tr></thead><tbody>';
        for (var i = 0; i < rows.length && i < max; i++) {
          var hl = isFn(o.highlight) && o.highlight(i, rows[i]);
          html += '<tr' + (hl ? ' style="background:#fffbeb"' : '') + '>' + rows[i].map(function (c) {
            return '<td>' + (typeof c === 'number' ? MK.num.fmt(c, digits) : (c === null || c === undefined ? '' : c)) + '</td>';
          }).join('') + '</tr>';
        }
        html += '</tbody></table>';
        if (html === last) return;
        last = html;
        node.innerHTML = html;
        MK.typeset(node);
      }
    };
    MK._lives.push(live);
    live._update();
    return live;
  };

  /** 进度条：MK.progress('#p', () => 0~1 之间的数) */
  MK.progress = function (target, fn) {
    var node = box(target, 'mk-progress', 'MK.progress 的目标');
    var bar = h('div');
    node.innerHTML = ''; node.appendChild(bar);
    var live = { el: node, _update: function () { var v = 0; try { v = +val(fn) || 0; } catch (e) { MK.reportError(e, 'MK.progress'); } bar.style.width = (Math.max(0, Math.min(1, v)) * 100).toFixed(1) + '%'; } };
    MK._lives.push(live);
    live._update();
    return live;
  };

  // ------------------------------------------------------------------ 清单（勾选状态会保存）
  /** MK.checklist('#plan', {key:'calc-plan', title:'本周计划',
   *     items:[{id:'a1', text:'读完 §3.1', meta:'周一'}, …]            // 或者
   *     groups:[{title:'第 1 周', items:[…]}, …], onChange(done, total){…}})
   *  每一项必须有稳定的 id（勾选状态按 id 保存）。返回 {done(), total, progress()}。 */
  MK.checklist = function () {
    var a = arg(arguments), o = a.opts;
    var node = box(a.target, 'mk-checklist', 'MK.checklist 的目标');
    var groups = o.groups || [{ title: null, items: o.items || [] }];
    var all = [];
    groups.forEach(function (g) { (g.items || []).forEach(function (it, i) { if (it.id === undefined) it.id = (g.title || 'g') + '-' + i; all.push(it); }); });
    var ids = {};
    all.forEach(function (it) { if (ids[it.id]) MK.warn('MK.checklist：id “' + it.id + '” 重复了，勾选状态会互相覆盖。'); ids[it.id] = 1; });
    var key = 'checklist:' + (o.key || 'default');
    var state = { done: {} };
    var countEl, barEl;
    function doneCount() { return all.filter(function (it) { return state.done[it.id]; }).length; }
    function paintHead() {
      var d = doneCount();
      countEl.textContent = d + ' / ' + all.length + ' 已完成';
      barEl.style.width = (all.length ? d / all.length * 100 : 0).toFixed(1) + '%';
    }
    function render() {
      node.innerHTML = '';
      var head = h('div', 'mk-checklist-head');
      head.appendChild(h('span', '', o.title || '清单'));
      countEl = h('span', 'mk-checklist-count');
      head.appendChild(countEl);
      node.appendChild(head);
      var prog = h('div', 'mk-progress'); barEl = h('div'); prog.appendChild(barEl); node.appendChild(prog);
      groups.forEach(function (g) {
        if (g.title) node.appendChild(h('div', 'mk-checklist-group', g.title));
        (g.items || []).forEach(function (it) {
          var rowEl = h('label', 'mk-check-item' + (state.done[it.id] ? ' done' : ''));
          var cb = h('input'); cb.type = 'checkbox'; cb.checked = !!state.done[it.id];
          var txt = h('span', 'mk-check-text', it.text !== undefined ? it.text : String(it.id));
          rowEl.appendChild(cb); rowEl.appendChild(txt);
          if (it.meta) rowEl.appendChild(h('span', 'mk-check-meta', it.meta));
          cb.addEventListener('change', function () {
            if (cb.checked) state.done[it.id] = new Date().toISOString(); else delete state.done[it.id];
            rowEl.classList.toggle('done', cb.checked);
            paintHead();
            MK.store.set(key, { done: state.done, total: all.length, title: o.title || '', updated: new Date().toISOString() });
            if (isFn(o.onChange)) { try { o.onChange(doneCount(), all.length); } catch (e) { MK.reportError(e, 'MK.checklist 的 onChange'); } }
            MK.redraw();
          });
          node.appendChild(rowEl);
        });
      });
      paintHead();
      MK.typeset(node);
    }
    render();
    MK.store.get(key, null).then(function (saved) {
      if (saved && saved.done) { state.done = saved.done; render(); MK.redraw(); }
    });
    var api = { el: node, total: all.length, done: function () { return doneCount(); }, progress: function () { return all.length ? doneCount() / all.length : 0; } };
    MK._widgets.push(api);
    return api;
  };

  // ------------------------------------------------------------------ 记忆卡片（简化的 Leitner 间隔重复）
  /** MK.flashcards('#cards', {key:'real-analysis-defs', cards:[{id:'sup', front:'上确界的定义', back:'…$…$…'}, …]})
   *  点卡片翻面，然后选“不会 / 模糊 / 记住了”。掌握程度会保存，下次优先出现不熟的卡片。 */
  MK.flashcards = function () {
    var a = arg(arguments), o = a.opts;
    var node = box(a.target, 'mk-cards', 'MK.flashcards 的目标');
    var cards = (o.cards || []).map(function (c, i) { return { id: c.id !== undefined ? String(c.id) : 'c' + i, front: c.front, back: c.back }; });
    if (!cards.length) throw new Error('MK.flashcards：cards 不能为空');
    var key = 'cards:' + (o.key || 'default');
    var st = { box: {}, seen: {} }, cur = null, flipped = false, round = 0;
    function level(id) { return st.box[id] || 0; }
    function pick() {
      // 盒子编号越小越优先；刚看过的往后排
      var best = null, bestScore = Infinity;
      cards.forEach(function (c) {
        var score = level(c.id) * 10 + (st.seen[c.id] ? Math.max(0, 6 - (round - st.seen[c.id])) : -1) + Math.random();
        if (c === cur) score += 100;
        if (score < bestScore) { bestScore = score; best = c; }
      });
      return best;
    }
    function render() {
      node.innerHTML = '';
      var mastered = cards.filter(function (c) { return level(c.id) >= 3; }).length;
      var head = h('div', 'mk-cards-head');
      head.appendChild(h('span', '', (o.title || '记忆卡片') + ' · 共 ' + cards.length + ' 张'));
      head.appendChild(h('span', '', '已掌握 ' + mastered + ' / ' + cards.length));
      node.appendChild(head);
      var prog = h('div', 'mk-progress'), bar = h('div'); bar.style.width = (mastered / cards.length * 100).toFixed(1) + '%'; prog.appendChild(bar); node.appendChild(prog);
      var face = h('div', 'mk-card-face' + (flipped ? ' back' : ''));
      face.innerHTML = flipped ? '<div>' + cur.back + '</div>' : '<div class="mk-big">' + cur.front + '</div><div class="mk-card-tip">先在心里（或纸上）答一遍，再点卡片看答案</div>';
      node.appendChild(face);
      if (!flipped) face.addEventListener('click', function () { flipped = true; render(); });
      else {
        var act = h('div', 'mk-cards-actions');
        [['不会', 0], ['模糊', 1], ['记住了', 2]].forEach(function (pair) {
          var b = h('button', 'mk-btn' + (pair[1] === 2 ? ' mk-btn-primary' : ''), pair[0]); b.type = 'button';
          b.addEventListener('click', function () {
            var lv = level(cur.id);
            st.box[cur.id] = pair[1] === 0 ? 0 : (pair[1] === 1 ? Math.max(1, lv) : Math.min(4, lv + 1));
            round++; st.seen[cur.id] = round;
            MK.store.set(key, { box: st.box, total: cards.length, mastered: cards.filter(function (c) { return level(c.id) >= 3; }).length, updated: new Date().toISOString() });
            cur = pick(); flipped = false; render();
          });
          act.appendChild(b);
        });
        node.appendChild(act);
      }
      MK.typeset(node);
    }
    cur = pick();
    render();
    MK.store.get(key, null).then(function (saved) { if (saved && saved.box) { st.box = saved.box; cur = pick(); flipped = false; render(); } });
    var api = { el: node, total: cards.length, mastered: function () { return cards.filter(function (c) { return level(c.id) >= 3; }).length; } };
    MK._widgets.push(api);
    return api;
  };

  // ------------------------------------------------------------------ 时间线
  /** MK.timeline('#tl', {items:[{when:'大二上 · 9 月', date:'2027-09-01', title:'…', desc:'…可含链接…'}, …]})
   *  date（YYYY-MM-DD，可选）用来自动标出“已过去 / 进行中”。 */
  MK.timeline = function () {
    var a = arg(arguments), o = a.opts;
    var node = box(a.target, 'mk-timeline', 'MK.timeline 的目标');
    var items = o.items || [], today = o.today ? new Date(o.today) : new Date();
    node.innerHTML = '';
    var nowIdx = -1;
    items.forEach(function (it, i) { if (it.date && new Date(it.date) <= today) nowIdx = i; });
    items.forEach(function (it, i) {
      var cls = 'mk-tl-item';
      if (it.date) { if (i < nowIdx) cls += ' past'; else if (i === nowIdx) cls += ' now'; }
      var e = h('div', cls);
      if (it.when) e.appendChild(h('div', 'mk-tl-when', it.when));
      e.appendChild(h('div', 'mk-tl-title', (it.tag ? '<span class="mk-tag">' + it.tag + '</span>' : '') + (it.title || '')));
      if (it.desc) e.appendChild(h('div', 'mk-tl-desc', it.desc));
      node.appendChild(e);
    });
    MK.typeset(node);
    var api = { el: node, total: items.length };
    MK._widgets.push(api);
    return api;
  };
})(window);
