/* Coco 的样子：几款候选形象 + 通用道具（读书的书、写作业的书桌、记东西的笔）。
 *
 * 每个形象都用同一套部件 class，所以 pet.css 里的状态动画对谁都通用：
 *   .o-all 整体   .o-body 身体（会呼吸）   .o-eyes 眼睛（.o-eye-open 睁 / .o-eye-happy 笑 / .o-eye-shut 闭）
 *   .o-mouth 说话时张开的嘴   .o-wing-l / .o-wing-r 手（翅膀、爪子、鳍）   .o-feet 脚   .o-tuft-l / .o-tuft-r 耳朵
 *   .o-sway 会自己晃的小东西（尾巴、呆毛、水花、柚子）
 * 道具是共用的：.p-pencil 在忙、.p-book 在想（读书）、.p-desk 一起专注（伏案写作业）。
 *
 * 选定之后改 DEFAULT；产品页地址加 ?pet=cat 可以临时换上某一款试试（记在 localStorage，?pet=default 换回）。 */
(function () {
  const DEFAULT = 'coco3d';

  const DEFS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true" id="kp-defs"><defs>
  <filter id="kp-blur" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="3.2"/></filter>
  <filter id="kp-blur-s" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="1.3"/></filter>
  <radialGradient id="kp-bun-body" cx="36%" cy="26%" r="84%"><stop offset="0" stop-color="#ffffff"/><stop offset=".42" stop-color="#fdf9f7"/><stop offset=".74" stop-color="#efe5e7"/><stop offset="1" stop-color="#d9cbd4"/></radialGradient>
  <linearGradient id="kp-bun-shade" x1="0" y1="0" x2="0" y2="1"><stop offset=".55" stop-color="#b9a6bd" stop-opacity="0"/><stop offset="1" stop-color="#b9a6bd" stop-opacity=".32"/></linearGradient>
  <radialGradient id="kp-bun-belly" cx="50%" cy="35%" r="70%"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
  <linearGradient id="kp-bun-ear" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#f6eef0"/><stop offset="1" stop-color="#dccdd6"/></linearGradient>
  <linearGradient id="kp-bun-ear-in" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd3dd"/><stop offset="1" stop-color="#ffa6bb"/></linearGradient>
  <radialGradient id="kp-bun-paw" cx="38%" cy="30%" r="80%"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#f5ecee"/><stop offset="1" stop-color="#d8c9d2"/></radialGradient>
  <radialGradient id="kp-bun-eye" cx="50%" cy="30%" r="75%"><stop offset="0" stop-color="#4d4262"/><stop offset=".55" stop-color="#2a2236"/><stop offset="1" stop-color="#17121f"/></radialGradient>
  <radialGradient id="kp-bun-nose" cx="40%" cy="30%" r="80%"><stop offset="0" stop-color="#ffc2cf"/><stop offset="1" stop-color="#f27f9a"/></radialGradient>

  <radialGradient id="kp-mochi-body" cx="40%" cy="30%" r="80%"><stop offset="0" stop-color="#ffffff"/><stop offset=".45" stop-color="#e2eeff"/><stop offset="1" stop-color="#a9cbf7"/></radialGradient>

  <radialGradient id="kp-cat-fur" cx="40%" cy="28%" r="82%"><stop offset="0" stop-color="#dfe8f4"/><stop offset=".5" stop-color="#aebfd8"/><stop offset="1" stop-color="#8396b6"/></radialGradient>
  <radialGradient id="kp-cat-iris" cx="45%" cy="38%" r="65%"><stop offset="0" stop-color="#ffdb8a"/><stop offset="1" stop-color="#ef9f2f"/></radialGradient>

  <radialGradient id="kp-whale-body" cx="38%" cy="26%" r="82%"><stop offset="0" stop-color="#bfe0ff"/><stop offset=".5" stop-color="#74acf1"/><stop offset="1" stop-color="#3f7dd6"/></radialGradient>

  <radialGradient id="kp-capy-fur" cx="40%" cy="28%" r="82%"><stop offset="0" stop-color="#e6c296"/><stop offset=".5" stop-color="#c59866"/><stop offset="1" stop-color="#9f7247"/></radialGradient>
</defs></svg>`;

  // ---------------------------------------------------------------- 通用：打盹的 z、开心的星星
  const FX = `
<g class="o-zz"><text x="150" y="56">z</text><text x="162" y="40">z</text><text x="174" y="24">z</text></g>
<g class="o-spark">
  <path d="M30 52l2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5z"/>
  <path d="M172 70l2 4.6 4.6 2-4.6 2-2 4.6-2-4.6-4.6-2 4.6-2z"/>
  <path d="M160 26l1.6 3.8 3.8 1.6-3.8 1.6-1.6 3.8-1.6-3.8-3.8-1.6 3.8-1.6z"/>
</g>`;

  // ---------------------------------------------------------------- 道具：在忙时手边的笔
  const PENCIL = `
<g transform="translate(164 140) rotate(-24)"><g class="p-pencil">
  <rect x="-3.2" y="-26" width="6.4" height="26" rx="1.2" fill="#ffd25e"/>
  <rect x="-3.2" y="-30" width="6.4" height="5" rx="1.2" fill="#ff9fb0"/>
  <path d="M-3.2 0h6.4L0 8z" fill="#f4dcb3"/><path d="M-1.2 5.2h2.4L0 8z" fill="#33415c"/>
</g></g>`;

  // ---------------------------------------------------------------- 道具：在想 = 捧着书读，时不时翻一页
  const PAGE_R = 'M100 143c11-5 23-6 35-2v29c-12-4-24-3-35 3z';
  const BOOK = `
<g class="p-book">
  <path d="M60 140c14-6 28-5 40 1 12-6 26-7 40-1v35c-14-6-28-5-40 1-12-6-26-7-40-1z" fill="#6f9be0"/>
  <path d="M100 143c-11-5-23-6-35-2v29c12-4 24-3 35 3z" fill="#ffffff"/>
  <path class="p-txt" d="M71 151h21M71 157h17M71 163h19"/>
  <path d="${PAGE_R}" fill="#f6f9ff"/>
  <path class="p-txt" d="M108 151h21M108 157h15M108 163h19"/>
  <g class="p-flip"><path d="${PAGE_R}" fill="#f6f9ff"/><path class="p-txt" d="M108 151h21M108 157h15M108 163h19"/></g>
  <path d="M100 143v30" stroke="#c3d0e4" stroke-width="1.4"/>
  <ellipse class="p-paw" cx="62" cy="160" rx="8.5" ry="10"/>
  <ellipse class="p-paw" cx="138" cy="160" rx="8.5" ry="10"/>
</g>`;

  // ---------------------------------------------------------------- 道具：一起专注 = 坐在书桌前写作业（书桌不跟着身子晃）
  const DESK = `
<g class="p-desk">
  <path d="M16 140h168l14 16H2z" fill="#f3ddb8"/>
  <path d="M2 156h196v30a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6z" fill="#e7c594"/>
  <path d="M3 156.5h194" stroke="#f9ebd2" stroke-width="2"/>
  <rect x="72" y="166" width="56" height="15" rx="4" fill="none" stroke="#d5ab73" stroke-width="2"/>
  <circle cx="100" cy="173.5" r="2.6" fill="#c0935a"/>
  <rect x="14" y="138" width="40" height="7" rx="2" fill="#f2a0b4"/>
  <rect x="17" y="130.5" width="35" height="7.5" rx="2" fill="#8fb6ee"/>
  <rect x="20" y="123.5" width="30" height="7" rx="2" fill="#ffcf70"/>
  <g class="p-steam"><path d="M163 118q-4-5 0-10t0-10"/><path d="M171 120q-4-5 0-10t0-10"/></g>
  <path d="M158 124h20v17a6 6 0 0 1-6 6h-8a6 6 0 0 1-6-6z" fill="#ffffff" stroke="#d6dde9" stroke-width="2"/>
  <path d="M178 128.5a5 5 0 0 1 0 10" fill="none" stroke="#d6dde9" stroke-width="2.4"/>
  <rect x="160" y="129" width="16" height="4" rx="2" fill="#bcd5f7"/>
  <path d="M70 142.5h58l5 11.5H65z" fill="#ffffff"/>
  <path d="M70 142.5h58l5 11.5H65z" fill="none" stroke="#e6e9ef" stroke-width="1"/>
  <path class="p-ln p-ln1" pathLength="1" d="M76 146.5h42"/>
  <path class="p-ln p-ln2" pathLength="1" d="M74 150.5h48"/>
  <ellipse class="p-paw" cx="66" cy="149" rx="9.5" ry="6.5"/>
  <g class="p-hand">
    <g transform="translate(111 151) rotate(38)">
      <rect x="-2.8" y="-27" width="5.6" height="23" rx="1.2" fill="#ffd25e"/>
      <rect x="-2.8" y="-31" width="5.6" height="5" rx="1.2" fill="#ff9fb0"/>
      <path d="M-2.8-4h5.6L0 2.6z" fill="#f4dcb3"/><path d="M-1 .2h2L0 2.6z" fill="#33415c"/>
    </g>
    <ellipse class="p-paw" cx="119" cy="145" rx="9" ry="6.2"/>
  </g>
</g>`;

  // ---------------------------------------------------------------- 形象
  const CHARS = {
    coco3d: {
      name: 'Coco', tag: '3D 手办搭子',
      blurb: '奶黄毛衣、浅蓝围巾、星星发夹的 3D 小女孩 Coco，抱着书安安静静陪你一起学。',
      paw: '#f3c6a5', pawLine: '#dd9c78', line: '#3a2c28',
      img: true, feet: '', arms: '',
      body: `<image class="o-img" href="/static/coco.png" x="48" y="2" width="104" height="196" preserveAspectRatio="xMidYMax meet"/>`,
    },

    bunny: {
      name: '小兔团子', tag: '软萌搭子',
      blurb: '圆滚滚的奶白小兔，耳朵一抖一抖的。你做题它就安静陪着，做出来了比你还开心。',
      paw: '#fbf5f6', pawLine: '#e3d4da', line: '#2a2236',
      feet: `
<g class="o-feet">
  <ellipse cx="80" cy="181" rx="14" ry="8" fill="url(#kp-bun-paw)"/><ellipse cx="120" cy="181" rx="14" ry="8" fill="url(#kp-bun-paw)"/>
  <ellipse cx="80" cy="183" rx="5" ry="3" fill="#ffc3d0" opacity=".85"/><ellipse cx="120" cy="183" rx="5" ry="3" fill="#ffc3d0" opacity=".85"/>
</g>`,
      arms: `
<g class="o-wing o-wing-l">
  <ellipse cx="39" cy="146" rx="11" ry="14" fill="url(#kp-bun-paw)" transform="rotate(24 39 146)"/>
  <ellipse cx="35" cy="140" rx="3.6" ry="2.6" fill="#fff" opacity=".9" filter="url(#kp-blur-s)"/>
</g>
<g class="o-wing o-wing-r">
  <ellipse cx="161" cy="146" rx="11" ry="14" fill="url(#kp-bun-paw)" transform="rotate(-24 161 146)"/>
  <ellipse cx="157" cy="140" rx="3.6" ry="2.6" fill="#fff" opacity=".9" filter="url(#kp-blur-s)"/>
</g>`,
      body: `
<g class="o-tuft-l">
  <ellipse cx="74" cy="38" rx="15" ry="30" fill="url(#kp-bun-ear)" transform="rotate(-16 74 38)"/>
  <ellipse cx="75" cy="41" rx="7" ry="20" fill="url(#kp-bun-ear-in)" transform="rotate(-16 75 41)"/>
  <ellipse cx="68" cy="24" rx="3" ry="7" fill="#fff" opacity=".85" filter="url(#kp-blur-s)" transform="rotate(-16 68 24)"/>
</g>
<g class="o-tuft-r">
  <ellipse cx="126" cy="38" rx="15" ry="30" fill="url(#kp-bun-ear)" transform="rotate(16 126 38)"/>
  <ellipse cx="125" cy="41" rx="7" ry="20" fill="url(#kp-bun-ear-in)" transform="rotate(16 125 41)"/>
</g>
<path fill="url(#kp-bun-body)" d="M100 50c44 0 66 34 66 78 0 34-26 54-66 54s-66-20-66-54c0-44 22-78 66-78z"/>
<path fill="url(#kp-bun-shade)" d="M100 50c44 0 66 34 66 78 0 34-26 54-66 54s-66-20-66-54c0-44 22-78 66-78z"/>
<ellipse cx="100" cy="156" rx="38" ry="24" fill="url(#kp-bun-belly)" opacity=".5"/>
<ellipse cx="70" cy="80" rx="17" ry="9" fill="#fff" filter="url(#kp-blur)" transform="rotate(-34 70 80)"/>
<ellipse cx="64" cy="88" rx="4" ry="2.4" fill="#fff" transform="rotate(-34 64 88)"/>
<ellipse class="o-blush" cx="65" cy="130" rx="11" ry="6.5" filter="url(#kp-blur-s)"/><ellipse class="o-blush" cx="135" cy="130" rx="11" ry="6.5" filter="url(#kp-blur-s)"/>
<g class="o-eyes">
  <g class="o-eye-open">
    <ellipse cx="80" cy="114" rx="9" ry="10.5" fill="url(#kp-bun-eye)"/><ellipse cx="120" cy="114" rx="9" ry="10.5" fill="url(#kp-bun-eye)"/>
    <ellipse cx="80" cy="120.5" rx="5" ry="2.4" fill="#8b7fb8" opacity=".55"/><ellipse cx="120" cy="120.5" rx="5" ry="2.4" fill="#8b7fb8" opacity=".55"/>
    <circle class="o-hi" cx="83.5" cy="109" r="3.6"/><circle class="o-hi" cx="123.5" cy="109" r="3.6"/>
    <circle class="o-hi2" cx="76.5" cy="118" r="1.6"/><circle class="o-hi2" cx="116.5" cy="118" r="1.6"/>
  </g>
  <path class="o-eye-happy" d="M71 118q9-11 18 0M111 118q9-11 18 0"/>
  <path class="o-eye-shut" d="M71 114q9 7 18 0M111 114q9 7 18 0"/>
</g>
<path fill="url(#kp-bun-nose)" d="M96 124.5q4-2.4 8 0 .6 1.2-.6 2.4l-2.4 2.2q-1 .9-2 0l-2.4-2.2q-1.2-1.2-.6-2.4z"/>
<ellipse cx="98.6" cy="125.2" rx="1.3" ry=".8" fill="#fff" opacity=".8"/>
<ellipse class="o-mouth" fill="#e0607e" cx="100" cy="134" rx="4" ry="3.4"/>
<path d="M100 129.5v1.2M100 130.7q-2.6 3-5.4 1M100 130.7q2.6 3 5.4 1" fill="none" stroke="#6b5570" stroke-width="1.8" stroke-linecap="round"/>`,
    },

    mochi: {
      name: '云团子', tag: '极简软萌',
      blurb: '一颗会呼吸的蓝色团子，最接近“一个会动的点”。话不多，安安静静陪着你。',
      paw: '#c3dcfc', pawLine: '#9cc0f2', line: '#26324a',
      feet: '<g class="o-feet" fill="#a9c9f5"><ellipse cx="80" cy="180" rx="10" ry="4.5"/><ellipse cx="120" cy="180" rx="10" ry="4.5"/></g>',
      arms: `
<g class="o-wing o-wing-l"><ellipse cx="40" cy="140" rx="9" ry="13" fill="#b9d5fb" transform="rotate(28 40 140)"/></g>
<g class="o-wing o-wing-r"><ellipse cx="160" cy="140" rx="9" ry="13" fill="#b9d5fb" transform="rotate(-28 160 140)"/></g>`,
      body: `
<path class="o-sway" d="M100 55c-4-12 1-23 11-25 7-1 12 4 9 10-3 5-10 4-10-1" fill="none" stroke="#a9c9f5" stroke-width="4.5" stroke-linecap="round"/>
<path fill="url(#kp-mochi-body)" d="M100 52c44 0 68 40 68 84 0 30-24 46-68 46s-68-16-68-46c0-44 24-84 68-84z"/>
<ellipse cx="74" cy="82" rx="15" ry="8" fill="#fff" opacity=".75" transform="rotate(-32 74 82)"/>
<ellipse class="o-blush" cx="64" cy="128" rx="10" ry="5.5"/><ellipse class="o-blush" cx="136" cy="128" rx="10" ry="5.5"/>
<g class="o-eyes">
  <g class="o-eye-open" fill="#26324a">
    <ellipse cx="80" cy="114" rx="7" ry="8.5"/><ellipse cx="120" cy="114" rx="7" ry="8.5"/>
    <circle class="o-hi" cx="82.5" cy="110.5" r="2.6"/><circle class="o-hi" cx="122.5" cy="110.5" r="2.6"/>
  </g>
  <path class="o-eye-happy" d="M72 117q8-10 16 0M112 117q8-10 16 0"/>
  <path class="o-eye-shut" d="M72 114q8 6 16 0M112 114q8 6 16 0"/>
</g>
<ellipse class="o-mouth" fill="#cf4f6a" cx="100" cy="129" rx="4.5" ry="4"/>
<path d="M95 126q5 4.5 10 0" fill="none" stroke="#26324a" stroke-width="2.4" stroke-linecap="round"/>`,
    },

    cat: {
      name: '蓝猫', tag: '傲娇陪伴',
      blurb: '铜色眼睛的英短蓝猫。嘴上嫌你笨，题还是一道一道陪你做完。',
      paw: '#c4d1e5', pawLine: '#93a7c6', line: '#1f2430',
      back: '<path class="o-sway" d="M142 170c22 2 34-12 32-30-1-9-8-14-14-12" fill="none" stroke="#91a5c4" stroke-width="13" stroke-linecap="round"/>',
      feet: '<g class="o-feet" fill="#c9d5e8"><ellipse cx="84" cy="182" rx="12" ry="7"/><ellipse cx="116" cy="182" rx="12" ry="7"/></g>',
      arms: `
<g class="o-wing o-wing-l"><ellipse cx="60" cy="162" rx="10" ry="14" fill="#a3b5d0" transform="rotate(14 60 162)"/></g>
<g class="o-wing o-wing-r"><ellipse cx="140" cy="162" rx="10" ry="14" fill="#a3b5d0" transform="rotate(-14 140 162)"/></g>`,
      body: `
<ellipse cx="100" cy="160" rx="46" ry="26" fill="url(#kp-cat-fur)"/>
<ellipse cx="100" cy="167" rx="22" ry="14" fill="#eef2f8"/>
<g class="o-tuft-l"><path d="M50 76 44 34q-1-8 7-5l36 21z" fill="#93a7c6"/><path d="M55 66l-4-25 24 14z" fill="#f4bccb"/></g>
<g class="o-tuft-r"><path d="M150 76l6-42q1-8-7-5l-36 21z" fill="#93a7c6"/><path d="M145 66l4-25-24 14z" fill="#f4bccb"/></g>
<path fill="url(#kp-cat-fur)" d="M100 44c38 0 64 22 64 56 0 34-28 52-64 52s-64-18-64-52c0-34 26-56 64-56z"/>
<path d="M92 52q2 7 1 13M100 50v15M108 52q-2 7-1 13" stroke="#8a9ebf" stroke-width="3" stroke-linecap="round" fill="none" opacity=".45"/>
<ellipse cx="91" cy="119" rx="11" ry="8" fill="#e9eff8"/><ellipse cx="109" cy="119" rx="11" ry="8" fill="#e9eff8"/>
<ellipse class="o-blush" cx="58" cy="117" rx="9" ry="5"/><ellipse class="o-blush" cx="142" cy="117" rx="9" ry="5"/>
<path d="M56 111l-20-4M56 118l-20 1M144 111l20-4M144 118l20 1" stroke="#8a9ebf" stroke-width="1.6" stroke-linecap="round"/>
<g class="o-eyes">
  <g class="o-eye-open">
    <circle cx="74" cy="98" r="13" fill="url(#kp-cat-iris)"/><circle cx="126" cy="98" r="13" fill="url(#kp-cat-iris)"/>
    <ellipse cx="74" cy="99" rx="6" ry="9" fill="#1f2430"/><ellipse cx="126" cy="99" rx="6" ry="9" fill="#1f2430"/>
    <circle class="o-hi" cx="78.5" cy="93" r="3.6"/><circle class="o-hi" cx="130.5" cy="93" r="3.6"/>
    <circle class="o-hi2" cx="70" cy="104" r="1.6"/><circle class="o-hi2" cx="122" cy="104" r="1.6"/>
  </g>
  <path class="o-eye-happy" d="M62 101q12-14 24 0M114 101q12-14 24 0"/>
  <path class="o-eye-shut" d="M62 98q12 9 24 0M114 98q12 9 24 0"/>
</g>
<ellipse class="o-mouth" fill="#d4637d" cx="100" cy="124" rx="4.5" ry="4"/>
<path d="M95 110.5h10q1.5 0 .5 1.5l-4 4.2q-1 1-2 0l-4-4.2q-1-1.5.5-1.5z" fill="#f19bb0"/>
<path d="M100 116v3M100 119q-4 4.5-8.5 1.5M100 119q4 4.5 8.5 1.5" fill="none" stroke="#5d6d88" stroke-width="2" stroke-linecap="round"/>`,
    },

    whale: {
      name: '小鲸鱼', tag: '温柔治愈',
      blurb: '会喷水花的小蓝鲸，开心时水花冒得老高。在数学的深海里，带着你慢慢游。',
      paw: '#6aa3ec', pawLine: '#3f7dd6', line: '#1d2a44',
      back: '<path class="o-tail" fill="#4f8fe3" d="M146 142c12-6 20-17 22-29-6-1-12-6-14-13 6 4 12 6 18 6 3-7 9-11 17-12-2 9-7 16-14 20-2 15-11 27-25 33z"/>',
      arms: `
<g class="o-wing o-wing-l"><path d="M42 132c-14 2-24 12-24 25 11 0 21-7 28-18z" fill="#4f8fe3"/></g>
<g class="o-wing o-wing-r"><path d="M158 132c14 2 24 12 24 25-11 0-21-7-28-18z" fill="#4f8fe3"/></g>`,
      body: `
<g class="o-sway" fill="none" stroke="#9fd2ff" stroke-width="4" stroke-linecap="round">
  <path d="M100 62V46"/><path d="M100 47q-7-9-15-4"/><path d="M100 47q7-9 15-4"/>
  <circle cx="82" cy="46" r="2.6" fill="#9fd2ff" stroke="none"/><circle cx="118" cy="46" r="2.6" fill="#9fd2ff" stroke="none"/><circle cx="100" cy="36" r="3" fill="#9fd2ff" stroke="none"/>
</g>
<path fill="url(#kp-whale-body)" d="M100 60c42 0 66 30 66 70 0 32-26 50-66 50s-66-18-66-50c0-40 24-70 66-70z"/>
<path fill="#eaf5ff" d="M50 146c10 20 28 30 50 30s40-10 50-30c-14 8-32 12-50 12s-36-4-50-12z"/>
<path d="M72 163q28 8 56 0M83 171q17 5 34 0" fill="none" stroke="#c3dcf6" stroke-width="2" stroke-linecap="round"/>
<ellipse cx="72" cy="86" rx="13" ry="7" fill="#fff" opacity=".4" transform="rotate(-28 72 86)"/>
<ellipse class="o-blush" cx="64" cy="123" rx="9" ry="5"/><ellipse class="o-blush" cx="136" cy="123" rx="9" ry="5"/>
<g class="o-eyes">
  <g class="o-eye-open" fill="#1d2a44">
    <ellipse cx="78" cy="108" rx="7" ry="8"/><ellipse cx="122" cy="108" rx="7" ry="8"/>
    <circle class="o-hi" cx="80.5" cy="104.5" r="2.6"/><circle class="o-hi" cx="124.5" cy="104.5" r="2.6"/>
  </g>
  <path class="o-eye-happy" d="M70 111q8-10 16 0M114 111q8-10 16 0"/>
  <path class="o-eye-shut" d="M70 108q8 6 16 0M114 108q8 6 16 0"/>
</g>
<ellipse class="o-mouth" fill="#c9466a" cx="100" cy="127" rx="5" ry="4"/>
<path d="M91 123q9 7 18 0" fill="none" stroke="#1d2a44" stroke-width="2.6" stroke-linecap="round"/>`,
    },

    capy: {
      name: '卡皮巴拉', tag: '情绪稳定',
      blurb: '头顶柚子的卡皮巴拉。考前你再慌，它也稳稳的——适合容易焦虑的你。',
      paw: '#b98b5c', pawLine: '#946a43', line: '#2c2118',
      feet: '<g class="o-feet" fill="#8f6640"><ellipse cx="80" cy="183" rx="12" ry="5.5"/><ellipse cx="120" cy="183" rx="12" ry="5.5"/></g>',
      arms: `
<g class="o-wing o-wing-l"><ellipse cx="54" cy="160" rx="10" ry="14" fill="#a97b4f" transform="rotate(16 54 160)"/></g>
<g class="o-wing o-wing-r"><ellipse cx="146" cy="160" rx="10" ry="14" fill="#a97b4f" transform="rotate(-16 146 160)"/></g>`,
      body: `
<ellipse cx="100" cy="163" rx="47" ry="23" fill="url(#kp-capy-fur)"/>
<g class="o-tuft-l"><circle cx="54" cy="64" r="11" fill="#9c6f45"/><circle cx="55" cy="65.5" r="5.5" fill="#7a5233"/></g>
<g class="o-tuft-r"><circle cx="146" cy="64" r="11" fill="#9c6f45"/><circle cx="145" cy="65.5" r="5.5" fill="#7a5233"/></g>
<path fill="url(#kp-capy-fur)" d="M60 56h80c16 0 26 12 26 28v34c0 22-20 36-44 36H78c-24 0-44-14-44-36V84c0-16 10-28 26-28z"/>
<path fill="#a87b51" d="M70 112c0-10 13-16 30-16s30 6 30 16v6c0 12-13 20-30 20s-30-8-30-20z"/>
<ellipse cx="90" cy="110" rx="3.6" ry="2.6" fill="#3b2a1c"/><ellipse cx="110" cy="110" rx="3.6" ry="2.6" fill="#3b2a1c"/>
<ellipse class="o-blush" cx="56" cy="106" rx="8" ry="4.5"/><ellipse class="o-blush" cx="144" cy="106" rx="8" ry="4.5"/>
<g class="o-eyes">
  <g class="o-eye-open" fill="#2c2118">
    <path d="M64.6 85.5h10.8a5.4 5 0 0 1-10.8 0zM124.6 85.5h10.8a5.4 5 0 0 1-10.8 0z"/>
    <circle class="o-hi" cx="72.2" cy="87.6" r="1.4"/><circle class="o-hi" cx="132.2" cy="87.6" r="1.4"/>
    <path d="M63.4 85.4h13.2M123.4 85.4h13.2" fill="none" stroke="#2c2118" stroke-width="2.4" stroke-linecap="round"/>
  </g>
  <path class="o-eye-happy" d="M63 89q7-8 14 0M123 89q7-8 14 0"/>
  <path class="o-eye-shut" d="M63 87q7 5 14 0M123 87q7 5 14 0"/>
</g>
<ellipse class="o-mouth" fill="#7d3a32" cx="100" cy="128" rx="4.5" ry="3.6"/>
<path d="M93 124q7 4 14 0" stroke="#3b2a1c" stroke-width="2.2" fill="none" stroke-linecap="round"/>
<g class="o-sway">
  <circle cx="100" cy="46" r="14" fill="#ffad33"/><circle cx="95" cy="41" r="4" fill="#ffd38a" opacity=".85"/>
  <path d="M100 32q0-4 2-6" stroke="#6b8f3e" stroke-width="2.4" stroke-linecap="round" fill="none"/>
  <path d="M102 29c5-7 13-8 17-4-5 6-12 7-17 4z" fill="#7cc36a"/>
</g>`,
    },
  };

  // ---------------------------------------------------------------- 组装
  function mountDefs() {
    if (document.getElementById('kp-defs')) return;
    document.body.insertAdjacentHTML('afterbegin', DEFS);
  }
  // 3D 照片形象专用特效位置(贴着人物头两侧),viewBox 裁紧到人物身上后用
  const FX_IMG = `
<g class="o-zz"><text x="128" y="36">z</text><text x="139" y="22">z</text><text x="150" y="10">z</text></g>
<g class="o-spark">
  <path d="M44 44l2.5 6 6 2.5-6 2.5-2.5 6-2.5-6-6-2.5 6-2.5z"/>
  <path d="M154 66l2 4.6 4.6 2-4.6 2-2 4.6-2-4.6-4.6-2 4.6-2z"/>
  <path d="M146 20l1.6 3.8 3.8 1.6-3.8 1.6-1.6 3.8-1.6-3.8-3.8-1.6 3.8-1.6z"/>
</g>`;

  function svg(id) {
    const c = CHARS[id] || CHARS[DEFAULT];
    const view = c.img ? '35 0 130 200' : '0 0 200 200';
    const fx = c.img ? FX_IMG : FX;
    const props = c.img ? '' : `${PENCIL}${BOOK}`;
    const desk = c.img ? '' : DESK;
    return `<svg class="kp kp-${CHARS[id] ? id : DEFAULT}" viewBox="${view}" aria-hidden="true" style="--paw:${c.paw};--paw-line:${c.pawLine};--line:${c.line}">` +
      `<ellipse class="o-shadow" cx="100" cy="190" rx="${c.img ? 34 : 46}" ry="6"/>` +
      `<g class="o-all">${fx}${c.back || ''}${c.feet || ''}${c.arms}<g class="o-body">${c.body}</g>${props}</g>${desk}</svg>`;
  }
  /** 当前用哪一款：?pet= 优先（并记住），其次 localStorage，最后默认 */
  function current() {
    let want = null;
    try { want = new URLSearchParams(location.search).get('pet'); } catch (e) { /* ignore */ }
    if (want === 'default') { localStorage.removeItem('ma_pet_v2'); want = null; }
    if (want && CHARS[want]) localStorage.setItem('ma_pet_v2', want);
    const id = (want && CHARS[want]) ? want : localStorage.getItem('ma_pet_v2');
    return CHARS[id] ? id : DEFAULT;
  }
  const VIDEO_STATES = {
    idle: '/static/coco/idle.mp4',
    happy: '/static/coco/happy.mp4',
    sleepy: '/static/coco/sleepy.mp4',
    thinking: '/static/coco/thinking.mp4',
    talking: '/static/coco/talking.mp4',
    focus: '/static/coco/focus.mp4',
  };

  function pickVideoKey(el) {
    const cl = el.classList;
    if (cl.contains('happy')) return 'happy';
    if (cl.contains('sleepy')) return 'sleepy';
    if (cl.contains('talking')) return 'talking';
    if (cl.contains('thinking')) return 'thinking';
    if (cl.contains('focus') || cl.contains('working')) return 'focus';
    return 'idle';
  }

  function syncVideo(el) {
    const v = el.querySelector('video.kp-vid');
    if (!v) return;
    const key = pickVideoKey(el);
    if (v.dataset.state === key) return;
    v.dataset.state = key;
    v.src = VIDEO_STATES[key];
    v.play().catch(() => {});
  }

  function mountVideo(el, wrapClass) {
    el.innerHTML = `<div class="${wrapClass}"><video class="kp-vid${wrapClass === 'kp-avatar-circle' ? ' kp-avatar-vid' : ''}" autoplay loop muted playsinline poster="/static/coco.png"></video></div>`;
    syncVideo(el);
    if (!el._kpObs) {
      el._kpObs = new MutationObserver(() => syncVideo(el));
      el._kpObs.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
  }

  function render(el, id) {
    mountDefs();
    const useId = id || current();
    if (useId === 'coco3d') {
      if (el.id === 'hero-pet' || el.id === 'pet') { mountVideo(el, 'kp-avatar-circle'); return el; }
      el.innerHTML = '<div class="kp-avatar-circle"><img class="kp-avatar-img" src="/static/coco.png" alt="Coco"></div>';
      return el;
    }
    el.innerHTML = svg(useId);
    return el;
  }

  window.KP = { DEFAULT, CHARS, ids: Object.keys(CHARS), current, render, svg, mountDefs };
})();
