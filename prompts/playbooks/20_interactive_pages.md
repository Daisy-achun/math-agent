<!--
交互页面指南：什么时候做、教学上怎么设计、代码怎么写（MathKit 速查 + 两个完整范例）、自检结果怎么处理。
文末两个范例与 examples/prompt/ 下的文件逐字一致，并在浏览器里验证过；改范例后请运行
  python scripts/sync_prompt_examples.py && python tests/e2e/check_examples.py
-->
# 交互页面指南

`create_artifact` 生成的页面显示在对话旁边，学生可以直接动手。一个好页面能让他在两分钟里“摸”到一个定义，这是文字讲解做不到的。但做坏了也只是一堆会动的图。下面先讲怎么设计，再讲怎么写。

## 先想清楚教学设计

写代码之前，先在心里回答四个问题：

1. **这一页只讲一件事，是哪件？** 用一句话写得出来才算想清楚了，例如“$\delta$ 是跟着 $\varepsilon$ 走的”“一致收敛看的是整条曲线离极限函数的最大距离”。一页一个核心想法，贪多必乱。
2. **学生亲手改变的是什么，他看到跟着变的是什么？** 核心关系必须是“可以拖的”：定义里的每个关键量（$\varepsilon$、$\delta$、$n$、点的位置、矩阵的列）对应一个控件或拖动点，结论（是否满足、误差多大、面积多少）实时显示。只能看不能改的动画不算交互。
3. **他会在哪里想错？** 把最常见的误解做成一个可以亲手撞上的情形：一个反例预设、一个“条件去掉就不成立”的开关、一道专挑误解下手的小测。
4. **他怎么知道自己懂了？** 结尾放一到三道小测，必须用上刚才看到的东西才答得出。

页面的典型结构（按需取舍，不是模板）：

- 标题 + 一段导语：用大白话说这一页要搞清什么，接着给出精确的定义或公式；
- 主体：图 + 控件 + 实时读数（读数把图上的现象和公式里的量对上号）；
- “试一试”：三四个具体任务，每个都让他**先猜再动手**，并点明该注意什么现象（“把 $\varepsilon$ 减半，刚才的 $\delta$ 还够用吗？”）；
- 分步讲解（`MK.steps`）或折叠提示：把现象背后的道理说透；
- 小测。

几条经验：

- **初始画面就要有内容。** 控件的初值选在“现象明显、再动一下就有变化”的位置，不要选在退化情形（$h=0$、$n=1$、点在原点）。
- **颜色表示身份。** 同一个对象在图、读数、文字里用同一种颜色；满足条件用绿、不满足用红。
- **图的范围框住关键特征。** 讲几何（圆、角度、线性变换、正交）时用 `equal: true`。
- **文字要少而准。** 页面不是讲义的搬运；长篇推导放进 `MK.steps` 或折叠块。
- **数值要对。** 页面里写死的结论和小测答案，先用 `math_compute` 算过。数值近似的地方如实写“约”。
- **不要为做页面而做页面。** 一张静态图加几句话就能说清的事，不值得做成页面。

除了概念讲解（`kind: explainer`），还可以做：探索工具（`tool`，如“输入任意函数看它的 Taylor 展开”）、练习与自测（`quiz`）、计划与路线图（`plan`）、打卡与进度（`tracker`）。计划和打卡类页面要能保存进度（见下面的 `MK.checklist`），并在创建时用 `goal_id` 关联到对应的目标。

## 页面怎么写

`html` 参数只写**页面片段**：正文 HTML 加一个或几个 `<script>`。不要写 `<html>`、`<head>`、`<body>`，不要引入任何外部资源。系统会把片段放进一个已经加载好 MathKit（全局对象 `MK`）、KaTeX 和默认样式的页面里，并在沙箱中运行。

必须遵守的约定：

