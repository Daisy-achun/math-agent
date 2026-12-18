# 知识库格式说明（kb/）

知识库是这个 Agent 回答"信息差"问题的**唯一可信来源**。Agent 被要求：推荐竞赛、书、路径、规划方法之前先查这里；
库里没有的内容必须明确标注"库外信息，未经核实"。所以这里宁缺毋滥，**不确定的事实不要写成确定的**。

所有文件都是 UTF-8 的 YAML。改完后运行 `python scripts/check_kb.py` 做格式检查。

## 通用约定

### 目标代号（goal ids）
全库统一用下面 8 个代号描述"学生想去哪"：

| 代号 | 含义 |
|---|---|
| `math_academia` | 继续读数学（保研/直博/考研/出国读基础数学或应用数学，走学术路线） |
| `cross_cs` | 转计算机 / 人工智能（跨保、跨考、出国转码） |
| `stat_ds` | 统计 / 数据科学 / 运筹优化 |
| `quant_finance` | 金融工程 / 量化 / 精算 |
| `abroad` | 出国（境）读研读博（各方向的共性问题） |
| `job_direct` | 本科毕业直接就业（互联网、数据分析、银行、公务员/选调等） |
| `teacher` | 当老师（中学数学教师：教师资格证、师范、教育硕士等） |
| `undecided` | 还没想好（探索期） |

### 事实的核实状态（facts）
凡是**有时效性或容易出错**的具体事实（日期、截止时间、报名费、获奖比例、人数、政策条款、网址），不要写进描述性字段，
一律放进 `facts` 列表，每条带状态：

```yaml
facts:
  - text: 第十八届全国大学生数学竞赛初赛时间为 2026 年 11 月 14 日
    as_of: "2026-12"          # 这条信息是哪个时间点核实/了解到的
    status: verified           # verified = 官方来源明确写了；secondary = 只有二手来源（学校转发、媒体、论坛）；unverified = 凭经验/记忆，没有查到出处
    source: https://…          # verified / secondary 必须有；unverified 写 null
```

描述性字段（`cycle`、`format`、`prep` 等）只写**多年稳定的规律**，用"通常""一般""近几年"这类措辞，
并且不出现具体到日的日期和具体金额。

### 写作要求
- 写给数学系本科生看，说人话，短句，不要套话和空泛的鼓励。
- 每条建议要具体到"做什么、什么时候做、做到什么程度"。
- 不知道就不写；拿不准的放进 `facts` 并标 `unverified`，或者写进 `check_official`（提醒学生去官网核对的事项）。
- 不要编造网址。网址只能来自已核实的来源；拿不准的网址不写，改写成"在搜索引擎搜索 XXX 官网"。

---

## competitions.yaml

```yaml
meta:
  updated: "2026-12-14"
  notes: [整体说明、使用限制…]
competitions:
  - id: cmc                      # 小写字母、数字、下划线
    name: 全国大学生数学竞赛
    short: CMC                   # 常用简称
    aliases: [大数赛, 国赛数学竞赛]   # 学生口头会怎么叫
    category: math               # math | modeling | programming | data_ai | project | innovation | statistics | certification
    scope: 全国                  # 国际 / 全国 / 省级 / 企业 / 认证考试
    organizer: 中国数学会
    official_site: {name: 竞赛官网, url: "https://…", verified: true}   # 没核实到就 url: null
    team: 个人赛                 # 个人赛 / 3 人组队 …
    who: 适合谁（年级、基础、专业类别）——一两句
    cycle: 每年一届；初赛通常在秋季学期中段，决赛在次年春季     # 稳定规律，不写具体日期
    format: 赛制与考查内容（稳定部分）
    awards: 奖项设置的稳定部分；比例拿不准就写"以当年通知为准"
    workload: 备赛投入量级（例如"系统准备 2–3 个月，每周 6–8 小时"）
    value:                       # 对各目标的价值：score 1–5，why 一句话讲清楚"为什么值/不值"
      math_academia: {score: 5, why: "…"}
      cross_cs: {score: 2, why: "…"}
      stat_ds: {score: 3, why: "…"}
      quant_finance: {score: 3, why: "…"}
      abroad: {score: 2, why: "…"}
      job_direct: {score: 2, why: "…"}
      teacher: {score: 3, why: "…"}
    prep: [备赛要点，3–6 条，具体可执行]
    book_ids: [ma-xiehuimin, la-qiuweisheng]     # 可引用 kb/books.yaml 里的书（id 见 kb/book_ids.txt）；没有合适的就留空列表
    pitfalls: [常见误区，1–4 条]
    facts: [ …见上 ]
    check_official: [每年都要去官网核对的事项，例如"报名起止时间""是否允许使用 AI 工具""报名费"]
recommendations:                 # 按目标给出"参赛组合"建议
  - goal: cross_cs
    summary: 一句话结论
    core: [{id: lanqiao, when: "大一下—大二", why: "…"}]      # 主攻
    optional: [{id: cumcm, when: "大二暑假—大二上", why: "…"}]  # 有余力再做
    skip: [{id: xxx, why: "…"}]                               # 对这个目标性价比低的
    notes: [补充提醒]
general_advice: [关于竞赛的总体建议：数量 vs 质量、别为了竞赛丢绩点、如何看"含金量"…]
```

