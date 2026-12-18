/* MathKit · 二维绘图 MK.plot
 * 设计原则：所有参数都可以是“常量”或“返回常量的函数”。函数会在每次重绘时重新求值，
 * 所以只要在闭包里读取控件的 .value，图就会跟着控件自动更新。
 */
(function (root) {
  'use strict';
  var MK = root.MK, doc = root.document;
  var val = MK.val, num = MK.num;
  var isFn = function (v) { return typeof v === 'function'; };
  var TAU = Math.PI * 2;

  function niceStep(range, target) {
    var raw = range / Math.max(1, target);
    if (!(raw > 0) || !isFinite(raw)) return 1;
    var mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
    return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * mag;
  }

  function tickLabel(v, step) {
    if (Math.abs(v) < step * 1e-6) return '0';
    var d = Math.max(0, Math.min(8, -Math.floor(Math.log10(step) + 1e-9)));
    var s = Math.abs(v) >= 1e5 || Math.abs(v) < 1e-4 ? v.toExponential(1).replace('e+', 'e') : v.toFixed(d);
    return s.replace('-', '−');
  }

  // 把 k·π/den 写成 “π/2”“−3π/2” 这样的标签
  function piLabel(k, den) {
    if (k === 0) return '0';
    var g = num.gcd(Math.abs(k), den), a = k / g, b = den / g;
    var sign = a < 0 ? '−' : '';
    a = Math.abs(a);
    return sign + (a === 1 ? '' : a) + 'π' + (b === 1 ? '' : '/' + b);
  }

  function dashOf(d) {
    if (!d) return [];
    if (d === true) return [6, 4];
    if (d === 'dot' || d === 'dotted') return [2, 4];
    return Array.isArray(d) ? d : [6, 4];
  }

  function rgba(c, a) {
    // 支持 #rgb / #rrggbb，其余颜色交给 globalAlpha 处理
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c || '');
    if (!m) return null;
    var hx = m[1];
    if (hx.length === 3) hx = hx[0] + hx[0] + hx[1] + hx[1] + hx[2] + hx[2];
    var n = parseInt(hx, 16);
    return 'rgba(' + (n >> 16 & 255) + ',' + (n >> 8 & 255) + ',' + (n & 255) + ',' + a + ')';
  }

  function isPt(p) { return Array.isArray(p) && p.length >= 2 && isFinite(p[0]) && isFinite(p[1]); }

  var viridis = [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]];
  var coolwarm = [[59, 76, 192], [141, 176, 254], [221, 221, 221], [245, 156, 125], [180, 4, 38]];
  function cmap(stops, t) {
    t = num.clamp(t, 0, 1) * (stops.length - 1);
    var i = Math.min(stops.length - 2, Math.floor(t)), f = t - i, a = stops[i], b = stops[i + 1];
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
  }
  function hsl2rgb(hh, s, l) {
    var a = s * Math.min(l, 1 - l);
    var f = function (n) { var k = (n + hh * 12) % 12; return l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return [f(0) * 255, f(8) * 255, f(4) * 255];
  }

  // ====================================================================== Plot
  function Plot(target, opts) {
    if (target && typeof target === 'object' && !target.nodeType && opts === undefined) { opts = target; target = null; }
    opts = opts || {};
    this.el = target ? MK.$(target, 'MK.plot 的目标') : MK._autoBox('mk-plot-auto');
    var xr = opts.x || opts.xRange || [-5, 5], yr = opts.y || opts.yRange || [-5, 5];
    if (!(xr[1] > xr[0]) || !(yr[1] > yr[0])) throw new Error('MK.plot：x / y 范围必须形如 [小, 大]（收到 x=' + JSON.stringify(xr) + ', y=' + JSON.stringify(yr) + '）');
    this.opts = {
      height: opts.height || 360, aspect: opts.aspect,
      grid: opts.grid !== false, axes: opts.axes !== false, ticks: opts.ticks !== false,
      pan: opts.pan !== false, zoom: opts.zoom !== false, equal: !!opts.equal,
      xLabel: opts.xLabel, yLabel: opts.yLabel, xTicks: opts.xTicks, yTicks: opts.yTicks,
      legend: opts.legend === undefined ? true : opts.legend, coords: !!opts.coords, tools: opts.tools !== false
    };
    this.base = { x0: +xr[0], x1: +xr[1], y0: +yr[0], y1: +yr[1] };
    this.home = { x0: +xr[0], x1: +xr[1], y0: +yr[0], y1: +yr[1] };
    this.view = { x0: +xr[0], x1: +xr[1], y0: +yr[0], y1: +yr[1] };
    this.elements = [];
    this.W = 0; this.H = 0;
    this._labels = {}; this._labelUsed = {}; this._legendSig = '';
    this._clicks = []; this._moves = [];
    this._hover = null;
    this._build();
    MK._plots.push(this);
    MK.redraw();
  }

  Plot.prototype._build = function () {
    var self = this, el = this.el;
    el.classList.add('mk-plot');
    el.innerHTML = '';
    if (!this.opts.aspect) el.style.height = this.opts.height + 'px';
    var canvas = this.canvas = doc.createElement('canvas');
    canvas.className = 'mk-plot-canvas';
    el.appendChild(canvas);
    this.ctx = canvas.getContext('2d');
    this.overlay = MK._h('div', 'mk-plot-overlay');
    el.appendChild(this.overlay);
    this.legendEl = MK._h('div', 'mk-plot-legend');
    this.legendEl.style.display = 'none';
    this.overlay.appendChild(this.legendEl);
    this.coordEl = MK._h('div', 'mk-plot-coords');
    this.overlay.appendChild(this.coordEl);

    if (this.opts.tools && (this.opts.zoom || this.opts.pan)) {
      var tools = MK._h('div', 'mk-plot-tools');
      var mk = function (txt, title, fn) {
        var b = MK._h('button', '', txt); b.type = 'button'; b.title = title;
        b.addEventListener('click', function (e) { e.stopPropagation(); fn(); });
        tools.appendChild(b);
      };
      if (this.opts.zoom) {
        mk('+', '放大', function () { self._zoomAt(self.W / 2, self.H / 2, 1 / 1.4); });
        mk('−', '缩小', function () { self._zoomAt(self.W / 2, self.H / 2, 1.4); });
      }
      mk('⟲', '恢复初始视图', function () { self.resetView(); });
      el.appendChild(tools);
    }

    this._resize();
    if (root.ResizeObserver) {
      this._ro = new ResizeObserver(function () { if (self._resize()) self.draw(); });
      this._ro.observe(el);
    } else {
      root.addEventListener('resize', function () { if (self._resize()) self.draw(); });
    }
    this._bindPointer();
  };

  Plot.prototype._resize = function () {
    var w = Math.floor(this.el.clientWidth), hh;
    if (this.opts.aspect) {
      hh = Math.max(120, Math.round(w / this.opts.aspect));
      this.el.style.height = hh + 'px';
    } else hh = Math.floor(this.el.clientHeight) || this.opts.height;
    if (w === this.W && hh === this.H) return false;
    this.W = w; this.H = hh;
    var dpr = Math.min(3, root.devicePixelRatio || 1);
    this.dpr = dpr;
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(hh * dpr));
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = hh + 'px';
    this._applyView();
    return true;
  };

  // 由 base（用户想看的范围）推出实际 view；equal=true 时扩展其中一个方向使两轴单位长度相等
  Plot.prototype._applyView = function () {
    var b = this.base, v = this.view;
    v.x0 = b.x0; v.x1 = b.x1; v.y0 = b.y0; v.y1 = b.y1;
    if (this.opts.equal && this.W > 0 && this.H > 0) {
      var sx = (b.x1 - b.x0) / this.W, sy = (b.y1 - b.y0) / this.H, s = Math.max(sx, sy);
      var cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
      v.x0 = cx - s * this.W / 2; v.x1 = cx + s * this.W / 2;
      v.y0 = cy - s * this.H / 2; v.y1 = cy + s * this.H / 2;
    }
  };

  Plot.prototype._T = function () {
    var v = this.view, W = this.W, H = this.H;
    var kx = W / (v.x1 - v.x0), ky = H / (v.y1 - v.y0);
    return {
      W: W, H: H, view: v,
      x: function (x) { return (x - v.x0) * kx; },
      y: function (y) { return H - (y - v.y0) * ky; },
      ix: function (px) { return v.x0 + px / kx; },
      iy: function (py) { return v.y0 + (H - py) / ky; },
      kx: kx, ky: ky
    };
  };

  /** 数学坐标 → 像素坐标 [px, py]（相对于图的左上角）。 */
  Plot.prototype.toPixel = function (x, y) { var T = this._T(); return [T.x(x), T.y(y)]; };
  Plot.prototype.toMath = function (px, py) { var T = this._T(); return [T.ix(px), T.iy(py)]; };

  Plot.prototype.setView = function (r) {
    var b = this.base;
    if (r.x) { b.x0 = +r.x[0]; b.x1 = +r.x[1]; }
    if (r.y) { b.y0 = +r.y[0]; b.y1 = +r.y[1]; }
    if (r.home) this.home = { x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1 };
    this._applyView();
    MK.redraw();
    return this;
  };
  Plot.prototype.resetView = function () {
    var hm = this.home;
    this.base = { x0: hm.x0, x1: hm.x1, y0: hm.y0, y1: hm.y1 };
    this._applyView();
    MK.redraw();
    return this;
  };
  Plot.prototype._zoomAt = function (px, py, factor) {
    var T = this._T(), mx = T.ix(px), my = T.iy(py), b = this.base;
    var span = (b.x1 - b.x0) * factor;
    if (span < 1e-9 || span > 1e9) return;
    b.x0 = mx + (b.x0 - mx) * factor; b.x1 = mx + (b.x1 - mx) * factor;
    b.y0 = my + (b.y0 - my) * factor; b.y1 = my + (b.y1 - my) * factor;
    this._applyView();
    MK.redraw();
  };

  // ---------------------------------------------------------------- 交互
  Plot.prototype._bindPointer = function () {
    var self = this, c = this.canvas;
    var mode = null, start = null, moved = 0, dragEl = null, active = false;
    function pos(e) {
      var r = c.getBoundingClientRect();
      return [e.clientX - r.left, e.clientY - r.top];
    }
    function hitDrag(p, slack) {
      var best = null, bd = slack, T = self._T();
      for (var i = self.elements.length - 1; i >= 0; i--) {
        var e = self.elements[i];
        if (e.kind !== 'drag' || !e._visible()) continue;
        var d = Math.hypot(T.x(e.x) - p[0], T.y(e.y) - p[1]);
        if (d <= bd) { bd = d; best = e; }
      }
      return best;
    }
    c.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      var p = pos(e);
      active = true;
      start = p; moved = 0;
      dragEl = hitDrag(p, e.pointerType === 'touch' ? 26 : 14);
      if (dragEl) { mode = 'drag'; c.style.cursor = 'grabbing'; }
      else if (self.opts.pan) { mode = 'pan'; }
      else mode = 'click';
      try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      if (mode === 'drag') e.preventDefault();
    });
    c.addEventListener('pointermove', function (e) {
      var p = pos(e), T = self._T();
      if (mode === 'drag' && dragEl) {
        moved += 1;
        dragEl._moveTo(T.ix(p[0]), T.iy(p[1]), true);
        MK.redraw();
        return;
      }
      if (mode === 'pan' && start) {
        var dx = p[0] - start[0], dy = p[1] - start[1];
        moved += Math.abs(dx) + Math.abs(dy);
        if (moved > 3) {
          var b = self.base;
          b.x0 -= dx / T.kx; b.x1 -= dx / T.kx; b.y0 += dy / T.ky; b.y1 += dy / T.ky;
          self._applyView();
          start = p;
          c.style.cursor = 'move';
          MK.redraw();
        }
        return;
      }
      var over = hitDrag(p, 14);
      c.style.cursor = over ? 'grab' : (self._clicks.length ? 'crosshair' : 'default');
      self._hover = p;
      if (self._moves.length || self.opts.coords || self._hasTrace) {
        for (var i = 0; i < self._moves.length; i++) {
          try { self._moves[i](T.ix(p[0]), T.iy(p[1])); } catch (err) { MK.reportError(err, 'plot.onMove 回调'); }
        }
        MK.redraw();
      }
    });
    function finish(e) {
      var wasMode = mode, p = start;
      mode = null; dragEl = null; start = null;
      c.style.cursor = 'default';
      if ((wasMode === 'pan' || wasMode === 'click') && moved <= 3 && p && self._clicks.length && e.type === 'pointerup') {
        var T = self._T();
        for (var i = 0; i < self._clicks.length; i++) {
          try { self._clicks[i](T.ix(p[0]), T.iy(p[1])); } catch (err) { MK.reportError(err, 'plot.onClick 回调'); }
        }
        MK.redraw();
      }
    }
    c.addEventListener('pointerup', finish);
    c.addEventListener('pointercancel', finish);
    c.addEventListener('pointerleave', function () {
      if (!mode) { active = false; }
      self._hover = null;
      if (self.opts.coords || self._hasTrace) MK.redraw();
    });
    c.addEventListener('wheel', function (e) {
      if (!self.opts.zoom) return;
      // 避免抢走页面滚动：点过图（或按住 Ctrl）之后滚轮才缩放
      if (!active && !e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      var p = pos(e);
      self._zoomAt(p[0], p[1], Math.pow(1.0015, e.deltaY));
    }, { passive: false });
    c.addEventListener('dblclick', function () { if (self.opts.zoom || self.opts.pan) self.resetView(); });
  };

  Plot.prototype.onClick = function (fn) { this._clicks.push(fn); return this; };
  Plot.prototype.onMove = function (fn) { this._moves.push(fn); return this; };

  // ---------------------------------------------------------------- 标签（覆盖在画布上的 DOM，支持公式）
  var ANCHORS = {
    tr: [8, -8, '0', '-100%'], tl: [-8, -8, '-100%', '-100%'], br: [8, 8, '0', '0'], bl: [-8, 8, '-100%', '0'],
    t: [0, -10, '-50%', '-100%'], b: [0, 10, '-50%', '0'], l: [-10, 0, '-100%', '-50%'], r: [10, 0, '0', '-50%'],
    c: [0, 0, '-50%', '-50%']
  };
  var ANCHOR_ALIAS = { top: 't', bottom: 'b', left: 'l', right: 'r', center: 'c', 'top-right': 'tr', 'top-left': 'tl', 'bottom-right': 'br', 'bottom-left': 'bl' };

  Plot.prototype._label = function (key, html, px, py, o) {
    if (html === undefined || html === null || html === '') return;
    o = o || {};
    this._labelUsed[key] = true;
    var node = this._labels[key];
    html = String(html);
    if (!node) {
      node = this._labels[key] = MK._h('div', 'mk-plot-label');
      this.overlay.appendChild(node);
      node._html = null;
    }
    if (node._html !== html) {
      node._html = html;
      node.innerHTML = html;
      MK.typeset(node);
    }
    var a = ANCHORS[ANCHOR_ALIAS[o.pos] || o.pos] || ANCHORS.tr;
    var x = px + a[0] + (o.dx || 0), y = py + a[1] + (o.dy || 0);
    var hidden = !(isFinite(x) && isFinite(y)) || x < -40 || y < -30 || x > this.W + 40 || y > this.H + 30;
    node.style.display = hidden ? 'none' : '';
    if (hidden) return;
    node.style.left = x.toFixed(1) + 'px';
    node.style.top = y.toFixed(1) + 'px';
    node.style.transform = 'translate(' + a[2] + ',' + a[3] + ')';
    node.style.color = o.color || '';
    node.style.fontSize = o.size ? o.size + 'px' : '';
    node.classList.toggle('mk-plot-label-bg', o.bg !== false);
  };

  Plot.prototype._sweepLabels = function () {
    for (var k in this._labels) {
      if (!this._labelUsed[k]) { this.overlay.removeChild(this._labels[k]); delete this._labels[k]; }
    }
    this._labelUsed = {};
  };

  Plot.prototype._legend = function () {
    if (!this.opts.legend) { this.legendEl.style.display = 'none'; return; }
    var items = [];
    for (var i = 0; i < this.elements.length; i++) {
      var e = this.elements[i];
      if (!e._legend || !e._visible()) continue;
      var lab = val(e.o.label);
      if (lab === undefined || lab === null || lab === '') continue;
      items.push({ color: e._color(), dash: !!val(e.o.dash), label: String(lab), fill: e.kind === 'area' || e.kind === 'riemann' || e.kind === 'bars' });
    }
    var sig = JSON.stringify(items);
    if (sig === this._legendSig) return;
    this._legendSig = sig;
    if (!items.length) { this.legendEl.style.display = 'none'; return; }
    this.legendEl.style.display = '';
    var pos = typeof this.opts.legend === 'string' ? this.opts.legend : 'tr';
    this.legendEl.className = 'mk-plot-legend mk-legend-' + (ANCHOR_ALIAS[pos] || pos);
    this.legendEl.innerHTML = items.map(function (it) {
      var sw = it.fill
        ? '<span class="mk-swatch mk-swatch-fill" style="background:' + it.color + '"></span>'
        : '<span class="mk-swatch" style="border-top:2.5px ' + (it.dash ? 'dashed' : 'solid') + ' ' + it.color + '"></span>';
      return '<div class="mk-legend-item">' + sw + '<span>' + it.label + '</span></div>';
    }).join('');
    MK.typeset(this.legendEl);
  };

  // ---------------------------------------------------------------- 坐标网格
  Plot.prototype._ticks = function (T) {
    var v = T.view, out = { x: [], y: [], xs: 1, ys: 1 };
    var xs = niceStep(v.x1 - v.x0, T.W / 80), ys = niceStep(v.y1 - v.y0, T.H / 56);
    if (this.opts.equal) { xs = ys = Math.max(xs, ys); }
    var i, k;
    if (this.opts.xTicks === 'pi') {
      var den = 2, spanPi = (v.x1 - v.x0) / Math.PI, target = T.W / 80;
      var cands = [[1, 6], [1, 4], [1, 2], [1, 1], [2, 1], [5, 1], [10, 1]];
      var best = cands[cands.length - 1];
      for (i = 0; i < cands.length; i++) { if (spanPi / (cands[i][0] / cands[i][1]) <= target * 1.3) { best = cands[i]; break; } }
      den = best[1];
      var unit = Math.PI * best[0] / best[1];
      for (k = Math.ceil(v.x0 / unit - 1e-9); k * unit <= v.x1 + 1e-9; k++) out.x.push({ v: k * unit, label: piLabel(k * best[0], den) });
      xs = unit;
    } else if (Array.isArray(this.opts.xTicks)) {
      this.opts.xTicks.forEach(function (t) {
        if (typeof t === 'number') out.x.push({ v: t, label: num.fmt(t, 4) });
        else out.x.push({ v: t.v !== undefined ? t.v : t[0], label: t.label !== undefined ? t.label : t[1] });
      });
    } else {
      for (k = Math.ceil(v.x0 / xs - 1e-9); k * xs <= v.x1 + 1e-9; k++) out.x.push({ v: k * xs, label: tickLabel(k * xs, xs) });
    }
    if (Array.isArray(this.opts.yTicks)) {
      this.opts.yTicks.forEach(function (t) {
        if (typeof t === 'number') out.y.push({ v: t, label: num.fmt(t, 4) });
        else out.y.push({ v: t.v !== undefined ? t.v : t[0], label: t.label !== undefined ? t.label : t[1] });
      });
    } else {
      for (k = Math.ceil(v.y0 / ys - 1e-9); k * ys <= v.y1 + 1e-9; k++) out.y.push({ v: k * ys, label: tickLabel(k * ys, ys) });
    }
    out.xs = xs; out.ys = ys;
    return out;
  };

  Plot.prototype._drawFrame = function (ctx, T) {
    var o = this.opts, v = T.view, W = T.W, H = T.H, i;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    var tk = this._ticks(T);
    if (o.grid) {
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#eef0f3';
      ctx.beginPath();
      for (i = 0; i < tk.x.length; i++) { var gx = Math.round(T.x(tk.x[i].v)) + 0.5; ctx.moveTo(gx, 0); ctx.lineTo(gx, H); }
      for (i = 0; i < tk.y.length; i++) { var gy = Math.round(T.y(tk.y[i].v)) + 0.5; ctx.moveTo(0, gy); ctx.lineTo(W, gy); }
      ctx.stroke();
    }
    if (!o.axes) return;
    var ax = num.clamp(T.x(0), 0, W), ay = num.clamp(T.y(0), 0, H);
    var xIn = v.y0 <= 0 && v.y1 >= 0, yIn = v.x0 <= 0 && v.x1 >= 0;
    ctx.strokeStyle = '#4b5563';
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    if (xIn) { ctx.moveTo(0, Math.round(ay) + 0.5); ctx.lineTo(W, Math.round(ay) + 0.5); }
    if (yIn) { ctx.moveTo(Math.round(ax) + 0.5, 0); ctx.lineTo(Math.round(ax) + 0.5, H); }
    ctx.stroke();
    // 箭头
    ctx.fillStyle = '#4b5563';
    if (xIn) { ctx.beginPath(); ctx.moveTo(W, ay); ctx.lineTo(W - 9, ay - 4); ctx.lineTo(W - 9, ay + 4); ctx.fill(); }
    if (yIn) { ctx.beginPath(); ctx.moveTo(ax, 0); ctx.lineTo(ax - 4, 9); ctx.lineTo(ax + 4, 9); ctx.fill(); }
    if (o.ticks) {
      ctx.font = '11px ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillStyle = '#6b7280';
      ctx.strokeStyle = '#4b5563';
      ctx.lineWidth = 1;
      // x 轴刻度：贴着 x 轴，轴不在视野内时贴边
      var ly = ay + 14 > H - 2 ? ay - 6 : ay + 14;
      if (!xIn) ly = v.y0 > 0 ? H - 5 : 12;
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      for (i = 0; i < tk.x.length; i++) {
        var t = tk.x[i], px = T.x(t.v);
        if (px < 8 || px > W - 8) continue;
        if (t.label === '0' && yIn && xIn) continue;
        if (xIn) { ctx.beginPath(); ctx.moveTo(Math.round(px) + 0.5, ay - 3); ctx.lineTo(Math.round(px) + 0.5, ay + 3); ctx.stroke(); }
        ctx.fillText(t.label, px, ly);
      }
      var onLeft = ax - 6 < 26;
      ctx.textAlign = onLeft ? 'left' : 'right'; ctx.textBaseline = 'middle';
      var lx = onLeft ? ax + 6 : ax - 6;
      if (!yIn) { lx = v.x0 > 0 ? 4 : W - 4; ctx.textAlign = v.x0 > 0 ? 'left' : 'right'; }
      for (i = 0; i < tk.y.length; i++) {
        var ty = tk.y[i], py = T.y(ty.v);
        if (py < 8 || py > H - 8) continue;
        if (ty.label === '0' && yIn && xIn) continue;
        if (yIn) { ctx.beginPath(); ctx.moveTo(ax - 3, Math.round(py) + 0.5); ctx.lineTo(ax + 3, Math.round(py) + 0.5); ctx.stroke(); }
        ctx.fillText(ty.label, lx, py);
      }
      if (xIn && yIn) { ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic'; ctx.fillText('O', ax - 5, ay + 13); }
    }
    if (o.xLabel) this._label('__xl', o.xLabel, W - 6, xIn ? ay : H - 4, { pos: 'tl', bg: false, color: '#374151', dy: 2 });
    if (o.yLabel) this._label('__yl', o.yLabel, yIn ? ax : 4, 4, { pos: 'br', bg: false, color: '#374151' });
  };

  // ---------------------------------------------------------------- 绘制主循环
  Plot.prototype.draw = function () {
    if (!this.W || !this.H) { if (!this._resize()) return; }
    if (!this.W || !this.H) return;
    var ctx = this.ctx, T = this._T();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
    this._drawFrame(ctx, T);
    this._hasTrace = false;
    for (var i = 0; i < this.elements.length; i++) {
      var e = this.elements[i];
      e._ink = null;
      if (!e._visible()) continue;
      ctx.save();
      try { e._draw(ctx, T, this, i); }
      catch (err) { MK.reportError(err, '图' + (this.el.id ? ' #' + this.el.id : '') + ' 的 ' + e.kind + ' 元素'); }
      ctx.restore();
    }
    // 光标读数
    if (this.opts.coords && this._hover) {
      this.coordEl.style.display = '';
      this.coordEl.textContent = '(' + num.fmt(T.ix(this._hover[0]), 2) + ', ' + num.fmt(T.iy(this._hover[1]), 2) + ')';
    } else this.coordEl.style.display = 'none';
    this._sweepLabels();
    this._legend();
  };

  // ---------------------------------------------------------------- 元素基类
  var uid = 0;
  function Element(plot, kind, o) {
    this.plot = plot; this.kind = kind; this.o = o || {};
    this.id = 'e' + (++uid);
    this._index = plot.elements.length;
    this._hidden = false;
  }
  Element.prototype._visible = function () {
    if (this._hidden) return false;
    var v = this.o.visible;
    if (v === undefined) return true;
    try { return val(v) !== false; } catch (e) { MK.reportError(e, this.kind + ' 的 visible'); return false; }
  };
  Element.prototype._color = function () { return MK.color(val(this.o.color), this._index); };
  Element.prototype._stroke = function (ctx) {
    ctx.strokeStyle = this._color();
    ctx.lineWidth = val(this.o.width) || 2;
    ctx.setLineDash(dashOf(val(this.o.dash)));
    var op = val(this.o.opacity);
    ctx.globalAlpha = op === undefined ? 1 : op;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  };
  Element.prototype.set = function (o) { for (var k in o) this.o[k] = o[k]; MK.redraw(); return this; };
  Element.prototype.hide = function () { this._hidden = true; MK.redraw(); return this; };
  Element.prototype.show = function () { this._hidden = false; MK.redraw(); return this; };
  Element.prototype.toggle = function (on) { this._hidden = on === undefined ? !this._hidden : !on; MK.redraw(); return this; };
  Element.prototype.remove = function () {
    var i = this.plot.elements.indexOf(this);
    if (i >= 0) this.plot.elements.splice(i, 1);
    MK.redraw();
  };

  Plot.prototype._add = function (kind, o, draw, extra) {
    var e = new Element(this, kind, o);
    e._draw = draw;
    if (extra) for (var k in extra) e[k] = extra[k];
    this.elements.push(e);
    MK.redraw();
    return e;
  };
  Plot.prototype.clear = function () { this.elements = []; MK.redraw(); return this; };

  // ---------------------------------------------------------------- 曲线采样
  // 返回若干段折线（像素坐标），在间断点 / 极点处自动断开
  function sampleCurve(f, a, b, n, T, stats) {
    var H = T.H, segs = [], cur = [], prev = null;
    var LIM = 4 * H + 2000;
    var clampY = function (py) { return py > LIM ? LIM : (py < -LIM ? -LIM : py); };
    var jumpPx = Math.max(24, H / 6);
    function push(x, y) {
      var py = T.y(y);
      stats.finite++;
      if (y < stats.ymin) stats.ymin = y;
      if (y > stats.ymax) stats.ymax = y;
      if (py >= 0 && py <= H) stats.inView++;
      cur.push([T.x(x), clampY(py)]);
    }
    function brk() { if (cur.length) { segs.push(cur); cur = []; } }
    for (var i = 0; i <= n; i++) {
      var x = a + (b - a) * i / n, y;
      y = f(x);
      if (typeof y !== 'number' || !isFinite(y)) { brk(); prev = null; continue; }
      if (prev) {
        var d = Math.abs(T.y(y) - T.y(prev[1]));
        if (d > jumpPx) {
          // 二分逼近：若落差不随区间缩小而缩小，则是跳跃间断 / 极点
          var xl = prev[0], yl = prev[1], xr = x, yr = y, bad = false;
          for (var k = 0; k < 14; k++) {
            var xm = (xl + xr) / 2, ym = f(xm);
            if (typeof ym !== 'number' || !isFinite(ym)) { bad = true; break; }
            if (Math.abs(ym - yl) > Math.abs(yr - ym)) { xr = xm; yr = ym; } else { xl = xm; yl = ym; }
          }
          var d2 = Math.abs(T.y(yr) - T.y(yl));
          if (bad || d2 > 0.4 * d) {
            if (!bad) push(xl, yl);
            brk();
            if (!bad) push(xr, yr);
          }
        }
      }
      push(x, y);
      prev = [x, y];
    }
    brk();
    return segs;
  }

  function strokeSegs(ctx, segs) {
    ctx.beginPath();
    for (var s = 0; s < segs.length; s++) {
      var seg = segs[s];
      if (seg.length === 1) { ctx.moveTo(seg[0][0] - 0.5, seg[0][1]); ctx.lineTo(seg[0][0] + 0.5, seg[0][1]); continue; }
      ctx.moveTo(seg[0][0], seg[0][1]);
      for (var i = 1; i < seg.length; i++) ctx.lineTo(seg[i][0], seg[i][1]);
    }
    ctx.stroke();
  }

  function fnOf(f, what) {
    if (isFn(f)) return f;
    if (typeof f === 'string') return MK.parse(f);
    if (f && isFn(f.f)) return function (x) { return f.f(x); };
    throw new Error(what + ' 的第一个参数必须是函数，例如 x => Math.sin(x)');
  }

  // ---------------------------------------------------------------- 函数图像 y = f(x)
  /** p.fn(x => ..., {color, width, dash, domain:[a,b], label, samples, trace}) */
  Plot.prototype.fn = function (f, o) {
    o = o || {};
    var isInput = f && !isFn(f) && typeof f === 'object';
    var g = fnOf(f, 'plot.fn');
    return this._add('fn', o, function (ctx, T, plot) {
      var v = T.view, dom = val(o.domain), a = v.x0, b = v.x1;
      if (dom) { a = Math.max(a, dom[0]); b = Math.min(b, dom[1]); }
      var stats = this._ink = { finite: 0, inView: 0, ymin: Infinity, ymax: -Infinity, a: a, b: b };
      if (!(b > a)) return;
      var n = o.samples || Math.round(num.clamp(T.W * 1.5, 300, 2400) * Math.min(1, (b - a) / (v.x1 - v.x0)) + 60);
      var ff = isInput ? f.f : g;
      var segs = sampleCurve(ff, a, b, n, T, stats);
      this._stroke(ctx);
      strokeSegs(ctx, segs);
      if (o.trace && plot._hover) {
        plot._hasTrace = true;
        var x = T.ix(plot._hover[0]);
        if (x >= a && x <= b) {
          var y = ff(x);
          if (isFinite(y)) {
            ctx.setLineDash([]); ctx.globalAlpha = 1;
            ctx.fillStyle = this._color();
            ctx.beginPath(); ctx.arc(T.x(x), T.y(y), 4.5, 0, TAU); ctx.fill();
            plot._label(this.id + ':tr', '(' + num.fmt(x, 2) + ', ' + num.fmt(y, 3) + ')', T.x(x), T.y(y), { pos: 'tr', color: this._color() });
          }
        }
      } else if (o.trace) plot._hasTrace = true;
    }, { _legend: true, _fn: g });
  };

  /** 切线：p.tangent(f, x0, {color, dash, length}) —— x0 可以是函数（跟随滑块）。 */
  Plot.prototype.tangent = function (f, x0, o) {
    o = o || {};
    var g = fnOf(f, 'plot.tangent');
    return this._add('tangent', o, function (ctx, T) {
      var x = val(x0), y = g(x), k = o.slope !== undefined ? val(o.slope) : num.deriv(g, x);
      if (!isFinite(y) || !isFinite(k)) return;
      var v = T.view, a = v.x0, b = v.x1, len = val(o.length);
      if (len) { var dx = len / 2 / Math.sqrt(1 + k * k); a = x - dx; b = x + dx; }
      this._stroke(ctx);
      ctx.beginPath(); ctx.moveTo(T.x(a), T.y(y + k * (a - x))); ctx.lineTo(T.x(b), T.y(y + k * (b - x))); ctx.stroke();
    }, { _legend: true });
  };

  // ---------------------------------------------------------------- 参数曲线
  /** p.parametric(t => [x(t), y(t)], {t:[a,b], samples, color, ...}) */
  Plot.prototype.parametric = function (f, o) {
    o = o || {};
    if (!isFn(f)) throw new Error('plot.parametric 的第一个参数必须是函数 t => [x, y]');
    return this._add('parametric', o, function (ctx, T) {
      var tr = val(o.t) || [0, TAU], n = o.samples || 500;
      var stats = this._ink = { finite: 0, inView: 0 };
      var segs = [], cur = [];
      for (var i = 0; i <= n; i++) {
        var t = tr[0] + (tr[1] - tr[0]) * i / n, p = f(t);
        if (!isPt(p)) { if (cur.length) { segs.push(cur); cur = []; } continue; }
        var px = T.x(p[0]), py = T.y(p[1]);
        stats.finite++;
        if (px >= 0 && px <= T.W && py >= 0 && py <= T.H) stats.inView++;
        cur.push([num.clamp(px, -1e5, 1e5), num.clamp(py, -1e5, 1e5)]);
      }
      if (cur.length) segs.push(cur);
      this._stroke(ctx);
      if (val(o.fill)) {
        ctx.fillStyle = MK.color(val(o.fill));
        var fo = val(o.fillOpacity);
        var ga = ctx.globalAlpha;
        ctx.globalAlpha = fo === undefined ? 0.18 : fo;
        ctx.beginPath();
        segs.forEach(function (seg) { seg.forEach(function (q, j) { if (j) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); }); });
        ctx.closePath(); ctx.fill();
        ctx.globalAlpha = ga;
      }
      strokeSegs(ctx, segs);
    }, { _legend: true });
  };

  /** 极坐标曲线 r = f(θ)：p.polar(th => 1 + Math.cos(th), {t:[0, 2π]}) */
  Plot.prototype.polar = function (f, o) {
    if (!isFn(f)) throw new Error('plot.polar 的第一个参数必须是函数 θ => r');
    return this.parametric(function (t) { var r = f(t); return [r * Math.cos(t), r * Math.sin(t)]; }, o);
  };

  // ---------------------------------------------------------------- 隐式曲线 / 等高线（marching squares）
  function marching(F, T, res, levels, each) {
    var W = T.W, H = T.H, cols = Math.max(8, res), rows = Math.max(6, Math.round(res * H / W));
    var dx = W / cols, dy = H / rows, g = new Float64Array((cols + 1) * (rows + 1));
    var i, j;
    for (j = 0; j <= rows; j++) {
      var y = T.iy(j * dy);
      for (i = 0; i <= cols; i++) {
        var z = F(T.ix(i * dx), y);
        g[j * (cols + 1) + i] = typeof z === 'number' ? z : NaN;
      }
    }
    for (var li = 0; li < levels.length; li++) {
      var L = levels[li], segs = [];
      for (j = 0; j < rows; j++) {
        for (i = 0; i < cols; i++) {
          var a = g[j * (cols + 1) + i] - L, b = g[j * (cols + 1) + i + 1] - L;
          var c = g[(j + 1) * (cols + 1) + i + 1] - L, d = g[(j + 1) * (cols + 1) + i] - L;
          if (!isFinite(a) || !isFinite(b) || !isFinite(c) || !isFinite(d)) continue;
          var idx = (a > 0 ? 8 : 0) | (b > 0 ? 4 : 0) | (c > 0 ? 2 : 0) | (d > 0 ? 1 : 0);
          if (idx === 0 || idx === 15) continue;
          // 跨越极点的假变号（如 1/x）：两侧数值都很大时跳过
          var mx = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
          var mn = Math.min(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
          if (mn > 1e3 && mx > 1e3) continue;
          var x0 = i * dx, y0 = j * dy;
          var top = [x0 + dx * (a / (a - b)), y0], right = [x0 + dx, y0 + dy * (b / (b - c))];
          var bot = [x0 + dx * (d / (d - c)), y0 + dy], left = [x0, y0 + dy * (a / (a - d))];
          switch (idx) {
            case 1: case 14: segs.push(left, bot); break;
            case 2: case 13: segs.push(bot, right); break;
            case 3: case 12: segs.push(left, right); break;
            case 4: case 11: segs.push(top, right); break;
            case 6: case 9: segs.push(top, bot); break;
            case 7: case 8: segs.push(left, top); break;
            case 5: segs.push(left, top, bot, right); break;
            case 10: segs.push(left, bot, top, right); break;
          }
        }
      }
      each(L, segs, li);
    }
  }

  /** 隐式曲线 F(x,y)=0：p.implicit((x,y) => x*x + y*y - 1, {color, res}) */
  Plot.prototype.implicit = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.implicit 的第一个参数必须是函数 (x, y) => 数值');
    return this._add('implicit', o, function (ctx, T) {
      var self = this, stats = this._ink = { finite: 1, inView: 0 };
      this._stroke(ctx);
      marching(F, T, o.res || 110, [val(o.level) || 0], function (L, segs) {
        stats.inView += segs.length;
        ctx.beginPath();
        for (var i = 0; i < segs.length; i += 2) { ctx.moveTo(segs[i][0], segs[i][1]); ctx.lineTo(segs[i + 1][0], segs[i + 1][1]); }
        ctx.stroke();
      });
    }, { _legend: true });
  };

  /** 等高线：p.contours((x,y) => ..., {levels:[-1,0,1] 或 个数, color 或 colormap:true}) */
  Plot.prototype.contours = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.contours 的第一个参数必须是函数 (x, y) => 数值');
    return this._add('contours', o, function (ctx, T) {
      var levels = val(o.levels), stats = this._ink = { finite: 1, inView: 0 };
      if (!Array.isArray(levels)) {
        // 自动取等高值：在视野内粗采样估计范围
        var n = typeof levels === 'number' ? levels : 10, lo = Infinity, hi = -Infinity;
        for (var i = 0; i <= 24; i++) for (var j = 0; j <= 24; j++) {
          var z = F(T.ix(T.W * i / 24), T.iy(T.H * j / 24));
          if (isFinite(z)) { lo = Math.min(lo, z); hi = Math.max(hi, z); }
        }
        levels = [];
        if (hi > lo) for (var k = 1; k <= n; k++) levels.push(lo + (hi - lo) * k / (n + 1));
      }
      this._stroke(ctx);
      var useMap = o.colormap !== false && o.color === undefined;
      var self = this;
      marching(F, T, o.res || 90, levels, function (L, segs, li) {
        stats.inView += segs.length;
        if (useMap) { var c = cmap(viridis, levels.length > 1 ? li / (levels.length - 1) : 0.5); ctx.strokeStyle = 'rgb(' + (c[0] | 0) + ',' + (c[1] | 0) + ',' + (c[2] | 0) + ')'; }
        ctx.beginPath();
        for (var s = 0; s < segs.length; s += 2) { ctx.moveTo(segs[s][0], segs[s][1]); ctx.lineTo(segs[s + 1][0], segs[s + 1][1]); }
        ctx.stroke();
        if (o.labels && segs.length) {
          var m = segs[Math.floor(segs.length / 2) & ~1];
          self.plot._label(self.id + ':c' + li, num.fmt(L, 2), m[0], m[1], { pos: 'c', size: 10, color: ctx.strokeStyle });
        }
      });
    }, { _legend: false });
  };

  /** 不等式区域：p.region((x,y) => x*x + y*y < 1, {color, opacity}) */
  Plot.prototype.region = function (pred, o) {
    o = o || {};
    if (!isFn(pred)) throw new Error('plot.region 的第一个参数必须是函数 (x, y) => true/false');
    return this._add('region', o, function (ctx, T) {
      var res = o.res || 160, cols = res, rows = Math.max(4, Math.round(res * T.H / T.W));
      var dx = T.W / cols, dy = T.H / rows, hit = 0;
      ctx.fillStyle = this._color();
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 0.22 : op;
      ctx.beginPath();
      for (var j = 0; j < rows; j++) {
        var y = T.iy((j + 0.5) * dy), runStart = -1;
        for (var i = 0; i <= cols; i++) {
          var inside = i < cols && !!pred(T.ix((i + 0.5) * dx), y);
          if (inside && runStart < 0) runStart = i;
          else if (!inside && runStart >= 0) { ctx.rect(runStart * dx, j * dy, (i - runStart) * dx + 0.5, dy + 0.5); hit++; runStart = -1; }
        }
      }
      ctx.fill();
      this._ink = { finite: 1, inView: hit };
    }, { _legend: false });
  };

  // ---------------------------------------------------------------- 热力图 / 复变函数定义域着色
  function raster(plot, T, res, pixel) {
    var cols = Math.max(16, Math.min(res, T.W)), rows = Math.max(12, Math.round(cols * T.H / T.W));
    var off = plot._raster;
    if (!off) off = plot._raster = doc.createElement('canvas');
    if (off.width !== cols || off.height !== rows) { off.width = cols; off.height = rows; }
    var c2 = off.getContext('2d'), img = c2.createImageData(cols, rows), d = img.data, p = 0;
    for (var j = 0; j < rows; j++) {
      var y = T.iy((j + 0.5) * T.H / rows);
      for (var i = 0; i < cols; i++) {
        var rgb = pixel(T.ix((i + 0.5) * T.W / cols), y);
        if (rgb) { d[p] = rgb[0]; d[p + 1] = rgb[1]; d[p + 2] = rgb[2]; d[p + 3] = rgb[3] === undefined ? 255 : rgb[3]; }
        p += 4;
      }
    }
    c2.putImageData(img, 0, 0);
    return off;
  }

  /** 热力图：p.heatmap((x,y) => 数值, {range:[lo,hi], colormap:'viridis'|'coolwarm', opacity, res}) */
  Plot.prototype.heatmap = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.heatmap 的第一个参数必须是函数 (x, y) => 数值');
    return this._add('heatmap', o, function (ctx, T, plot) {
      var range = val(o.range), stops = o.colormap === 'coolwarm' ? coolwarm : viridis;
      if (!range) {
        var lo = Infinity, hi = -Infinity;
        for (var i = 0; i <= 30; i++) for (var j = 0; j <= 30; j++) {
          var z = F(T.ix(T.W * i / 30), T.iy(T.H * j / 30));
          if (isFinite(z)) { lo = Math.min(lo, z); hi = Math.max(hi, z); }
        }
        range = hi > lo ? [lo, hi] : [0, 1];
      }
      var off = raster(plot, T, o.res || 180, function (x, y) {
        var z = F(x, y);
        if (!isFinite(z)) return [255, 255, 255, 0];
        return cmap(stops, (z - range[0]) / (range[1] - range[0]));
      });
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 0.85 : op;
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(off, 0, 0, T.W, T.H);
      this._ink = { finite: 1, inView: 1 };
    }, { _legend: false });
  };

  /** 复变函数的定义域着色：p.domainColoring(z => w)，z 与 w 都是 [re, im]（配合 MK.C 使用）。
   *  色相表示辐角，明暗的周期条纹表示模长的对数。 */
  Plot.prototype.domainColoring = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.domainColoring 的第一个参数必须是函数 z => w（z、w 都是 [re, im]）');
    return this._add('domainColoring', o, function (ctx, T, plot) {
      var off = raster(plot, T, o.res || 220, function (x, y) {
        var w = F([x, y]);
        if (!w || !isFinite(w[0]) || !isFinite(w[1])) return [255, 255, 255, 255];
        var arg = Math.atan2(w[1], w[0]), mod = Math.hypot(w[0], w[1]);
        var hue = (arg / TAU + 1) % 1;
        var lg = mod > 0 ? Math.log2(mod) : -50;
        var frac = lg - Math.floor(lg);
        var light = 0.42 + 0.2 * frac;
        if (mod === 0) light = 0;
        return hsl2rgb(hue, 0.85, light);
      });
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 1 : op;
      ctx.drawImage(off, 0, 0, T.W, T.H);
      this._ink = { finite: 1, inView: 1 };
    }, { _legend: false });
  };

  // ---------------------------------------------------------------- 点
  function drawDot(ctx, px, py, r, col, open) {
    ctx.beginPath(); ctx.arc(px, py, r, 0, TAU);
    if (open) { ctx.fillStyle = '#fff'; ctx.fill(); ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.setLineDash([]); ctx.stroke(); }
    else { ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.setLineDash([]); ctx.stroke(); }
  }

  /** p.point([x,y] 或 () => [x,y], {color, r, open, label, labelPos}) */
  Plot.prototype.point = function (pos, o) {
    o = o || {};
    return this._add('point', o, function (ctx, T, plot) {
      var p = val(pos);
      this._ink = { finite: 0, inView: 0, pos: p };
      if (!isPt(p)) return;
      var px = T.x(p[0]), py = T.y(p[1]);
      this._ink.finite = 1;
      if (px >= -2 && px <= T.W + 2 && py >= -2 && py <= T.H + 2) this._ink.inView = 1;
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 1 : op;
      drawDot(ctx, px, py, val(o.r) || 5, this._color(), val(o.open));
      plot._label(this.id, val(o.label), px, py, { pos: val(o.labelPos) || 'tr', color: o.labelColor || this._color() });
    });
  };

  /** 一组点（数列、散点）：p.points([[x,y],...] 或 () => [...], {color, r, connect, open}) */
  Plot.prototype.points = function (list, o) {
    o = o || {};
    return this._add('points', o, function (ctx, T) {
      var pts = val(list) || [], col = this._color(), r = val(o.r) || 3.5, stats = this._ink = { finite: 0, inView: 0 };
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 1 : op;
      if (val(o.connect)) {
        ctx.strokeStyle = col; ctx.lineWidth = val(o.width) || 1.2; ctx.setLineDash(dashOf(val(o.dash)));
        ctx.beginPath();
        var started = false;
        for (var i = 0; i < pts.length; i++) {
          if (!isPt(pts[i])) { started = false; continue; }
          if (started) ctx.lineTo(T.x(pts[i][0]), T.y(pts[i][1])); else { ctx.moveTo(T.x(pts[i][0]), T.y(pts[i][1])); started = true; }
        }
        ctx.stroke();
      }
      var open = val(o.open);
      for (var j = 0; j < pts.length; j++) {
        if (!isPt(pts[j])) continue;
        var px = T.x(pts[j][0]), py = T.y(pts[j][1]);
        stats.finite++;
        if (px < -5 || px > T.W + 5 || py < -5 || py > T.H + 5) continue;
        stats.inView++;
        if (r <= 2.2 && !open) { ctx.fillStyle = col; ctx.fillRect(px - r, py - r, 2 * r, 2 * r); }
        else drawDot(ctx, px, py, r, col, open);
      }
    }, { _legend: true });
  };

  /** 数列：p.sequence(n => a_n, {n:[1, 60], color, r, connect}) */
  Plot.prototype.sequence = function (a, o) {
    o = o || {};
    if (!isFn(a)) throw new Error('plot.sequence 的第一个参数必须是函数 n => a_n');
    return this.points(function () {
      var r = val(o.n) || [1, 50], out = [];
      for (var n = Math.ceil(r[0]); n <= r[1]; n++) out.push([n, a(n)]);
      return out;
    }, o);
  };

  /** 可拖动的点：const P = p.drag([1, 2], {color, label, snap, axis:'x'|'y', on: f, constrain:(x,y)=>[x,y], limit:{x:[a,b],y:[c,d]}, onDrag})
   *  之后用 P.x / P.y / P.pos 读取当前位置；P.moveTo(x, y) 可用代码移动。 */
  Plot.prototype.drag = function (pos, o) {
    o = o || {};
    var init = val(pos);
    if (!isPt(init)) throw new Error('plot.drag 的初始位置必须是 [x, y]');
    var curve = o.on ? fnOf(o.on, 'plot.drag 的 on') : null;
    var e = this._add('drag', o, function (ctx, T, plot) {
      // 约束可能依赖其它控件（例如约束在随滑块变化的曲线上），每次重绘都重新套用
      if (curve || o.constrain) this._moveTo(this.x, this.y, false, true);
      var px = T.x(this.x), py = T.y(this.y), col = this._color();
      this._ink = { finite: isFinite(px) && isFinite(py) ? 1 : 0, inView: px >= 0 && px <= T.W && py >= 0 && py <= T.H ? 1 : 0, pos: [this.x, this.y] };
      ctx.beginPath(); ctx.arc(px, py, 11, 0, TAU);
      ctx.fillStyle = rgba(col, 0.18) || 'rgba(0,0,0,0.1)'; ctx.fill();
      drawDot(ctx, px, py, val(o.r) || 6, col, false);
      plot._label(this.id, val(o.label), px, py, { pos: val(o.labelPos) || 'tr', color: col });
    });
    e.x = init[0]; e.y = init[1];
    e._moveTo = function (x, y, fromUser, quiet) {
      if (!isFinite(x) || !isFinite(y)) return;
      var snap = val(o.snap);
      if (snap) { x = Math.round(x / snap) * snap; y = Math.round(y / snap) * snap; }
      if (o.axis === 'x') y = e.y;
      if (o.axis === 'y') x = e.x;
      var lim = val(o.limit);
      if (lim) {
        if (lim.x) x = num.clamp(x, lim.x[0], lim.x[1]);
        if (lim.y) y = num.clamp(y, lim.y[0], lim.y[1]);
      }
      if (curve) { var cy = curve(x); if (isFinite(cy)) y = cy; else return; }
      if (isFn(o.constrain)) {
        var q = o.constrain(x, y);
        if (isPt(q)) { x = q[0]; y = q[1]; }
      }
      var changed = x !== e.x || y !== e.y;
      e.x = x; e.y = y;
      if (changed && fromUser && isFn(o.onDrag)) {
        try { o.onDrag(x, y); } catch (err) { MK.reportError(err, '拖动点的 onDrag'); }
      }
      if (!quiet) MK.redraw();
    };
    e.moveTo = function (x, y) { e._moveTo(x, y, false); return e; };
    Object.defineProperty(e, 'pos', { get: function () { return [e.x, e.y]; }, set: function (p) { e._moveTo(p[0], p[1], false); } });
    e._moveTo(e.x, e.y, false, true);
    // 自检时把点拖到几个位置试试
    var plot = this;
    MK._controls.push({
      type: 'drag', label: '拖动点' + (typeof o.label === 'string' ? ' ' + o.label : ''),
      _probeValues: function () {
        var v = plot.view, ox = e.x, oy = e.y;
        return [[(v.x0 + v.x1) / 2, (v.y0 + v.y1) / 2], [v.x0 + (v.x1 - v.x0) * 0.2, v.y0 + (v.y1 - v.y0) * 0.75],
          [v.x0 + (v.x1 - v.x0) * 0.85, v.y0 + (v.y1 - v.y0) * 0.3], [0, 0], [ox, oy]];
      },
      _set: function (p) { e._moveTo(p[0], p[1], true, true); }
    });
    return e;
  };

  // ---------------------------------------------------------------- 线
  function lineThrough(ctx, T, a, b) {
    // 过 a、b 两点的直线，延伸到视野之外
    var dx = b[0] - a[0], dy = b[1] - a[1];
    if (dx === 0 && dy === 0) return false;
    var v = T.view, span = Math.hypot(v.x1 - v.x0, v.y1 - v.y0) * 4;
    var len = Math.hypot(dx, dy), ux = dx / len, uy = dy / len;
    var cx = (v.x0 + v.x1) / 2, cy = (v.y0 + v.y1) / 2;
    var t0 = (cx - a[0]) * ux + (cy - a[1]) * uy;
    ctx.beginPath();
    ctx.moveTo(T.x(a[0] + ux * (t0 - span)), T.y(a[1] + uy * (t0 - span)));
    ctx.lineTo(T.x(a[0] + ux * (t0 + span)), T.y(a[1] + uy * (t0 + span)));
    ctx.stroke();
    return true;
  }

  /** 线段：p.segment(a, b, {color, width, dash, label}) */
  Plot.prototype.segment = function (a, b, o) {
    o = o || {};
    return this._add('segment', o, function (ctx, T, plot) {
      var p = val(a), q = val(b);
      if (!isPt(p) || !isPt(q)) return;
      this._stroke(ctx);
      ctx.beginPath(); ctx.moveTo(T.x(p[0]), T.y(p[1])); ctx.lineTo(T.x(q[0]), T.y(q[1])); ctx.stroke();
      plot._label(this.id, val(o.label), (T.x(p[0]) + T.x(q[0])) / 2, (T.y(p[1]) + T.y(q[1])) / 2, { pos: val(o.labelPos) || 't', color: this._color() });
    });
  };

  /** 直线（两端无限延伸）：p.line(a, b, opts)；或 p.line({slope:k, through:[x,y]}, opts)；或 p.line({k:.., b:..}) */
  Plot.prototype.line = function (a, b, o) {
    if (a && !Array.isArray(a) && !isFn(a) && typeof a === 'object') { o = b; var spec = a; a = function () { var t = val(spec.through) || [0, val(spec.b) || 0]; return t; }; b = function () { var t = val(spec.through) || [0, val(spec.b) || 0]; var k = val(spec.slope !== undefined ? spec.slope : spec.k); return isFinite(k) ? [t[0] + 1, t[1] + k] : [t[0], t[1] + 1]; }; }
    o = o || {};
    return this._add('line', o, function (ctx, T) {
      var p = val(a), q = val(b);
      if (!isPt(p) || !isPt(q)) return;
      this._stroke(ctx);
      lineThrough(ctx, T, p, q);
    }, { _legend: true });
  };

  /** 竖线 x = c：p.vline(c 或 () => c, {color, dash, label}) */
  Plot.prototype.vline = function (x, o) {
    o = o || {};
    return this._add('vline', o, function (ctx, T, plot) {
      var c = val(x);
      if (!isFinite(c)) return;
      var px = T.x(c), r = val(o.range), y0 = 0, y1 = T.H;
      if (r) { y0 = T.y(r[1]); y1 = T.y(r[0]); }
      this._stroke(ctx);
      ctx.beginPath(); ctx.moveTo(px, y0); ctx.lineTo(px, y1); ctx.stroke();
      plot._label(this.id, val(o.label), px, Math.max(y0, 0) + 4, { pos: val(o.labelPos) || 'br', color: this._color() });
    });
  };

  /** 横线 y = c */
  Plot.prototype.hline = function (y, o) {
    o = o || {};
    return this._add('hline', o, function (ctx, T, plot) {
      var c = val(y);
      if (!isFinite(c)) return;
      var py = T.y(c), r = val(o.range), x0 = 0, x1 = T.W;
      if (r) { x0 = T.x(r[0]); x1 = T.x(r[1]); }
      this._stroke(ctx);
      ctx.beginPath(); ctx.moveTo(x0, py); ctx.lineTo(x1, py); ctx.stroke();
      plot._label(this.id, val(o.label), Math.min(x1, T.W) - 4, py, { pos: val(o.labelPos) || 'tl', color: this._color() });
    });
  };

  /** 向量 / 箭头：p.arrow(from, to, {color, width, label}) */
  Plot.prototype.arrow = function (a, b, o) {
    o = o || {};
    return this._add('arrow', o, function (ctx, T, plot) {
      var p = val(a), q = val(b);
      if (!isPt(p) || !isPt(q)) return;
      var x0 = T.x(p[0]), y0 = T.y(p[1]), x1 = T.x(q[0]), y1 = T.y(q[1]);
      var len = Math.hypot(x1 - x0, y1 - y0);
      this._stroke(ctx);
      var w = ctx.lineWidth, head = Math.min(val(o.head) || (7 + w * 2), Math.max(3, len * 0.5));
      if (len < 0.5) { drawDot(ctx, x0, y0, 2.5, this._color(), false); return; }
      var ux = (x1 - x0) / len, uy = (y1 - y0) / len;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1 - ux * head * 0.8, y1 - uy * head * 0.8); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = this._color();
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - ux * head - uy * head * 0.42, y1 - uy * head + ux * head * 0.42);
      ctx.lineTo(x1 - ux * head + uy * head * 0.42, y1 - uy * head - ux * head * 0.42);
      ctx.closePath(); ctx.fill();
      var lp = val(o.labelPos);
      if (lp === 'mid') plot._label(this.id, val(o.label), (x0 + x1) / 2, (y0 + y1) / 2, { pos: 't', color: this._color() });
      else plot._label(this.id, val(o.label), x1, y1, { pos: lp || (ux >= 0 ? (uy <= 0 ? 'tr' : 'br') : (uy <= 0 ? 'tl' : 'bl')), color: this._color() });
    });
  };
  Plot.prototype.vector = function (v, o) {
    o = o || {};
    var from = o.from || [0, 0];
    return this.arrow(from, function () { var f = val(from), w = val(v); return isPt(f) && isPt(w) ? [f[0] + w[0], f[1] + w[1]] : null; }, o);
  };

  /** 折线：p.polyline([[x,y],...] 或 () => [...], {color, width, dash, closed}) */
  Plot.prototype.polyline = function (list, o) {
    o = o || {};
    return this._add('polyline', o, function (ctx, T) {
      var pts = val(list) || [], started = false, n = 0, inV = 0;
      this._stroke(ctx);
      ctx.beginPath();
      for (var i = 0; i < pts.length; i++) {
        if (!isPt(pts[i])) { started = false; continue; }
        var px = num.clamp(T.x(pts[i][0]), -1e5, 1e5), py = num.clamp(T.y(pts[i][1]), -1e5, 1e5);
        n++;
        if (px >= 0 && px <= T.W && py >= 0 && py <= T.H) inV++;
        if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
      }
      if (val(o.closed)) ctx.closePath();
      ctx.stroke();
      this._ink = { finite: n, inView: inV };
    }, { _legend: true });
  };

  /** 多边形（可填充）：p.polygon(points, {color, fill, opacity, stroke:false}) */
  Plot.prototype.polygon = function (list, o) {
    o = o || {};
    return this._add('polygon', o, function (ctx, T) {
      var pts = (val(list) || []).filter(isPt);
      if (pts.length < 2) return;
      ctx.beginPath();
      pts.forEach(function (p, i) { if (i) ctx.lineTo(T.x(p[0]), T.y(p[1])); else ctx.moveTo(T.x(p[0]), T.y(p[1])); });
      ctx.closePath();
      var col = this._color(), fill = val(o.fill);
      if (fill !== false) {
        var op = val(o.opacity);
        ctx.globalAlpha = op === undefined ? 0.2 : op;
        ctx.fillStyle = MK.color(fill === true || fill === undefined ? col : fill);
        ctx.fill();
      }
      if (val(o.stroke) !== false) { this._stroke(ctx); ctx.globalAlpha = 1; ctx.stroke(); }
    });
  };

  function drawRects(ctx, T, rects, col, fillOp, stroke) {
    var fillStyle = rgba(col, fillOp);
    for (var i = 0; i < rects.length; i++) {
      var r = rects[i];
      if (!r || !isFinite(r[0]) || !isFinite(r[1]) || !isFinite(r[2]) || !isFinite(r[3])) continue;
      var x0 = T.x(Math.min(r[0], r[2])), x1 = T.x(Math.max(r[0], r[2]));
      var y0 = T.y(Math.max(r[1], r[3])), y1 = T.y(Math.min(r[1], r[3]));
      var c = r[4] ? MK.color(r[4]) : null;
      ctx.fillStyle = c ? (rgba(c, fillOp) || c) : (fillStyle || col);
      if (!fillStyle && !c) ctx.globalAlpha = fillOp;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.globalAlpha = 1;
      if (stroke) { ctx.strokeStyle = c || col; ctx.lineWidth = 1; ctx.setLineDash([]); ctx.strokeRect(x0 + 0.5, y0 + 0.5, Math.max(0, x1 - x0 - 1), Math.max(0, y1 - y0 - 1)); }
    }
  }

  /** 矩形：p.rect([x0, y0], [x1, y1], {color, opacity}) */
  Plot.prototype.rect = function (a, b, o) {
    o = o || {};
    return this._add('rect', o, function (ctx, T) {
      var p = val(a), q = val(b);
      if (!isPt(p) || !isPt(q)) return;
      var op = val(o.opacity);
      drawRects(ctx, T, [[p[0], p[1], q[0], q[1]]], this._color(), op === undefined ? 0.2 : op, val(o.stroke) !== false);
    });
  };

  /** 一批矩形：p.rects(() => [[x0,y0,x1,y1], ...], {color, opacity}) */
  Plot.prototype.rects = function (list, o) {
    o = o || {};
    return this._add('rects', o, function (ctx, T) {
      var op = val(o.opacity), rs = val(list) || [];
      drawRects(ctx, T, rs, this._color(), op === undefined ? 0.25 : op, val(o.stroke) !== false);
      this._ink = { finite: rs.length, inView: rs.length };
    }, { _legend: true });
  };

  /** 柱状图（概率分布、直方图）：p.bars(() => [{x, h, w}] 或 [[x, h], ...], {width, color})
   *  也可以直接传 MK.num.hist(...) 的结果（会用 density 作为高度）。 */
  Plot.prototype.bars = function (list, o) {
    o = o || {};
    return this._add('bars', o, function (ctx, T) {
      var items = val(list) || [], w = val(o.width), rs = [];
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (Array.isArray(it)) rs.push([it[0] - (w || 0.8) / 2, 0, it[0] + (w || 0.8) / 2, it[1]]);
        else if (it && it.x0 !== undefined) rs.push([it.x0, 0, it.x1, it[o.value || 'density']]);
        else if (it) { var ww = it.w || w || 0.8; rs.push([it.x - ww / 2, 0, it.x + ww / 2, it.h, it.color]); }
      }
      var op = val(o.opacity);
      drawRects(ctx, T, rs, this._color(), op === undefined ? 0.45 : op, val(o.stroke) !== false);
      this._ink = { finite: rs.length, inView: rs.length };
    }, { _legend: true });
  };

  /** 黎曼和：const R = p.riemann(f, {from, to, n, rule:'left'|'right'|'mid'|'upper'|'lower'|'trap'})；R.sum() 取当前和。 */
  Plot.prototype.riemann = function (f, o) {
    o = o || {};
    var g = fnOf(f, 'plot.riemann');
    var calc = function () {
      var a = val(o.from), b = val(o.to), n = Math.max(1, Math.round(val(o.n) || 10));
      if (a === undefined) a = 0;
      if (b === undefined) b = 1;
      return { a: a, b: b, n: n, rule: val(o.rule) || 'left', r: num.riemann(g, a, b, n, val(o.rule) || 'left') };
    };
    var e = this._add('riemann', o, function (ctx, T) {
      var c = calc(), col = this._color(), op = val(o.opacity);
      if (op === undefined) op = 0.25;
      if (c.rule === 'trap') {
        var h = (c.b - c.a) / c.n;
        for (var i = 0; i < c.n; i++) {
          var x0 = c.a + i * h, x1 = x0 + h, y0 = g(x0), y1 = g(x1);
          if (!isFinite(y0) || !isFinite(y1)) continue;
          ctx.beginPath();
          ctx.moveTo(T.x(x0), T.y(0)); ctx.lineTo(T.x(x0), T.y(y0)); ctx.lineTo(T.x(x1), T.y(y1)); ctx.lineTo(T.x(x1), T.y(0)); ctx.closePath();
          ctx.fillStyle = rgba(col, op) || col; ctx.fill();
          ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.stroke();
        }
      } else {
        drawRects(ctx, T, c.r.rects, col, op, c.n <= 200);
      }
      this._ink = { finite: c.n, inView: c.n };
    }, { _legend: true });
    e.sum = function () { return calc().r.sum; };
    return e;
  };

  /** 圆：p.circle(center, r, {color, fill, opacity, dash}) */
  Plot.prototype.circle = function (c, r, o) {
    o = o || {};
    return this._add('circle', o, function (ctx, T) {
      var p = val(c), rr = val(r);
      if (!isPt(p) || !(rr >= 0)) return;
      ctx.beginPath();
      ctx.ellipse(T.x(p[0]), T.y(p[1]), rr * T.kx, rr * T.ky, 0, 0, TAU);
      var fill = val(o.fill);
      if (fill) {
        var op = val(o.fillOpacity);
        ctx.globalAlpha = op === undefined ? 0.15 : op;
        ctx.fillStyle = MK.color(fill === true ? this._color() : fill);
        ctx.fill();
      }
      this._stroke(ctx);
      if (val(o.stroke) !== false) ctx.stroke();
    });
  };

  /** 曲线下面积：p.area(f, {from, to, base: 0 或 g, color, opacity}) */
  Plot.prototype.area = function (f, o) {
    o = o || {};
    var g = fnOf(f, 'plot.area');
    var baseFn = isFn(o.base) && o.base.length >= 1 ? o.base : null;
    return this._add('area', o, function (ctx, T) {
      var v = T.view, a = val(o.from), b = val(o.to);
      if (a === undefined) a = v.x0;
      if (b === undefined) b = v.x1;
      var lo = Math.max(Math.min(a, b), v.x0), hi = Math.min(Math.max(a, b), v.x1);
      this._ink = { finite: 1, inView: hi > lo ? 1 : 0 };
      if (!(hi > lo)) return;
      var n = Math.round(num.clamp((hi - lo) * T.kx, 20, 1200));
      var base0 = baseFn ? null : (val(o.base) || 0);
      var top = [], bot = [];
      var LIM = 4 * T.H + 2000;
      for (var i = 0; i <= n; i++) {
        var x = lo + (hi - lo) * i / n, y = g(x), yb = baseFn ? baseFn(x) : base0;
        if (!isFinite(y) || !isFinite(yb)) continue;
        top.push([T.x(x), num.clamp(T.y(y), -LIM, LIM)]); bot.push([T.x(x), num.clamp(T.y(yb), -LIM, LIM)]);
      }
      if (top.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      for (var j = 1; j < top.length; j++) ctx.lineTo(top[j][0], top[j][1]);
      for (var k = bot.length - 1; k >= 0; k--) ctx.lineTo(bot[k][0], bot[k][1]);
      ctx.closePath();
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 0.22 : op;
      ctx.fillStyle = this._color();
      ctx.fill();
    }, { _legend: true });
  };

  /** 条带：p.band({y:[lo,hi]} 或 {x:[lo,hi]}, {color, opacity, label})。常用来画 ε-带、δ-邻域。 */
  Plot.prototype.band = function (range, o) {
    o = o || {};
    return this._add('band', o, function (ctx, T, plot) {
      var r = val(range) || {}, xr = val(r.x), yr = val(r.y);
      var x0 = xr ? T.x(Math.min(xr[0], xr[1])) : 0, x1 = xr ? T.x(Math.max(xr[0], xr[1])) : T.W;
      var y0 = yr ? T.y(Math.max(yr[0], yr[1])) : 0, y1 = yr ? T.y(Math.min(yr[0], yr[1])) : T.H;
      if (![x0, x1, y0, y1].every(isFinite)) return;
      var col = this._color(), op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 0.14 : op;
      ctx.fillStyle = col;
      ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      if (val(o.edges) !== false) {
        ctx.globalAlpha = 0.7; ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
        ctx.beginPath();
        if (yr) { ctx.moveTo(x0, y0); ctx.lineTo(x1, y0); ctx.moveTo(x0, y1); ctx.lineTo(x1, y1); }
        if (xr) { ctx.moveTo(x0, y0); ctx.lineTo(x0, y1); ctx.moveTo(x1, y0); ctx.lineTo(x1, y1); }
        ctx.stroke();
      }
      plot._label(this.id, val(o.label), yr && !xr ? T.W - 6 : (x0 + x1) / 2, yr && !xr ? y0 : Math.max(4, y0), { pos: yr && !xr ? 'bl' : 'b', color: col });
    });
  };

  /** 数轴上的区间：p.interval([a, b], {y:0, leftOpen, rightOpen, color, label}) */
  Plot.prototype.interval = function (range, o) {
    o = o || {};
    return this._add('interval', o, function (ctx, T, plot) {
      var r = val(range), y = val(o.y) || 0;
      if (!r || !isFinite(r[0]) || !isFinite(r[1])) return;
      var col = this._color(), py = T.y(y), x0 = T.x(r[0]), x1 = T.x(r[1]);
      ctx.strokeStyle = col; ctx.lineWidth = val(o.width) || 4; ctx.lineCap = 'butt';
      ctx.beginPath(); ctx.moveTo(x0, py); ctx.lineTo(x1, py); ctx.stroke();
      drawDot(ctx, x0, py, 5, col, val(o.leftOpen));
      drawDot(ctx, x1, py, 5, col, val(o.rightOpen));
      plot._label(this.id, val(o.label), (x0 + x1) / 2, py, { pos: 't', color: col });
    });
  };

  /** 角度标记：p.angle(vertex, from, to, {label, r(像素), color})，从 from 方向逆时针转到 to 方向。 */
  Plot.prototype.angle = function (vertex, from, to, o) {
    o = o || {};
    return this._add('angle', o, function (ctx, T, plot) {
      var v = val(vertex), a = val(from), b = val(to);
      if (!isPt(v) || !isPt(a) || !isPt(b)) return;
      var vx = T.x(v[0]), vy = T.y(v[1]);
      var a0 = Math.atan2(-(T.y(a[1]) - vy), T.x(a[0]) - vx), a1 = Math.atan2(-(T.y(b[1]) - vy), T.x(b[0]) - vx);
      while (a1 < a0) a1 += TAU;
      var r = val(o.r) || 26, col = this._color();
      ctx.beginPath(); ctx.moveTo(vx, vy); ctx.arc(vx, vy, r, -a0, -a1, true); ctx.closePath();
      ctx.fillStyle = rgba(col, 0.18) || col; ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = 1.5; ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(vx, vy, r, -a0, -a1, true); ctx.stroke();
      var mid = (a0 + a1) / 2;
      plot._label(this.id, val(o.label), vx + Math.cos(mid) * (r + 12), vy - Math.sin(mid) * (r + 12), { pos: 'c', color: col, bg: false });
    });
  };

  /** 文字 / 公式标注：p.text([x,y], '$f(x)$' 或 () => '...', {pos:'tr'|'t'|'c'..., color, size}) */
  Plot.prototype.text = function (pos, str, o) {
    o = o || {};
    return this._add('text', o, function (ctx, T, plot) {
      var p = val(pos);
      if (!isPt(p)) return;
      plot._label(this.id, val(str), T.x(p[0]), T.y(p[1]), { pos: val(o.pos) || 'c', color: val(o.color) ? MK.color(val(o.color)) : '#111827', size: o.size, bg: o.bg, dx: o.dx, dy: o.dy });
    });
  };

  // ---------------------------------------------------------------- 向量场 / 斜率场
  /** 斜率场（方向场）：p.slopeField((x,y) => dy/dx, {color, density, length}) */
  Plot.prototype.slopeField = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.slopeField 的第一个参数必须是函数 (x, y) => 斜率');
    return this._add('slopeField', o, function (ctx, T) {
      var step = val(o.spacing) || 28, half = (val(o.length) || step * 0.62) / 2, n = 0;
      this._stroke(ctx);
      ctx.lineWidth = val(o.width) || 1.2;
      if (o.color === undefined) ctx.strokeStyle = '#6b7280';
      ctx.beginPath();
      for (var px = step / 2; px < T.W; px += step) {
        for (var py = step / 2; py < T.H; py += step) {
          var k = F(T.ix(px), T.iy(py)), ux, uy;
          if (typeof k !== 'number' || isNaN(k)) continue;
          if (!isFinite(k)) { ux = 0; uy = 1; }
          else { var sx = 1 * T.kx, sy = k * T.ky, len = Math.hypot(sx, sy) || 1; ux = sx / len; uy = sy / len; }
          ctx.moveTo(px - ux * half, py + uy * half); ctx.lineTo(px + ux * half, py - uy * half);
          n++;
        }
      }
      ctx.stroke();
      this._ink = { finite: n, inView: n };
    }, { _legend: true });
  };

  /** 向量场：p.vectorField((x,y) => [u, v], {color, spacing, scale, normalize}) */
  Plot.prototype.vectorField = function (F, o) {
    o = o || {};
    if (!isFn(F)) throw new Error('plot.vectorField 的第一个参数必须是函数 (x, y) => [u, v]');
    return this._add('vectorField', o, function (ctx, T) {
      var step = val(o.spacing) || 34, items = [], maxLen = 0;
      for (var px = step / 2; px < T.W; px += step) {
        for (var py = step / 2; py < T.H; py += step) {
          var v = F(T.ix(px), T.iy(py));
          if (!isPt(v)) continue;
          var sx = v[0] * T.kx, sy = v[1] * T.ky, len = Math.hypot(sx, sy);
          if (len > maxLen) maxLen = len;
          items.push([px, py, sx, sy, len]);
        }
      }
      var normalize = val(o.normalize), scale = val(o.scale);
      var k = scale ? scale : (maxLen > 0 ? step * 0.85 / maxLen : 1);
      this._stroke(ctx);
      ctx.lineWidth = val(o.width) || 1.3;
      var col = o.color === undefined ? '#4b5563' : this._color();
      ctx.strokeStyle = col; ctx.fillStyle = col;
      for (var i = 0; i < items.length; i++) {
        var it = items[i], L = normalize ? step * 0.7 : it[4] * k;
        if (it[4] < 1e-12 || L < 1) { ctx.fillRect(it[0] - 0.8, it[1] - 0.8, 1.6, 1.6); continue; }
        var ux = it[2] / it[4], uy = -it[3] / it[4];
        var x0 = it[0] - ux * L / 2, y0 = it[1] - uy * L / 2, x1 = it[0] + ux * L / 2, y1 = it[1] + uy * L / 2;
        var hd = Math.min(5, L * 0.45);
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - ux * hd - uy * hd * 0.5, y1 - uy * hd + ux * hd * 0.5);
        ctx.lineTo(x1 - ux * hd + uy * hd * 0.5, y1 - uy * hd - ux * hd * 0.5);
        ctx.closePath(); ctx.fill();
      }
      this._ink = { finite: items.length, inView: items.length };
    }, { _legend: true });
  };

  /** 变换后的坐标网格（线性变换、复映射）：p.transformedGrid((x,y) => [u,v], {range:[-3,3], step:1, color, samples}) */
  Plot.prototype.transformedGrid = function (map, o) {
    o = o || {};
    if (!isFn(map)) throw new Error('plot.transformedGrid 的第一个参数必须是函数 (x, y) => [u, v]');
    return this._add('transformedGrid', o, function (ctx, T) {
      var r = val(o.range) || [-4, 4], xr = val(o.xRange) || r, yr = val(o.yRange) || r;
      var step = val(o.step) || 1, n = o.samples || 40, cnt = 0;
      this._stroke(ctx);
      ctx.lineWidth = val(o.width) || 1;
      var op = val(o.opacity);
      ctx.globalAlpha = op === undefined ? 0.75 : op;
      var colX = MK.color(val(o.colorX) || val(o.color) || '#93c5fd'), colY = MK.color(val(o.colorY) || val(o.color) || '#fca5a5');
      var trace = function (pt) {
        var started = false;
        ctx.beginPath();
        for (var i = 0; i <= n; i++) {
          var q = pt(i / n);
          if (!isPt(q)) { started = false; continue; }
          var px = num.clamp(T.x(q[0]), -1e5, 1e5), py = num.clamp(T.y(q[1]), -1e5, 1e5);
          if (started) ctx.lineTo(px, py); else { ctx.moveTo(px, py); started = true; }
          cnt++;
        }
        ctx.stroke();
      };
      ctx.strokeStyle = colX;
      for (var x = Math.ceil(xr[0] / step - 1e-9) * step; x <= xr[1] + 1e-9; x += step) {
        (function (xx) { trace(function (t) { return map(xx, yr[0] + (yr[1] - yr[0]) * t); }); })(x);
      }
      ctx.strokeStyle = colY;
      for (var y = Math.ceil(yr[0] / step - 1e-9) * step; y <= yr[1] + 1e-9; y += step) {
        (function (yy) { trace(function (t) { return map(xr[0] + (xr[1] - xr[0]) * t, yy); }); })(y);
      }
      this._ink = { finite: cnt, inView: cnt };
    });
  };

  /** 自定义绘制（逃生口）：p.custom((ctx, T) => { ctx.moveTo(T.x(0), T.y(0)); ... })
   *  T.x / T.y 把数学坐标变成像素；T.ix / T.iy 反之；T.W / T.H 为画布尺寸；T.view 为当前范围。 */
  Plot.prototype.custom = function (draw, o) {
    if (!isFn(draw)) throw new Error('plot.custom 需要一个函数 (ctx, T) => {...}');
    return this._add('custom', o || {}, function (ctx, T, plot) {
      var self = this;
      T.label = function (key, html, x, y, lo) { plot._label(self.id + ':' + key, html, T.x(x), T.y(y), lo); };
      draw(ctx, T);
      this._ink = { finite: 1, inView: 1 };
    });
  };

  // ---------------------------------------------------------------- 自检与快照
  Plot.prototype._diagnose = function () {
    var out = [], v = this.view;
    if (!this.W || !this.H) return out;
    if (!this.elements.length) { out.push('没有添加任何元素（空图）。'); return out; }
    var fmtR = function (a, b) { return '[' + num.fmt(a, 2) + ', ' + num.fmt(b, 2) + ']'; };
    for (var i = 0; i < this.elements.length; i++) {
      var e = this.elements[i], k = e._ink;
      if (!k || !e._visible()) continue;
      var name = e.kind + (typeof e.o.label === 'string' ? '（' + e.o.label.replace(/[$\\]/g, '').slice(0, 24) + '）' : ' #' + (i + 1));
      if (e.kind === 'fn') {
        if (k.finite === 0) out.push(name + ' 在 x∈' + fmtR(k.a, k.b) + ' 上没有任何有限的函数值（检查表达式或定义域）。');
        else if (k.inView === 0) out.push(name + ' 的图像完全落在可视范围之外：函数值约在 ' + fmtR(k.ymin, k.ymax) + '，而当前视图 y∈' + fmtR(v.y0, v.y1) + '。请调整 MK.plot 的 y 范围。');
      } else if (e.kind === 'parametric' || e.kind === 'points' || e.kind === 'polyline') {
        if (k.finite === 0) out.push(name + ' 没有产生任何有效的点。');
        else if (k.inView === 0) out.push(name + ' 的所有点都在可视范围之外（视图 x∈' + fmtR(v.x0, v.x1) + ', y∈' + fmtR(v.y0, v.y1) + '）。');
      } else if (e.kind === 'point' || e.kind === 'drag') {
        if (k.finite === 0) out.push(name + ' 的坐标不是有效数字。');
        else if (k.inView === 0 && k.pos) out.push(name + ' 位于 (' + num.fmt(k.pos[0], 2) + ', ' + num.fmt(k.pos[1], 2) + ')，在可视范围之外。');
      } else if (e.kind === 'implicit') {
        if (k.inView === 0) out.push(name + ' 在当前视图内没有画出任何曲线（方程在此范围内可能无解）。');
      }
    }
    // 标签互相遮挡（初始状态下）：两个标签的重叠面积超过较小者的 35% 就提醒
    try {
      var rects = [], plainText = function (s) { return String(s).replace(/<[^>]*>/g, '').replace(/[$\\{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, 16); };
      for (var key in this._labels) {
        var node = this._labels[key];
        if (node.style.display === 'none' || /:tr$/.test(key)) continue;
        var r = node.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) rects.push({ r: r, t: plainText(node._html) });
      }
      var pairs = [];
      for (var a = 0; a < rects.length; a++) {
        for (var b = a + 1; b < rects.length; b++) {
          var A = rects[a].r, B = rects[b].r;
          var ow = Math.min(A.right, B.right) - Math.max(A.left, B.left), oh = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
          if (ow > 0 && oh > 0 && ow * oh >= 0.35 * Math.min(A.width * A.height, B.width * B.height)) pairs.push('“' + rects[a].t + '”和“' + rects[b].t + '”');
        }
      }
      if (pairs.length) out.push('标签互相遮挡：' + pairs.slice(0, 3).join('、') + '。请用 labelPos（如 \'tl\'、\'b\'）错开，或删掉其中一个改用图例 / p.text。');
    } catch (err) { /* 布局信息取不到就跳过 */ }
    return out;
  };

  Plot.prototype._snapshot = function (maxW) {
    var scale = Math.min(1, (maxW || 560) / this.W);
    var c = doc.createElement('canvas');
    c.width = Math.round(this.W * scale); c.height = Math.round(this.H * scale);
    var ctx = c.getContext('2d');
    ctx.drawImage(this.canvas, 0, 0, c.width, c.height);
    // 把覆盖层上的标签以纯文本画上去（公式取其 TeX 源码的近似文本）
    ctx.font = Math.max(9, Math.round(12 * scale)) + 'px sans-serif';
    ctx.textBaseline = 'middle';
    var plain = function (s) { return String(s).replace(/<[^>]*>/g, '').replace(/\$/g, '').replace(/\\([a-zA-Z]+)/g, '$1 ').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40); };
    for (var k in this._labels) {
      var n = this._labels[k];
      if (n.style.display === 'none') continue;
      var r = n.getBoundingClientRect(), pr = this.el.getBoundingClientRect();
      ctx.fillStyle = n.style.color || '#111827';
      ctx.fillText(plain(n._html), (r.left - pr.left) * scale, (r.top - pr.top + r.height / 2) * scale);
    }
    return c.toDataURL('image/png');
  };

  /** 创建一张图：MK.plot('#id', {x:[-5,5], y:[-3,3], height:360, equal:false, grid:true, axes:true, xTicks:'pi', xLabel:'$x$', coords:true}) */
  MK.plot = function (target, opts) { return new Plot(target, opts); };
  MK.Plot = Plot;
  MK._colormap = function (name, t) { return cmap(name === 'coolwarm' ? coolwarm : viridis, t); };
})(window);