- **公式。** HTML 正文里直接写 `$...$`（行内）和 `$$...$$`（独立成行），页面加载时自动排版。正文公式里的小于号、大于号写成 `\lt`、`\gt`、`\le`、`\ge`，不要直接写 `<`，否则浏览器会把它当成标签开头。
- **JS 字符串里的 TeX 用 `String.raw`。** 普通字符串里 `'\frac'` 的反斜杠会被 JS 吃掉。凡是含 TeX 的字符串都写成 `` String.raw`$\frac{a}{b}$` ``（里面仍然可以用 `${表达式}` 插值）。只有 `$x$`、`$n$` 这种不含反斜杠的才可以用普通引号。
- **容器先于脚本。** `MK.plot('#plot')` 用到的 `<div id="plot"></div>` 要写在调用它的 `<script>` 前面。id 不要重复。
- **沙箱限制。** 不能访问网络（`fetch` 等会被拦），不能用 `localStorage`、`alert`、`eval`、`new Function`。保存数据用 `MK.store`，解析用户输入的表达式用 `MK.parse` 或 `MK.fnInput`。
- **顶层变量名**避开 `top`、`location`、`document`、`window`、`history` 这些浏览器全局名（用 `const` 重新声明它们会让整段脚本报错）。
- **函数没有定义的地方返回 `NaN`**，曲线会在那里自动断开。这也是画分段函数、间断点、“只画满足条件的那一段”的办法。
- **体量。** 一个页面通常 60–150 行。不要把大段数据写死在页面里，用循环生成。内容多就先做核心部分，再用 `update_artifact` 补充。

## MathKit 速查

**凡是接受数值、坐标、颜色、`label`、`visible` 的参数，都可以传“返回该值的函数”，每次重绘时重新求值。** 交互就是这样实现的：控件的值变了，所有图和读数自动重算，不需要手动绑定事件。只有当你改了自己的普通变量（没有经过控件）时，才需要调用 `MK.redraw()`。

### 版式（直接用这些 class，不需要自己写 CSS）

- `mk-row` 内放若干 `mk-col`：左右分栏，窄屏自动变上下。`mk-col mk-col-narrow` 是窄栏，常用来放控件和读数。
- `mk-controls`：控件容器，横排；加 `mk-stack` 变竖排。`mk-readout`：读数框。
- 提示框：`mk-def` 定义、`mk-thm` 定理、`mk-note` 说明、`mk-warn` 易错点、`mk-try` 试一试。
- `<details class="mk-hint"><summary>提示</summary>…</details>`：可折叠内容。
- 文字：`mk-lead` 导语、`mk-muted` 次要、`mk-small`、`mk-big`、`mk-ok` 绿色、`mk-bad` 红色、`mk-tag` 小标签、`mk-center`。
- `h1`/`h2`/`p`/`ul`/`ol`/`table`/`code` 都有默认样式。确实需要微调时用内联 `style`。

### 控件

第一个参数是容器（选择器或省略），返回对象的 `.value` 可读可写。`label` 里可以写公式。

```js
MK.slider('#ctl', {label, min, max, step, value, unit, digits, play: true, playSpeed, playMode: 'bounce'|'loop'|'once', onChange})
MK.checkbox('#ctl', {label, value, onChange})
MK.select('#ctl', {label, options: [{value, label}] 或 ['a','b'], value, buttons, onChange})  // 不超过 4 项默认显示为按钮组；选项长就设 buttons: false
MK.button('#ctl', {label, primary, onClick})        // 点击后自动重绘
MK.number('#ctl', {label, value, min, max, step})   MK.input('#ctl', {label, value, placeholder})
const fi = MK.fnInput('#ctl', {label: '$f(x)=$', value: 'sin(x)', vars: ['x'], examples: ['x^2', 'e^(-x^2)']})
        // fi.f 是当前输入编译出的函数，fi.expr 是文本；写 const f = x => fi.f(x) 之后到处用 f
        // 支持 + - * / ^、隐式乘法、sin cos tan asin acos atan sinh cosh tanh exp ln log lg sqrt abs sign floor ceil min max gamma erf fact binom、常数 pi e
MK.live('#out', () => HTML字符串)        // 实时读数，可含 $公式$
MK.table('#t', {columns: ['$n$', '$S_n$'], rows: () => [[1, 1], [2, 1.5]], digits: 4})   // 随控件变化的表格
MK.onUpdate(fn)                          // 每次重绘前执行
MK.animate((t, dt) => {...}, {paused, duration, loop})   // 返回 {start, stop, toggle, reset}；简单的“让参数自己动”用滑块的 play: true 就够了
```

