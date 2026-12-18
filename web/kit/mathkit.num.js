/* MathKit · 数值工具与安全表达式解析（不依赖 DOM，可在 Node 中单测）
 * 暴露为 MK.num / MK.parse / MK.C / MK.rng
 */
(function (root) {
  'use strict';
  var MK = root.MK = root.MK || {};

  // ---------------------------------------------------------------- 基础
  var num = {};

  num.clamp = function (x, a, b) { return x < a ? a : (x > b ? b : x); };
  num.lerp = function (a, b, t) { return a + (b - a) * t; };

  num.linspace = function (a, b, n) {
    n = Math.max(2, Math.floor(n || 100));
    var out = new Array(n), h = (b - a) / (n - 1);
    for (var i = 0; i < n; i++) out[i] = a + h * i;
    out[n - 1] = b;
    return out;
  };

  // range(n) -> 0..n-1 ; range(a,b) -> a..b-1 ; range(a,b,step)
  num.range = function (a, b, step) {
    if (b === undefined) { b = a; a = 0; }
    step = step || 1;
    var out = [];
    if (step > 0) for (var i = a; i < b - 1e-12; i += step) out.push(i);
    else for (var j = a; j > b + 1e-12; j += step) out.push(j);
    return out;
  };

  /** 把数字格式化成便于阅读的字符串：去掉多余的 0，极大/极小时用科学计数法。 */
  num.fmt = function (x, digits) {
    if (digits === undefined) digits = 3;
    if (typeof x !== 'number') return String(x);
    if (!isFinite(x)) return isNaN(x) ? '无定义' : (x > 0 ? '+∞' : '−∞');
    if (x === 0) return '0';
    var ax = Math.abs(x);
    var s;
    if (ax >= 1e6 || ax < Math.pow(10, -Math.max(digits, 1) - 1)) {
      s = x.toExponential(Math.max(0, Math.min(digits, 6)));
      var parts = s.split('e');
      var mant = parts[0].indexOf('.') >= 0 ? parts[0].replace(/0+$/, '').replace(/\.$/, '') : parts[0];
      s = mant + 'e' + parts[1].replace('+', '');
    } else {
      s = x.toFixed(digits);
      if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
      if (s === '-0') s = '0';
    }
    return s.replace('-', '−');
  };

  /** 同 fmt，但输出可直接放进 TeX（负号用 -，科学计数法写成 a\times 10^{b}）。 */
  num.tex = function (x, digits) {
    if (typeof x !== 'number') return String(x);
    if (!isFinite(x)) return isNaN(x) ? '\\text{无定义}' : (x > 0 ? '+\\infty' : '-\\infty');
    var s = num.fmt(x, digits).replace('−', '-');
    var m = /^(-?[\d.]+)e(-?\d+)$/.exec(s);
    if (m) return m[1] + '\\times 10^{' + m[2] + '}';
    return s;
  };

  // ---------------------------------------------------------------- 微积分
  /** 中心差分求导（自适应步长）。 */
  num.deriv = function (f, x, h) {
    h = h || Math.max(1e-5, Math.abs(x) * 1e-5);
    // Richardson 外推，精度 O(h^4)
    var d1 = (f(x + h) - f(x - h)) / (2 * h);
    var d2 = (f(x + h / 2) - f(x - h / 2)) / h;
    var d = (4 * d2 - d1) / 3;
    return isFinite(d) ? d : d2;
  };

  num.deriv2 = function (f, x, h) {
    h = h || Math.max(1e-3, Math.abs(x) * 1e-3);
    return (f(x + h) - 2 * f(x) + f(x - h)) / (h * h);
  };

  /** 复合 Simpson 积分。n 默认 400（自动取偶数）。 */
  num.integrate = function (f, a, b, n) {
    if (a === b) return 0;
    n = Math.max(2, Math.floor(n || 400));
    if (n % 2) n++;
    var h = (b - a) / n, s = f(a) + f(b);
    for (var i = 1; i < n; i++) s += f(a + i * h) * (i % 2 ? 4 : 2);
    return s * h / 3;
  };

  /** 黎曼和。rule: 'left' | 'right' | 'mid' | 'trap' | 'upper' | 'lower'
   *  返回 { sum, rects:[[x0,0,x1,h],...] }（trap 规则下 rects 为梯形顶点由调用方自行处理）。 */
  num.riemann = function (f, a, b, n, rule) {
    n = Math.max(1, Math.floor(n));
    rule = rule || 'left';
    var h = (b - a) / n, sum = 0, rects = [];
    for (var i = 0; i < n; i++) {
      var x0 = a + i * h, x1 = x0 + h, y;
      if (rule === 'left') y = f(x0);
      else if (rule === 'right') y = f(x1);
      else if (rule === 'mid') y = f((x0 + x1) / 2);
      else if (rule === 'trap') y = (f(x0) + f(x1)) / 2;
      else {
        // upper / lower：在小区间内取样近似上、下确界
        var m = rule === 'upper' ? -Infinity : Infinity;
        for (var k = 0; k <= 24; k++) {
          var v = f(x0 + (x1 - x0) * k / 24);
          if (!isFinite(v)) continue;
          m = rule === 'upper' ? Math.max(m, v) : Math.min(m, v);
        }
        y = m;
      }
      if (isFinite(y)) sum += y * h;
      rects.push([x0, 0, x1, y]);
    }
    return { sum: sum, rects: rects, h: h };
  };

  /** 求和 Σ_{k=a}^{b} term(k)。 */
  num.sum = function (term, a, b) {
    var s = 0;
    for (var k = a; k <= b; k++) s += term(k);
    return s;
  };

  num.prod = function (term, a, b) {
    var s = 1;
    for (var k = a; k <= b; k++) s *= term(k);
    return s;
  };

  /** 二分法求根（要求 f(a) 与 f(b) 异号），失败返回 NaN。 */
  num.bisect = function (f, a, b, tol) {
    var fa = f(a), fb = f(b);
    if (!isFinite(fa) || !isFinite(fb)) return NaN;
    if (fa === 0) return a;
    if (fb === 0) return b;
    if (fa * fb > 0) return NaN;
    tol = tol || 1e-10;
    for (var i = 0; i < 200 && Math.abs(b - a) > tol; i++) {
      var m = (a + b) / 2, fm = f(m);
      if (fm === 0) return m;
      if (fa * fm < 0) { b = m; fb = fm; } else { a = m; fa = fm; }
    }
    return (a + b) / 2;
  };

  /** 在 [a,b] 上扫描并用二分法求出所有（变号的）根。 */
  num.roots = function (f, a, b, n) {
    n = n || 400;
    var out = [], h = (b - a) / n, x0 = a, y0 = f(a);
    for (var i = 1; i <= n; i++) {
      var x1 = a + i * h, y1 = f(x1);
      if (isFinite(y0) && isFinite(y1)) {
        if (y0 === 0) out.push(x0);
        else if (y0 * y1 < 0) {
          var r = num.bisect(f, x0, x1);
          // 排除像 1/x 这样的假根（极点处变号）
          if (isFinite(r) && Math.abs(f(r)) < 1e-6 * (1 + Math.abs(y0) + Math.abs(y1))) out.push(r);
        }
      }
      x0 = x1; y0 = y1;
    }
    if (isFinite(y0) && y0 === 0) out.push(x0);
    return out;
  };

  /** 牛顿法，返回 { root, steps:[x0,x1,...], converged }。 */
  num.newton = function (f, x0, opts) {
    opts = opts || {};
    var df = opts.df || function (x) { return num.deriv(f, x); };
    var maxIter = opts.maxIter || 50, tol = opts.tol || 1e-12;
    var steps = [x0], x = x0, ok = false;
    for (var i = 0; i < maxIter; i++) {
      var d = df(x), fx = f(x);
      if (!isFinite(d) || !isFinite(fx) || d === 0) break;
      var xn = x - fx / d;
      steps.push(xn);
      if (Math.abs(xn - x) < tol) { x = xn; ok = true; break; }
      x = xn;
    }
    return { root: x, steps: steps, converged: ok };
  };

  /** 常微分方程 y' = f(t, y) 的数值解。y 可以是数或数组。method: 'rk4' | 'euler' | 'heun'。
   *  返回 [[t0,y0],[t1,y1],...] */
  num.ode = function (f, t0, y0, t1, n, method) {
    n = Math.max(1, Math.floor(n || 200));
    method = method || 'rk4';
    var isVec = Array.isArray(y0);
    var add = function (a, b, s) {
      if (!isVec) return a + b * s;
      var r = new Array(a.length);
      for (var i = 0; i < a.length; i++) r[i] = a[i] + b[i] * s;
      return r;
    };
    var h = (t1 - t0) / n, t = t0, y = isVec ? y0.slice() : y0;
    var out = [[t, y]];
    for (var i = 0; i < n; i++) {
      var k1 = f(t, y), yn;
      if (method === 'euler') {
        yn = add(y, k1, h);
      } else if (method === 'heun') {
        var k2h = f(t + h, add(y, k1, h));
        yn = add(add(y, k1, h / 2), k2h, h / 2);
      } else {
        var k2 = f(t + h / 2, add(y, k1, h / 2));
        var k3 = f(t + h / 2, add(y, k2, h / 2));
        var k4 = f(t + h, add(y, k3, h));
        yn = add(add(add(add(y, k1, h / 6), k2, h / 3), k3, h / 3), k4, h / 6);
      }
      t = t0 + (i + 1) * h; y = yn;
      out.push([t, y]);
      if (isVec ? y.some(function (v) { return !isFinite(v); }) : !isFinite(y)) break;
    }
    return out;
  };

  // ---------------------------------------------------------------- 组合与数论
  num.factorial = function (n) {
    if (n < 0 || n !== Math.floor(n)) return num.gamma(n + 1);
    var r = 1;
    for (var i = 2; i <= n; i++) r *= i;
    return r;
  };

  num.binom = function (n, k) {
    if (k < 0 || k > n) return 0;
    k = Math.min(k, n - k);
    var r = 1;
    for (var i = 1; i <= k; i++) r = r * (n - k + i) / i;
    return Math.round(r);
  };

  num.gcd = function (a, b) {
    a = Math.abs(Math.round(a)); b = Math.abs(Math.round(b));
    while (b) { var t = a % b; a = b; b = t; }
    return a;
  };
  num.lcm = function (a, b) { return a && b ? Math.abs(a * b) / num.gcd(a, b) : 0; };
  num.mod = function (a, n) { return ((a % n) + n) % n; };

  num.isPrime = function (n) {
    if (n < 2 || n !== Math.floor(n)) return false;
    if (n < 4) return true;
    if (n % 2 === 0 || n % 3 === 0) return false;
    for (var i = 5; i * i <= n; i += 6) if (n % i === 0 || n % (i + 2) === 0) return false;
    return true;
  };

  num.primes = function (max) {
    var sieve = new Uint8Array(max + 1), out = [];
    for (var i = 2; i <= max; i++) {
      if (!sieve[i]) { out.push(i); for (var j = i * i; j <= max; j += i) sieve[j] = 1; }
    }
    return out;
  };

  /** Lanczos 近似的 Γ 函数。 */
  num.gamma = function (z) {
    if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * num.gamma(1 - z));
    z -= 1;
    var g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
      771.32342877765313, -176.61502916214059, 12.507343278686905,
      -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    var x = c[0];
    for (var i = 1; i < g + 2; i++) x += c[i] / (z + i);
    var t = z + g + 0.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
  };

  // ---------------------------------------------------------------- 概率统计
  num.mean = function (a) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i]; return a.length ? s / a.length : NaN; };
  num.variance = function (a, sample) {
    var m = num.mean(a), s = 0;
    for (var i = 0; i < a.length; i++) s += (a[i] - m) * (a[i] - m);
    var d = sample ? a.length - 1 : a.length;
    return d > 0 ? s / d : NaN;
  };
  num.std = function (a, sample) { return Math.sqrt(num.variance(a, sample)); };

  /** 直方图：返回 [{x0,x1,count,density}]。opts: {bins, range:[a,b]} */
  num.hist = function (data, opts) {
    opts = opts || {};
    var bins = Math.max(1, Math.floor(opts.bins || 20));
    var lo = opts.range ? opts.range[0] : Math.min.apply(null, data);
    var hi = opts.range ? opts.range[1] : Math.max.apply(null, data);
    if (!(hi > lo)) { hi = lo + 1; }
    var w = (hi - lo) / bins, counts = new Array(bins).fill(0), n = 0;
    for (var i = 0; i < data.length; i++) {
      var v = data[i];
      if (!(v >= lo && v <= hi)) continue;
      var k = Math.min(bins - 1, Math.floor((v - lo) / w));
      counts[k]++; n++;
    }
    return counts.map(function (c, k) {
      return { x0: lo + k * w, x1: lo + (k + 1) * w, count: c, density: n ? c / (n * w) : 0 };
    });
  };

  num.normalPdf = function (x, mu, sigma) {
    mu = mu || 0; sigma = sigma === undefined ? 1 : sigma;
    var z = (x - mu) / sigma;
    return Math.exp(-z * z / 2) / (sigma * Math.sqrt(2 * Math.PI));
  };

  num.erf = function (x) {
    // Abramowitz–Stegun 7.1.26，最大误差约 1.5e-7
    var s = x < 0 ? -1 : 1; x = Math.abs(x);
    var t = 1 / (1 + 0.3275911 * x);
    var y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
    return s * y;
  };

  num.normalCdf = function (x, mu, sigma) {
    mu = mu || 0; sigma = sigma === undefined ? 1 : sigma;
    return 0.5 * (1 + num.erf((x - mu) / (sigma * Math.SQRT2)));
  };

  num.binomPmf = function (k, n, p) {
    if (k < 0 || k > n || k !== Math.floor(k)) return 0;
    // 用对数避免大 n 溢出
    var lg = 0;
    for (var i = 1; i <= k; i++) lg += Math.log((n - k + i) / i);
    return Math.exp(lg + k * Math.log(p || 1e-300) + (n - k) * Math.log(1 - p || 1e-300));
  };

  num.poissonPmf = function (k, lambda) {
    if (k < 0 || k !== Math.floor(k)) return 0;
    var lg = -lambda + k * Math.log(lambda);
    for (var i = 2; i <= k; i++) lg -= Math.log(i);
    return Math.exp(lg);
  };

  /** 可复现的随机数发生器（mulberry32）。rng() ∈ [0,1)；附带 normal / int / choice / shuffle。 */
  MK.rng = function (seed) {
    var a = (seed === undefined ? Math.floor(Math.random() * 4294967296) : seed) >>> 0;
    var r = function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
    r.uniform = function (lo, hi) { return lo + (hi - lo) * r(); };
    r.int = function (lo, hi) { return lo + Math.floor(r() * (hi - lo + 1)); };
    r.normal = function (mu, sigma) {
      var u = 0, v = 0;
      while (u === 0) u = r();
      while (v === 0) v = r();
      var z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
      return (mu || 0) + (sigma === undefined ? 1 : sigma) * z;
    };
    r.exponential = function (lambda) { var u = 0; while (u === 0) u = r(); return -Math.log(u) / (lambda || 1); };
    r.bernoulli = function (p) { return r() < p ? 1 : 0; };
    r.choice = function (arr) { return arr[Math.floor(r() * arr.length)]; };
    r.shuffle = function (arr) {
      var b = arr.slice();
      for (var i = b.length - 1; i > 0; i--) { var j = Math.floor(r() * (i + 1)); var t = b[i]; b[i] = b[j]; b[j] = t; }
      return b;
    };
    return r;
  };

  // ---------------------------------------------------------------- 线性代数（小矩阵）
  var mat = {};
  mat.identity = function (n) {
    var m = [];
    for (var i = 0; i < n; i++) { m.push([]); for (var j = 0; j < n; j++) m[i].push(i === j ? 1 : 0); }
    return m;
  };
  mat.transpose = function (A) { return A[0].map(function (_, j) { return A.map(function (r) { return r[j]; }); }); };
  mat.mul = function (A, B) {
    // 矩阵×矩阵 或 矩阵×向量
    if (!Array.isArray(B[0])) {
      return A.map(function (r) { var s = 0; for (var k = 0; k < r.length; k++) s += r[k] * B[k]; return s; });
    }
    var n = A.length, m = B[0].length, p = B.length, C = [];
    for (var i = 0; i < n; i++) {
      C.push(new Array(m).fill(0));
      for (var j = 0; j < m; j++) for (var k = 0; k < p; k++) C[i][j] += A[i][k] * B[k][j];
    }
    return C;
  };
  mat.add = function (A, B) { return A.map(function (r, i) { return r.map(function (v, j) { return v + B[i][j]; }); }); };
  mat.scale = function (A, s) { return A.map(function (r) { return r.map(function (v) { return v * s; }); }); };
  mat.det = function (A) {
    var n = A.length, M = A.map(function (r) { return r.slice(); }), d = 1;
    for (var c = 0; c < n; c++) {
      var p = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-14) return 0;
      if (p !== c) { var t = M[p]; M[p] = M[c]; M[c] = t; d = -d; }
      d *= M[c][c];
      for (var r2 = c + 1; r2 < n; r2++) {
        var f = M[r2][c] / M[c][c];
        for (var k = c; k < n; k++) M[r2][k] -= f * M[c][k];
      }
    }
    return d;
  };
  mat.inv = function (A) {
    var n = A.length, M = A.map(function (r, i) { return r.concat(mat.identity(n)[i]); });
    for (var c = 0; c < n; c++) {
      var p = c;
      for (var r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
      if (Math.abs(M[p][c]) < 1e-14) return null;
      var t = M[p]; M[p] = M[c]; M[c] = t;
      var d = M[c][c];
      for (var k = 0; k < 2 * n; k++) M[c][k] /= d;
      for (var r2 = 0; r2 < n; r2++) {
        if (r2 === c) continue;
        var f = M[r2][c];
        if (f === 0) continue;
        for (var k2 = 0; k2 < 2 * n; k2++) M[r2][k2] -= f * M[c][k2];
      }
    }
    return M.map(function (r) { return r.slice(n); });
  };
  /** 解线性方程组 Ax=b，奇异时返回 null。 */
  mat.solve = function (A, b) {
    var inv = mat.inv(A);
    return inv ? mat.mul(inv, b) : null;
  };
  /** 行最简形（RREF），返回 { R, rank, pivots }。 */
  mat.rref = function (A, tol) {
    tol = tol || 1e-10;
    var R = A.map(function (r) { return r.slice(); }), rows = R.length, cols = R[0].length, lead = 0, pivots = [];
    for (var r = 0; r < rows && lead < cols; r++) {
      var i = r;
      while (Math.abs(R[i][lead]) < tol) {
        i++;
        if (i === rows) { i = r; lead++; if (lead === cols) return { R: R, rank: pivots.length, pivots: pivots }; }
      }
      var t = R[i]; R[i] = R[r]; R[r] = t;
      var d = R[r][lead];
      for (var k = 0; k < cols; k++) R[r][k] /= d;
      for (var j = 0; j < rows; j++) {
        if (j === r) continue;
        var f = R[j][lead];
        if (Math.abs(f) < tol) continue;
        for (var k2 = 0; k2 < cols; k2++) R[j][k2] -= f * R[r][k2];
      }
      pivots.push(lead);
      lead++;
    }
    for (var a = 0; a < rows; a++) for (var b = 0; b < cols; b++) if (Math.abs(R[a][b]) < tol) R[a][b] = 0;
    return { R: R, rank: pivots.length, pivots: pivots };
  };
  /** 2×2 实矩阵的特征值与特征向量。
   *  返回 { real:true, values:[l1,l2], vectors:[[x,y],[x,y]] } 或 { real:false, re, im }（共轭复根 re±im·i） */
  mat.eig2 = function (A) {
    var a = A[0][0], b = A[0][1], c = A[1][0], d = A[1][1];
    var tr = a + d, det = a * d - b * c, disc = tr * tr / 4 - det;
    if (disc < -1e-12) return { real: false, re: tr / 2, im: Math.sqrt(-disc), trace: tr, det: det };
    var s = Math.sqrt(Math.max(0, disc)), l1 = tr / 2 + s, l2 = tr / 2 - s;
    var vec = function (l) {
      var v;
      if (Math.abs(b) > 1e-12) v = [b, l - a];
      else if (Math.abs(c) > 1e-12) v = [l - d, c];
      else v = Math.abs(l - a) < 1e-12 ? [1, 0] : [0, 1];
      var n = Math.hypot(v[0], v[1]) || 1;
      return [v[0] / n, v[1] / n];
    };
    var v1 = vec(l1), v2 = vec(l2);
    if (Math.abs(l1 - l2) < 1e-12 && Math.abs(b) < 1e-12 && Math.abs(c) < 1e-12) { v1 = [1, 0]; v2 = [0, 1]; }
    return { real: true, values: [l1, l2], vectors: [v1, v2], trace: tr, det: det };
  };
  num.mat = mat;

  // 向量小工具
  var vec = {};
  vec.add = function (a, b) { return a.map(function (v, i) { return v + b[i]; }); };
  vec.sub = function (a, b) { return a.map(function (v, i) { return v - b[i]; }); };
  vec.scale = function (a, s) { return a.map(function (v) { return v * s; }); };
  vec.dot = function (a, b) { var s = 0; for (var i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
  vec.norm = function (a) { return Math.sqrt(vec.dot(a, a)); };
  vec.unit = function (a) { var n = vec.norm(a) || 1; return vec.scale(a, 1 / n); };
  vec.cross = function (a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; };
  vec.proj = function (a, onto) { var d = vec.dot(onto, onto); return d ? vec.scale(onto, vec.dot(a, onto) / d) : onto.map(function () { return 0; }); };
  vec.angle = function (a, b) { return Math.acos(num.clamp(vec.dot(a, b) / ((vec.norm(a) * vec.norm(b)) || 1), -1, 1)); };
  num.vec = vec;

  // ---------------------------------------------------------------- 复数（用 [re, im] 表示）
  var C = {};
  C.of = function (re, im) { return [re, im || 0]; };
  C.polar = function (r, theta) { return [r * Math.cos(theta), r * Math.sin(theta)]; };
  C.add = function (a, b) { return [a[0] + b[0], a[1] + b[1]]; };
  C.sub = function (a, b) { return [a[0] - b[0], a[1] - b[1]]; };
  C.mul = function (a, b) { return [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]]; };
  C.div = function (a, b) { var d = b[0] * b[0] + b[1] * b[1]; return [(a[0] * b[0] + a[1] * b[1]) / d, (a[1] * b[0] - a[0] * b[1]) / d]; };
  C.scale = function (a, s) { return [a[0] * s, a[1] * s]; };
  C.conj = function (a) { return [a[0], -a[1]]; };
  C.abs = function (a) { return Math.hypot(a[0], a[1]); };
  C.arg = function (a) { return Math.atan2(a[1], a[0]); };
  C.exp = function (a) { var e = Math.exp(a[0]); return [e * Math.cos(a[1]), e * Math.sin(a[1])]; };
  C.log = function (a) { return [Math.log(C.abs(a)), C.arg(a)]; };
  C.pow = function (a, n) {
    // n 可以是实数或复数
    if (a[0] === 0 && a[1] === 0) return [0, 0];
    var ln = C.log(a), w = typeof n === 'number' ? [n, 0] : n;
    return C.exp(C.mul(w, ln));
  };
  C.sqrt = function (a) { return C.pow(a, 0.5); };
  C.sin = function (a) { return [Math.sin(a[0]) * Math.cosh(a[1]), Math.cos(a[0]) * Math.sinh(a[1])]; };
  C.cos = function (a) { return [Math.cos(a[0]) * Math.cosh(a[1]), -Math.sin(a[0]) * Math.sinh(a[1])]; };
  C.inv = function (a) { return C.div([1, 0], a); };
  /** 多项式求值（Horner），coeffs 从最高次到常数项，每个系数是数或 [re,im]。 */
  C.poly = function (coeffs, z) {
    var r = [0, 0];
    for (var i = 0; i < coeffs.length; i++) {
      var c = typeof coeffs[i] === 'number' ? [coeffs[i], 0] : coeffs[i];
      r = C.add(C.mul(r, z), c);
    }
    return r;
  };
  C.fmt = function (a, digits) {
    var re = num.fmt(a[0], digits), im = num.fmt(Math.abs(a[1]), digits);
    if (Math.abs(a[1]) < 1e-12) return re;
    if (Math.abs(a[0]) < 1e-12) return (a[1] < 0 ? '−' : '') + im + 'i';
    return re + (a[1] < 0 ? ' − ' : ' + ') + im + 'i';
  };
  MK.C = C;

  // ---------------------------------------------------------------- 安全表达式解析
  // 语法：+ - * / ^（右结合），一元负号，括号，函数调用，隐式乘法（2x、3sin(x)、(x+1)(x-1)、x y），
  //       绝对值 |x|，阶乘 n!，常数 pi/π/e，比较运算不支持。
  var FUNCS = {
    sin: Math.sin, cos: Math.cos, tan: Math.tan,
    asin: Math.asin, acos: Math.acos, atan: Math.atan, atan2: Math.atan2,
    arcsin: Math.asin, arccos: Math.acos, arctan: Math.atan,
    sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    sec: function (x) { return 1 / Math.cos(x); },
    csc: function (x) { return 1 / Math.sin(x); },
    cot: function (x) { return 1 / Math.tan(x); },
    exp: Math.exp, ln: Math.log, log: Math.log, lg: Math.log10, log10: Math.log10, log2: Math.log2,
    sqrt: Math.sqrt, cbrt: Math.cbrt, abs: Math.abs, sign: Math.sign, sgn: Math.sign,
    floor: Math.floor, ceil: Math.ceil, round: Math.round,
    min: Math.min, max: Math.max, pow: Math.pow, hypot: Math.hypot,
    gamma: num.gamma, erf: num.erf,
    fact: num.factorial, factorial: num.factorial, binom: num.binom,
    heaviside: function (x) { return x >= 0 ? 1 : 0; },
    sinc: function (x) { return x === 0 ? 1 : Math.sin(x) / x; }
  };
  var has = function (o, k) { return Object.prototype.hasOwnProperty.call(o, k); };
  var CONSTS = { pi: Math.PI, 'π': Math.PI, e: Math.E, tau: 2 * Math.PI, phi: (1 + Math.sqrt(5)) / 2, inf: Infinity };

  function tokenize(src) {
    var tokens = [], i = 0, n = src.length;
    while (i < n) {
      var ch = src[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (/[0-9.]/.test(ch)) {
        var m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i));
        if (!m) throw new Error('无法识别的数字：' + src.slice(i, i + 8));
        tokens.push({ t: 'num', v: parseFloat(m[0]) });
        i += m[0].length; continue;
      }
      if (/[A-Za-z_α-ωΑ-Ω]/.test(ch)) {
        var m2 = /^[A-Za-z_α-ωΑ-Ω][A-Za-z0-9_α-ωΑ-Ω]*/.exec(src.slice(i));
        tokens.push({ t: 'id', v: m2[0] });
        i += m2[0].length; continue;
      }
      if (ch === '*' && src[i + 1] === '*') { tokens.push({ t: 'op', v: '^' }); i += 2; continue; }
      if ('+-*/^(),|!'.indexOf(ch) >= 0) { tokens.push({ t: 'op', v: ch }); i++; continue; }
      if (ch === '×' || ch === '·') { tokens.push({ t: 'op', v: '*' }); i++; continue; }
      if (ch === '÷') { tokens.push({ t: 'op', v: '/' }); i++; continue; }
      if (ch === '−') { tokens.push({ t: 'op', v: '-' }); i++; continue; }
      if (ch === '（') { tokens.push({ t: 'op', v: '(' }); i++; continue; }
      if (ch === '）') { tokens.push({ t: 'op', v: ')' }); i++; continue; }
      if (ch === '，') { tokens.push({ t: 'op', v: ',' }); i++; continue; }
      throw new Error('无法识别的字符 “' + ch + '”');
    }
    return tokens;
  }

  /** 把表达式字符串编译成函数。vars 是变量名数组（默认 ['x']）。
   *  MK.parse('x^2 + 2sin(x)')(1.5)；MK.parse('x^2 - y^2', ['x','y'])(1, 2)
   *  解析失败时抛出带中文说明的 Error。 */
  MK.parse = function (src, vars) {
    if (typeof src !== 'string') throw new Error('表达式必须是字符串');
    vars = vars || ['x'];
    if (typeof vars === 'string') vars = [vars];
    var tokens = tokenize(src), pos = 0;
    if (!tokens.length) throw new Error('表达式为空');
    // 把形如 "xy" 的未知标识符拆成单字母变量的乘积（仅当每个字母都是变量或常数时）
    function splitIdent(name) {
      if (vars.indexOf(name) >= 0 || has(FUNCS, name) || has(CONSTS, name)) return null;
      var parts = name.split('');
      for (var k = 0; k < parts.length; k++) {
        if (vars.indexOf(parts[k]) < 0 && !has(CONSTS, parts[k])) return null;
      }
      return parts;
    }
    function peek() { return tokens[pos]; }
    function isOp(v) { var t = tokens[pos]; return t && t.t === 'op' && t.v === v; }
    function eat(v) {
      if (!isOp(v)) throw new Error('这里应该是 “' + v + '”' + (tokens[pos] ? '，却遇到了 “' + tokens[pos].v + '”' : '，但表达式已结束'));
      pos++;
    }
    function startsPrimary(t, inAbs) {
      if (!t) return false;
      if (t.t === 'num' || t.t === 'id') return true;
      if (t.t === 'op' && t.v === '(') return true;
      if (t.t === 'op' && t.v === '|' && !inAbs) return true;
      return false;
    }
    var absDepth = 0;

    function parseExpr() {
      var node = parseTerm();
      while (isOp('+') || isOp('-')) {
        var op = tokens[pos++].v, rhs = parseTerm();
        node = (function (a, b, o) {
          return o === '+' ? function (s) { return a(s) + b(s); } : function (s) { return a(s) - b(s); };
        })(node, rhs, op);
      }
      return node;
    }
    function parseTerm() {
      var node = parseUnary();
      for (;;) {
        if (isOp('*') || isOp('/')) {
          var op = tokens[pos++].v, rhs = parseUnary();
          node = (function (a, b, o) {
            return o === '*' ? function (s) { return a(s) * b(s); } : function (s) { return a(s) / b(s); };
          })(node, rhs, op);
        } else if (startsPrimary(peek(), absDepth > 0)) {
          // 隐式乘法：2x、x(x+1)、2 sin(x)
          var rhs2 = parsePower();
          node = (function (a, b) { return function (s) { return a(s) * b(s); }; })(node, rhs2);
        } else break;
      }
      return node;
    }
    function parseUnary() {
      if (isOp('-')) { pos++; var u = parseUnary(); return function (s) { return -u(s); }; }
      if (isOp('+')) { pos++; return parseUnary(); }
      return parsePower();
    }
    function parsePower() {
      var base = parsePostfix();
      if (isOp('^')) {
        pos++;
        var exp = parseUnary(); // 右结合，且允许 2^-x
        return function (s) { return Math.pow(base(s), exp(s)); };
      }
      return base;
    }
    function parsePostfix() {
      var node = parsePrimary();
      while (isOp('!')) {
        pos++;
        node = (function (a) { return function (s) { return num.factorial(a(s)); }; })(node);
      }
      return node;
    }
    function parsePrimary() {
      var t = tokens[pos];
      if (!t) throw new Error('表达式不完整');
      if (t.t === 'num') { pos++; var v = t.v; return function () { return v; }; }
      if (t.t === 'op' && t.v === '(') {
        pos++;
        var saved = absDepth; absDepth = 0;
        var inner = parseExpr();
        absDepth = saved;
        eat(')');
        return inner;
      }
      if (t.t === 'op' && t.v === '|') {
        pos++; absDepth++;
        var a = parseExpr();
        absDepth--;
        eat('|');
        return function (s) { return Math.abs(a(s)); };
      }
      if (t.t === 'id') {
        pos++;
        var name = t.v;
        if (isOp('(') && has(FUNCS, name) && vars.indexOf(name) < 0) {
          pos++;
          var saved2 = absDepth; absDepth = 0;
          var args = [];
          if (!isOp(')')) {
            args.push(parseExpr());
            while (isOp(',')) { pos++; args.push(parseExpr()); }
          }
          absDepth = saved2;
          eat(')');
          var fn = FUNCS[name];
          if (args.length === 1) { var a0 = args[0]; return function (s) { return fn(a0(s)); }; }
          return function (s) { return fn.apply(null, args.map(function (g) { return g(s); })); };
        }
        var idx = vars.indexOf(name);
        if (idx >= 0) return function (s) { return s[idx]; };
        if (has(FUNCS, name)) {
          // 允许 "sin x" 这种不带括号的写法：作用于紧随其后的幂
          var argNode = parseUnaryForBareFn();
          var f2 = FUNCS[name];
          return function (s) { return f2(argNode(s)); };
        }
        if (has(CONSTS, name)) { var cv = CONSTS[name]; return function () { return cv; }; }
        var parts = splitIdent(name);
        if (parts) {
          var fs = parts.map(function (p) {
            var i2 = vars.indexOf(p);
            if (i2 >= 0) return function (s) { return s[i2]; };
            var c2 = CONSTS[p];
            return function () { return c2; };
          });
          return function (s) { var r = 1; for (var k = 0; k < fs.length; k++) r *= fs[k](s); return r; };
        }
        throw new Error('不认识的符号 “' + name + '”（可用变量：' + vars.join(', ') + '）');
      }
      throw new Error('这里不应该出现 “' + t.v + '”');
    }
    function parseUnaryForBareFn() {
      if (!startsPrimary(peek(), absDepth > 0) && !isOp('-')) throw new Error('函数后面缺少自变量，例如 sin(x)');
      return parseUnary();
    }

    var tree = parseExpr();
    if (pos < tokens.length) throw new Error('多余的内容：“' + tokens[pos].v + '”');
    var nv = vars.length;
    var compiled = function () {
      var s = arguments.length === 1 && Array.isArray(arguments[0]) ? arguments[0] : arguments;
      if (s.length < nv) {
        var padded = new Array(nv);
        for (var k = 0; k < nv; k++) padded[k] = s[k];
        s = padded;
      }
      return tree(s);
    };
    compiled.source = src;
    compiled.vars = vars.slice();
    return compiled;
  };

  /** 不抛异常的版本：返回 { f, error }。 */
  MK.tryParse = function (src, vars) {
    try { return { f: MK.parse(src, vars), error: null }; }
    catch (e) { return { f: null, error: e.message }; }
  };

  MK.num = num;
  if (typeof module !== 'undefined' && module.exports) module.exports = MK;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
