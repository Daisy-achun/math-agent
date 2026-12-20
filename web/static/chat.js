/* Coco · 正式产品页（桌面网页）
 *
 * 与调试台共用同一套后端（/api/chat 等），区别只在呈现：
 *   - 不展示工具调用、token、思考过程；它们变成 Coco（3D 小女孩形象）的动作和名牌下面的一行小字；
 *   - 回复按“空行分段”拆成多条气泡，一条一条“打”出来；回复末尾的 [选项] 行变成可以点的按钮；
 *   - “主聊天”是和 Coco 的一条长期对话（第一次见面的招呼、专注都发在这里），“旁聊”是按话题另开的对话；
 *   - 请求里带 channel: "app"，后端会追加 prompts/channels/app.md 的说话风格。
 */
(function () {
  'use strict';

  const $ = (s, el) => (el || document).querySelector(s);
  const $$ = (s, el) => [...(el || document).querySelectorAll(s)];
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const appEl = $('#app'), stage = $('#stage'), thread = $('#thread'), scroller = $('#scroll');
  const input = $('#input'), sendBtn = $('#btn-send');
  const FOCUS_PREFIX = '【专注】';
  const OPT_LINE = /^\s*\[选项\]\s*(.+?)\s*$/;

  const S = {
    mainId: localStorage.getItem('ma_main_conv') || localStorage.getItem('ma_app_conv') || null,
    convId: null,
    isMain: true,
    tab: 'chat',
    running: false,
    images: [],
    settings: {},
    state: null,
    lastTs: 0,
    lastAi: null,      // 最近一条 Coco 的气泡（选项挂在它下面）
  };
  if (S.mainId) localStorage.setItem('ma_main_conv', S.mainId);

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'html') el.innerHTML = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const svgIcon = (d, cls) => h('span', { class: cls || '', html: '<svg viewBox="0 0 24 24" class="ln">' + d + '</svg>' });

  async function api(method, path, body) {
    const opt = { method, headers: {} };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const r = await fetch(path, opt);
    let data = null;
    try { data = await r.json(); } catch (e) { /* 非 JSON */ }
    if (!r.ok) throw Object.assign(new Error((data && (data.detail || data.error)) || ('HTTP ' + r.status)), { status: r.status });
    return data;
  }

  function toast(text) {
    const t = $('#toast');
    t.textContent = text; t.hidden = false;
    t.classList.remove('out'); void t.offsetWidth;
    clearTimeout(toast.timer); clearTimeout(toast.timer2);
    toast.timer = setTimeout(() => { t.classList.add('out'); toast.timer2 = setTimeout(() => { t.hidden = true; t.classList.remove('out'); }, 200); }, 2400);
  }

  /** 删除这类不好撤销的操作：点第一下变成“确认…”，3 秒内再点一下才执行（不弹系统对话框） */
  function confirmClick(btn, text, fn) {
    if (btn._armed) { clearTimeout(btn._armed); btn._armed = 0; btn.classList.remove('armed'); fn(); return; }
    const prev = btn.innerHTML;
    btn.classList.add('armed'); btn.textContent = text;
    btn._armed = setTimeout(() => { btn._armed = 0; btn.classList.remove('armed'); btn.innerHTML = prev; }, 3000);
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* 退回老办法 */ }
    const ta = h('textarea', { style: 'position:fixed;opacity:0' }); ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (e) { /* ignore */ }
    ta.remove(); return ok;
  }

  const IC = {
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
    ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    cal: '<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M8.5 3v4M15.5 3v4"/>',
    book: '<path d="M4.5 5.5c2.5-1.2 5-1.2 7.5.5v13c-2.5-1.7-5-1.7-7.5-.5zM19.5 5.5c-2.5-1.2-5-1.2-7.5.5v13c2.5-1.7 5-1.7 7.5-.5z"/>',
    page: '<rect x="4.5" y="3.5" width="15" height="17" rx="2.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4"/>',
  };
  const svg = (k) => '<svg viewBox="0 0 24 24" class="ln">' + IC[k] + '</svg>';

  // ================================================================== Coco
  // 样子见 pets.js（候选形象在 /pets 里挑）；状态 class 挂在 .pet 上，动作见 pet.css
  function petIcon(el) { KP.render(el); return el; }
  const pets = [petIcon($('#pet')), petIcon($('#hero-pet'))];
  petIcon($('.nav-logo'));
  const MOODS = ['idle', 'listening', 'thinking', 'working', 'talking', 'sleepy', 'focus'];
  const Pet = {
    mood: 'idle',
    set(mood, status, kind) {
      if (mood !== this.mood) {
        pets.forEach((p) => { MOODS.forEach((m) => p.classList.remove(m)); p.classList.add(mood); });
        this.mood = mood;
        if (mood !== 'idle') pets.forEach((p) => { const e = $('.o-eyes', p); if (e) e.style.transform = ''; });
      }
      $('#tag-text').textContent = status || '在线';
      $('#tag-status').className = kind || '';
    },
    flash(cls, ms) {
      pets.forEach((p) => { p.classList.remove(cls); void p.offsetWidth; p.classList.add(cls); });
      clearTimeout(this['t_' + cls]);
      this['t_' + cls] = setTimeout(() => pets.forEach((p) => p.classList.remove(cls)), ms || 1200);
    },
    /** 没在回复时的样子：专注中 / 打盹 / 闲着 */
    rest() {
      if (S.running) return;
      if (Focus.active()) this.set('focus', '陪你专注 · ' + Focus.left(), 'focus');
      else if (Focus.onBreak()) this.set('idle', '休息中 · ' + Focus.left(), 'rest');
      else if (Date.now() - lastActive > 150000) this.set('sleepy', '打了个盹', 'sleep');
      else this.set('idle', partOfDay(new Date().getHours()) === '深夜' ? '夜猫子在线' : '在线');
    },
  };

  // 闲着时眼睛跟着鼠标；好一阵没动静就打盹，一动就醒
  let lastActive = Date.now();
  function activity() {
    const wasAsleep = Pet.mood === 'sleepy';
    lastActive = Date.now();
    if (wasAsleep) { Pet.rest(); Pet.flash('poked', 520); }
  }
  window.addEventListener('pointermove', (e) => {
    activity();
    if (Pet.mood !== 'idle' || e.pointerType === 'touch') return;
    pets.forEach((p) => {
      const r = p.getBoundingClientRect();
      if (!r.width) return;
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height * .5);
      const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 360);
      $('.o-eyes', p).style.transform = `translate(${(dx / d * 4 * k).toFixed(2)}px, ${(dy / d * 3.5 * k).toFixed(2)}px)`;
    });
  });
  ['keydown', 'wheel', 'touchstart', 'pointerdown'].forEach((t) => window.addEventListener(t, activity, { passive: true }));
  setInterval(() => { if (!S.running && Pet.mood !== 'listening') Pet.rest(); }, 1000);
  pets.forEach((p) => p.addEventListener('click', () => { activity(); Pet.flash('poked', 520); Pet.flash('happy', 900); }));

  // 他在打字时，Coco“在听”
  let listenTimer = 0;
  input.addEventListener('input', () => {
    autoSize(); updateSend();
    saveDraft();
    if (S.running) return;
    if (input.value.trim()) Pet.set('listening', '在听');
    clearTimeout(listenTimer);
    listenTimer = setTimeout(() => { if (!S.running && !Dict.on) Pet.rest(); }, 2500);
  });

  const TOOL_STATUS = {
    search_books: ['working', '在翻书架'], show_book_list: ['working', '在挑书'],
    search_competitions: ['working', '在查竞赛'], show_competition_list: ['working', '在整理竞赛'],
    get_pathway: ['working', '在查升学资料'], life_design: ['thinking', '在想怎么帮你理一理'], search_planning: ['working', '在找资料'],
    create_artifact: ['working', '在给你做一个小页面'], update_artifact: ['working', '在改页面'], read_artifact: ['working', '在看你的页面'],
    save_goal: ['working', '在记目标'], log_progress: ['working', '在记进展'], update_profile: ['working', '在记下'], remember: ['working', '在记下'],
    math_compute: ['working', '在算'], web_search: ['working', '在网上查'], web_fetch: ['working', '在看网页'],
    plan_schedule: ['working', '在排日历'], plan_update: ['working', '在改计划'], get_plan: ['working', '在看日历'],
    read_material: ['working', '在读你的资料'], search_materials: ['working', '在翻你的资料'],
    create_practice: ['working', '在出题'], grade_work: ['working', '在批改'], get_practice: ['working', '在翻错题本'],
    show_wellbeing: ['working', '在准备'],
  };

  // ================================================================== 时间
  function partOfDay(hr) {
    return hr < 5 ? '凌晨' : hr < 9 ? '早上' : hr < 12 ? '上午' : hr < 14 ? '中午' : hr < 18 ? '下午' : hr < 23 ? '晚上' : '深夜';
  }
  function fmtStamp(ts) {
    const d = new Date(ts), now = new Date();
    const h12 = d.getHours() > 12 ? d.getHours() - 12 : d.getHours();
    const time = partOfDay(d.getHours()) + h12 + ':' + String(d.getMinutes()).padStart(2, '0');
    const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day0(now) - day0(d)) / 864e5);
    if (diff === 0) return time;
    if (diff === 1) return '昨天 ' + time;
    if (diff < 7) return '周' + '日一二三四五六'[d.getDay()] + ' ' + time;
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + time;
  }
  function maybeStamp(ts) {
    const t = ts ? new Date(ts).getTime() : Date.now();
    if (!isFinite(t)) return;
    if (!S.lastTs || t - S.lastTs > 5 * 60 * 1000) thread.append(h('div', { class: 'stamp', text: fmtStamp(t) }));
    S.lastTs = t;
  }

  // ================================================================== 空状态
  const CHIPS = [
    ['陪我自习 25 分钟', () => Focus.start(25)],
    ['ε-δ 到底在说什么', '我不理解 ε-δ 定义，为什么 δ 要依赖 ε？'],
    ['挑一本数分教材', '我大一，数学分析学得很吃力，想找一本好懂一点的教材配合着看。'],
    ['保研还是考研', '我在保研和考研之间很纠结，不知道该怎么想。'],
  ];
  function setEmpty(on) {
    stage.classList.toggle('empty', on);
    if (!on) return;
    const pod = partOfDay(new Date().getHours());
    $('#hero-title').textContent = S.isMain ? { 凌晨: '还没睡呀？', 深夜: '夜深了，我还醒着。', 早上: '早上好！', 晚上: '晚上好，我是 Coco。' }[pod] || '嗨，我是 Coco。' : '想聊点什么？';
    $('#hero-sub').textContent = S.isMain
      ? '你的数学系学习搭子。题卡住了、书不知道读哪本、想有人陪你自习，都可以找我。'
      : '旁聊适合单独聊一个话题：一道题、一本书、一个决定。主聊天里的事我都记得。';
    $('#hero-chips').replaceChildren(...CHIPS.map(([label, act]) => h('button', { class: 'chip' + (typeof act === 'function' ? ' focus-chip' : ''), onclick: () => {
      if (typeof act === 'function') act(); else send({ text: act });
    } }, typeof act === 'function' ? tomato() : null, label)));
  }

  // ================================================================== 滚动
  // 往上翻看旧消息时不打扰；这时来了新消息，“回到最新”按钮上亮个小点
  let stick = true;
  const bottomBtn = $('#btn-bottom');
  scroller.addEventListener('scroll', () => {
    stick = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80;
    bottomBtn.classList.toggle('show', !stick);
    if (stick) bottomBtn.classList.remove('new');
  }, { passive: true });
  function toBottom(force) {
    if (!force && !stick) { bottomBtn.classList.add('new'); return; }
    stick = true;
    requestAnimationFrame(() => { scroller.scrollTop = scroller.scrollHeight; });
  }
  bottomBtn.addEventListener('click', () => { stick = true; scroller.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' }); });

  // ================================================================== 拆气泡 / 选项
  const LIST = /^\s*([-*+]|\d+[.)、])\s/;
  /** 把一段 Markdown 按空行拆成若干条消息；列表、公式、表格、代码不拆开。 */
  function splitBubbles(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    const chunks = [];
    let cur = [], fence = null, inMath = false;
    for (const line of lines) {
      if (fence) {
        cur.push(line);
        if (new RegExp('^\\s{0,3}' + fence[0] + '{' + fence.length + ',}\\s*$').test(line)) fence = null;
        continue;
      }
      const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (f) { fence = f[1]; cur.push(line); continue; }
      const n = (line.match(/\$\$/g) || []).length + (line.match(/\\\[|\\\]/g) || []).length;
      if (n % 2 === 1) inMath = !inMath;
      if (!line.trim() && !inMath) {
        if (cur.some((l) => l.trim())) chunks.push(cur.join('\n'));
        cur = [];
        continue;
      }
      cur.push(line);
    }
    if (cur.some((l) => l.trim())) chunks.push(cur.join('\n'));

    const out = [];
    for (const c of chunks) {
      const prev = out[out.length - 1];
      const prevLines = prev ? prev.split('\n') : [];
      const merge = prev && (
        (OPT_LINE.test(c.split('\n')[0]) && prevLines.some((l) => OPT_LINE.test(l))) ||   // 选项连在一起
        (LIST.test(c) && prevLines.some((l) => LIST.test(l))) ||          // 列表的下一项
        /^\s*(\$\$|\\\[)/.test(c) ||                                       // 独立公式跟着上一句
        /(\$\$|\\\])\s*$/.test(prev) ||                                    // 公式后面的解释
        /^\s{2,}\S/.test(c) ||                                             // 缩进的续行
        (/^\s*\|/.test(c) && /^\s*\|/m.test(prev)) ||                     // 表格
        (prevLines.length === 1 && /^#{1,6}\s/.test(prev.trim())) ||       // 单独一行的小标题
        /[:：]\s*$/.test(prev.trim())                                      // “如下：”引出下文
      );
      if (merge) out[out.length - 1] = prev + '\n\n' + c;
      else out.push(c);
    }
    return out;
  }

  function takeOptions(md) {
    const opts = [], rest = [];
    for (const line of String(md).split('\n')) {
      const m = OPT_LINE.exec(line);
      if (m) opts.push(m[1]); else rest.push(line);
    }
    return { md: rest.join('\n').trim(), opts: opts.slice(0, 4) };
  }

  const CHECK = '<svg viewBox="0 0 24 24" class="ln"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
  function optionsEl(opts) {
    const box = h('div', { class: 'opts' });
    opts.forEach((text) => box.append(h('button', { class: 'opt', onclick: () => {
      if (S.running || box.classList.contains('chosen')) return;
      pick(box, text);
      Pet.flash('happy', 900);
      send({ text });
    } }, h('span', { text }), h('i', { class: 'check', html: CHECK }))));
    return box;
  }
  function pick(box, text) {
    box.classList.add('chosen');
    $$('.opt', box).forEach((b) => { if (text != null && $('span', b).textContent === text) b.classList.add('picked'); });
  }
  function closeOpenOptions(text) { $$('.opts:not(.chosen)', thread).forEach((b) => pick(b, text)); }

  // ================================================================== 消息元素
  /** 一段 Coco 的话：可能是一条气泡、也可能只是挂到上一条气泡下面的选项。 */
  function aiChunk(raw, animate) {
    const { md, opts } = takeOptions(raw);
    let node = null;
    if (md) {
      const body = h('div', { class: 'md' });
      Render.into(body, md, {});
      const cp = h('button', { class: 'cp', title: '复制这段（含 LaTeX 原文）', 'aria-label': '复制这段', html: svg('copy'), onclick: async () => {
        if (!(await copyText(md))) { toast('没复制上，试试手动选中'); return; }
        cp.classList.add('ok'); cp.innerHTML = svg('ok');
        setTimeout(() => { cp.classList.remove('ok'); cp.innerHTML = svg('copy'); }, 1400);
      } });
      node = h('div', { class: 'msg ai' + (animate ? ' enter' : '') }, h('div', { class: 'bubble' }, body), cp);
      S.lastAi = node;
    }
    if (opts.length) {
      const host = node || S.lastAi;
      if (host) $('.bubble', host).append(optionsEl(opts));
      else node = h('div', { class: 'msg ai' }, h('div', { class: 'bubble' }, optionsEl(opts)));
    }
    return node;
  }

  function meBubble(text, thumbs, animate) {
    if (text && text.startsWith(FOCUS_PREFIX)) return h('div', { class: 'note focus-note' }, tomato(), text.slice(FOCUS_PREFIX.length).replace(/。$/, ''));
    return h('div', { class: 'msg me' + (animate ? ' enter' : '') },
      h('div', { class: 'bubble' },
        thumbs && thumbs.length ? h('div', { class: 'thumbs' }, thumbs.map((u) => h('img', { src: u, alt: '题目图片' }))) : null,
        text || null));
  }

  function note(text, cls) { return h('div', { class: 'note ' + (cls || ''), text }); }

  function memoryNote(name, a) {
    a = a || {};
    if (name === 'remember' && a.text) return note('Coco 记下了：' + a.text);
    if (name === 'save_goal' && a.title) return note('新目标：' + a.title);
    if (name === 'log_progress' && a.note) return note('记了一笔进展：' + a.note);
    if (name === 'plan_update') {
      const ch = a.changes || [], done = ch.filter((c) => c.status === 'done').length, moved = ch.filter((c) => c.date).length;
      const bits = [done ? '勾掉 ' + done + ' 项' : '', moved ? '挪了 ' + moved + ' 项' : '', ch.filter((c) => c.delete).length ? '删了 ' + ch.filter((c) => c.delete).length + ' 项' : ''].filter(Boolean);
      return bits.length ? note('日历：' + bits.join('，')) : (a.availability ? note('记下了你每天能学多久') : null);
    }
    return null;
  }

  const KIND_LABEL = { explainer: '概念讲解', tool: '探索工具', quiz: '练习', plan: '计划', tracker: '打卡表', other: '页面' };
  function artifactCard(it, animate) {
    const meta = h('div', { class: 'a-meta' });
    const el = h('div', { class: 'msg ai' + (animate ? ' enter' : '') },
      h('div', { class: 'artifact', role: 'button', tabindex: '0', onclick: () => openPanel(it.id, it.version, it.title) },
        h('div', { class: 'a-paper' }, h('i'), h('i'), h('i'), h('i')),
        h('div', { class: 'a-main' }, h('div', { class: 'a-title', text: it.title || '交互页面' }),
          it.summary ? h('div', { class: 'a-sum', text: it.summary }) : null, meta)));
    el._setCheck = (check) => {
      const st = check && check.status;
      meta.className = 'a-meta' + (st === 'failed' ? ' bad' : '');
      meta.textContent = (KIND_LABEL[it.kind] || '页面') + ' · v' + (it.version || 1) +
        (st === 'failed' ? ' · 好像有点问题' : st === 'checking' ? ' · 检查中' : ' · 点开看看');
    };
    el._setCheck(it.check);
    return el;
  }

  function cover(img, url, tries) {
    img.src = url + (tries ? (url.includes('?') ? '&' : '?') + 'r=' + tries : '');
    if (tries < 2) fetch(url, { method: 'HEAD' }).then((r) => { if (r.headers.get('X-Cover') === 'pending') setTimeout(() => cover(img, url, tries + 1), 4000); }).catch(() => {});
  }

  function shelf(it, animate) {
    const d = it.data || {};
    const cls = 'msg ai shelf' + (animate ? ' enter' : '');
    if (it.component === 'book_list') {
      return h('div', { class: cls }, h('div', { class: 'shelf-row' }, (d.books || []).map((b) => {
        const img = h('img', { alt: '', loading: 'lazy' });
        if (typeof b.cover === 'string' && b.cover.startsWith('/api/cover/')) cover(img, b.cover, 0);
        const why = h('div', { class: 'bw' }); Render.inline(why, b.why || b.note || b.best_for || '');
        return h('div', { class: 'book' }, img, b.tier ? h('span', { class: 'tier', text: b.tier }) : null,
          h('div', { class: 'bt', text: b.title }), h('div', { class: 'bm', text: (b.authors || []).join('、') }), why);
      })));
    }
    if (it.component === 'competition_list') {
      return h('div', { class: cls }, h('div', { class: 'shelf-row' }, (d.competitions || []).map((c) => {
        const why = h('div', { class: 'bw' }); Render.inline(why, (c.value && c.value.why) || c.note || c.who || '');
        const score = c.value ? Math.max(0, Math.min(5, Number(c.value.score) || 0)) : 0;
        return h('div', { class: 'book comp' }, h('div', { class: 'bt', text: c.name }),
          h('div', { class: 'bm', text: [c.cycle, c.team].filter(Boolean).join(' · ') }),
          score ? h('div', { class: 'dots', text: '●'.repeat(score) + '○'.repeat(5 - score) }) : null, why);
      })));
    }
    if (it.component === 'plan_update') return Study.planCard(d, cls);
    if (it.component === 'practice') return Study.practiceCard(d, cls);
    if (it.component === 'grading') return Study.gradingCard(d, cls);
    return null;
  }

  function errorNote(message, hint) {
    const n = h('div', { class: 'note err' }, (message || '出了点问题') + (hint ? '（' + hint + '）' : ''),
      h('button', { class: 'retry', text: '再试一次', onclick: () => {
        const p = n.previousElementSibling;           // 报错前单独挂着的时间戳一起收掉，免得悬空
        if (p && p.classList.contains('stamp')) p.remove();
        n.remove(); send({ kind: 'retry' });
      } }));
    return n;
  }

  // ================================================================== 一轮回复（实时）
  class LiveTurn {
    constructor() {
      this.buf = '';          // 当前这段文字（遇到工具调用等就结束一段）
      this.released = 0;      // 这段文字里已经放进队列的气泡数
      this.queue = [];
      this.cards = new Map();
      this.lastShown = 0;
      this.ended = false;
      this.typing = null;
      this.wake = null;
      this.celebrate = false;
      this.loop = this.play();
    }

    on(ev) {
      const t = ev.type;
      if (t === 'text') {
        this.buf += ev.text || '';
        Pet.set('talking', '正在输入…', 'busy');
        this.showTyping(true);
        this.release(false);
        return;
      }
      if (t === 'thinking') { if (!this.buf) Pet.set('thinking', '在想…', 'busy'); return; }
      if (t === 'tool_input' || t === 'citation') return;
      if (t === 'reset_partial') { this.buf = ''; this.released = 0; return; }
      this.release(true);  // 其它事件都意味着这段文字结束了
      if (t === 'usage') return;
      if (t === 'tool_start') {
        const [mood, text] = TOOL_STATUS[ev.name] || ['working', '在查'];
        Pet.set(mood, text + '…', 'busy');
        this.showTyping(false);
      } else if (t === 'tool_call') {
        const n = memoryNote(ev.name, ev.input);
        if (n) this.push({ node: n });
        if (ev.name === 'save_goal' || (ev.name === 'log_progress' && ((ev.input || {}).milestone_ids || []).length)) this.celebrate = true;
      } else if (t === 'tool_result') {
        Pet.set('thinking', '在想…', 'busy');
      } else if (t === 'component') {
        const n = shelf(ev, true);
        if (n) this.push({ node: n });
      } else if (t === 'artifact') {
        const n = artifactCard(Object.assign({ check: { status: 'checking' } }, ev), true);
        this.cards.set(ev.id, n);
        this.push({ node: n });
        // 页面要在浏览器里跑起来才能自检：宽屏直接在右侧打开，窄屏在后台加载
        openPanel(ev.id, ev.version, ev.title, matchMedia('(max-width: 860px)').matches);
      } else if (t === 'artifact_check') {
        const c = this.cards.get(ev.id);
        if (c) c._setCheck({ status: ev.status });
      } else if (t === 'notice') {
        this.push({ node: note(ev.text || '') });
      } else if (t === 'error') {
        this.push({ node: errorNote(ev.message, ev.hint) });
      }
    }

    /** 把已经写完整的段落放进队列；final=true 表示这段文字结束了，剩下的也一起放。 */
    release(final) {
      if (!this.buf) return;
      const chunks = splitBubbles(this.buf);
      let safe = chunks.length;
      if (!final) {
        const last = (chunks[chunks.length - 1] || '').trim();
        safe = chunks.length - (last.length >= 4 ? 1 : 2);
      }
      for (let i = this.released; i < safe; i++) this.push({ md: chunks[i] });
      this.released = Math.max(this.released, safe);
      if (final) { this.buf = ''; this.released = 0; }
    }

    push(unit) {
      unit.at = performance.now();
      this.queue.push(unit);
      if (this.wake) { this.wake(); this.wake = null; }
    }

    showTyping(on) {
      if (stage.classList.contains('empty')) return;
      if (on && !this.typing) {
        this.typing = h('div', { class: 'msg ai typing enter' }, h('div', { class: 'bubble' }, h('i'), h('i'), h('i')));
        thread.append(this.typing);
        toBottom();
      } else if (!on && this.typing) {
        this.typing.remove(); this.typing = null;
      }
    }

    async play() {
      for (;;) {
        if (!this.queue.length) {
          if (this.ended) return;
          await new Promise((r) => { this.wake = r; });
          continue;
        }
        const u = this.queue.shift();
        if (stage.classList.contains('empty')) { setEmpty(false); maybeStamp(); }  // Coco 先开口时，第一条消息出来才切到对话视图
        if (u.md != null) {
          // 像真人打字：字越多等得越久，但有上下限；生成本身已经花掉的时间算进去
          const len = takeOptions(u.md).md.replace(/\$[^$]*\$/g, 'xx').length;
          const delay = !this.lastShown ? 260 : len ? Math.min(1500, Math.max(450, 260 + len * 16)) : 350;
          const wait = Math.max(u.at, this.lastShown) + delay - performance.now();
          this.showTyping(true);
          Pet.set('talking', '正在输入…', 'busy');
          if (wait > 0) await sleep(wait);
          this.showTyping(false);
          const node = aiChunk(u.md, true);
          if (node) thread.append(node);
        } else {
          this.showTyping(false);
          thread.append(u.node);
        }
        this.lastShown = performance.now();
        toBottom();
        if (this.queue.length || !this.ended) this.showTyping(Pet.mood === 'talking');
      }
    }

    async finish() {
      this.release(true);
      this.ended = true;
      if (this.wake) { this.wake(); this.wake = null; }
      await this.loop;
      this.showTyping(false);
    }
  }

  // ================================================================== 历史回放
  function renderHistory(conv) {
    thread.replaceChildren();
    S.lastTs = 0; S.lastAi = null;
    const display = conv.display || [];
    display.forEach((entry, idx) => {
      if (entry.role === 'user') {
        if (entry.kind === 'checkin') return;  // 签到是 Coco 主动打招呼，不显示“我”发的那条
        maybeStamp(entry.ts);
        if (entry.kind !== 'retry' && entry.text) {
          closeOpenOptions(entry.text);
          thread.append(meBubble(entry.text, null, false));
        }
        return;
      }
      maybeStamp(entry.ts);
      for (const it of entry.items || []) {
        if (it.type === 'text') splitBubbles(it.text).forEach((md) => { const n = aiChunk(md, false); if (n) thread.append(n); });
        else if (it.type === 'tool') { const n = memoryNote(it.name, it.input); if (n) thread.append(n); }
        else if (it.type === 'component') { const n = shelf(it, false); if (n) thread.append(n); }
        else if (it.type === 'artifact') thread.append(artifactCard(it, false));
        else if (it.type === 'error' && idx === display.length - 1) thread.append(errorNote(it.message, it.hint));
      }
    });
    setEmpty(!thread.children.length);
    toBottom(true);
  }

  // ================================================================== 发送
  async function send(opts) {
    opts = opts || {};
    if (S.running) return false;
    const kind = opts.kind || 'chat';
    const typed = kind === 'chat' && opts.text == null;
    const text = kind === 'chat' ? String(opts.text != null ? opts.text : input.value).trim() : '';
    const images = typed ? S.images.map(({ media_type, data }) => ({ media_type, data })) : [];
    if (kind === 'chat' && !text && !images.length) return false;
    stopDictation();

    if (kind === 'chat') {
      setEmpty(false);
      closeOpenOptions(text);
      maybeStamp();
      thread.append(meBubble(text, typed ? S.images.map((i) => i.url) : [], true));
      if (typed) { input.value = ''; autoSize(); S.images = []; renderAttachments(); clearTimeout(draftTimer); localStorage.removeItem('ma_draft'); }
    } else if (kind === 'checkin') {
      localStorage.setItem('ma_app_checkin', today());
      if (!stage.classList.contains('empty')) maybeStamp();
    }
    toBottom(true);
    setRunning(true);
    Pet.set('thinking', '在想…', 'busy');
    const turn = new LiveTurn();
    try {
      const resp = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversation_id: S.convId, text, kind, images, channel: 'app' }),
      });
      if (resp.status === 404 && S.convId) forgetConv(S.convId);
      if (!resp.ok || !resp.body) {
        let msg = 'HTTP ' + resp.status;
        try { const j = await resp.json(); msg = j.detail || j.error || msg; } catch (e) { /* ignore */ }
        throw new Error(msg);
      }
      const reader = resp.body.getReader(), dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, idx); buf = buf.slice(idx + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            let ev; try { ev = JSON.parse(line.slice(6)); } catch (e) { continue; }
            if (ev.type === 'start') {
              S.convId = ev.conversation_id;
              if (S.isMain && S.mainId !== S.convId) { S.mainId = S.convId; localStorage.setItem('ma_main_conv', S.mainId); }
              if (!S.isMain) localStorage.setItem('ma_view', S.convId);
              refreshState();
              continue;
            }
            if (ev.type === 'done') continue;
            if (ev.type === 'state') { refreshState(); continue; }
            turn.on(ev);
          }
        }
      }
    } catch (e) {
      turn.on({ type: 'error', message: '网络好像断了一下', hint: String(e.message || e) });
    }
    await turn.finish();
    setRunning(false);
    lastActive = Date.now();
    Pet.rest();
    if (turn.celebrate) Pet.flash('happy', 1100);
    refreshState();
    return true;
  }

  async function stop() {
    if (!S.convId) return;
    try { await api('POST', '/api/chat/' + encodeURIComponent(S.convId) + '/stop'); } catch (e) { /* ignore */ }
  }

  function setRunning(on) {
    S.running = on;
    sendBtn.classList.toggle('stop', on);
    sendBtn.setAttribute('aria-label', on ? '停止' : '发送');
    updateSend();
  }
  function updateSend() {
    const empty = !input.value.trim() && !S.images.length;
    const mic = !!Dict.supported && empty && !S.running;
    $('#btn-mic').hidden = !mic && !Dict.on;
    sendBtn.classList.toggle('idle', mic || Dict.on);
    sendBtn.disabled = !S.running && empty && !mic;
  }
  // 没发出去的草稿记在本机，刷新页面也还在
  let draftTimer = 0;
  function saveDraft() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => { if (input.value.trim()) localStorage.setItem('ma_draft', input.value); else localStorage.removeItem('ma_draft'); }, 300);
  }
  function autoSize() { input.style.height = 'auto'; input.style.height = Math.min(input.scrollHeight, 220) + 'px'; }
  function today() { return (S.state && S.state.today) || new Date().toISOString().slice(0, 10); }

  sendBtn.addEventListener('click', () => (S.running ? stop() : send()));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229 && !matchMedia('(pointer: coarse)').matches) {
      e.preventDefault(); if (!S.running) send();
    }
  });

  // ================================================================== 语音输入（浏览器自带的听写）
  const Dict = { supported: window.SpeechRecognition || window.webkitSpeechRecognition, on: false, rec: null };
  function stopDictation() { if (Dict.rec) try { Dict.rec.stop(); } catch (e) { /* ignore */ } }
  $('#btn-mic').addEventListener('click', () => {
    if (Dict.on) { stopDictation(); return; }
    const rec = new Dict.supported();
    rec.lang = 'zh-CN'; rec.interimResults = true; rec.continuous = true;
    const base = input.value;
    rec.onresult = (e) => {
      let s = '';
      for (let i = 0; i < e.results.length; i++) s += e.results[i][0].transcript;
      input.value = base + s; autoSize();
    };
    rec.onend = () => { Dict.on = false; Dict.rec = null; $('#btn-mic').classList.remove('rec'); updateSend(); Pet.rest(); };
    rec.onerror = (e) => { if (e.error === 'not-allowed') toast('没有麦克风权限'); };
    Dict.rec = rec; Dict.on = true;
    $('#btn-mic').classList.add('rec');
    Pet.set('listening', '在听你说');
    updateSend();
    try { rec.start(); } catch (e) { rec.onend(); }
  });

  // ================================================================== 图片
  function renderAttachments() {
    $('#attachments').replaceChildren(...S.images.map((img, i) => h('div', { class: 'att' }, h('img', { src: img.url, alt: '' }),
      h('button', { text: '✕', 'aria-label': '移除', onclick: () => { S.images.splice(i, 1); renderAttachments(); } }))));
    updateSend();
  }
  function addImage(file) {
    if (file && /\.(pdf|pptx?|docx?|txt|md)$/i.test(file.name || '')) { toast('课件、讲义、试卷请在「资料」里上传，Coco 就能一直翻着用'); return; }
    if (!file || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) { toast('只支持 PNG / JPEG / WebP / GIF'); return; }
    if (S.images.length >= 3) { toast('一次最多 3 张'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 2000 / Math.max(img.width, img.height));
        let url = reader.result, type = file.type;
        if (scale < 1 || file.size > 3500000) {
          const c = document.createElement('canvas');
          c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale);
          c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
          url = c.toDataURL('image/jpeg', 0.9); type = 'image/jpeg';
        }
        if (S.images.length >= 3) return;
        S.images.push({ media_type: type, data: String(url).split(',')[1], url });
        renderAttachments();
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  }
  $('#btn-attach').addEventListener('click', () => $('#file').click());
  $('#file').addEventListener('change', (e) => { [...e.target.files].forEach(addImage); e.target.value = ''; });
  input.addEventListener('paste', (e) => {
    for (const it of e.clipboardData ? e.clipboardData.items : []) if (it.kind === 'file') { addImage(it.getAsFile()); e.preventDefault(); }
  });
  // 把截图拖到对话区就能附上（拖到别处不让浏览器直接打开这张图）
  const hasFiles = (e) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  let dragDepth = 0;
  const dropOff = () => { dragDepth = 0; stage.classList.remove('dropping'); };
  stage.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; stage.classList.add('dropping'); });
  stage.addEventListener('dragleave', () => { if (--dragDepth <= 0) dropOff(); });
  stage.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dropOff();
    [...e.dataTransfer.files].forEach(addImage);
    input.focus();
  });
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', (e) => { if (hasFiles(e) && !e.target.closest('#stage, .s-drop')) { e.preventDefault(); dropOff(); } });

  // ================================================================== 一起专注（番茄钟）
  // 正在进行的一段记在 localStorage（关掉页面也接得上）；做完的每一段记到后端 /api/focus，统计也从那里算。
  const pad2 = (n) => String(n).padStart(2, '0');
  const dayKey = (t) => { const d = new Date(t); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
  const daysAgo = (i) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - i); return d; };
  const fmtMin = (m) => (m < 60 ? m + ' 分钟' : Math.floor(m / 60) + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : ''));
  const tomato = () => h('i', { class: 'tm' });
  const TITLE = document.title;
  const FOCUS_LENS = [25, 45, 60];
  const Focus = {
    get data() { try { return JSON.parse(localStorage.getItem('ma_focus') || 'null'); } catch (e) { return null; } },
    set data(v) { if (v) localStorage.setItem('ma_focus', JSON.stringify(v)); else localStorage.removeItem('ma_focus'); },
    sessions: [],
    len: FOCUS_LENS.includes(+localStorage.getItem('ma_focus_len')) ? +localStorage.getItem('ma_focus_len') : 25,
    confirm: 0,
    mode() { const d = this.data; return d && d.end > Date.now() ? d.mode || 'focus' : null; },
    active() { return this.mode() === 'focus'; },
    onBreak() { return this.mode() === 'break'; },
    left() {
      const d = this.data, ms = Math.max(0, (d ? d.end : 0) - Date.now());
      return pad2(Math.floor(ms / 60000)) + ':' + pad2(Math.floor(ms / 1000) % 60);
    },
    async load() {
      try { this.sessions = (await api('GET', '/api/focus')).sessions || []; } catch (e) { /* 离线时先用手上的 */ }
      this.render();
    },
    stats() {
      const by = {};
      this.sessions.forEach((s) => {
        const b = by[s.date] || (by[s.date] = { min: 0, n: 0, list: [] });
        b.min += s.minutes || 0; if (s.completed) b.n++; b.list.push(s);
      });
      const empty = { min: 0, n: 0, list: [] };
      const days = [];
      for (let i = 6; i >= 0; i--) { const d = daysAgo(i), k = dayKey(d); days.push({ k, wd: i ? '日一二三四五六'[d.getDay()] : '今', min: (by[k] || empty).min }); }
      let streak = 0;
      for (let i = by[dayKey(Date.now())] ? 0 : 1; i < 3660 && by[dayKey(daysAgo(i))]; i++) streak++;
      return { today: by[dayKey(Date.now())] || empty, days, week: days.reduce((a, d) => a + d.min, 0), streak, total: this.sessions.filter((s) => s.completed).length };
    },

    start(minutes) {
      minutes = minutes || this.len;
      this.data = { mode: 'focus', start: Date.now(), end: Date.now() + minutes * 60000, minutes };
      if (!stage.classList.contains('empty')) thread.append(note('开始一起专注 ' + minutes + ' 分钟。Coco 也坐到书桌前写作业了，有题随时问。', 'focus-note'));
      toBottom(true);
      popOpen(false);
      Pet.rest();
      Pet.flash('happy', 800);
      this.tick();
    },
    /** 一个番茄做完歇 5 分钟，每第 4 个歇 15 分钟 */
    startBreak() {
      const n = this.stats().today.n, long = n > 0 && n % 4 === 0, minutes = long ? 15 : 5;
      this.data = { mode: 'break', start: Date.now(), end: Date.now() + minutes * 60000, minutes, long };
      this.tick();
    },
    endBreak(quiet) {
      const d = this.data;
      this.data = null;
      this.tick();
      if (!quiet && d && Date.now() - d.end < 10 * 60000) { toast('休息好啦，要不要再来一个番茄？'); Pet.flash('happy', 900); }
    },
    async record(d, minutes, completed) {
      const body = { start: d.start, end: completed ? d.end : Date.now(), minutes, planned: d.minutes, completed, date: dayKey(d.start) };
      try {
        const r = await api('POST', '/api/focus', body);
        if (r && r.session && !this.sessions.some((s) => s.id === r.session.id)) this.sessions.push(r.session);
      } catch (e) { this.sessions.push(Object.assign({ id: 'local-' + d.start }, body)); }  // 存不上也先在这里算上
      this.render();
    },
    async finish(early) {
      const d = this.data;
      if (!d || (d.mode || 'focus') !== 'focus') return;
      this.data = null;
      this.confirm = 0;
      this.tick();
      const minutes = early ? Math.round((Date.now() - d.start) / 60000) : d.minutes;
      if (early && minutes < 5) { thread.append(note('这次专注取消了，不到 5 分钟就不记了。', 'focus-note')); toBottom(true); return; }
      await this.record(d, minutes, !early);
      if (!early && Date.now() - d.end > 10 * 60000) { toast('上次的 ' + minutes + ' 分钟专注记下了'); return; }  // 页面关着的时候到的点
      const st = this.stats();
      Pet.flash('happy', 1400);
      if (!early) this.startBreak();
      const text = FOCUS_PREFIX + (early ? '专注了 ' + minutes + ' 分钟，提前结束了。今天一共 ' + fmtMin(st.today.min) + '。'
        : '我们一起专注了 ' + minutes + ' 分钟。今天第 ' + st.today.n + ' 个番茄，一共 ' + fmtMin(st.today.min) + '。');
      if (!S.isMain) await openMain();
      while (S.running) await sleep(500);
      send({ text });
    },
    tick() {
      const d = this.data, btn = $('#btn-focus');
      if (d && d.end <= Date.now()) { if ((d.mode || 'focus') === 'focus') this.finish(false); else this.endBreak(false); return; }
      const mode = d ? d.mode || 'focus' : null;
      btn.classList.toggle('on', mode === 'focus');
      btn.classList.toggle('rest', mode === 'break');
      $('#focus-label').textContent = !d ? '一起专注' : (mode === 'break' ? '休息 ' : '') + this.left();
      document.title = d ? this.left() + (mode === 'break' ? ' · 休息中' : ' · 专注中') + ' · Coco' : TITLE;
      if (!$('#focus-pop').hidden) this.renderTimer();
    },

    // ---------------------------------------------------------------- 番茄钟面板
    renderTimer() {
      const d = this.data, mode = this.mode();
      const total = d && mode ? d.end - d.start : 1, done = d && mode ? Date.now() - d.start : 0;
      const prog = $('#fp-prog');
      prog.style.strokeDashoffset = String(100 - Math.min(100, (done / total) * 100));
      prog.classList.toggle('rest', mode === 'break');
      prog.style.opacity = mode ? '1' : '0';   // 没在计时就别画线头那个点
      $('#fp-time').textContent = mode ? this.left() : pad2(this.len) + ':00';
      $('#fp-mode').textContent = mode === 'focus' ? '专注中 · Coco 在写作业' : mode === 'break' ? (d.long ? '长休息 · 起来走走' : '休息一下 · 喝口水') : '准备好了就开始';
      if (mode === 'focus') {
        const b = $('#fp-stop');
        if (b) b.textContent = this.confirm > Date.now() ? '再点一下结束' + (done < 5 * 60000 ? '（不到 5 分钟不记录）' : '') : '提前结束';
      }
    },
    render() {
      const n = this.stats().today.n;
      const cnt = $('#focus-count');
      cnt.replaceChildren(...(n && !this.mode() ? [tomato(), String(n)] : []));
      if ($('#focus-pop').hidden) return;
      const st = this.stats(), mode = this.mode();
      $('#fp-today').replaceChildren(...(st.today.n
        ? (st.today.n <= 8 ? Array.from({ length: st.today.n }, tomato) : [tomato(), '× ' + st.today.n])
        : [h('span', { text: '今天还没有番茄' })]));

      const ctrl = $('#fp-ctrl');
      if (!mode) {
        ctrl.replaceChildren(
          h('div', { class: 'fp-lens' }, FOCUS_LENS.map((m) => h('button', {
            class: m === this.len ? 'on' : '', text: m + ' 分钟',
            onclick: () => { this.len = m; localStorage.setItem('ma_focus_len', String(m)); this.render(); },
          }))),
          h('button', { class: 'fp-btn primary', text: '开始专注', onclick: () => this.start(this.len) }));
      } else if (mode === 'focus') {
        ctrl.replaceChildren(h('button', {
          id: 'fp-stop', class: 'fp-btn', text: '提前结束',
          onclick: () => {
            if (this.confirm > Date.now()) { this.confirm = 0; popOpen(false); this.finish(true); return; }
            this.confirm = Date.now() + 3000; this.renderTimer();
          },
        }));
      } else {
        ctrl.replaceChildren(
          h('button', { class: 'fp-btn primary', text: '开始下一个番茄', onclick: () => { this.endBreak(true); this.start(this.len); } }),
          h('button', { class: 'fp-btn', text: '跳过休息', onclick: () => { this.endBreak(true); this.render(); } }));
      }

      const max = Math.max(60, ...st.days.map((d) => d.min));
      const list = st.today.list.slice().sort((a, b) => (a.start_ms || 0) - (b.start_ms || 0));
      $('#fp-stats').replaceChildren(
        h('div', { class: 'fp-sum' },
          h('div', null, h('b', { text: String(st.today.n) }), h('span', { text: '今天的番茄' })),
          h('div', null, h('b', { text: String(st.today.min) }), h('span', { text: '今天专注（分钟）' })),
          h('div', null, h('b', { text: String(st.streak) }), h('span', { text: '连续天数' }))),
        h('div', { class: 'fp-bars' }, st.days.map((d) => h('div', { class: 'fp-bar' + (d.wd === '今' ? ' today' : ''), title: d.k + '：' + fmtMin(d.min) },
          h('div', { class: 'fp-col' }, h('i', { style: 'height:' + (d.min ? Math.max(6, (d.min / max) * 100) : 0) + '%' })),
          h('span', { text: d.wd })))),
        h('div', { class: 'fp-meta', text: '近 7 天 ' + (st.week ? fmtMin(st.week) : '0 分钟') + ' · 累计 ' + st.total + ' 个番茄' }),
        list.length ? h('div', { class: 'fp-list' }, list.map((s) => {
          const t = new Date(s.start_ms || s.start);
          return h('div', { class: 'fp-item' },
            h('span', { class: 'fp-at', text: pad2(t.getHours()) + ':' + pad2(t.getMinutes()) }),
            h('span', { class: 'fp-len', text: s.minutes + ' 分钟' }),
            s.completed ? tomato() : h('span', { class: 'fp-early', text: '提前结束' }));
        })) : '');
      this.renderTimer();
    },
  };
  function popOpen(on) {
    const pop = $('#focus-pop');
    if (pop.hidden === !on) return;
    pop.hidden = !on;
    $('#btn-focus').classList.toggle('open', on);
    if (on) { Focus.render(); Focus.load(); }
  }
  $('#btn-focus').addEventListener('click', () => popOpen($('#focus-pop').hidden));
  document.addEventListener('pointerdown', (e) => {
    if (!$('#focus-pop').hidden && !e.target.closest('#focus-pop, #btn-focus')) popOpen(false);
  });
  setInterval(() => Focus.tick(), 1000);

  // ================================================================== 右侧页面（交互页面 / 日历 / 资料）
  const narrow = () => matchMedia('(max-width: 860px)').matches;
  function setPanelTitle(text, icon) {
    $('#panel-title').replaceChildren(...(icon ? [h('span', { class: 'pt-ic', html: svg(icon) })] : []), h('span', { text }));
  }
  function showPanel() {
    if (!appEl.classList.contains('panel-open')) Side.panel(true);
    appEl.classList.add('panel-open');
    $('#panel').setAttribute('aria-hidden', 'false');
    listOpen(false);
  }
  function openPanel(aid, v, title, background) {
    if (!background) { S.view = null; $('#panel-view').hidden = true; $('#panel-frame').hidden = false; $('#panel-open').hidden = false; }
    else if (S.view) return;  // 正在看日历 / 资料时，后台加载的页面不抢位置
    setPanelTitle(title || '交互页面', 'page');
    const url = '/artifacts/' + encodeURIComponent(aid) + (v ? '?v=' + v : '');
    $('#panel-open').href = url;
    $('#panel-frame').src = url + (v ? '&' : '?') + 't=' + Date.now();
    if (!background) showPanel();
  }
  function closePanel() {
    S.view = null;
    if (!appEl.classList.contains('panel-open')) return;
    appEl.classList.remove('panel-open');
    $('#panel').setAttribute('aria-hidden', 'true');
    Side.panel(false);
    setTimeout(() => { if (!appEl.classList.contains('panel-open')) $('#panel-frame').src = 'about:blank'; }, 500);
  }
  $('#panel-close').addEventListener('click', closePanel);

  // ================================================================== 列表栏
  // 窄屏：抽屉（list-open）。宽屏：可以收起（list-hide）；右侧打开页面时，屏幕不够宽就先自动收起，关掉页面再放回来。
  const Side = {
    pref: localStorage.getItem('ma_list_hide') === '1',   // 自己点了收起
    auto: false,                                            // 因为右侧开了页面临时收起
    apply() { appEl.classList.toggle('list-hide', !narrow() && (this.pref || this.auto)); },
    hidden() { return !narrow() && (this.pref || this.auto); },
    show() { this.pref = false; this.auto = false; localStorage.removeItem('ma_list_hide'); this.apply(); },
    hide() { this.pref = true; localStorage.setItem('ma_list_hide', '1'); this.apply(); },
    panel(open) { this.auto = open && innerWidth < 1600; this.apply(); },
  };
  Side.apply();
  matchMedia('(max-width: 860px)').addEventListener('change', () => Side.apply());
  function listOpen(on) { appEl.classList.toggle('list-open', on); $('#scrim').hidden = !on; }
  $('#btn-list').addEventListener('click', () => { if (narrow()) listOpen(true); else Side.show(); });
  $('#btn-list-close').addEventListener('click', () => { if (narrow()) listOpen(false); else Side.hide(); });
  $('#scrim').addEventListener('click', () => listOpen(false));
  $$('[data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
  $('#search').addEventListener('input', renderList);
  $('#search-kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘K' : 'Ctrl K';

  // 键盘：Esc 一层一层关（番茄钟 → 抽屉 → 右侧页面）；⌘K / Ctrl+K 搜索；/ 回到输入框
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      if (!$('#focus-pop').hidden) popOpen(false);
      else if (appEl.classList.contains('list-open')) listOpen(false);
      else if (appEl.classList.contains('panel-open')) closePanel();
      else if (document.activeElement === $('#search') && $('#search').value) { $('#search').value = ''; renderList(); }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (narrow()) listOpen(true); else if (Side.hidden()) Side.show();
      $('#search').focus(); $('#search').select();
      return;
    }
    const t = e.target;
    if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !(t.closest && t.closest('input, textarea, select, [contenteditable="true"]'))) {
      e.preventDefault(); input.focus();
    }
  });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { const first = $('#list-body .l-item.conv, #list-body button.l-item:not(.main), #list-body .a-row'); if (first) first.click(); }
  });

  // ================================================================== 拖动分隔线调整栏宽（双击还原，记在本机）
  (function resizers() {
    const KEY = (k) => 'ma_w_' + k;
    ['list', 'panel'].forEach((k) => { const v = +localStorage.getItem(KEY(k)); if (v) appEl.style.setProperty('--' + k + '-w', v + 'px'); });
    const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none';
    $$('.resizer').forEach((bar) => {
      const which = bar.dataset.resize, el = which === 'list' ? $('#list') : $('#panel');
      bar.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const x0 = e.clientX, w0 = el.getBoundingClientRect().width;
        const navW = $('#nav').offsetWidth, STAGE_MIN = 380;
        const other = which === 'list' ? (appEl.classList.contains('panel-open') ? $('#panel').offsetWidth : 0) : (shown($('#list')) ? $('#list').offsetWidth : 0);
        const [lo, hi] = which === 'list' ? [220, Math.min(520, innerWidth - navW - other - STAGE_MIN)] : [360, innerWidth - navW - other - STAGE_MIN];
        let w = w0;
        bar.setPointerCapture(e.pointerId);
        bar.classList.add('dragging'); appEl.classList.add('resizing');
        const move = (ev) => {
          const dx = ev.clientX - x0;
          w = Math.round(Math.max(lo, Math.min(hi, which === 'list' ? w0 + dx : w0 - dx)));
          appEl.style.setProperty('--' + which + '-w', w + 'px');
        };
        const up = () => {
          bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up);
          bar.classList.remove('dragging'); appEl.classList.remove('resizing');
          if (w !== w0) localStorage.setItem(KEY(which), String(w));
        };
        bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
      });
      bar.addEventListener('dblclick', () => { appEl.style.removeProperty('--' + which + '-w'); localStorage.removeItem(KEY(which)); });
    });
  })();

  function setTab(tab) {
    S.tab = tab;
    $$('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    $('#search').value = '';
    $('#search').placeholder = { chat: '搜索聊天', goals: '搜索目标', plan: '搜索计划', materials: '搜索资料', pages: '搜索页面', profile: '搜索 Coco 记得的事' }[tab];
    renderList();
    if (tab === 'plan' || tab === 'materials') { Study.openView(tab); return; }  // 日历、资料的正文在右边大视图里
    if (S.view) closePanel();  // 离开日历 / 资料标签时，把它们的大视图也收起来
    if (narrow()) listOpen(true);
    else if (Side.hidden()) Side.show();  // 点了导航就是想看这一栏
  }

  const PLUS = IC.plus;
  const day0 = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const daysSince = (ts) => Math.round((day0(new Date()) - day0(new Date(ts))) / 864e5);
  /** 列表里的短时间：今天显示几点，其它显示几月几号 */
  function shortTime(ts) {
    const d = new Date(ts);
    if (!isFinite(d)) return '';
    return daysSince(ts) === 0 ? pad2(d.getHours()) + ':' + pad2(d.getMinutes()) : (d.getMonth() + 1) + '/' + d.getDate();
  }
  async function deleteConv(c) {
    if (S.running && c.id === S.convId) { toast('Coco 还在回这条，等一下再删'); return; }
    try { await api('DELETE', '/api/conversations/' + encodeURIComponent(c.id)); }
    catch (e) { if (e.status !== 404) { toast('没删掉：' + e.message); return; } }
    if (!S.isMain && c.id === S.convId) await openMain();
    toast('删掉了「' + (c.title || '新话题').slice(0, 16) + '」');
    refreshState();
  }
  function convItem(c) {
    const del = h('button', { class: 'l-del', title: '删除这个旁聊', 'aria-label': '删除', html: svg('x'), onclick: (e) => {
      e.stopPropagation();
      confirmClick(del, '删除？', () => deleteConv(c));
    } });
    return h('div', { class: 'l-item conv' + (!S.isMain && c.id === S.convId ? ' active' : ''), title: c.title || '', role: 'button', tabindex: '0',
      onclick: () => { listOpen(false); openSide(c.id); },
      onkeydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { listOpen(false); openSide(c.id); } } },
    h('span', { text: c.title || '新话题' }), h('small', { text: shortTime(c.updated) }), del);
  }
  function renderList() {
    const st = S.state || {}, q = $('#search').value.trim().toLowerCase();
    const hit = (s) => !q || String(s || '').toLowerCase().includes(q);
    const body = $('#list-body');
    if (S.tab === 'chat') {
      const side = (st.conversations || []).filter((c) => c.id !== S.mainId && hit(c.title))
        .sort((a, b) => String(b.updated || '').localeCompare(String(a.updated || '')));
      const mini = petIcon(h('span', { class: 'mini pet idle' }));
      // 旁聊按时间分组：今天 / 昨天 / 近 7 天 / 更早
      const groups = [['今天', []], ['昨天', []], ['近 7 天', []], ['更早', []]];
      side.forEach((c) => { const d = daysSince(c.updated); groups[d <= 0 ? 0 : d === 1 ? 1 : d < 7 ? 2 : 3][1].push(c); });
      body.replaceChildren(
        h('button', { class: 'l-item main' + (S.isMain ? ' active' : ''), onclick: () => { listOpen(false); openMain(); } }, mini, h('span', { text: '主聊天' })),
        h('div', { class: 'l-head' }, h('span', { text: '旁聊' }),
          h('button', { title: '新的旁聊', 'aria-label': '新的旁聊', html: svg('plus'), onclick: () => { listOpen(false); newSide(); } })),
        ...(side.length ? groups.filter((g) => g[1].length).flatMap(([label, list]) => [h('div', { class: 'l-group', text: label }), ...list.map(convItem)])
          : [h('div', { class: 'l-empty', text: q ? '没有找到。' : '想单独聊一道题、一本书，点 + 开一个旁聊。' })]),
      );
    } else if (S.tab === 'goals') {
      const goals = (st.goals || []).filter((g) => g.status !== 'dropped' && (hit(g.title) || (g.milestones || []).some((m) => hit(m.text || m.title))));
      body.replaceChildren(
        S.goalForm ? goalForm() : h('button', { class: 's-open', onclick: () => { S.goalForm = true; renderList(); setTimeout(() => { const t = $('#goal-title'); if (t) t.focus(); }, 0); } },
          h('span', { class: 's-ic add', html: '<svg viewBox="0 0 24 24" class="ln">' + PLUS + '</svg>' }),
          h('span', { class: 's-ob' }, h('b', { text: '添加目标' }), h('span', { text: '比如“数分期末 90 分以上”“这学期绩点满绩”' }))),
        h('div', { class: 'l-head' }, h('span', { text: '在做的事' })),
        ...(goals.length ? goals.map(goalCard) : [h('div', { class: 'l-empty', text: '还没有目标。在主聊天里跟 Coco 说说你想做成的事，比如“寒假想把实变前三章读完”。' })]));
    } else if (S.tab === 'plan') {
      body.replaceChildren(...Study.planList(hit));
    } else if (S.tab === 'materials') {
      body.replaceChildren(...Study.materialsList(hit));
    } else if (S.tab === 'pages') {
      const arts = (st.artifacts || []).filter((a) => hit(a.title) || hit(a.summary));
      body.replaceChildren(h('div', { class: 'l-head' }, h('span', { text: 'Coco 给你做的页面' })),
        ...(arts.length ? arts.map((a) => h('button', { class: 'a-row', onclick: () => openPanel(a.id, a.version, a.title) },
          h('div', { class: 'a-ic', text: 'Σ' }),
          h('div', {}, h('div', { class: 'a-t', text: a.title }), h('div', { class: 'a-s', text: (KIND_LABEL[a.kind] || '页面') + ' · ' + fmtStamp(a.updated) }))))
          : [h('div', { class: 'l-empty', text: '还没有。让 Coco 把一个概念做成能拖动的页面试试。' })]));
    } else {
      body.replaceChildren(...profileHome(st, hit));
    }
  }

  // Coco 的个人主页：他是谁、陪你做了多少事、记得你什么
  function profileHome(st, hit) {
    const prof = st.profile || {}, fields = st.profile_fields || {};
    const rows = Object.keys(fields).filter((k) => prof[k] && hit(prof[k]));
    const allMem = st.memory || [];
    const mem = allMem.filter((m) => hit(m.text)).slice().reverse();
    const turns = (st.conversations || []).reduce((n, c) => n + (c.turns || 0), 0);
    const first = [...allMem.map((m) => m.ts), ...(st.conversations || []).map((c) => c.updated), ...(st.artifacts || []).map((x) => x.updated)].filter(Boolean).sort()[0];
    const days = first ? Math.max(1, Math.round((Date.now() - new Date(first).getTime()) / 864e5) + 1) : 0;
    const look = window.KP && KP.CHARS[KP.current()];  // 当前选的形象（pets.js），简介跟着变
    const stat = (n, label) => h('div', { class: 'x-stat' }, h('b', { text: String(n) }), h('span', { text: label }));
    const avatar = petIcon(h('div', { class: 'x-avatar pet idle', title: '戳一下 Coco' }));
    avatar.addEventListener('click', () => { avatar.classList.remove('poke'); void avatar.offsetWidth; avatar.classList.add('poke'); activity(); Pet.flash('happy', 900); });
    return [
      h('div', { class: 'x-card' },
        avatar,
        h('div', { class: 'x-name', text: 'Coco' }),
        h('div', { class: 'x-bio', text: (look ? look.name + ' · ' + look.tag + ' · ' : '') + '你的数学系学习搭子' }),
        h('div', { class: 'x-tags' }, ['讲题', '排计划', '批改作业', '陪你自习', '听你吐槽'].map((t) => h('span', { text: t }))),
        h('div', { class: 'x-stats' },
          stat(days || 1, '天认识'), stat(turns, '句聊天'), stat(allMem.length, '件事记着'), stat((st.artifacts || []).length, '个页面'))),
      h('div', { class: 'l-head' }, h('span', { text: 'Coco 眼中的你' })),
      ...(rows.length ? rows.map((k) => h('div', { class: 'p-row' }, h('b', { text: String(fields[k]).split(/[（(]/)[0] }), h('span', { text: prof[k] })))
        : [h('div', { class: 'l-empty', text: '聊着聊着，Coco 会慢慢了解你。' })]),
      h('div', { class: 'l-head' }, h('span', { text: 'Coco 记得' })),
      ...(mem.length ? mem.map((m) => h('div', { class: 'm-item' }, h('span', { text: m.text }),
        h('button', { class: 'r-x', title: '让 Coco 忘掉这条', 'aria-label': '删除', html: '<svg viewBox="0 0 24 24" class="ln"><path d="M6 6l12 12M18 6 6 18"/></svg>',
          onclick: async (e) => {
            e.currentTarget.parentNode.style.opacity = '.3';
            try { await api('DELETE', '/api/memory/' + encodeURIComponent(m.id)); toast('Coco 忘掉了这条'); } catch (err) { toast('没删掉：' + err.message); }
            refreshState();
          } })))
        : [h('div', { class: 'l-empty', text: '还没记下什么。' })]),
    ];
  }

  // 新建目标：自己写好直接存，或者存好后让 Coco 帮忙拆成里程碑、排进日历
  function goalForm() {
    const title = h('input', { id: 'goal-title', class: 's-in', placeholder: '想达到什么？如：数学分析期末 90 分以上', maxlength: '120' });
    const deadline = h('input', { class: 's-in', type: 'date', min: today(), title: '截止日期（可选）' });
    const why = h('textarea', { class: 's-in gf-why', rows: '2', placeholder: '为什么想做到（可选）', maxlength: '300' });
    const close = () => { S.goalForm = false; renderList(); };
    const save = async (plan) => {
      const t = title.value.trim();
      if (!t) { toast('先写下目标'); title.focus(); return; }
      let goal;
      try { goal = (await api('POST', '/api/goals', { title: t, deadline: deadline.value, why: why.value.trim() })).goal; }
      catch (e) { toast('没保存上：' + e.message); return; }
      S.goalForm = false;
      Pet.flash('happy', 1000);
      await refreshState();
      if (!plan) { toast('目标加好了'); return; }
      if (S.running) { toast('目标加好了。Coco 还在回上一条，稍后再让他排计划'); return; }
      if (!S.isMain) await openMain();
      listOpen(false);
      send({ text: '我刚加了一个目标：' + goal.title + (goal.deadline ? '（' + goal.deadline + ' 前）' : '') + (goal.why ? '。原因：' + goal.why : '') +
        '。帮我把它拆成几个里程碑，再按我的情况排进日历。需要了解什么先问我。' });
    };
    title.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(false); } if (e.key === 'Escape') { e.preventDefault(); close(); } });
    return h('div', { class: 'g-card gf' },
      h('div', { class: 'gf-head' }, h('b', { text: '新目标' }),
        h('button', { class: 'r-x', 'aria-label': '取消', title: '取消', html: '<svg viewBox="0 0 24 24" class="ln"><path d="M6 6l12 12M18 6 6 18"/></svg>', onclick: close })),
      title,
      h('label', { class: 'gf-row' }, h('span', { text: '截止' }), deadline),
      why,
      h('div', { class: 'gf-acts' },
        h('button', { class: 's-btn primary small', text: '让 Coco 拆解并排进日历', onclick: () => save(true) }),
        h('button', { class: 's-btn small', text: '只保存', onclick: () => save(false) })));
  }

  function goalCard(g) {
    const ms = g.milestones || [], done = ms.filter((m) => m.done).length;
    const meta = [g.deadline ? g.deadline + ' 前' : '', ms.length ? done + ' / ' + ms.length + ' 个里程碑' : '', g.status === 'paused' ? '暂停中' : g.status === 'done' ? '已完成' : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'g-card' },
      h('div', { class: 'g-title', text: g.title }), meta ? h('div', { class: 'g-meta', text: meta }) : null,
      ms.length ? h('div', { class: 'g-bar' }, h('i', { style: 'width:' + Math.round(done / ms.length * 100) + '%' })) : null,
      ms.map((m) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = !!m.done;
        box.addEventListener('change', async () => {
          try {
            await api('PUT', '/api/goals/' + encodeURIComponent(g.id) + '/milestones/' + encodeURIComponent(m.id), { done: box.checked });
            if (box.checked) { Pet.flash('happy', 1100); toast('又完成一个！'); }
          } catch (err) { toast('没保存上：' + err.message); box.checked = !box.checked; }
          refreshState();
        });
        return h('label', { class: 'g-ms' + (m.done ? ' done' : '') }, box, h('span', { text: (m.text || m.title || '') + (m.due ? '（' + m.due + '）' : '') }));
      }),
      g.next_action ? h('div', { class: 'g-next', text: '下一步：' + g.next_action }) : null);
  }

  async function refreshState() {
    try {
      const [st] = await Promise.all([api('GET', '/api/state'), Study.refresh()]);
      S.state = st; renderList();
    } catch (e) { /* ignore */ }
    return S.state;
  }

  // ================================================================== 日历 / 学习资料 / 刷题批改
  const Study = (function () {
    const WD = '一二三四五六日', WK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const KIND = { study: '学', review: '复习', practice: '练习', exam: '考试', class: '课', deadline: '截止', rest: '缓冲', other: '其他' };
    const FIXED = ['exam', 'class', 'deadline'];
    const MKIND = { lecture: '课件', notes: '笔记', exam: '试卷', homework: '作业', textbook: '教材', other: '其他' };
    const V = { plan: null, mats: null, month: null, day: null, showMastered: false, uploading: false };
    const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const parse = (s) => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, m - 1, d); };
    const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
    const wdOf = (s) => (parse(s).getDay() + 6) % 7;
    const md = (el, src) => { Render.inline(el, src || ''); return el; };
    const ask = async (text) => { if (S.running) { toast('Coco 还在回上一条，稍等一下'); return; } if (!S.isMain) await openMain(); send({ text }); };
    const draft = (text) => { input.value = text; autoSize(); updateSend(); input.focus(); input.setSelectionRange(text.length, text.length); };

    async function refresh() {
      const [plan, mats] = await Promise.all([
        api('GET', '/api/plan').catch(() => null), api('GET', '/api/materials').catch(() => null)]);
      if (plan) V.plan = plan;
      if (mats) V.mats = mats;
      if (S.view) render();
    }

    // ---------------------------------------------------------------- 列表栏（日历 / 资料两个标签）
    const fmtMD = (ds) => { const d = parse(ds); return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日 周' + WD[wdOf(ds)]; };
    function planList(hit) {
      const p = V.plan;
      if (!p) return [h('div', { class: 'l-empty', text: '加载中…' })];
      const t = p.today, out = [];
      const open = h('button', { class: 's-open', onclick: () => openView('plan') },
        h('span', { class: 's-ic cal', text: String(parse(t).getDate()) }),
        h('span', { class: 's-ob' }, h('b', { text: '学习日历' }), h('span', { text: p.items.length ? '看整月安排、改计划' : '还没有计划，点开让 Coco 帮你排' })));
      out.push(open);
      if (p.overdue.length) out.push(h('div', { class: 's-warn sm' }, h('span', { text: p.overdue.length + ' 项过期没做，' }),
        h('button', { class: 's-link', text: '让 Coco 重新安排', onclick: () => ask('我有 ' + p.overdue.length + ' 项计划过期没做完，帮我看看怎么重新安排。') })));
      const todays = p.items.filter((it) => it.date === t && hit(it.title));
      out.push(h('div', { class: 'l-head' }, h('span', { text: '今天 · ' + fmtMD(t) })));
      out.push(todays.length ? h('div', { class: 'g-card s-today' }, todays.map((it) => taskRow(it, true)))
        : h('div', { class: 'l-empty', text: p.items.length ? '今天没有安排，休息一下也很好。' : '排好计划后，每天的任务会出现在这里。' }));
      const tmr = addDays(t, 1), tomorrow = p.items.filter((it) => it.date === tmr && hit(it.title));
      if (tomorrow.length) {
        out.push(h('div', { class: 'l-head' }, h('span', { text: '明天 · ' + fmtMD(tmr) })));
        out.push(h('div', { class: 'g-card s-today' }, tomorrow.map((it) => taskRow(it, true))));
      }
      const soon = p.items.filter((it) => ['exam', 'deadline'].includes(it.kind) && it.date > tmr && hit(it.title)).sort((x, y) => (x.date < y.date ? -1 : 1)).slice(0, 6);
      if (soon.length) {
        out.push(h('div', { class: 'l-head' }, h('span', { text: '快到了' })));
        soon.forEach((it) => {
          const n = Math.round((parse(it.date) - parse(t)) / 864e5);
          out.push(h('button', { class: 's-soon', onclick: () => { V.day = it.date; V.month = it.date.slice(0, 7); openView('plan'); } },
            h('span', { class: 's-dia', text: '◆' }), h('span', { class: 's-sn', text: it.title }), h('span', { class: 's-sd', text: '还有 ' + n + ' 天' })));
        });
      }
      return out;
    }
    function materialsList(hit) {
      const m = V.mats;
      if (!m) return [h('div', { class: 'l-empty', text: '加载中…' })];
      const openM = m.mistakes.filter((x) => x.status === 'open').length;
      const out = [h('button', { class: 's-open', onclick: () => openView('materials') },
        h('span', { class: 's-ic mat', html: svg('book') }),
        h('span', { class: 's-ob' }, h('b', { text: '上传资料' }), h('span', { text: '课件、讲义、笔记、往年试卷' })))];
      const mats = m.materials.filter((x) => hit(x.title) || hit(x.course));
      out.push(h('div', { class: 'l-head' }, h('span', { text: '我的资料' + (m.materials.length ? ' · ' + m.materials.length : '') })));
      if (!mats.length) out.push(h('div', { class: 'l-empty', text: m.materials.length ? '没有找到。' : '还没有资料。传上之后，Coco 讲题、出题都会照着你们学校的内容来。' }));
      mats.forEach((x) => out.push(h('button', { class: 'a-row', onclick: () => openView('materials') },
        h('div', { class: 'a-ic s-mic k-' + x.kind, text: (x.ext || '').toUpperCase().slice(0, 4) }),
        h('div', {}, h('div', { class: 'a-t', text: x.title }), h('div', { class: 'a-s', text: [x.course, MKIND[x.kind], x.pages + ' 页'].filter(Boolean).join(' · ') })))));
      out.push(h('div', { class: 'l-head' }, h('span', { text: '刷题' })));
      out.push(h('button', { class: 's-soon', onclick: () => openView('materials') }, h('span', { class: 's-sn', text: '错题本' }), h('span', { class: 's-sd' + (openM ? ' hot' : ''), text: openM ? openM + ' 道没掌握' : '空的' })));
      out.push(h('button', { class: 's-soon', onclick: () => openView('materials') }, h('span', { class: 's-sn', text: '练习记录' }), h('span', { class: 's-sd', text: m.sets.length + ' 套' })));
      return out;
    }

    // ---------------------------------------------------------------- 右侧视图
    function openView(name) {
      S.view = name;
      $('#panel-frame').hidden = true; $('#panel-open').hidden = true;
      $('#panel-view').hidden = false;
      showPanel();
      render();
      renderList();
      refresh();
    }
    function render() {
      const box = $('#panel-view');
      if (S.view === 'plan') { setPanelTitle('学习日历', 'cal'); box.replaceChildren(planView()); }
      else if (S.view === 'materials') { setPanelTitle('学习资料', 'book'); box.replaceChildren(materialsView()); }
    }

    // ---------------------------------------------------------------- 日历
    async function patchItem(it, patch, msg) {
      try {
        await api('PUT', '/api/plan/items/' + encodeURIComponent(it.id), patch);
        if (patch.status === 'done') { Pet.flash('happy', 1000); toast(msg || '完成一项 ✓'); } else if (msg) toast(msg);
      } catch (e) { toast('没保存上：' + e.message); }
      refresh(); renderList();
    }
    function taskRow(it, compact) {
      const fixed = FIXED.includes(it.kind);
      const box = h('input', { type: 'checkbox', title: '完成' });
      box.checked = it.status === 'done';
      box.addEventListener('change', () => patchItem(it, { status: box.checked ? 'done' : 'todo' }));
      const meta = [it.time, it.minutes ? it.minutes + ' 分钟' : '', it.kind && it.kind !== 'study' ? KIND[it.kind] : '', it.source === 'user' ? '自己加的' : ''].filter(Boolean).join(' · ');
      const row = h('div', { class: 's-task k-' + (it.kind || 'study') + ' st-' + it.status },
        fixed ? h('span', { class: 's-dia', text: '◆' }) : box,
        h('div', { class: 's-tb' }, md(h('div', { class: 's-tn' }), it.title),
          meta ? h('div', { class: 's-tm', text: meta + (it.status === 'skipped' ? ' · 已跳过' : '') }) : null,
          !compact && it.detail ? md(h('div', { class: 's-td' }), it.detail) : null,
          !compact && it.note ? h('div', { class: 's-td', text: '备注：' + it.note }) : null));
      if (!compact) {
        const acts = h('div', { class: 's-acts' });
        if (it.status === 'todo' && !fixed) {
          acts.append(h('button', { text: '挪到明天', onclick: () => patchItem(it, { date: addDays(it.date, 1) }, '挪到了 ' + addDays(it.date, 1).slice(5)) }));
          acts.append(h('button', { text: '跳过', onclick: () => patchItem(it, { status: 'skipped' }, '跳过了') }));
        }
        if (it.status === 'skipped') acts.append(h('button', { text: '恢复', onclick: () => patchItem(it, { status: 'todo' }) }));
        acts.append(h('button', { text: '删除', class: 'bad', onclick: (e) => confirmClick(e.currentTarget, '确认删除', async () => {
          try { await api('DELETE', '/api/plan/items/' + encodeURIComponent(it.id)); toast('删掉了'); } catch (err) { toast('没删掉：' + err.message); }
          refresh(); renderList();
        }) }));
        row.append(acts);
      }
      return row;
    }

    function planView() {
      const p = V.plan;
      if (!p) return h('div', { class: 's-empty', text: '加载中…' });
      const t = p.today;
      V.month = V.month || t.slice(0, 7);
      V.day = V.day || t;
      const byDay = {};
      p.items.forEach((it) => { (byDay[it.date] = byDay[it.date] || []).push(it); });
      const wrap = h('div', { class: 's-view' });

      // 没有计划时的引导
      if (!p.items.length) {
        wrap.append(h('div', { class: 's-hero' },
          h('div', { class: 's-hero-t', text: '把目标变成每天的作业' }),
          h('div', { class: 's-hero-s', text: '告诉 Coco 你想达到什么（比如“数分期末 90 分以上”）、离考试还有多久、现在学到哪、每天能学多久。Coco 会倒排出每天的任务；你每天在这里勾完成，做不完或有变化，Coco 会帮你调整。' }),
          h('button', { class: 's-btn primary', text: '让 Coco 帮我排计划', onclick: () => ask('我想做一份学习计划：') }),
          h('button', { class: 's-btn', text: '我先自己写好再发', onclick: () => draft('我想做一份学习计划。目标：\n考试时间：\n现在的情况：\n每天大概能学：') })));
      }

      // 过期提醒
      if (p.overdue.length) {
        wrap.append(h('div', { class: 's-warn' },
          h('span', { text: '有 ' + p.overdue.length + ' 项任务过期了还没做。没关系，计划本来就是用来改的。' }),
          h('button', { class: 's-btn small', text: '让 Coco 重新安排', onclick: () => ask('我有 ' + p.overdue.length + ' 项计划过期没做完，帮我看看怎么重新安排。') })));
      }
      // 本周
      const w = p.week || {};
      if (w.total) {
        const pct = Math.round((w.done / w.total) * 100);
        wrap.append(h('div', { class: 's-week' },
          h('div', {}, h('b', { text: '本周 ' + w.done + ' / ' + w.total }), h('span', { text: ' 项完成' + (w.minutes_done ? ' · 约 ' + Math.round(w.minutes_done / 6) / 10 + ' 小时' : '') })),
          h('div', { class: 'g-bar' }, h('i', { style: 'width:' + pct + '%' }))));
      }

      // 月历
      const [yy, mm] = V.month.split('-').map(Number);
      const first = new Date(yy, mm - 1, 1), start = new Date(first);
      start.setDate(1 - ((first.getDay() + 6) % 7));
      const head = h('div', { class: 's-mhead' },
        h('button', { class: 'icon-btn', 'aria-label': '上个月', html: '<svg viewBox="0 0 24 24" class="ln"><path d="M15 6l-6 6 6 6"/></svg>', onclick: () => { V.month = iso(new Date(yy, mm - 2, 1)).slice(0, 7); render(); } }),
        h('div', { class: 's-mt', text: yy + ' 年 ' + mm + ' 月' }),
        h('button', { class: 'icon-btn', 'aria-label': '下个月', html: '<svg viewBox="0 0 24 24" class="ln"><path d="M9 6l6 6-6 6"/></svg>', onclick: () => { V.month = iso(new Date(yy, mm, 1)).slice(0, 7); render(); } }),
        h('button', { class: 's-btn small', text: '今天', onclick: () => { V.month = t.slice(0, 7); V.day = t; render(); } }));
      const grid = h('div', { class: 's-grid' }, [...WD].map((c) => h('div', { class: 's-wd', text: c })));
      for (let i = 0; i < 42; i++) {
        const d = new Date(start); d.setDate(start.getDate() + i);
        const ds = iso(d), items = byDay[ds] || [];
        if (i >= 35 && d.getMonth() !== mm - 1) break;
        const tasks = items.filter((x) => !FIXED.includes(x.kind)), fixed = items.filter((x) => FIXED.includes(x.kind));
        const done = tasks.filter((x) => x.status === 'done').length;
        const late = ds < t && tasks.some((x) => x.status === 'todo');
        const cell = h('button', { class: 's-cell' + (d.getMonth() !== mm - 1 ? ' out' : '') + (ds === t ? ' today' : '') + (ds === V.day ? ' sel' : '') + (late ? ' late' : ''),
          onclick: () => { V.day = ds; render(); } },
          h('span', { class: 's-dn', text: d.getDate() }),
          fixed.slice(0, 1).map((x) => h('span', { class: 's-chip fixed', text: x.title })),
          tasks.slice(0, fixed.length ? 1 : 2).map((x) => h('span', { class: 's-chip st-' + x.status, text: x.title })),
          tasks.length + fixed.length > 2 ? h('span', { class: 's-more', text: '+' + (tasks.length + fixed.length - 2) }) : null,
          tasks.length && done === tasks.length ? h('i', { class: 's-ok', text: '✓' }) : null);
        grid.append(cell);
      }
      wrap.append(h('div', { class: 's-cal' }, head, grid));

      // 选中的那一天
      const dayItems = byDay[V.day] || [];
      const cap = (p.availability || {})[WK[wdOf(V.day)]];
      const load = dayItems.filter((x) => !FIXED.includes(x.kind) && x.status !== 'skipped').reduce((a, x) => a + (x.minutes || 0), 0);
      const dlabel = (V.day === t ? '今天 · ' : V.day === addDays(t, 1) ? '明天 · ' : '') + Number(V.day.slice(5, 7)) + ' 月 ' + Number(V.day.slice(8)) + ' 日 周' + WD[wdOf(V.day)];
      const day = h('div', { class: 's-day' },
        h('div', { class: 's-dh' }, h('b', { text: dlabel }),
          h('span', { class: 's-load' + (cap != null && load > cap ? ' over' : ''), text: (load ? '已排 ' + load + ' 分钟' : '') + (cap != null ? (load ? ' / ' : '') + '可用约 ' + cap + ' 分钟' : '') })),
        dayItems.length ? dayItems.map((it) => taskRow(it, false)) : h('div', { class: 's-empty', text: '这一天没有安排。' }));
      // 手动加一项
      const ti = h('input', { class: 's-in', placeholder: '加一项：比如“数分作业第 4 章”或“周五期中考试”' });
      const mi = h('input', { class: 's-in num', type: 'number', min: '0', step: '10', placeholder: '分钟' });
      const ki = h('select', { class: 's-in sel' }, Object.keys(KIND).map((k) => h('option', { value: k, text: KIND[k] })));
      const add = async () => {
        if (!ti.value.trim()) { ti.focus(); return; }
        try { await api('POST', '/api/plan/items', { date: V.day, title: ti.value.trim(), minutes: Number(mi.value) || 0, kind: ki.value }); toast('加上了'); }
        catch (e) { toast('没加上：' + e.message); }
        refresh(); renderList();
      };
      ti.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) add(); });
      day.append(h('div', { class: 's-add' }, ti, mi, ki, h('button', { class: 's-btn small', text: '添加', onclick: add })));
      day.append(h('div', { class: 's-quick' },
        h('button', { class: 's-btn small', text: '这天有事，帮我调一下', onclick: () => draft(dlabel.replace(/^今天 · |^明天 · /, '') + '我有事：（写下什么事、大概占多久），帮我把计划调一下。') }),
        h('button', { class: 's-btn small', text: '汇报今天的完成情况', onclick: () => draft('今天的计划：') })));
      wrap.append(day);

      // 可用时间
      const av = p.availability || {};
      const ins = WK.map((k, i) => { const x = h('input', { class: 's-in num', type: 'number', min: '0', step: '30', value: av[k] != null ? av[k] : '', placeholder: '—', 'aria-label': '周' + WD[i] }); return x; });
      const noteIn = h('input', { class: 's-in', value: av.note || '', placeholder: '比如：周三晚上有课，周末上午效率高' });
      wrap.append(h('details', { class: 's-av', open: !Object.keys(av).some((k) => WK.includes(k)) && p.items.length ? '' : null },
        h('summary', { text: '每天能拿出多少分钟学习' }),
        h('div', { class: 's-avg' }, WK.map((k, i) => h('label', {}, h('span', { text: '周' + WD[i] }), ins[i]))),
        noteIn,
        h('button', { class: 's-btn small', text: '保存', onclick: async () => {
          const body = { note: noteIn.value };
          WK.forEach((k, i) => { if (ins[i].value !== '') body[k] = Number(ins[i].value); });
          try { await api('PUT', '/api/plan/availability', body); toast('记下了，Coco 排计划时会照这个来'); } catch (e) { toast('没保存上：' + e.message); }
          refresh();
        } })));
      return wrap;
    }

    // ---------------------------------------------------------------- 学习资料
    async function upload(files, kind, course) {
      if (V.uploading) return;
      V.uploading = true; render();
      let ok = 0;
      for (const f of files) {
        try {
          const r = await fetch('/api/materials?filename=' + encodeURIComponent(f.name) + '&kind=' + encodeURIComponent(kind || '') + '&course=' + encodeURIComponent(course || ''),
            { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.detail || ('HTTP ' + r.status));
          ok++;
          if (j.material && j.material.warning) toast(f.name + '：' + j.material.warning);
        } catch (e) { toast(f.name + ' 没传上：' + e.message); }
      }
      V.uploading = false;
      if (ok) { toast('传好了 ' + ok + ' 份，Coco 已经能读了'); Pet.flash('happy', 900); }
      await refresh(); renderList();
    }

    function materialsView() {
      const m = V.mats;
      if (!m) return h('div', { class: 's-empty', text: '加载中…' });
      const wrap = h('div', { class: 's-view' });
      // 上传
      const file = h('input', { type: 'file', multiple: true, hidden: true, accept: (m.exts || []).map((e) => '.' + e).join(',') });
      const kindSel = h('select', { class: 's-in sel' }, h('option', { value: '', text: '自动识别类型' }), Object.keys(MKIND).map((k) => h('option', { value: k, text: MKIND[k] })));
      const course = h('input', { class: 's-in', placeholder: '课程（可选），如 数学分析' });
      file.addEventListener('change', () => { if (file.files.length) upload([...file.files], kindSel.value, course.value); file.value = ''; });
      const drop = h('div', { class: 's-drop' + (V.uploading ? ' busy' : ''), role: 'button', tabindex: '0', onclick: () => file.click() },
        h('div', { class: 's-drop-t', text: V.uploading ? '正在读取…' : '点这里或把文件拖进来' }),
        h('div', { class: 's-drop-s', text: '课件 PPT、讲义、笔记、往年试卷、作业 · 支持 PDF / PPTX / DOCX / TXT / MD' }));
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); if (e.dataTransfer.files.length) upload([...e.dataTransfer.files], kindSel.value, course.value); });
      wrap.append(h('div', { class: 's-up' }, drop, h('div', { class: 's-upo' }, kindSel, course), file));

      // 常用
      if (m.materials.length) {
        wrap.append(h('div', { class: 's-quick' },
          h('button', { class: 's-btn small', text: '根据资料做期末复习计划', onclick: () => ask('根据我上传的资料（尤其是往年试卷），帮我做一份期末复习计划。') }),
          h('button', { class: 's-btn small', text: '出一套模拟题', onclick: () => ask('根据我的资料和往年试卷，出一套模拟练习题给我刷。') }),
          m.mistakes.some((x) => x.status === 'open') ? h('button', { class: 's-btn small', text: '错题重练', onclick: () => ask('按我错题本里还没掌握的题，出一套错题重练。') }) : null));
      }

      // 资料列表
      wrap.append(h('div', { class: 's-sec', text: '我的资料' }));
      if (!m.materials.length) wrap.append(h('div', { class: 's-empty', text: '还没有资料。传上课件或往年试卷后，Coco 讲题、出题、做复习计划都会照着你们学校的内容来。' }));
      m.materials.forEach((x) => {
        const meta = [x.course, MKIND[x.kind] || '', x.pages + ' 页', fmtStamp(x.created)].filter(Boolean).join(' · ');
        wrap.append(h('div', { class: 's-mat' },
          h('div', { class: 's-mic k-' + x.kind, text: (x.ext || '').toUpperCase().slice(0, 4) }),
          h('div', { class: 's-mb' }, h('div', { class: 's-mtt', text: x.title }), h('div', { class: 's-tm', text: meta }),
            x.warning ? h('div', { class: 's-tm warn', text: x.warning }) : null,
            h('div', { class: 's-acts' },
              h('button', { text: '帮我梳理', onclick: () => ask('帮我梳理一下资料「' + x.title + '」（' + x.id + '）的主要内容：核心概念、定理之间的关系、要重点掌握的地方。') }),
              h('button', { text: '照着出题', onclick: () => ask('根据资料「' + x.title + '」（' + x.id + '）给我出几道练习题。') }),
              h('button', { text: '问一问', onclick: () => draft('关于资料「' + x.title + '」（' + x.id + '）：') }),
              h('a', { href: '/api/materials/' + encodeURIComponent(x.id) + '/file', target: '_blank', rel: 'noopener', text: '原文件' }),
              h('button', { text: '删除', class: 'bad', onclick: (e) => confirmClick(e.currentTarget, '确认删除', async () => {
                try { await api('DELETE', '/api/materials/' + encodeURIComponent(x.id)); toast('删掉了「' + x.title + '」'); } catch (err) { toast('没删掉：' + err.message); }
                refresh(); renderList();
              }) })))));
      });

      // 练习记录
      if (m.sets.length) {
        wrap.append(h('div', { class: 's-sec', text: '练习记录' }));
        m.sets.slice(0, 8).forEach((s) => {
          const last = s.last;
          wrap.append(h('div', { class: 's-set' },
            h('div', { class: 's-mb' }, h('div', { class: 's-mtt', text: s.title }),
              h('div', { class: 's-tm', text: s.questions.length + ' 题 · ' + fmtStamp(s.created) + (last ? ' · 最近 ' + last.score + ' / ' + last.total : ' · 还没批改') })),
            last ? null : h('button', { class: 's-btn small', text: '去做', onclick: async () => { if (!S.isMain) await openMain(); thread.append(practiceCard(s, 'msg ai shelf enter')); toBottom(true); } })));
        });
      }

      // 错题本
      const all = m.mistakes, open = all.filter((x) => x.status === 'open');
      const shown = V.showMastered ? all : open;
      wrap.append(h('div', { class: 's-sec' }, h('span', { text: '错题本 · ' + open.length + ' 道没掌握' }),
        all.length > open.length ? h('button', { class: 's-link', text: V.showMastered ? '只看没掌握的' : '也看已掌握的', onclick: () => { V.showMastered = !V.showMastered; render(); } }) : null));
      if (!shown.length) wrap.append(h('div', { class: 's-empty', text: all.length ? '错题都掌握了，漂亮。' : 'Coco 批改作业时，做错的题会自动收进这里。' }));
      shown.slice(0, 60).forEach((x) => {
        const card = h('div', { class: 's-mis' + (x.status === 'mastered' ? ' ok' : '') },
          h('div', { class: 's-tm' }, [x.title, x.no ? '第 ' + x.no + ' 题' : '', x.topic].filter(Boolean).join(' · '),
            x.error_type ? h('span', { class: 's-tag', text: x.error_type }) : null),
          x.question ? md(h('div', { class: 's-q' }), x.question) : null,
          x.student_answer ? md(h('div', { class: 's-td' }), '**我的答案：**' + x.student_answer) : null,
          x.comment ? md(h('div', { class: 's-td' }), '**Coco：**' + x.comment) : null,
          x.correct_answer ? h('details', { class: 's-ans' }, h('summary', { text: '看正确答案' }), md(h('div', { class: 's-td' }), x.correct_answer)) : null,
          h('div', { class: 's-acts' },
            h('button', { text: '再练一次', onclick: () => ask('错题重练：针对这道题出两道同类题给我做。\n原题：' + (x.question || '') + '\n当时的问题：' + (x.comment || '')) }),
            h('button', { text: '讲讲这题', onclick: () => ask('这道错题我想弄明白：' + (x.question || '') + '\n我当时的答案：' + (x.student_answer || '（没写）') + '\n请用提问的方式带我找到错在哪。') }),
            h('button', { text: x.status === 'open' ? '已掌握 ✓' : '标回没掌握', onclick: async () => {
              try { await api('PUT', '/api/mistakes/' + encodeURIComponent(x.id), { status: x.status === 'open' ? 'mastered' : 'open', reviewed: true }); if (x.status === 'open') { Pet.flash('happy', 900); toast('又拿下一道'); } }
              catch (e) { toast('没保存上：' + e.message); }
              refresh(); renderList();
            } })));
        wrap.append(card);
      });
      return wrap;
    }

    // ---------------------------------------------------------------- 对话里的卡片
    function planCard(d, cls) {
      const span = d.from === d.to ? d.from : (d.from || '') + ' ~ ' + (d.to || '');
      return h('div', { class: cls + ' s-card-wrap' }, h('div', { class: 's-card' },
        h('div', { class: 's-ch' }, h('span', { class: 's-ic cal sm', text: d.from ? String(Number(d.from.slice(8))) : '' }),
          h('div', {}, h('div', { class: 's-ct', text: '已排进日历' }), h('div', { class: 's-tm', text: span + ' · ' + d.added + ' 项' + (d.removed ? '（替换了 ' + d.removed + ' 项旧安排）' : '') }))),
        d.summary ? md(h('div', { class: 's-td' }), d.summary) : null,
        h('div', { class: 's-prev' }, (d.preview || []).map((it) => h('div', { class: 's-pi' },
          h('span', { class: 's-pd', text: Number(it.date.slice(5, 7)) + '/' + Number(it.date.slice(8)) + ' 周' + WD[wdOf(it.date)] }),
          md(h('span', { class: 's-pt' }), it.title), it.minutes ? h('span', { class: 's-tm', text: it.minutes + '′' }) : null))),
        h('button', { class: 's-btn small', text: '打开日历', onclick: () => { V.day = d.from || null; V.month = d.from ? d.from.slice(0, 7) : null; openView('plan'); } })));
    }

    function practiceCard(d, cls) {
      const qs = d.questions || [];
      const answers = qs.map(() => h('textarea', { class: 's-in ta', rows: '3', placeholder: '写下你的答案或关键步骤（公式可以用 $...$）' }));
      const ansBox = h('div', { class: 's-answers', hidden: true });
      const list = h('ol', { class: 's-qs' }, qs.map((q, i) => h('li', {},
        md(h('div', { class: 's-q' }), q.stem),
        h('div', { class: 's-tm', text: [q.topic, q.points ? q.points + ' 分' : ''].filter(Boolean).join(' · ') }),
        answers[i])));
      const submit = () => {
        const parts = qs.map((q, i) => '第 ' + q.no + ' 题：' + (answers[i].value.trim() || '（没写）'));
        if (!answers.some((a) => a.value.trim())) { toast('还没写答案；也可以拍照发给 Coco'); return; }
        ask('【交卷】练习「' + d.title + '」（id: ' + d.id + '）\n' + parts.join('\n'));
      };
      const card = h('div', { class: 's-card practice' },
        h('div', { class: 's-ch' }, h('span', { class: 's-ic pr', text: '✎' }),
          h('div', {}, h('div', { class: 's-ct', text: d.title }), h('div', { class: 's-tm', text: qs.length + ' 题 · 建议 ' + (d.minutes || 20) + ' 分钟' + (d.course ? ' · ' + d.course : '') }))),
        list,
        h('div', { class: 's-acts big' },
          h('button', { class: 's-btn primary small', text: '开始计时（一起专注 ' + (d.minutes || 20) + ' 分钟）', onclick: () => {
            if (Focus.active()) { toast('已经在专注了'); return; }
            Focus.start(d.minutes || 20);
          } }),
          h('button', { class: 's-btn small', text: '在这里写答案', onclick: (e) => {
            card.classList.add('answering'); e.currentTarget.remove(); ansBox.hidden = false; answers[0] && answers[0].focus();
          } })),
        ansBox);
      ansBox.append(h('button', { class: 's-btn primary small', text: '交卷，让 Coco 批改', onclick: submit }),
        h('span', { class: 's-tm', text: '  写在纸上的话，拍照发给 Coco 也行（说一句“批改练习 ' + d.title + '”）' }));
      return h('div', { class: cls + ' s-card-wrap' }, card);
    }

    function gradingCard(d, cls) {
      const pct = d.total ? d.score / d.total : 0;
      const ICON = { correct: '✓', partial: '◐', wrong: '✗', blank: '—' };
      return h('div', { class: cls + ' s-card-wrap' }, h('div', { class: 's-card grading' },
        h('div', { class: 's-ch' },
          h('div', { class: 's-score' + (pct >= .85 ? ' good' : pct < .6 ? ' low' : '') }, h('b', { text: fmtNum(d.score) }), h('span', { text: '/ ' + fmtNum(d.total) })),
          h('div', {}, h('div', { class: 's-ct', text: '批改 · ' + (d.title || '') }), md(h('div', { class: 's-td' }), d.summary || ''))),
        h('div', { class: 's-gi' }, (d.items || []).map((it) => h('div', { class: 's-g v-' + it.verdict },
          h('span', { class: 's-gv', text: ICON[it.verdict] || '·' }),
          h('div', { class: 's-tb' },
            h('div', { class: 's-tm' }, '第 ' + it.no + ' 题 · ' + fmtNum(it.score) + ' / ' + fmtNum(it.points) + ' 分', it.error_type ? h('span', { class: 's-tag', text: it.error_type }) : null),
            md(h('div', { class: 's-td' }), it.comment || ''),
            it.correct_answer && it.verdict !== 'correct' ? h('details', { class: 's-ans' }, h('summary', { text: '正确答案' }), md(h('div', { class: 's-td' }), it.correct_answer)) : null)))),
        d.mistakes_added ? h('div', { class: 's-foot' }, h('span', { text: d.mistakes_added + ' 道题收进了错题本' }),
          h('button', { class: 's-btn small', text: '看错题本', onclick: () => openView('materials') })) : null));
    }
    const fmtNum = (x) => String(Math.round((Number(x) || 0) * 10) / 10);

    return { refresh, planList, materialsList, openView, planCard, practiceCard, gradingCard };
  })();

  // ================================================================== 主聊天 / 旁聊
  function forgetConv(cid) {
    if (cid === S.mainId) { S.mainId = null; localStorage.removeItem('ma_main_conv'); }
    if (cid === S.convId) S.convId = null;
  }
  async function loadConv(cid) {
    try {
      const conv = await api('GET', '/api/conversations/' + encodeURIComponent(cid));
      S.convId = conv.id;
      renderHistory(conv);
      if (!narrow()) input.focus({ preventScroll: true });
      return conv;
    } catch (e) {
      if (e.status === 404) forgetConv(cid);
      return null;
    }
  }
  function clearThread() { thread.replaceChildren(); S.lastTs = 0; S.lastAi = null; }
  async function openMain() {
    if (S.running) return null;
    S.isMain = true; S.convId = null;
    localStorage.setItem('ma_view', 'main');
    let conv = null;
    if (S.mainId) conv = await loadConv(S.mainId);
    if (!conv) { clearThread(); setEmpty(true); }
    renderList();
    return conv;
  }
  async function openSide(cid) {
    if (S.running) return;
    S.isMain = false;
    localStorage.setItem('ma_view', cid);
    if (!(await loadConv(cid))) { newSide(); return; }
    renderList();
  }
  function newSide() {
    if (S.running) return;
    S.isMain = false; S.convId = null;
    localStorage.setItem('ma_view', 'new');
    clearThread(); setEmpty(true);
    renderList();
    Pet.flash('happy', 800);
    input.focus();
  }

  // ================================================================== 启动
  (async function boot() {
    appEl.classList.add('booting');
    const draft = localStorage.getItem('ma_draft');
    if (draft && !input.value) { input.value = draft; autoSize(); }
    const view = localStorage.getItem('ma_view') || 'main';
    S.isMain = view === 'main' || view === 'new' ? view === 'main' : false;
    setEmpty(!(S.isMain ? S.mainId : view !== 'new'));
    setTimeout(() => appEl.classList.remove('booting'), 400);
    updateSend();
    Focus.tick();
    Focus.load();

    // 产品页不读设置：正式部署（产品模式）时设置接口不存在
    await refreshState();
    let conv = null;
    if (view === 'main') conv = await openMain();
    else if (view === 'new') newSide();
    else await openSide(view);
    Pet.rest();

    // 第一次见面时 Coco 主动打个招呼（不再每天自动“签到”）
    if (!S.isMain) return;
    const empty = !conv || !(conv.display || []).length;
    const fresh = localStorage.getItem('ma_app_checkin') !== today();
    if (!(conv && conv.running) && fresh && empty) {
      await sleep(1400);
      if (!S.running && !input.value.trim() && S.isMain) send({ kind: 'checkin' });
    }
  })();
})();