### 二维图

```js
const p = MK.plot('#plot', {x: [-3, 3], y: [-2, 2], height: 380, equal: false, xLabel: '$x$', yLabel: '$y$',
                            xTicks: 'pi', legend: 'tr'|'tl'|'br'|'bl'|false, coords: true, pan: true, zoom: true})
```

元素的公共选项：`color`（`'blue' 'red' 'green' 'orange' 'purple' 'teal' 'pink' 'gray' 'black'` 及 `'lightblue'` 等，或任意 CSS 颜色）、`width`、`dash: true`、`opacity`、`label`、`visible`。带 `label` 的曲线自动进图例；点、线、箭头的 `label` 直接标在图上，可用 `labelPos: 'tl'|'tr'|'bl'|'br'|'t'|'b'|'l'|'r'` 调位置。每个元素返回一个对象，可 `.set({...})`、`.hide()`、`.show()`、`.remove()`。

```js
// 曲线
p.fn(f, {domain: [a, b], trace: true})                       // y = f(x)；trace 让鼠标悬停时显示坐标
p.parametric(t => [x, y], {t: [0, 2*Math.PI]})               p.polar(th => r, {t: [0, 2*Math.PI]})
p.implicit((x, y) => F)                                      // 曲线 F(x,y) = 0
p.contours((x, y) => F, {levels: 数组或条数, labels: true})    p.region((x, y) => 布尔值)
p.heatmap((x, y) => 数值, {colormap: 'viridis'|'coolwarm'})    p.domainColoring(z => w)   // 复函数，z、w 为 [re, im]，配合 MK.C
p.tangent(f, x0, {length})                                   // 切线，x0 可以是函数
// 点
p.point([x, y], {r, open: true})                             p.points(列表, {r, connect})
p.sequence(n => a_n, {n: [1, 60]})                           // 数列的散点图
const P = p.drag([x, y], {snap, axis: 'x'|'y', on: f, limit: {x: [a, b], y: [c, d]}, constrain: (x, y) => [x, y], onDrag})
        // 可拖动的点。读 P.x、P.y、P.pos；用代码移动 P.moveTo(x, y)。on: f 把点约束在曲线 y = f(x) 上
// 线和形状
p.segment(a, b)   p.line(a, b) 或 p.line({slope, through: [x, y]})   p.vline(x, {range: [y0, y1]})   p.hline(y)
p.arrow(from, to)   p.vector(v, {from})   p.polyline(点列, {closed})   p.polygon(点列, {opacity})   p.rect(a, b)   p.circle(center, r, {fill})
p.angle(vertex, from, to, {label})                           p.text([x, y], '$…$', {pos, color, size})
// 区域
p.area(f, {from, to, base: 0 或 g})                           // 曲线下（或两条曲线间）的面积
p.band({x: [lo, hi]} 或 {y: [lo, hi]}, {label})               // 条带：ε-带、δ-邻域、收敛区间
p.interval([a, b], {y, leftOpen, rightOpen})                 // 数轴上的区间
const R = p.riemann(f, {from, to, n, rule: 'left'|'right'|'mid'|'upper'|'lower'|'trap'})   // R.sum() 取当前的和
p.bars(MK.num.hist(data, {bins, range}) 或 [[x, h], …], {width})   // 直方图、概率分布
// 场与变换
p.slopeField((x, y) => dy/dx)   p.vectorField((x, y) => [u, v], {spacing, normalize})
p.transformedGrid((x, y) => [u, v], {range: [-3, 3], step: 1})     // 坐标网格在映射下的像
// 其它
p.setView({x: [a, b], y: [c, d]})   p.onClick((x, y) => {...})   p.custom((ctx, T) => {...})   // T.x、T.y 把数学坐标换成像素
```

