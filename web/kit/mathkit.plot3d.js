/* MathKit · 三维绘图 MK.plot3d（纯 Canvas 2D + 画家算法，无外部依赖）
 * 拖动旋转、点击后滚轮缩放、双击复位。所有位置参数同样可以是“常量或函数”。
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
  function is3(p) { return Array.isArray(p) && p.length >= 3 && isFinite(p[0]) && isFinite(p[1]) && isFinite(p[2]); }
  function hex2rgb(c) {
    var m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c || '');
    if (!m) return [37, 99, 235];
    var hx = m[1];
    if (hx.length === 3) hx = hx[0] + hx[0] + hx[1] + hx[1] + hx[2] + hx[2];
    var n = parseInt(hx, 16);
    return [n >> 16 & 255, n >> 8 & 255, n & 255];
  }

  function Plot3D(target, opts) {
    if (target && typeof target === 'object' && !target.nodeType && opts === undefined) { opts = target; target = null; }
    opts = opts || {};
    this.el = target ? MK.$(target, 'MK.plot3d 的目标') : MK._autoBox('mk-plot-auto');
    this.opts = {
      x: opts.x || [-2, 2], y: opts.y || [-2, 2], z: opts.z || null,
      height: opts.height || 420, equal: !!opts.equal, box: opts.box !== false, ticks: opts.ticks !== false,
      xLabel: opts.xLabel || 'x', yLabel: opts.yLabel || 'y', zLabel: opts.zLabel || 'z',
      zoom: opts.zoom !== false, rotate: opts.rotate !== false
    };
    this.az0 = this.az = (opts.azimuth !== undefined ? opts.azimuth : 35) * Math.PI / 180;
    this.el0 = this.elev = (opts.elevation !== undefined ? opts.elevation : 24) * Math.PI / 180;
    this.zoom0 = this.zoomK = opts.zoomLevel || 1;
    this.elements = [];
    this.W = 0; this.H = 0;
    this._labels = {}; this._labelUsed = {};
    this._build();
    MK._plots.push(this);
    MK.redraw();
  }

  Plot3D.prototype._build = function () {
    var self = this, el = this.el;
    el.classList.add('mk-plot', 'mk-plot3d');
    el.innerHTML = '';
    el.style.height = this.opts.height + 'px';
    var c = this.canvas = doc.createElement('canvas');
    c.className = 'mk-plot-canvas';
    el.appendChild(c);
    this.ctx = c.getContext('2d');
    this.overlay = MK._h('div', 'mk-plot-overlay');
    el.appendChild(this.overlay);
    if (this.opts.rotate) el.appendChild(MK._h('div', 'mk-plot-hint', '拖动旋转 · 双击复位'));
    this._resize();
    if (root.ResizeObserver) {
      this._ro = new ResizeObserver(function () { if (self._resize()) self.draw(); });
      this._ro.observe(el);
    }
    var drag = null, active = false;
    c.addEventListener('pointerdown', function (e) {
      if (!self.opts.rotate) return;
      drag = [e.clientX, e.clientY]; active = true;
      try { c.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });
    c.addEventListener('pointermove', function (e) {
      if (!drag) return;
      self.az -= (e.clientX - drag[0]) * 0.01;
      self.elev = num.clamp(self.elev + (e.clientY - drag[1]) * 0.01, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02);
      drag = [e.clientX, e.clientY];
      MK.redraw();
    });
    var end = function () { drag = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('pointerleave', function () { if (!drag) active = false; });
    c.addEventListener('wheel', function (e) {
      if (!self.opts.zoom || (!active && !e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      self.zoomK = num.clamp(self.zoomK * Math.pow(1.0015, -e.deltaY), 0.3, 6);
      MK.redraw();
    }, { passive: false });
    c.addEventListener('dblclick', function () { self.az = self.az0; self.elev = self.el0; self.zoomK = self.zoom0; MK.redraw(); });
  };

  Plot3D.prototype._resize = function () {
    var w = Math.floor(this.el.clientWidth), hh = Math.floor(this.el.clientHeight) || this.opts.height;
    if (w === this.W && hh === this.H) return false;
    this.W = w; this.H = hh;
    var dpr = this.dpr = Math.min(3, root.devicePixelRatio || 1);
    this.canvas.width = Math.max(1, Math.round(w * dpr));
    this.canvas.height = Math.max(1, Math.round(hh * dpr));
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = hh + 'px';
    return true;
  };

  /** 设置视角（角度制）：s.setCamera({azimuth: 40, elevation: 25}) */
  Plot3D.prototype.setCamera = function (c) {
    if (c.azimuth !== undefined) this.az = val(c.azimuth) * Math.PI / 180;
    if (c.elevation !== undefined) this.elev = val(c.elevation) * Math.PI / 180;
    if (c.zoom !== undefined) this.zoomK = val(c.zoom);
    MK.redraw();
    return this;
  };

  // 投影：数据坐标 → 归一化立方体 → 旋转 → 屏幕
  Plot3D.prototype._projector = function (box) {
    var W = this.W, H = this.H;
    var cx = (box.x[0] + box.x[1]) / 2, cy = (box.y[0] + box.y[1]) / 2, cz = (box.z[0] + box.z[1]) / 2;
    var hx = (box.x[1] - box.x[0]) / 2 || 1, hy = (box.y[1] - box.y[0]) / 2 || 1, hz = (box.z[1] - box.z[0]) / 2 || 1;
    var ax = 1, ay = 1, az = 0.72;
    if (this.opts.equal) { var m = Math.max(hx, hy, hz); ax = hx / m; ay = hy / m; az = hz / m; }
    var ca = Math.cos(this.az), sa = Math.sin(this.az), ce = Math.cos(this.elev), se = Math.sin(this.elev);
    var scale = Math.min(W, H) * 0.36 * this.zoomK;
    var ox = W / 2, oy = H / 2 + 4;
    var persp = 0.16;
    function project(p) {
      var u = (p[0] - cx) / hx * ax, v = (p[1] - cy) / hy * ay, w = (p[2] - cz) / hz * az;
      var x1 = u * ca - v * sa, y1 = u * sa + v * ca;
      var up = w * ce + y1 * se, depth = y1 * ce - w * se;
      var k = 1 / (1 + depth * persp);
      return [ox + x1 * scale * k, oy - up * scale * k, depth];
    }
    return { project: project, box: box, scale: scale, norm: function (p) { return [(p[0] - cx) / hx * ax, (p[1] - cy) / hy * ay, (p[2] - cz) / hz * az]; } };
  };

  Plot3D.prototype._label = function (key, html, px, py, o) {
    if (html === undefined || html === null || html === '') return;
    o = o || {};
    this._labelUsed[key] = true;
    var node = this._labels[key];
    html = String(html);
    if (!node) { node = this._labels[key] = MK._h('div', 'mk-plot-label mk-plot-label-bg'); this.overlay.appendChild(node); node._html = null; }
    if (node._html !== html) { node._html = html; node.innerHTML = html; MK.typeset(node); }
    node.style.left = (px + (o.dx === undefined ? 8 : o.dx)).toFixed(1) + 'px';
    node.style.top = (py + (o.dy === undefined ? -8 : o.dy)).toFixed(1) + 'px';
    node.style.transform = 'translate(0,-100%)';
    node.style.color = o.color || '';
  };

  Plot3D.prototype.draw = function () {
    if (!this.W || !this.H) { if (!this._resize()) return; }
    if (!this.W || !this.H) return;
    var ctx = this.ctx, self = this, i;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.globalAlpha = 1; ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, this.W, this.H);

    // 第一步：各元素求值（得到数据坐标下的几何），顺便统计 z 范围
    var geo = [], zlo = Infinity, zhi = -Infinity;
    var track = function (z) { if (isFinite(z)) { if (z < zlo) zlo = z; if (z > zhi) zhi = z; } };
    for (i = 0; i < this.elements.length; i++) {
      var e = this.elements[i];
      e._ink = null;
      if (!e._visible()) { geo.push(null); continue; }
      try { geo.push(e._eval(track)); }
      catch (err) { geo.push(null); MK.reportError(err, '三维图' + (this.el.id ? ' #' + this.el.id : '') + ' 的 ' + e.kind + ' 元素'); }
    }
    var zr = val(this.opts.z);
    if (!zr) {
      if (!(zhi > zlo)) { zlo = isFinite(zlo) ? zlo - 1 : -1; zhi = zlo + 2; }
      var pad = (zhi - zlo) * 0.06;
      zr = [zlo - pad, zhi + pad];
    }
    var box = { x: val(this.opts.x), y: val(this.opts.y), z: zr };
    var P = this._projector(box);
    this._P = P;

    // 第二步：收集可绘制图元并按深度排序（远的先画）
    var prims = [];
    if (this.opts.box) this._boxPrims(P, prims);
    for (i = 0; i < this.elements.length; i++) {
      if (!geo[i]) continue;
      try { this.elements[i]._emit(geo[i], P, prims, ctx); }
      catch (err2) { MK.reportError(err2, '三维图的 ' + this.elements[i].kind + ' 元素'); }
    }
    prims.sort(function (a, b) { return b.d - a.d; });
    for (i = 0; i < prims.length; i++) {
      ctx.globalAlpha = 1; ctx.setLineDash([]);
      prims[i].f(ctx);
    }
    ctx.globalAlpha = 1; ctx.setLineDash([]);
    if (this.opts.box && this.opts.ticks) this._axisLabels(P, ctx);
    for (var k in this._labels) {
      if (!this._labelUsed[k]) { this.overlay.removeChild(this._labels[k]); delete this._labels[k]; }
    }
    this._labelUsed = {};
  };

  Plot3D.prototype._boxPrims = function (P, prims) {
    var b = P.box, xs = b.x, ys = b.y, zs = b.z;
    var corners = [];
    for (var i = 0; i < 8; i++) corners.push([xs[i & 1], ys[i >> 1 & 1], zs[i >> 2 & 1]]);
    var edges = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
    edges.forEach(function (ed) {
      var a = P.project(corners[ed[0]]), c = P.project(corners[ed[1]]);
      prims.push({
        d: (a[2] + c[2]) / 2 + 0.02, f: function (ctx) {
          ctx.strokeStyle = '#d1d5db'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); ctx.stroke();
        }
      });
    });
    // 底面网格
    var sx = niceStep(xs[1] - xs[0], 5), sy = niceStep(ys[1] - ys[0], 5), z0 = zs[0];
    var grid = function (p, q) {
      var a = P.project(p), c = P.project(q);
      prims.push({ d: (a[2] + c[2]) / 2 + 0.03, f: function (ctx) { ctx.strokeStyle = '#eef0f3'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(c[0], c[1]); ctx.stroke(); } });
    };
    for (var x = Math.ceil(xs[0] / sx - 1e-9) * sx; x <= xs[1] + 1e-9; x += sx) grid([x, ys[0], z0], [x, ys[1], z0]);
    for (var y = Math.ceil(ys[0] / sy - 1e-9) * sy; y <= ys[1] + 1e-9; y += sy) grid([xs[0], y, z0], [xs[1], y, z0]);
  };

  Plot3D.prototype._axisLabels = function (P, ctx) {
    var b = P.box, xs = b.x, ys = b.y, zs = b.z, z0 = zs[0];
    ctx.font = '11px ui-sans-serif, system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillStyle = '#6b7280'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var fmt = function (v, st) { var d = Math.max(0, Math.min(6, -Math.floor(Math.log10(st) + 1e-9))); return (Math.abs(v) < st * 1e-6 ? 0 : v).toFixed(d).replace('-', '−'); };
    var center = P.project([(xs[0] + xs[1]) / 2, (ys[0] + ys[1]) / 2, z0]);
    var away = function (p, dist) {
      var dx = p[0] - center[0], dy = p[1] - center[1], L = Math.hypot(dx, dy) || 1;
      return [p[0] + dx / L * dist, p[1] + dy / L * dist];
    };
    // x 轴刻度放在离观察者较近的那条 y 边上，y 轴同理
    var yNear = P.project([0.5 * (xs[0] + xs[1]), ys[0], z0])[2] < P.project([0.5 * (xs[0] + xs[1]), ys[1], z0])[2] ? ys[0] : ys[1];
    var xNear = P.project([xs[0], 0.5 * (ys[0] + ys[1]), z0])[2] < P.project([xs[1], 0.5 * (ys[0] + ys[1]), z0])[2] ? xs[0] : xs[1];
    var sx = niceStep(xs[1] - xs[0], 4), sy = niceStep(ys[1] - ys[0], 4), sz = niceStep(zs[1] - zs[0], 4), q;
    for (var x = Math.ceil(xs[0] / sx - 1e-9) * sx; x <= xs[1] + 1e-9; x += sx) { q = away(P.project([x, yNear, z0]), 13); ctx.fillText(fmt(x, sx), q[0], q[1]); }
    for (var y = Math.ceil(ys[0] / sy - 1e-9) * sy; y <= ys[1] + 1e-9; y += sy) { q = away(P.project([xNear, y, z0]), 13); ctx.fillText(fmt(y, sy), q[0], q[1]); }
    // z 轴刻度放在屏幕最左侧的竖边上
    var best = null;
    [[xs[0], ys[0]], [xs[0], ys[1]], [xs[1], ys[0]], [xs[1], ys[1]]].forEach(function (c) {
      var p = P.project([c[0], c[1], z0]);
      if (!best || p[0] < best.p[0]) best = { c: c, p: p };
    });
    ctx.textAlign = 'right';
    for (var z = Math.ceil(zs[0] / sz - 1e-9) * sz; z <= zs[1] + 1e-9; z += sz) { q = P.project([best.c[0], best.c[1], z]); ctx.fillText(fmt(z, sz), q[0] - 7, q[1]); }
    ctx.fillStyle = '#374151'; ctx.font = 'italic 13px Georgia, "Times New Roman", serif'; ctx.textAlign = 'center';
    q = away(P.project([(xs[0] + xs[1]) / 2, yNear, z0]), 30); ctx.fillText(this.opts.xLabel, q[0], q[1]);
    q = away(P.project([xNear, (ys[0] + ys[1]) / 2, z0]), 30); ctx.fillText(this.opts.yLabel, q[0], q[1]);
    q = P.project([best.c[0], best.c[1], zs[1]]); ctx.fillText(this.opts.zLabel, q[0] - 8, q[1] - 12);
  };

  // ---------------------------------------------------------------- 元素
  var uid = 0;
  function El(plot, kind, o) { this.plot = plot; this.kind = kind; this.o = o || {}; this.id = 't' + (++uid); this._index = plot.elements.length; this._hidden = false; }
  El.prototype._visible = function () {
    if (this._hidden) return false;
    var v = this.o.visible;
    return v === undefined ? true : val(v) !== false;
  };
  El.prototype._color = function () { return MK.color(val(this.o.color), this._index); };
  El.prototype.set = function (o) { for (var k in o) this.o[k] = o[k]; MK.redraw(); return this; };
  El.prototype.hide = function () { this._hidden = true; MK.redraw(); return this; };
  El.prototype.show = function () { this._hidden = false; MK.redraw(); return this; };
  El.prototype.remove = function () { var i = this.plot.elements.indexOf(this); if (i >= 0) this.plot.elements.splice(i, 1); MK.redraw(); };

  Plot3D.prototype._add = function (kind, o, evalFn, emitFn) {
    var e = new El(this, kind, o);
    e._eval = evalFn; e._emit = emitFn;
    this.elements.push(e);
    MK.redraw();
    return e;
  };
  Plot3D.prototype.clear = function () { this.elements = []; MK.redraw(); return this; };

  function shadeColor(rgb, k) { return 'rgb(' + Math.round(rgb[0] * k) + ',' + Math.round(rgb[1] * k) + ',' + Math.round(rgb[2] * k) + ')'; }

  function emitMesh(el, grid, nu, nv, P, prims, zr) {
    // grid: (nu+1)*(nv+1) 个点（数据坐标），按 v 行 u 列存放
    var o = el.o, op = val(o.opacity);
    if (op === undefined) op = 0.92;
    var solid = o.color !== undefined && o.colormap === undefined ? hex2rgb(el._color()) : null;
    var mapName = o.colormap || 'viridis', wire = val(o.wire) !== false;
    var z0 = zr[0], z1 = zr[1], span = (z1 - z0) || 1, drawn = 0;
    var proj = new Array(grid.length), nrm = new Array(grid.length);
    for (var i = 0; i < grid.length; i++) {
      var g = grid[i];
      if (!g) { proj[i] = null; continue; }
      var zc = num.clamp(g[2], z0, z1);
      proj[i] = P.project([g[0], g[1], zc]);
      nrm[i] = P.norm([g[0], g[1], zc]);
    }
    var light = [0.35, -0.45, 0.82];
    for (var j = 0; j < nv; j++) {
      for (var ii = 0; ii < nu; ii++) {
        var a = j * (nu + 1) + ii, b = a + 1, c = a + nu + 2, d = a + nu + 1;
        var pa = proj[a], pb = proj[b], pc = proj[c], pd = proj[d];
        if (!pa || !pb || !pc || !pd) continue;
        var ga = grid[a], gb = grid[b], gc = grid[c], gd = grid[d];
        if ((ga[2] > z1 && gb[2] > z1 && gc[2] > z1 && gd[2] > z1) || (ga[2] < z0 && gb[2] < z0 && gc[2] < z0 && gd[2] < z0)) continue;
        // 法向（归一化坐标系里）做简单的漫反射明暗
        var na = nrm[a], nb = nrm[b], nd = nrm[d];
        var ux = nb[0] - na[0], uy = nb[1] - na[1], uz = nb[2] - na[2], vx = nd[0] - na[0], vy = nd[1] - na[1], vz = nd[2] - na[2];
        var nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, nl = Math.hypot(nx, ny, nz) || 1;
        var lam = Math.abs((nx * light[0] + ny * light[1] + nz * light[2]) / nl);
        var k = 0.62 + 0.38 * lam;
        var zm = (ga[2] + gb[2] + gc[2] + gd[2]) / 4;
        var rgb = solid || MK._colormap(mapName, (num.clamp(zm, z0, z1) - z0) / span);
        (function (pa, pb, pc, pd, fill) {
          prims.push({
            d: (pa[2] + pb[2] + pc[2] + pd[2]) / 4,
            f: function (ctx) {
              ctx.globalAlpha = op;
              ctx.beginPath(); ctx.moveTo(pa[0], pa[1]); ctx.lineTo(pb[0], pb[1]); ctx.lineTo(pc[0], pc[1]); ctx.lineTo(pd[0], pd[1]); ctx.closePath();
              ctx.fillStyle = fill; ctx.fill();
              if (wire) { ctx.strokeStyle = 'rgba(17,24,39,0.16)'; ctx.lineWidth = 0.6; ctx.stroke(); }
              else { ctx.strokeStyle = fill; ctx.lineWidth = 0.7; ctx.stroke(); }
            }
          });
        })(pa, pb, pc, pd, shadeColor(rgb, k));
        drawn++;
      }
    }
    return drawn;
  }

  /** 曲面 z = f(x, y)：s.surface((x,y) => x*x - y*y, {res:36, colormap:'viridis'|'coolwarm', color, opacity, wire, x:[..], y:[..]}) */
  Plot3D.prototype.surface = function (f, o) {
    o = o || {};
    if (!isFn(f)) throw new Error('plot3d.surface 的第一个参数必须是函数 (x, y) => z');
    var plot = this;
    return this._add('surface', o, function (track) {
      var res = num.clamp(Math.round(val(o.res) || 34), 4, 80);
      var xr = val(o.x) || val(plot.opts.x), yr = val(o.y) || val(plot.opts.y);
      var grid = new Array((res + 1) * (res + 1)), finite = 0;
      for (var j = 0; j <= res; j++) {
        var y = yr[0] + (yr[1] - yr[0]) * j / res;
        for (var i = 0; i <= res; i++) {
          var x = xr[0] + (xr[1] - xr[0]) * i / res, z = f(x, y);
          if (typeof z === 'number' && isFinite(z)) { grid[j * (res + 1) + i] = [x, y, z]; track(z); finite++; }
          else grid[j * (res + 1) + i] = null;
        }
      }
      this._ink = { finite: finite, inView: 0 };
      return { grid: grid, n: res };
    }, function (g, P, prims) {
      this._ink.inView = emitMesh(this, g.grid, g.n, g.n, P, prims, P.box.z);
    });
  };

  /** 参数曲面：s.parametricSurface((u,v) => [x,y,z], {u:[0,2π], v:[0,π], res:[40,20], color 或 colormap}) */
  Plot3D.prototype.parametricSurface = function (f, o) {
    o = o || {};
    if (!isFn(f)) throw new Error('plot3d.parametricSurface 的第一个参数必须是函数 (u, v) => [x, y, z]');
    return this._add('parametricSurface', o, function (track) {
      var ur = val(o.u) || [0, 1], vr = val(o.v) || [0, 1], res = val(o.res) || 30;
      var nu = Array.isArray(res) ? res[0] : res, nv = Array.isArray(res) ? res[1] : res;
      nu = num.clamp(Math.round(nu), 3, 90); nv = num.clamp(Math.round(nv), 3, 90);
      var grid = new Array((nu + 1) * (nv + 1)), finite = 0;
      for (var j = 0; j <= nv; j++) {
        var v = vr[0] + (vr[1] - vr[0]) * j / nv;
        for (var i = 0; i <= nu; i++) {
          var p = f(ur[0] + (ur[1] - ur[0]) * i / nu, v);
          if (is3(p)) { grid[j * (nu + 1) + i] = p; track(p[2]); finite++; } else grid[j * (nu + 1) + i] = null;
        }
      }
      this._ink = { finite: finite, inView: 0 };
      return { grid: grid, nu: nu, nv: nv };
    }, function (g, P, prims) {
      this._ink.inView = emitMesh(this, g.grid, g.nu, g.nv, P, prims, [-Infinity, Infinity].map(function (v, i) { return P.box.z[i]; }));
    });
  };

  function emitPolyline(el, pts, P, prims, o) {
    var col = el._color(), w = val(o.width) || 2.2, dash = val(o.dash), cnt = 0;
    var prev = null;
    for (var i = 0; i < pts.length; i++) {
      var p = is3(pts[i]) ? P.project(pts[i]) : null;
      if (p && prev) {
        (function (a, b) {
          prims.push({
            d: (a[2] + b[2]) / 2 - 0.004,
            f: function (ctx) {
              ctx.strokeStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round';
              if (dash) ctx.setLineDash(dash === true ? [6, 4] : dash);
              ctx.beginPath(); ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.stroke();
            }
          });
        })(prev, p);
        cnt++;
      }
      prev = p;
    }
    return cnt;
  }

  /** 空间曲线：s.curve(t => [x,y,z], {t:[a,b], samples, color, width, dash}) */
  Plot3D.prototype.curve = function (f, o) {
    o = o || {};
    if (!isFn(f)) throw new Error('plot3d.curve 的第一个参数必须是函数 t => [x, y, z]');
    return this._add('curve', o, function (track) {
      var tr = val(o.t) || [0, TAU], n = o.samples || 240, pts = [];
      for (var i = 0; i <= n; i++) { var p = f(tr[0] + (tr[1] - tr[0]) * i / n); pts.push(p); if (is3(p)) track(p[2]); }
      this._ink = { finite: pts.filter(is3).length, inView: 0 };
      return pts;
    }, function (pts, P, prims) { this._ink.inView = emitPolyline(this, pts, P, prims, this.o); });
  };

  /** 折线：s.polyline([[x,y,z],...] 或 () => [...], opts) */
  Plot3D.prototype.polyline = function (list, o) {
    o = o || {};
    return this._add('polyline', o, function (track) {
      var pts = val(list) || [];
      pts.forEach(function (p) { if (is3(p)) track(p[2]); });
      this._ink = { finite: pts.length, inView: 0 };
      return pts;
    }, function (pts, P, prims) { this._ink.inView = emitPolyline(this, pts, P, prims, this.o); });
  };

  /** 线段：s.segment(a, b, {color, width, dash}) */
  Plot3D.prototype.segment = function (a, b, o) {
    o = o || {};
    return this._add('segment', o, function (track) {
      var p = val(a), q = val(b);
      if (is3(p)) track(p[2]);
      if (is3(q)) track(q[2]);
      return [p, q];
    }, function (pts, P, prims) { emitPolyline(this, pts, P, prims, this.o); });
  };

  /** 点：s.point([x,y,z] 或 () => [...], {color, r, label}) */
  Plot3D.prototype.point = function (pos, o) {
    o = o || {};
    return this._add('point', o, function (track) {
      var p = val(pos);
      if (is3(p)) track(p[2]);
      this._ink = { finite: is3(p) ? 1 : 0, inView: is3(p) ? 1 : 0 };
      return is3(p) ? p : null;
    }, function (p, P, prims) {
      var q = P.project(p), col = this._color(), r = val(o.r) || 5, self = this;
      prims.push({
        d: q[2] - 0.01, f: function (ctx) {
          ctx.beginPath(); ctx.arc(q[0], q[1], r, 0, TAU); ctx.fillStyle = col; ctx.fill();
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
        }
      });
      this.plot._label(self.id, val(o.label), q[0], q[1], { color: col });
    });
  };

  /** 箭头 / 向量：s.arrow(from, to, {color, width, label}) */
  Plot3D.prototype.arrow = function (a, b, o) {
    o = o || {};
    return this._add('arrow', o, function (track) {
      var p = val(a), q = val(b);
      if (!is3(p) || !is3(q)) return null;
      track(p[2]); track(q[2]);
      return [p, q];
    }, function (pts, P, prims) {
      var p = P.project(pts[0]), q = P.project(pts[1]), col = this._color(), w = val(o.width) || 2.4;
      prims.push({
        d: (p[2] + q[2]) / 2 - 0.006, f: function (ctx) {
          var len = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (len < 1) return;
          var ux = (q[0] - p[0]) / len, uy = (q[1] - p[1]) / len, hd = Math.min(11, len * 0.5);
          ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = w; ctx.lineCap = 'round';
          ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0] - ux * hd * 0.8, q[1] - uy * hd * 0.8); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(q[0], q[1]);
          ctx.lineTo(q[0] - ux * hd - uy * hd * 0.42, q[1] - uy * hd + ux * hd * 0.42);
          ctx.lineTo(q[0] - ux * hd + uy * hd * 0.42, q[1] - uy * hd - ux * hd * 0.42);
          ctx.closePath(); ctx.fill();
        }
      });
      this.plot._label(this.id, val(o.label), q[0], q[1], { color: col });
    });
  };
  Plot3D.prototype.vector = function (v, o) {
    o = o || {};
    var from = o.from || [0, 0, 0];
    return this.arrow(from, function () { var f = val(from), w = val(v); return is3(f) && is3(w) ? [f[0] + w[0], f[1] + w[1], f[2] + w[2]] : null; }, o);
  };

  /** 多边形面片（例如一块平面）：s.polygon([[x,y,z],...] 或 () => [...], {color, opacity}) */
  Plot3D.prototype.polygon = function (list, o) {
    o = o || {};
    return this._add('polygon', o, function (track) {
      var pts = (val(list) || []).filter(is3);
      pts.forEach(function (p) { track(p[2]); });
      return pts.length >= 3 ? pts : null;
    }, function (pts, P, prims) {
      var q = pts.map(P.project), col = this._color(), op = val(o.opacity), d = 0;
      q.forEach(function (p) { d += p[2]; });
      if (op === undefined) op = 0.35;
      prims.push({
        d: d / q.length, f: function (ctx) {
          ctx.beginPath();
          q.forEach(function (p, i) { if (i) ctx.lineTo(p[0], p[1]); else ctx.moveTo(p[0], p[1]); });
          ctx.closePath();
          ctx.globalAlpha = op; ctx.fillStyle = col; ctx.fill();
          ctx.globalAlpha = Math.min(1, op + 0.4); ctx.strokeStyle = col; ctx.lineWidth = 1.2; ctx.stroke();
        }
      });
    });
  };

  /** 切平面：s.tangentPlane(f, () => [x0, y0], {size:0.8, color, opacity})，同时会在切点画一个点。 */
  Plot3D.prototype.tangentPlane = function (f, at, o) {
    o = o || {};
    if (!isFn(f)) throw new Error('plot3d.tangentPlane 的第一个参数必须是函数 (x, y) => z');
    var plot = this;
    var info = function () {
      var p = val(at), x0 = p[0], y0 = p[1], h = 1e-4;
      var z0 = f(x0, y0), fx = (f(x0 + h, y0) - f(x0 - h, y0)) / (2 * h), fy = (f(x0, y0 + h) - f(x0, y0 - h)) / (2 * h);
      return { x: x0, y: y0, z: z0, fx: fx, fy: fy };
    };
    var poly = this.polygon(function () {
      var t = info(), s = val(o.size) || 0.8;
      if (![t.z, t.fx, t.fy].every(isFinite)) return [];
      return [[-s, -s], [s, -s], [s, s], [-s, s]].map(function (d) { return [t.x + d[0], t.y + d[1], t.z + t.fx * d[0] + t.fy * d[1]]; });
    }, { color: o.color || 'orange', opacity: o.opacity === undefined ? 0.45 : o.opacity, visible: o.visible });
    this.point(function () { var t = info(); return [t.x, t.y, t.z]; }, { color: o.pointColor || 'red', label: o.label, visible: o.visible });
    poly.info = info;
    return poly;
  };

  /** 文字 / 公式：s.text([x,y,z], '$P$') */
  Plot3D.prototype.text = function (pos, str, o) {
    o = o || {};
    return this._add('text', o, function (track) { var p = val(pos); if (is3(p)) track(p[2]); return is3(p) ? p : null; },
      function (p, P) { var q = P.project(p); this.plot._label(this.id, val(str), q[0], q[1], { color: o.color ? MK.color(o.color) : '#111827', dx: o.dx, dy: o.dy }); });
  };

  Plot3D.prototype._diagnose = function () {
    var out = [];
    if (!this.W || !this.H) return out;
    if (!this.elements.length) { out.push('三维图没有添加任何元素（空图）。'); return out; }
    this.elements.forEach(function (e, i) {
      var k = e._ink;
      if (!k || !e._visible()) return;
      if ((e.kind === 'surface' || e.kind === 'parametricSurface' || e.kind === 'curve') && k.finite === 0) out.push(e.kind + ' #' + (i + 1) + ' 没有任何有限的取值（检查函数表达式）。');
      else if ((e.kind === 'surface' || e.kind === 'parametricSurface') && k.inView === 0) out.push(e.kind + ' #' + (i + 1) + ' 完全落在 z 范围之外，请调整 MK.plot3d 的 z 范围。');
    });
    return out;
  };

  Plot3D.prototype._snapshot = function (maxW) {
    var scale = Math.min(1, (maxW || 560) / this.W);
    var c = doc.createElement('canvas');
    c.width = Math.round(this.W * scale); c.height = Math.round(this.H * scale);
    c.getContext('2d').drawImage(this.canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  };

  /** 创建三维图：MK.plot3d('#id', {x:[-2,2], y:[-2,2], z:[-1,4], height:420, azimuth:35, elevation:24, equal:false}) */
  MK.plot3d = function (target, opts) { return new Plot3D(target, opts); };
  MK.Plot3D = Plot3D;
})(window);