## pathways.yaml

```yaml
meta: {updated: "2026-12-14", notes: […]}
routes:                           # 四种"怎么走"的方式
  - id: baoyan                    # baoyan | kaoyan | abroad | job
    name: 保研（推荐免试）
    summary: 两三句话讲清楚这条路是什么、适合谁
    key_factors: [决定成败的因素，按重要性排序]
    timeline:                     # 按学期给动作
      - when: 大一
        do: […]
      - when: 大三下—大四上
        do: […]
    faq: [{q: "…", a: "…"}]       # 学生最常问、最容易踩坑的问题
    pitfalls: […]
    facts: [ …带核实状态 ]
    check_official: […]
goals:                            # 八个目标各自的路线图
  - id: cross_cs
    name: 转计算机 / 人工智能
    fit: 什么样的人适合/不适合（各一两句）
    reality_check: [需要提前知道的现实情况，例如竞争、门槛、时间成本]
    must_have: [必须具备的硬条件]
    nice_to_have: […]
    by_year:
      - when: 大一
        focus: 一句话重心
        do: [具体动作]
      - when: 大二
        …
    courses: [建议选修/自学的课程]
    book_ids: […]                 # 引用 kb/books.yaml
    competition_ids: […]          # 引用 competitions.yaml
    routes: [baoyan, kaoyan, abroad]   # 常见的实现方式
    facts: […]
    check_official: […]
decision_help:                    # 几个经典两难问题的决策框架（保研 vs 考研、读研 vs 工作、转码 vs 留在数学…）
  - question: "…"
    consider: [应该考虑的因素]
    how_to_test: [可以用哪些低成本的"原型"去验证]
```

## lifedesign.yaml（斯坦福人生设计课）

```yaml
meta: {updated: "2026-12-14", notes: […]}
course:
  name: Designing Your Life
  facts: [ …课程编号、开课机构、作者、官网、书籍信息，全部带核实状态和来源 ]
  attribution: 引用这门课时应该怎么表述来源（一句话）
mindsets:                         # 五种心态
  - {id: curiosity, name: 好奇心, en: Be Curious, meaning: "…", for_math_student: "对数学系学生意味着什么（一句具体的话）", status: verified, source: "https://…"}
tools:                            # 课程里的工具/练习
  - id: odyssey_plans
    name: 奥德赛计划
    en: Odyssey Plans
    purpose: 解决什么问题
    when_to_use: 学生说了什么话时适合用（例如"我不知道该保研还是工作"）
    steps: [引导学生一步步做的具体步骤]
    prompts: [Agent 可以直接问学生的问题，原话]
    math_student_example: 一个数学系学生的具体例子（简短）
    output: 做完之后应该产出什么（可以存成一个 artifact 的东西）
    status: verified              # verified / secondary / unverified —— 指"这个工具的定义和步骤是否核实过"
    source: "https://…"           # 没有就 null
dysfunctional_beliefs:            # 常见的"失调信念"及重构（只收录核实过的；未核实的标 unverified）
  - {belief: "…", reframe: "…", status: unverified, source: null}
usage_rules: [Agent 使用这些工具时的规则：一次只用一个工具、先问再给、不替学生做决定…]
```

## planning.yaml（大学规划 / 学习方法 / 学术成长资源）

```yaml
meta: {updated: "2026-12-14", notes: […]}
resources:
  - id: tao_career_advice
    title: 陶哲轩的职业建议（Career advice）
    author: Terence Tao
    type: 文章合集                # 书 / 文章 / 文章合集 / 课程 / 视频 / 网站 / 工具
    lang: en                      # zh / en
    url: null                     # 只填核实过的网址（作者主页或官方页面）；没核实到写 null，并在 how_to_find 里写怎么搜
    how_to_find: 搜索 "Terence Tao career advice"
    topics: [学术成长, 学习方法]   # 学术成长 / 学习方法 / 时间管理 / 科研入门 / 职业规划 / 心理健康 / 写作表达 / 数学学习
    for_goals: [math_academia, undecided]
    when_to_recommend: 学生处于什么状态、问了什么问题时推荐
    key_takeaways: [2–4 条最值得带走的观点，用自己的话概括，不要长篇引用]
    book_id: null                 # 如果这条资源是书且 kb/books.yaml 里有，就填它的 id
    status: unverified            # verified = 存在性、作者、网址经搜索确认过；unverified = 凭了解写的。key_takeaways 始终是概括，不是原文
    source: null
principles:                       # 给数学系学生的若干条"规划原则"（来自上述资源的综合，写清楚出处是哪条资源）
  - {text: "…", from: [tao_career_advice]}
by_situation:                     # 常见处境 → 推荐做法 + 资源
  - situation: 大一刚入学，数学分析跟不上
    signals: [学生可能会怎么说]   # 整句的口语；检索时只算弱匹配
    keywords: [跟不上, 听不懂]     # 人工挑的关键词；检索时和标题一起算强匹配（不会返回给模型）
    advice: [具体建议]
    resource_ids: […]
    lifedesign_tool_ids: […]      # 引用 lifedesign.yaml 的工具 id
```