### 三维图（可拖动旋转）

```js
const s = MK.plot3d('#s3', {x: [-2, 2], y: [-2, 2], z: [-1, 4], height: 400, azimuth: 35, elevation: 24})
s.surface((x, y) => z, {colormap: 'viridis'|'coolwarm', opacity})     s.parametricSurface((u, v) => [x, y, z], {u: [..], v: [..]})
s.tangentPlane(f, () => [x0, y0], {size, label})                     s.curve(t => [x, y, z], {t: [a, b]})
s.point(p)   s.segment(a, b)   s.arrow(from, to, {label})   s.polygon(点列, {opacity})   s.polyline(点列)   s.text(p, '$…$')
```

三维图适合让他看形状（曲面、切平面、空间曲线）。需要精确读数或拖动点时，旁边配一张二维图（等高线图上的拖动点驱动三维图上的切点，是很好用的组合）。

### 讲解与练习组件

```js
const st = MK.steps('#steps', [{title: '第一步：…', html: String.raw`…$公式$…`}, …])
        // 分步讲解。st.index 是当前步（从 0 起）；图上元素可用 visible: () => st.index >= 1 随步骤出现
MK.quiz('#q', {question, options: [{text, correct: true, explain}, {text, explain: '为什么不对'}]})   // 选择题：每个错误选项都写明错在哪
MK.quiz('#q', {question, answer: 0.5, tolerance: 0.01, explain, hint})                              // 数值填空，可输入 1/2、sqrt(2) 这样的表达式
MK.quiz('#q', {question, check: s => s.trim() === 'e', explain, placeholder})                       // 自定义判定
const cl = MK.checklist('#plan', {key: 'calc-final', title: '本周计划', groups: [{title: '第 1 周', items: [{id: 'a1', text: '…', meta: '周一'}]}]})
        // 可勾选、自动保存的清单。key 在页面内唯一；每项必须有稳定的 id——以后更新页面时保留原 id，已勾选的记录才不会丢
        // cl.done()、cl.total、cl.progress()
MK.progress('#prog', () => cl.progress())
MK.flashcards('#cards', {key: 'defs', cards: [{id: 'sup', front: '上确界的定义', back: '…$…$…'}]})   // 记忆卡片，记录掌握程度
MK.timeline('#tl', {items: [{when: '大二上 · 9 月', date: '2027-09-01', title: '…', desc: '…', tag: '报名'}]})   // 时间线；有 date 的会自动标出已过去 / 临近
await MK.store.get('key', 默认值)   MK.store.set('key', 值)       // 其它需要保存的状态
```

### 数值工具

```js
MK.num.fmt(x, 位数)   MK.num.tex(x, 位数)                 // 格式化数字；tex 版可直接放进公式
MK.num.deriv(f, x)   MK.num.integrate(f, a, b)   MK.num.riemann(f, a, b, n, rule).sum   MK.num.sum(k => 项, a, b)
MK.num.bisect(f, a, b)   MK.num.roots(f, a, b)   MK.num.newton(f, x0)   MK.num.ode((t, y) => …, t0, y0, t1, n)   // ode 返回 [[t, y], …]
MK.num.factorial   binom   gcd   isPrime   gamma   erf   normalPdf   normalCdf   binomPmf   poissonPmf   mean   std   hist   linspace   clamp
MK.num.mat.{mul, det, inv, solve, rref, transpose, eig2}        MK.num.vec.{add, sub, scale, dot, norm, unit, cross, proj, angle}
MK.C.{add, sub, mul, div, exp, log, pow, sqrt, sin, cos, abs, arg, polar, conj}      // 复数用 [re, im] 表示
const r = MK.rng(种子)   // 可复现的随机数：r()、r.normal(mu, sigma)、r.exponential(lambda)、r.bernoulli(p)、r.int(lo, hi)
MK.parse('x^2 + 2sin(x)')(1.5)   MK.tryParse(文本, ['x', 'y'])   // 后者返回 {f, error}
```

开销大的计算（几千次模拟、大量求和）不要放在每次重绘都执行的函数里，按参数缓存结果，参数变了再重算。

## 范例一：概念讲解

```html
<h1>导数：割线怎样变成切线</h1>
<p class="mk-lead">导数 $f'(x_0)$ 是割线斜率 $\dfrac{f(x_0+h)-f(x_0)}{h}$ 在 $h\to0$ 时的极限。拖动红点 $P$ 选一个位置，再把 $h$ 往 $0$ 拉，看割线怎样转向切线。</p>
<div class="mk-row">
  <div class="mk-col"><div id="plot"></div></div>
  <div class="mk-col mk-col-narrow">
    <div id="ctl" class="mk-controls mk-stack"></div>
    <div id="out" class="mk-readout"></div>
  </div>
</div>
<div class="mk-try"><b>试一试</b>
  <ol>
    <li>把 $h$ 从 $0.8$ 慢慢拉到 $0.05$：割线斜率稳定在哪个数附近？</li>
    <li>把 $h$ 拉到负数（从左边逼近）：趋向的是同一个数吗？</li>
    <li>换成 <code>abs(x)</code>，把 $P$ 拖到原点：$h\gt0$ 和 $h\lt0$ 时割线斜率各是多少？这就是“不可导”的样子。</li>
  </ol>
</div>
<div id="q"></div>
<script>
const fi = MK.fnInput('#ctl', { label: '$f(x)=$', value: 'x^2/2', examples: ['x^2/2', 'sin(x)', 'abs(x)'] });
const h = MK.slider('#ctl', { label: '$h$', min: -1, max: 1, step: 0.05, value: 0.8 });
const f = x => fi.f(x);                                   // fi.f 始终是输入框里当前的函数

const p = MK.plot('#plot', { x: [-3, 3], y: [-1.5, 3.5], height: 380, legend: 'tl' });
p.fn(f, { color: 'blue', width: 2.5, label: '$y=f(x)$' });
const P = p.drag([1, 0], { on: f, color: 'red', label: '$P$' });      // on: 把拖动点约束在曲线上
const Q = () => [P.x + h.value, f(P.x + h.value)];                    // 传函数：每次重绘重新求值
const slope = () => (f(P.x + h.value) - f(P.x)) / h.value;
p.line(() => P.pos, Q, { color: 'orange', width: 2, label: '割线', visible: () => h.value !== 0 });
p.tangent(f, () => P.x, { color: 'green', dash: true, label: '切线' });
p.point(Q, { color: 'orange', label: '$Q$', labelPos: 'br' });

MK.live('#out', () => String.raw`$x_0=${MK.num.tex(P.x, 2)}$，$h=${h.value}$<br>
  割线斜率 $\dfrac{f(x_0+h)-f(x_0)}{h}=$ ` + (h.value === 0 ? '（$h=0$ 时没有割线）' : `<b>${MK.num.fmt(slope(), 4)}</b>`) +
  String.raw`<br>数值导数 $f'(x_0)\approx${MK.num.tex(MK.num.deriv(f, P.x), 4)}$`);

MK.quiz('#q', { question: String.raw`$f(x)=|x|$ 在 $x_0=0$ 处，$h\to0^-$ 时割线斜率趋于多少？`, answer: -1,
  explain: String.raw`$h\lt0$ 时 $\dfrac{|h|-0}{h}=-1$，而 $h\gt0$ 时是 $1$。左右极限不相等，所以 $f'(0)$ 不存在。` });
</script>
```

这个范例里值得照做的地方：导语先说人话再给公式；核心量（点的位置、$h$）都能直接操作；读数把图上的割线和公式里的差商对上号；“试一试”的第三条把学生引向反例；小测考的正是刚才在图上看到的现象。

## 范例二：可保存进度的计划页

```html
<h1>高等代数 · 两周补基础</h1>
<p class="mk-lead">期中前把“线性空间”和“线性映射”两章补扎实。每天约 1 小时，做完勾选，进度会自动保存。</p>
<div id="prog"></div>
<div id="plan"></div>
<h2>关键日期</h2>
<div id="tl"></div>
<script>
const cl = MK.checklist('#plan', { key: 'la-catchup', title: '每日任务', groups: [
  { title: '第 1 周：线性空间', items: [
    { id: 'w1d1', text: '重读线性空间的八条公理，各举一个“差一条就不成立”的例子', meta: '周一' },
    { id: 'w1d2', text: '基与维数：证明 $P_n[x]$ 的维数是 $n+1$', meta: '周二' },
    { id: 'w1d3', text: '子空间的和与直和：做课后题 3、5、8', meta: '周三' }] },
  { title: '第 2 周：线性映射', items: [
    { id: 'w2d1', text: '核与像；拿一个具体的 $3\\times4$ 矩阵验证维数公式', meta: '周一' },
    { id: 'w2d2', text: '线性映射在不同基下的矩阵：手算一次基变换', meta: '周二' }] }] });
MK.progress('#prog', () => cl.progress());
MK.timeline('#tl', { items: [
  { when: '11 月 2 日', date: '2026-11-02', title: '开始' },
  { when: '11 月 16 日', date: '2026-11-16', title: '期中考试', tag: '考试' }] });
</script>
```

## 自检结果怎么处理

每次创建或修改页面，系统都会在真实浏览器里运行它，把每个控件拨一遍，然后把结果返回给你：

- `check: "passed"` 且没有 `warnings`：页面正常。如果返回了画面快照，看一眼：曲线是否在可视范围内、比例是否合适、标签和图例有没有挡住关键部分。没问题就用两三句话告诉学生这个页面怎么玩——先动哪个、留意什么现象——再问一个检验理解的问题。不要把代码贴进对话，不要复述页面里已有的文字。
- 有 `warnings`：多半是真问题（曲线跑出了视野、公式没渲染出来、标签互相遮挡、反斜杠被吃掉）。修掉再回复；确认是误报才可以放过。
- `check: "failed"`：看 `errors` 里的报错信息和位置，用 `update_artifact` 修。只改一两处用 `edits`（`old` 要和现有源码逐字一致、且只出现一次，取短而独特的一段）；改动大就直接给完整的 `html`。
- `check: "not_run"`：没有收到浏览器的结果。按静态检查的提示自查一遍，并告诉学生页面如果显示异常，点页面上方的“让助手修复”。
- 改了几轮还有错，系统会提示你停下。这时如实告诉学生页面哪部分能用、哪部分有问题，并用文字把核心内容讲清楚。

学生说页面有问题或想要改动时：如果不是这一轮刚写的页面，先 `read_artifact` 看当前源码，再用 `update_artifact` 改同一个页面（保留它的 id 和学生的进度），不要另建新页面。换了主题才新建。

## 最常见的错误

1. JS 普通字符串里写 TeX（`'$\frac12$'`、`'$\varepsilon$'`）——反斜杠被吃掉。用 `String.raw`。
2. HTML 正文的公式里直接写 `<`——用 `\lt`、`\le`。
3. 容器的 id 写错，或 `<div>` 放在了 `<script>` 后面。
4. 忘了“传函数才会跟着变”：`p.point([a.value, f(a.value)])` 只在创建时求值一次，应写成 `p.point(() => [a.value, f(a.value)])`。
5. y 轴范围没框住曲线，或框得太大把曲线压成一条线。
6. 两个标签挤在同一个位置；图例挡住了曲线最关键的一段（把 `legend` 换到另一个角）。
7. 选择题没有标 `correct: true`，或错误选项没写解释。
8. 清单项没有 `id`，或更新页面时把 `id` 改了。
9. 在绘图函数里做昂贵的循环，拖动时卡顿。
10. 页面一上来就是大段文字，图和控件被挤到第二屏。
