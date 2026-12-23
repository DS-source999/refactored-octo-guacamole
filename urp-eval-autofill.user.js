// ==UserScript==
// @name         URP 教学评估辅助填写
// @namespace    local.urp-eval-assist
// @version      1.2.7
// @description  在本人已登录的 URP 评教页面按配置规则自动填写问卷，支持页面强制倒计时等待、自动提交与进入下一门评教；不处理验证码，不修改权限。
// @author       local
// @match        https://jws.qgxy.cn/*
// @match        http://jws.qgxy.cn/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  if (window.__urpEvalAssistLoaded) return;
  window.__urpEvalAssistLoaded = true;

  /* =====================================================================
   * 1. 配置区：按本校页面实际情况修改（其余代码无需改动）
   *    安装前务必把上面 @match 的域名改成你自己学校的教务系统域名。
   * ===================================================================== */
  const CONFIG = {
    // 仅当页面 URL 命中该正则时才视为“评教问卷页”，才会自动填写/自动提交/展开面板；手动点“一键填写”不受此限制
    urlPattern: /evaluationPage/i,
    autoFoldWhenIdle: true, // 非评教路由时自动把面板收成一个小条，进入评教路由自动展开
    autoFillOnLoad: true,   // 进入匹配页面后，自动填写尚未作答的题目
    observeSpa: true,       // 页面无刷新切换题目/翻页时，自动补填新出现的题目
    respectExisting: true,  // 不覆盖已有作答、已有文本（只填空着的题）
    autoFillDelay: 600,     // 首次自动填写前额外等待（毫秒）
    maxWaitMs: 20000,       // 等待问卷渲染的最长时间（毫秒）

    // 选项“正向程度”排序：越靠前越优先。
    // 先去掉 "(A) "、"A."、"1、" 这类前缀，再做“完全相等”匹配；完全相等没命中才做“包含”匹配
    optionPriority: [
      '非常满意', '很满意', '满意', '基本满意',
      '完全符合', '非常符合', '符合', '基本符合',
      '完全同意', '非常同意', '同意', '完全认同', '认同', '完全赞同', '赞同',
      '完全掌握', '优秀', '很好', '好', '掌握', '较好', '良好', '中上',
      '是', '能', '可以', '合格', '达标',
    ],
    // 含这些词的选项视为偏负向，优先级低于普通选项（“不错”会先被当作正向处理）
    negativeWords: [
      '非常不满意', '很不满意', '不满意', '完全不符合', '非常不符合', '不符合',
      '不同意', '不认同', '不赞同', '较差', '很差', '太差', '差', '不合格', '不达标',
      '未', '不', '否',
    ],
    // 中性词：优先级介于正向与负向之间
    neutralWords: ['一般', '中立', '基本符合', '基本满意', '尚可', '中等'],
    // 选项文案全部无法按词表排序时的兜底：'first' 取第一项，'last' 取最后一项
    defaultPick: 'first',
    // 诊断里发现、但明确不是评教题的 radio 组（按组 key 前缀忽略）
    // 本校页面里隐藏的“调课后的周次”弹窗 name=zcms，不是评教题，必须忽略
    ignoreGroupKeys: ['name:zcms'],

    // 主观题（textarea）：首次由使用者自己写 → 首次提交成功后固定保存 → 后续课程自动沿用
    // 把 manual 改成 false 会改用下面的模板文本自动填写（不保存手填值）
    subjective: {
      manual: true,       // true = 尚未保存固定值时，留空由使用者首次填写
      persist: true,      // true = 首次提交成功后把主观评价永久保存（localStorage），后续自动填入
      storageKey: '__urpEvalAssistSubjectiveV1', // 固定值的本地存储键（清除它可重新手填）
      text: '老师备课认真，讲授条理清晰，重点难点突出，课堂互动充分，作业与反馈及时，对课程学习帮助较大。',
      minLength: 2,       // 主观题最少字数（手填校验；manual:false 时作为模板补足阈值）
      padText: '整体教学效果良好，建议适当增加案例与课堂练习。',
      onlyTextarea: true, // 只填 textarea；改为 false 会尝试普通文本输入框（请先用“诊断”确认不会误填搜索框）
    },

    // 多选题（同一 name 的 checkbox 组）默认策略：'first' 勾第一项 / 'positive' 勾正向项 / 'skip' 不勾
    checkboxMode: 'first',

    // 下拉框（默认开启）：自动给评教页的下拉框选“最正向/首项”，并纳入“提交前检查”。
    // 本校部分课程表单带一个隐藏的必填 <select>（诊断 raw.select=1），若不选会导致提交被拦、页面停留原地。
    // 说明：只会选中“值非空且非占位（请选择/--/全部）的选项”，分页/筛选下拉通常有“全部/请选择”占位会被跳过，风险可控。
    fillSelects: true,

    // 滑块/量表（input[type=range]）取值比例：0~1，1 表示取最大值
    rangeRatio: 1,

    // 按题目定制的规则：match 可为正则或字符串（对题目文本做包含匹配），自上而下命中第一条
    //   option: '选项文本'（比较前自动去掉 "(A) " 等前缀） | index: 0 起的选项序号
    //   checkboxes: ['选项A', '选项B']  多选要勾的项；indexes: [0, 2]
    //   text: '主观题答案'；text: false 表示跳过该题
    rules: [
      // 本校（jws.qgxy.cn）页面示例：题干来自诊断结果，按需启用/调整
      // { match: /教师对教学工作认真负责/, option: '好' },
      // { match: /教师教学表达清楚/, option: '好' },
      // { match: /意见|建议|不足|改进/, text: '希望老师多增加课堂练习和案例讨论。' },
    ],

    // “保存草稿”按钮文案（包含匹配）；含排除词的按钮绝不会被点击
    draftButtonTexts: ['保存草稿', '暂存', '保存'],
    draftExcludePattern: /提交|确定|确认|完成|结束|关闭|submit|confirm/i,

    highlight: true, // 用绿框标出已填项，便于人工核对

    // ===== 自动提交（应评教限时要求开启；开启后不再等待人工确认）=====
    // 安全闸：① 全部题目通过“提交前检查”才允许提交；② 只点“可见且文案命中白名单”的按钮；
    //         ③ 点提交前有倒计时，期间可点面板“停止自动”取消；④ 每个问卷页只自动提交一次；⑤ 达到 maxCourses 自动停。
    autoSubmit: {
      enabled: true,            // 想恢复“仅人工提交”就改回 false
      requireAllAnswered: true, // 有任何未填/异常项时不自动提交
      delayMs: 1400,            // 点击提交前的倒计时（毫秒），期间可点“停止自动”取消
      // 页面“提交”按钮文案白名单（包含匹配，列表越靠前优先级越高；实际以可见按钮为准）
      submitButtonTexts: ['提交评教', '提交评价', '提交问卷', '完成评教', '提交'],
      submitExcludePattern: /保存草稿|暂存|取消|关闭|重置|返回|上一步|保存$/,
      // 提交后弹出的二次确认/结果提示弹窗里，允许点击的按钮（只在对话框容器里找，且排除取消类）
      confirmDialogTexts: ['确认提交', '确定', '确认', '是', '提交'],
      confirmExcludePattern: /取消|关闭|返回|保存|暂存|修改/,
      waitAfterSubmitMs: 5000,  // 点提交后等待并处理确认/提示弹窗的最长时间
      acceptNativeDialogs: true, // 提交瞬间若页面调用原生 confirm/alert（浏览器弹窗），自动点“确定”继续
      // 页面强制“距离可以提交还差 X分Y秒”的等待（本校评教需停留满 2 分钟才能提交）
      // 关键：提交时机改用“墙钟计时”（进入评教页起算的真实时间），而非依赖页面倒计时文字/定时器，
      //       这样即使切换标签页、最小化导致后台节流，唤醒时一算墙钟就能立刻发现“时间已到”并提交。
      minStayMs: 120000,          // 进入评教页后必须停留的最短墙钟时间（毫秒）；本校为 2 分钟
      maxCountdownWaitMs: 180000, // 等待页面倒计时结束的最长时间（毫秒），超时则暂停并提示人工处理
      countdownBufferMs: 3000,    // 页面倒计时归零后再多等一会儿（服务器时钟可能比页面慢，缓冲后提交一次成功，避免被“还没到时间”拦下）
      maxSubmitAttempts: 6,       // 历史参数：v1.2.1 起不再作为“放弃阈值”，提交会持续尝试直到成功或被停止；仅保留以防旧逻辑引用
    },

    // ===== 自动进入下一门课的评教（在评教列表页点击下一个“评估”任务）=====
    autoNext: {
      enabled: true,
      // 评教任务列表页的 URL 特征（提交后停留在/跳回的列表页）；以诊断结果为准再收紧
      listUrlPattern: /teachingEvaluation|teachingEvaluate|evaluationList/i,
      // 列表页上进入评教任务的按钮文案白名单（包含匹配）
      taskButtonTexts: ['评估', '评教', '评价', '未评估'],
      taskExcludePattern: /已评估|已完成|已评|查看|结果|查询|统计/,
      taskRequireInRow: true, // 只点表格行/列表项里的按钮，避免误点顶部菜单
      maxCourses: 20,         // 本次会话自动连续处理的评教上限（含自动提交次数），到数自动停
      delayMs: 2500,          // 点击进入下一门前倒计时（毫秒），可点“停止自动”取消
    },
  };

  /* =====================================================================
   * 2. 基础工具
   * ===================================================================== */
  const LOG = '[评教助手]';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const log = (...a) => console.log(LOG, ...a);
  const warnLog = (...a) => console.warn(LOG, ...a);
  const isTop = (() => { try { return window.top === window.self; } catch (e) { return false; } })();
  const escAttr = (v) => (window.CSS && CSS.escape) ? CSS.escape(String(v)) : String(v).replace(/["\\]/g, '\\$&');

  function setNativeValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  }

  function fire(el, type) {
    el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
  }

  function setTextValue(el, text) {
    setNativeValue(el, text);
    fire(el, 'input');
    fire(el, 'change');
    fire(el, 'blur');
  }

  function clickControl(input) {
    let label = input.closest('label');
    if (!label && input.id) label = document.querySelector('label[for="' + escAttr(input.id) + '"]');
    const target = label || input;
    try { target.click(); } catch (e) { try { input.click(); } catch (e2) { /* ignore */ } }
  }

  function selectNativeRadio(input) {
    if (input.checked) return true;
    clickControl(input);
    if (!input.checked) {
      // 兜底：部分组件隐藏了原生 input，直接走原生 setter + 事件，保证 Vue/React 能收到
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
      if (desc && desc.set) desc.set.call(input, true); else input.checked = true;
      fire(input, 'input');
      fire(input, 'change');
    }
    return input.checked;
  }

  function setCheckbox(input, on) {
    if (!!input.checked === !!on) return true;
    clickControl(input);
    if (!!input.checked !== !!on) {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
      if (desc && desc.set) desc.set.call(input, on); else input.checked = on;
      fire(input, 'input');
      fire(input, 'change');
    }
    return !!input.checked === !!on;
  }

  /* =====================================================================
   * 3. 表单项识别
   * ===================================================================== */
  // 元素是否真正可见：隐藏弹窗（display:none / hidden / aria-hidden）里的控件不参与识别
  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    if (el.closest('[hidden]')) return false;
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      const st = window.getComputedStyle(node);
      if (st.display === 'none' || st.visibility === 'hidden') return false;
      node = node.parentElement;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      // 自定义单选框常把原生 input 隐藏成 0×0，只要它的 label 可见就仍算可见
      const lbl = el.closest('label');
      if (!lbl) return false;
      const lr = lbl.getBoundingClientRect();
      if (lr.width === 0 && lr.height === 0) return false;
    }
    return true;
  }

  function isFillable(el) {
    if (!el || !el.isConnected || el.disabled || el.type === 'hidden') return false;
    if (el.closest('[data-urp-eval-ignore]')) return false;
    return isElementVisible(el);
  }

  function isIgnoredKey(key) {
    return (CONFIG.ignoreGroupKeys || []).some((p) => key === p || key.startsWith(p));
  }

  function optionTextFor(input) {
    let t = '';
    if (input.id) {
      const l = document.querySelector('label[for="' + escAttr(input.id) + '"]');
      if (l) t = l.innerText || l.textContent || '';
    }
    if (!t) {
      const l = input.closest('label');
      if (l) t = l.innerText || l.textContent || '';
    }
    if (!t) {
      const sib = input.nextElementSibling;
      if (sib && !/^(INPUT|SELECT|TEXTAREA)$/.test(sib.tagName)) t = sib.innerText || sib.textContent || '';
    }
    if (!t) {
      const p = input.parentElement;
      if (p && p.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"]').length === 1) {
        t = p.innerText || p.textContent || '';
      } else if (p) {
        let n = input.nextSibling, buf = '';
        while (n && n.nodeType === 3) { buf += n.textContent; n = n.nextSibling; }
        t = buf;
      }
    }
    return clean(t).slice(0, 80);
  }

  const TITLE_SELECTORS = [
    '.question-title', '.q-title', '.subject', '.stem', '.topic-title', '.timu', '.title',
    'legend', 'dt', 'th', '.ant-form-item-label', '.el-form-item__label',
    '.form-item-label', '.label', 'label:not([for])',
  ];

  // 题目文本在选项容器外面时（如两行表格、题干预先于选项容器），向前找最近的“不含选项控件”的文本块
  const STEM_SKIP = /^(首页|上一页|下一页|末页|提交|保存|取消|确定|关闭|返回|重置|暂存|保存草稿|教学评估|评估|登录|退出)$/;

  function findStemNear(block, optionTexts) {
    if (!block) return '';
    const opts = (optionTexts || []).filter(Boolean);
    let node = block;
    for (let depth = 0; depth < 6 && node && node !== document.body; depth++) {
      let sib = node.previousElementSibling;
      let hops = 0;
      while (sib && hops < 4) {
        if (!sib.querySelector('input[type="radio"], input[type="checkbox"], [role="radio"], textarea')) {
          let t = clean(sib.innerText || sib.textContent || '');
          for (const o of opts) t = t.split(o).join(' ');
          t = clean(t);
          if (t.length >= 4 && t.length <= 300 && !STEM_SKIP.test(t) && !opts.includes(t)
            && !/^[\(（]?[A-Za-z][\)）\.、]?$/.test(t)) {
            return t;
          }
        }
        sib = sib.previousElementSibling;
        hops++;
      }
      node = node.parentElement;
    }
    return '';
  }

  function questionTextFor(block, optionTexts) {
    if (!block) return '';
    const opts = (optionTexts || []).filter(Boolean);
    for (const sel of TITLE_SELECTORS) {
      const nodes = block.querySelectorAll(sel);
      for (const n of nodes) {
        if (n.closest('label[for]') || n.querySelector('input, select, textarea')) continue;
        const t = clean(n.innerText || n.textContent);
        if (t.length >= 2 && t.length <= 200 && !opts.includes(t)) return t;
      }
    }
    let t = block.innerText || block.textContent || '';
    for (const o of opts) t = t.split(o).join(' ');
    t = clean(t);
    if (t.length >= 2) return t.slice(0, 160);
    return findStemNear(block, opts).slice(0, 160);
  }

  function commonBlock(inputs, selector) {
    if (!inputs || !inputs.length) return null;
    let el = inputs[0].parentElement;
    while (el && el !== document.body && !inputs.every((i) => el.contains(i))) el = el.parentElement;
    if (!el) return null;
    const count = inputs.length;
    for (let depth = 0; depth < 3; depth++) {
      const p = el.parentElement;
      if (!p || p === document.body || p === document.documentElement) break;
      if (p.querySelectorAll(selector).length !== count) break;
      if (clean(p.innerText).length > 500) break;
      el = p;
    }
    return el;
  }

  function makeNativeGroup(kind, key, inputs) {
    const block = commonBlock(inputs, 'input[type="radio"], input[type="checkbox"], [role="radio"]');
    const options = inputs.map((el, index) => ({ el, index, text: optionTextFor(el) }));
    return { kind, key, native: true, inputs, block, options, text: questionTextFor(block, options.map((o) => o.text)) };
  }

  function collectRadioGroups() {
    const all = [...document.querySelectorAll('input[type="radio"]')].filter(isFillable);
    const groups = [];
    const byName = new Map();
    const anon = [];
    for (const el of all) {
      const name = el.getAttribute('name');
      if (name) {
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(el);
      } else {
        anon.push(el);
      }
    }
    let gi = 0;
    for (const [name, inputs] of byName) {
      if (inputs.length) groups.push(makeNativeGroup('radio', 'name:' + name + '#' + (gi++), inputs));
    }
    const buckets = new Map();
    for (const el of anon) {
      let container = el.parentElement;
      while (container && container !== document.body) {
        if (container.querySelectorAll('input[type="radio"]').length >= 2) break;
        container = container.parentElement;
      }
      const key = container || el.parentElement;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(el);
    }
    let ai = 0;
    for (const [, inputs] of buckets) groups.push(makeNativeGroup('radio', 'anon:' + (ai++), inputs));
    return groups.filter((g) => !isIgnoredKey(g.key));
  }

  // 兜底：没有原生 radio、而是 role="radio" 的自定义组件（如某些 UI 库）
  function collectAriaRadioGroups() {
    if (document.querySelector('input[type="radio"]')) return [];
    const items = [...document.querySelectorAll('[role="radio"]')].filter((el) => el.isConnected && !el.closest('[data-urp-eval-ignore]'));
    if (!items.length) return [];
    const buckets = new Map();
    for (const el of items) {
      let key = el.closest('[role="radiogroup"]');
      if (!key) {
        let p = el.parentElement;
        while (p && p !== document.body && p.querySelectorAll('[role="radio"]').length < 2) p = p.parentElement;
        key = p || el.parentElement;
      }
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(el);
    }
    let i = 0;
    return [...buckets].map(([, els]) => {
      const block = commonBlock(els, '[role="radio"]');
      const options = els.map((el, index) => ({
        el, index, text: clean(el.innerText || el.getAttribute('aria-label') || el.textContent || '').slice(0, 80),
      }));
      return {
        kind: 'radio', key: 'aria:' + (i++), native: false, inputs: els, block, options,
        text: questionTextFor(block, options.map((o) => o.text)),
      };
    }).filter((g) => !isIgnoredKey(g.key));
  }

  function collectCheckboxGroups() {
    const all = [...document.querySelectorAll('input[type="checkbox"]')].filter(isFillable);
    if (!all.length) return [];
    const buckets = new Map();
    for (const el of all) {
      let key = el.getAttribute('name');
      if (!key) {
        let p = el.parentElement;
        while (p && p !== document.body && p.querySelectorAll('input[type="checkbox"]').length < 2) p = p.parentElement;
        key = p || el.parentElement;
      }
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(el);
    }
    let i = 0;
    // 单个 checkbox 多为“我已阅读/同意”类杂项，默认不碰，避免误勾
    return [...buckets].filter(([, inputs]) => inputs.length >= 2)
      .map(([, inputs]) => makeNativeGroup('checkbox', 'cb:' + (i++), inputs))
      .filter((g) => !isIgnoredKey(g.key));
  }

  // 下拉框是否值得填写：与 isFillable 不同，这里不强制要求“可见”。
  // 原因：本校部分课程的评教表单带一个隐藏的必填 <select>，若因不可见被过滤掉，
  //       “提交前检查”会误判“全部已填”，提交被服务器拦下、页面停留原地。
  // 仅排除：隐藏技术字段、被显式忽略标记、以及没有“可填选项”（纯占位/全部/请选择）的假下拉。
  function isSelectFillable(el) {
    if (!el || !el.isConnected || el.disabled || el.type === 'hidden') return false;
    if (el.closest('[data-urp-eval-ignore]')) return false;
    const opts = [...el.options].filter((o) => !o.disabled && o.value !== '' && !/请选择|^--|^-+$|^全部$|^所有$/.test(clean(o.textContent)));
    if (!opts.length) return false; // 只有“请选择/全部”占位项的下拉，视为分页/筛选，跳过
    return true;
  }

  function collectSelects() {
    return [...document.querySelectorAll('select')].filter(isSelectFillable).map((el, i) => {
      const options = [...el.options].filter((o) => !o.disabled).map((o, index) => ({
        el: o, index, text: clean(o.textContent), value: o.value,
      }));
      const block = el.closest('.ant-form-item, .el-form-item, .form-item, .form-group, tr, li, fieldset') || el.parentElement;
      return { kind: 'select', key: 'sel:' + i, el, block, options, text: questionTextFor(block, []) };
    });
  }

  function collectTextFields() {
    const els = [...document.querySelectorAll('textarea')].filter(isFillable);
    if (!CONFIG.subjective.onlyTextarea) {
      for (const el of document.querySelectorAll('input[type="text"], input:not([type])')) {
        if (!isFillable(el)) continue;
        const t = (el.type || 'text').toLowerCase();
        if (t !== 'text') continue;
        els.push(el);
      }
    }
    return els.map((el, i) => {
      const block = el.closest('.ant-form-item, .el-form-item, .form-item, .form-group, tr, li, fieldset, .question, .topic') || el.parentElement;
      return { kind: 'textarea', key: 'txt:' + i, el, block, text: questionTextFor(block, []) };
    });
  }

  function collectRanges() {
    return [...document.querySelectorAll('input[type="range"]')].filter(isFillable).map((el) => ({ el }));
  }

  function isCheckedOption(group, option) {
    return group.native ? !!option.el.checked : option.el.getAttribute('aria-checked') === 'true';
  }

  function isAnswered(group) {
    return group.inputs.some((el) => group.native ? el.checked : el.getAttribute('aria-checked') === 'true');
  }

  /* =====================================================================
   * 4. 选择规则
   * ===================================================================== */
  function matches(match, text) {
    if (!text) return false;
    if (match instanceof RegExp) { match.lastIndex = 0; return match.test(text); }
    return text.includes(String(match));
  }

  function findRule(text) {
    for (const r of CONFIG.rules) {
      if (r && r.match && matches(r.match, text)) return r;
    }
    return null;
  }

  // 去掉选项前缀："(A) 好" / "A. 好" / "A、好" / "1、好" → "好"
  function optionCoreText(text) {
    let t = clean(text);
    t = t.replace(/^[\(（]\s*[A-Za-z0-9]{1,3}\s*[\)）]\s*/, '');
    t = t.replace(/^[A-Za-z]\s*[\.、．:：\)）]\s*/, '');
    t = t.replace(/^\d{1,3}\s*[\.、．:：\)）]\s*/, '');
    return clean(t);
  }

  // 分数越小越优先；800+ 为负向，999 为无法判断
  function scoreOption(text) {
    const t = optionCoreText(text).replace(/不错/g, '好');
    if (!t) return 999;
    if (CONFIG.negativeWords.some((w) => t.includes(w))) return 800;
    const prio = CONFIG.optionPriority;
    // 完全相等优先：保证“好”高于“较好”、“符合”高于“基本符合”
    for (let i = 0; i < prio.length; i++) {
      if (t === prio[i]) return i;
    }
    for (let i = 0; i < prio.length; i++) {
      if (t.includes(prio[i])) return i + 0.5;
    }
    if (CONFIG.neutralWords.some((w) => t.includes(w))) return 500;
    return 999;
  }

  function chooseOption(group) {
    const rule = findRule(group.text);
    if (rule) {
      if (Number.isInteger(rule.index) && group.options[rule.index]) {
        return { option: group.options[rule.index], why: '规则 index' };
      }
      if (rule.option) {
        const wants = (Array.isArray(rule.option) ? rule.option : [rule.option]).map((w) => optionCoreText(String(w)));
        for (const w of wants) {
          if (!w) continue;
          const exact = group.options.find((o) => optionCoreText(o.text) === w);
          if (exact) return { option: exact, why: '规则 option 精确匹配' };
          const wantNeg = CONFIG.negativeWords.some((x) => w.includes(x));
          const inc = group.options.find((o) => optionCoreText(o.text).includes(w) && (wantNeg || scoreOption(o.text) < 800));
          if (inc) return { option: inc, why: '规则 option 包含匹配' };
        }
      }
    }
    let best = null, bestScore = Infinity;
    for (const o of group.options) {
      const sc = scoreOption(o.text);
      if (sc < bestScore || (sc === bestScore && CONFIG.defaultPick === 'last')) { best = o; bestScore = sc; }
    }
    if (!best) return { option: null, why: '无选项' };
    return { option: best, why: bestScore >= 999 ? '兜底顺序(未识别选项文案)' : '正向优先' };
  }

  function chooseCheckboxes(group, rule) {
    if (rule && Array.isArray(rule.checkboxes)) {
      const picked = group.options.filter((o) => rule.checkboxes.some((w) => matches(w, o.text)));
      if (picked.length) return { picked, why: '规则 checkboxes' };
    }
    if (rule && Array.isArray(rule.indexes)) {
      const picked = rule.indexes.map((i) => group.options[i]).filter(Boolean);
      if (picked.length) return { picked, why: '规则 indexes' };
    }
    if (CONFIG.checkboxMode === 'first') return { picked: group.options.slice(0, 1), why: '默认首项' };
    if (CONFIG.checkboxMode === 'positive') {
      const picked = group.options.filter((o) => scoreOption(o.text) < 500);
      if (picked.length) return { picked, why: '正向项' };
    }
    return { picked: [], why: '按配置跳过' };
  }

  function chooseSelectOption(g) {
    const cands = g.options.filter((o) => o.value !== '' && !/请选择|^--|^-+$|^全部$|^所有$/.test(o.text));
    if (!cands.length) return null;
    let best = null, bestScore = Infinity;
    for (const o of cands) {
      const sc = scoreOption(o.text);
      if (sc < bestScore || (sc === bestScore && CONFIG.defaultPick === 'last')) { best = o; bestScore = sc; }
    }
    return best;
  }

  function buildTextFor(field) {
    const rule = findRule(field.text);
    if (rule && rule.text === false) return { skip: true };
    let text = (rule && typeof rule.text === 'string') ? rule.text : CONFIG.subjective.text;
    text = String(text || '').trim();
    const min = Math.max(0, Number(CONFIG.subjective.minLength) || 0);
    const pad = String(CONFIG.subjective.padText || '').trim();
    let guard = 0;
    while (text.length < min && pad && guard < 30) { text += pad; guard++; }
    return { skip: false, text };
  }

  /* =====================================================================
   * 5. 高亮与面板
   * ===================================================================== */
  function injectStyle() {
    if (document.getElementById('urp-eval-assist-style')) return;
    const s = document.createElement('style');
    s.id = 'urp-eval-assist-style';
    s.textContent = '.urp-eval-picked{outline:2px solid #16a34a !important;outline-offset:2px !important;border-radius:4px;}'
      + '.urp-eval-miss{outline:2px solid #dc2626 !important;outline-offset:2px !important;border-radius:4px;}'
      + '.urp-eval-manual{outline:2px solid #f59e0b !important;outline-offset:2px !important;border-radius:4px;background:#fffbeb !important;}';
    (document.head || document.documentElement).appendChild(s);
  }

  function clearHighlights() {
    document.querySelectorAll('.urp-eval-picked, .urp-eval-miss, .urp-eval-manual').forEach((el) => {
      el.classList.remove('urp-eval-picked');
      el.classList.remove('urp-eval-miss');
      el.classList.remove('urp-eval-manual');
    });
  }

  function highlightTarget(el) {
    const lbl = el.closest('label');
    if (lbl) return lbl;
    const p = el.parentElement;
    if (p && p.querySelectorAll('input[type="radio"], input[type="checkbox"], [role="radio"]').length === 1) return p;
    const sib = el.nextElementSibling;
    return sib || el;
  }

  function markOption(option, cls) {
    if (!CONFIG.highlight) return;
    try {
      const target = highlightTarget(option.el);
      if (target && target !== document.body) target.classList.add(cls);
    } catch (e) { /* 高亮失败不影响填写 */ }
  }

  let ui = null;

  function buildPanel() {
    if (ui) return ui;
    const host = document.createElement('div');
    host.id = 'urp-eval-assist-host';
    host.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:2147483647;overflow:visible;';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        .panel { width: 304px; position: relative; font: 13px/1.55 -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2937; background: #fff; border: 1px solid #d1d5db; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.18); }
        .head { display: flex; align-items: center; gap: 6px; padding: 8px 10px; background: #f3f4f6; border-bottom: 1px solid #e5e7eb; border-radius: 10px 10px 0 0; }
        .dot { width: 8px; height: 8px; border-radius: 50%; background: #10b981; flex: none; }
        .title { font-weight: 600; font-size: 13px; }
        .sub { color: #6b7280; font-size: 12px; margin-left: auto; white-space: nowrap; }
        .fold { border: 0; background: transparent; cursor: pointer; font-size: 15px; color: #6b7280; padding: 0 4px; line-height: 1; }
        .body { padding: 10px; }
        .btns { display: flex; flex-wrap: wrap; gap: 6px; }
        button { font: inherit; font-size: 12px; border: 1px solid #d1d5db; background: #fff; color: #1f2937; border-radius: 6px; padding: 4px 9px; cursor: pointer; }
        button:hover { background: #f3f4f6; }
        button.primary { background: #2563eb; border-color: #2563eb; color: #fff; }
        button.primary:hover { background: #1d4ed8; }
        button.danger { border-color: #f59e0b; color: #b45309; }
        button.danger.on { background: #16a34a; border-color: #16a34a; color: #fff; }
        .hint { margin-top: 8px; color: #6b7280; font-size: 12px; }
        .result { margin-top: 8px; max-height: 170px; overflow: auto; font-size: 12px; }
        .line { padding: 2px 0; word-break: break-all; }
        .line.ok { color: #047857; }
        .line.warn { color: #b45309; }
        .line.err { color: #b91c1c; }
        .toasts { position: absolute; right: 0; bottom: calc(100% + 8px); display: flex; flex-direction: column; gap: 6px; align-items: flex-end; pointer-events: none; }
        .toast { background: #111827; color: #fff; padding: 6px 10px; border-radius: 6px; font-size: 12px; max-width: 300px; box-shadow: 0 4px 12px rgba(0,0,0,.2); word-break: break-all; }
        .toast.ok { background: #065f46; }
        .toast.warn { background: #92400e; }
        .toast.err { background: #991b1b; }
      </style>
      <div class="panel">
        <div class="head">
          <span class="dot"></span><span class="title">评教助手</span>
          <span class="sub" id="sub">待命</span>
          <button class="fold" id="fold" title="收起/展开">—</button>
        </div>
        <div class="body" id="body">
          <div class="btns">
            <button class="primary" data-act="fill">一键填写</button>
            <button data-act="check">提交前检查</button>
            <button data-act="draft">保存草稿</button>
            <button data-act="diag">诊断</button>
            <button data-act="resetSubjective" title="清除已固定的主观评价，下一次重新手写">重置主观评价</button>
            <button class="danger" data-act="stop" id="stopBtn" style="display:none">停止自动</button>
          </div>
          <div class="hint" id="hint">只填写，不自动提交。填完请核对，再自行点击页面上的提交按钮。</div>
          <div class="result" id="result">尚未执行。</div>
        </div>
        <div class="toasts"></div>
      </div>`;
    (document.body || document.documentElement).appendChild(host);
    ui = { host, root: shadow };
    shadow.getElementById('fold').addEventListener('click', () => {
      const body = shadow.getElementById('body');
      const hidden = body.style.display === 'none';
      foldedByAuto = false;
      applyFold(!hidden);
    });
    shadow.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => { onAction(btn.dataset.act); });
    });
    refreshPanelHint();
    return ui;
  }

  // 刷新面板提示（自动模式说明 + 主观评价状态），重置主观评价后会重新调用
  function refreshPanelHint() {
    if (!ui) return;
    const autoOn = !!(CONFIG.autoSubmit.enabled || CONFIG.autoNext.enabled);
    if (!autoOn) return;
    const sb = ui.root.getElementById('stopBtn');
    if (sb) sb.style.display = '';
    const hint = ui.root.getElementById('hint');
    if (hint) {
      const subTip = !CONFIG.subjective.manual ? ''
        : (loadFixedSubjective()
          ? ' 主观评价已固定保存，后续课程会自动填入，无需再写。'
          : ' 主观评价首次请自己写，首次提交后会固定保存，后续课程自动沿用。');
      hint.textContent = (CONFIG.autoSubmit.enabled
        ? '自动模式：填完 → 检查通过 → 等页面可提交倒计时结束 → 提交 → 进入下一门；任意时刻点“停止自动”可暂停。'
        : '自动进入下一门已开启（不自动提交）：填完后请人工核对并提交；点“停止自动”可暂停。') + subTip;
    }
  }

  // 面板折叠状态：非评教路由自动收成小条，进入评教路由自动展开
  let foldedByAuto = false;

  function applyFold(folded) {
    if (!ui) return;
    const body = ui.root.getElementById('body');
    if (body) body.style.display = folded ? 'none' : '';
    const btn = ui.root.getElementById('fold');
    if (btn) btn.textContent = folded ? '+' : '—';
  }

  function notify(msg, type) {
    if (!ui) return;
    try {
      const box = ui.root.querySelector('.toasts');
      const div = document.createElement('div');
      div.className = 'toast ' + (type || 'info');
      div.textContent = msg;
      box.appendChild(div);
      setTimeout(() => div.remove(), 4500);
    } catch (e) { /* ignore */ }
  }

  function setStatus(text) {
    if (!ui) return;
    const el = ui.root.getElementById('sub');
    if (el) el.textContent = text;
  }

  function setResult(lines) {
    if (!ui) return;
    const box = ui.root.getElementById('result');
    box.textContent = '';
    for (const line of lines) {
      const div = document.createElement('div');
      div.className = 'line' + (line.level ? ' ' + line.level : '');
      div.textContent = line.text;
      box.appendChild(div);
    }
  }

  /* ---------------------- 主观评价固定值：首次手填 → 提交后永久沿用 ---------------------- */
  let subjectiveMem = ''; // localStorage 不可用时的内存回退

  function subjectiveStoreKey() {
    return CONFIG.subjective.storageKey || '__urpEvalAssistSubjectiveV1';
  }

  function subjectiveMinLen() {
    return Math.max(0, Number(CONFIG.subjective.minLength) || 0);
  }

  // 读取已固定保存的主观评价；没有则返回空串
  function loadFixedSubjective() {
    try {
      const raw = localStorage.getItem(subjectiveStoreKey());
      if (raw) {
        const v = JSON.parse(raw);
        const text = v && typeof v.text === 'string' ? v.text.trim() : '';
        if (text) { subjectiveMem = text; return text; }
      }
    } catch (e) { /* 存储不可用时退回内存态 */ }
    return (subjectiveMem || '').trim();
  }

  function saveFixedSubjective(text) {
    const t = (text || '').trim();
    if (!t) return false;
    subjectiveMem = t;
    try {
      localStorage.setItem(subjectiveStoreKey(), JSON.stringify({ text: t, savedAt: Date.now() }));
    } catch (e) { /* ignore */ }
    return true;
  }

  function clearFixedSubjective() {
    subjectiveMem = '';
    try { localStorage.removeItem(subjectiveStoreKey()); } catch (e) { /* ignore */ }
  }

  // 面板「重置主观评价」按钮：清除已固定的主观评价，让下一次（或当前页）重新手填
  function resetSubjectiveFromPanel() {
    const fixed = loadFixedSubjective();
    if (!fixed) {
      notify('当前还没有固定保存的主观评价：首次进入评教页时自己填写即可。', 'info');
      return;
    }
    if (!window.confirm('确定要清除已固定的主观评价吗？\n\n清除后，下一门课会重新让你手写一次；当前页已填入的内容也会清空并用黄框标出。')) return;
    clearFixedSubjective();
    lastSubmitWarnKey = '';
    const onEvalPage = CONFIG.urlPattern.test(location.href);
    if (onEvalPage) {
      for (const f of collectTextFields()) {
        const v = (f.el.value || '').trim();
        if (v && v === fixedTextForField(f, fixed)) {
          setTextValue(f.el, '');
          f.el.classList.remove('urp-eval-picked');
          if (CONFIG.highlight) f.el.classList.add('urp-eval-manual');
        }
      }
    }
    refreshPanelHint();
    log('已通过面板清除固定的主观评价，等待重新手填');
    notify('已清除固定的主观评价。' + (onEvalPage
      ? '请重新填写主观评价（已用黄框标出），填好后会自动继续提交。'
      : '进入下一门评教页后会重新让你手写一次。'), 'ok');
    setStatus('已清除主观评价');
    scheduleAutoSubmit('reset-subjective', 600);
  }

  // 当前主观题模式：
  //   fixed 非空 = 已保存固定值，后续一律自动填入该值；
  //   manual=true 且 fixed 为空 = 尚未保存，首次由使用者自己填写。
  function subjectiveMode() {
    const manual = !!CONFIG.subjective.manual;
    const persist = manual && CONFIG.subjective.persist !== false;
    const fixed = persist ? loadFixedSubjective() : '';
    return { fixed, manual: manual && !fixed, persist };
  }

  // 把固定值裁到字段长度上限内（与真实填写保持一致）
  function fixedTextForField(field, fixed) {
    let t = fixed;
    if (field && field.el && field.el.maxLength > 0 && t.length > field.el.maxLength) t = t.slice(0, field.el.maxLength);
    return t;
  }

  // 首次提交前抓取页面已填的主观评价（仅当尚未保存固定值时）
  function snapshotSubjectiveForPersist() {
    if (!CONFIG.subjective.manual || CONFIG.subjective.persist === false) return '';
    if (loadFixedSubjective()) return '';
    const f = collectTextFields()[0];
    if (!f) return '';
    const v = (f.el.value || '').trim();
    if (!v || v.length < subjectiveMinLen()) return '';
    return v;
  }

  // 首次提交成功（确认已离开问卷页）后调用：把该值固定保存，永久生效
  function persistSubjectiveAfterSubmit(text) {
    const v = (text || '').trim();
    if (!v) return;
    if (loadFixedSubjective()) return;
    if (saveFixedSubjective(v)) {
      log('主观评价已固定保存（' + v.length + ' 字），后续课程将自动沿用');
      notify('已把主观评价固定保存（' + v.length + ' 字），后续课程会自动填入，不再需要手写。', 'ok');
    }
  }

  // 已保存固定值时，确保页面主观题就是该固定值（提交前兜底，防止被人改动后提交了别的文案）
  function ensureFixedSubjectiveOnPage() {
    const fixed = subjectiveMode().fixed;
    if (!fixed) return true;
    let ok = true;
    let changed = false;
    for (const f of collectTextFields()) {
      const want = fixedTextForField(f, fixed);
      if ((f.el.value || '').trim() !== want) {
        setTextValue(f.el, want);
        changed = true;
      }
      if ((f.el.value || '').trim() !== want) ok = false;
    }
    if (changed && ok) log('已把主观评价恢复为固定保存值');
    return ok;
  }

  /* =====================================================================
   * 6. 填写 / 校验 / 草稿 / 诊断
   * ===================================================================== */
  function verifyAll() {
    const problems = [];
    const rgs = [...collectRadioGroups(), ...collectAriaRadioGroups()];
    rgs.forEach((g, i) => {
      if (!isAnswered(g)) problems.push('单选第 ' + (i + 1) + ' 题未作答：' + (g.text || g.key).slice(0, 40));
    });
    const cbs = collectCheckboxGroups();
    cbs.forEach((g, i) => {
      if (!g.inputs.some((x) => x.checked)) problems.push('多选第 ' + (i + 1) + ' 题未勾选：' + (g.text || g.key).slice(0, 40));
    });
    const texts = collectTextFields();
    const manualText = subjectiveMode().manual; // 仅在“尚未保存固定值、等待首次手填”时为 true
    const min = Math.max(0, Number(CONFIG.subjective.minLength) || 0);
    texts.forEach((f, i) => {
      const v = (f.el.value || '').trim();
      if (!v) {
        problems.push(manualText
          ? '主观题未填（请自行填写）：' + (f.text || f.key).slice(0, 40)
          : '文本第 ' + (i + 1) + ' 题为空：' + (f.text || f.key).slice(0, 40));
      } else if (v.length < min) {
        problems.push(manualText
          ? '主观题字数偏少（' + v.length + '/' + min + '）'
          : '文本第 ' + (i + 1) + ' 题字数偏少（' + v.length + '/' + min + '）');
      }
    });
    // 下拉框（含隐藏的必填 <select>）：未选中任何有效选项时记为漏填，纳入“提交前检查”，
    // 避免脚本误判“全部已填”而点提交、结果被服务器拦下。
    const sels = collectSelects();
    sels.forEach((g, i) => {
      const v = (g.el.value || '');
      if (!v) problems.push('下拉第 ' + (i + 1) + ' 项未选择：' + (g.text || g.key).slice(0, 40));
    });
    return { problems, total: rgs.length + cbs.length + texts.length + sels.length };
  }

  let filling = false;

  async function fillAll(opts) {
    opts = opts || {};
    if (filling) return null;
    filling = true;
    const s = {
      radiosFilled: 0, radiosKept: 0, checksFilled: 0, checksKept: 0,
      textsFilled: 0, textsFixed: 0, textsKept: 0, textsManual: 0, selectsFilled: 0, rangesFilled: 0,
      problems: [], notes: [],
    };
    setStatus('填写中…');
    try {
      clearHighlights();

      // 6.1 单选
      const rgs = [...collectRadioGroups(), ...collectAriaRadioGroups()];
      for (let i = 0; i < rgs.length; i++) {
        const g = rgs[i];
        try {
          const answered = isAnswered(g);
          if (answered && CONFIG.respectExisting) {
            s.radiosKept++;
            const cur = g.options.find((o) => isCheckedOption(g, o));
            if (cur) markOption(cur, 'urp-eval-picked');
            continue;
          }
          const chosen = chooseOption(g);
          const option = chosen.option;
          if (!option) {
            s.problems.push('单选第 ' + (i + 1) + ' 题未找到可填选项：' + (g.text || g.key).slice(0, 50));
            continue;
          }
          if (answered && isCheckedOption(g, option)) {
            s.radiosKept++;
            markOption(option, 'urp-eval-picked');
            continue;
          }
          if (g.native) {
            const ok = selectNativeRadio(option.el);
            if (ok) { s.radiosFilled++; markOption(option, 'urp-eval-picked'); }
            else s.problems.push('单选第 ' + (i + 1) + ' 题点击未生效：' + (g.text || g.key).slice(0, 40));
          } else {
            // 自定义 role="radio"：点击后由后续复核确认
            option.el.click();
            s.radiosFilled++;
            markOption(option, 'urp-eval-picked');
          }
        } catch (e) {
          s.problems.push('单选第 ' + (i + 1) + ' 题填写异常：' + (e && e.message ? e.message : e));
        }
      }

      // 6.2 多选
      const cgs = collectCheckboxGroups();
      for (let i = 0; i < cgs.length; i++) {
        const g = cgs[i];
        try {
          const anyChecked = g.inputs.some((x) => x.checked);
          if (anyChecked && CONFIG.respectExisting) {
            s.checksKept++;
            g.options.filter((o) => o.el.checked).forEach((o) => markOption(o, 'urp-eval-picked'));
            continue;
          }
          const rule = findRule(g.text);
          const chosen = chooseCheckboxes(g, rule);
          if (!chosen.picked.length) {
            s.notes.push('多选第 ' + (i + 1) + ' 题未勾选（' + chosen.why + '），请人工处理：' + (g.text || g.key).slice(0, 40));
            continue;
          }
          for (const o of g.options) {
            const want = chosen.picked.includes(o);
            setCheckbox(o.el, want);
            if (want) markOption(o, 'urp-eval-picked');
          }
          s.checksFilled++;
          if (chosen.why === '默认首项') s.notes.push('多选第 ' + (i + 1) + ' 题按默认策略只勾了第一项，请核对：' + (g.text || g.key).slice(0, 40));
        } catch (e) {
          s.problems.push('多选第 ' + (i + 1) + ' 题填写异常：' + (e && e.message ? e.message : e));
        }
      }

      // 6.3 下拉（默认开启，含隐藏的必填 <select>）
      if (CONFIG.fillSelects) {
        const sels = collectSelects();
        for (let i = 0; i < sels.length; i++) {
          const g = sels[i];
          try {
            const rule = findRule(g.text);
            let target = null;
            if (rule) {
              if (Number.isInteger(rule.index) && g.options[rule.index]) target = g.options[rule.index];
              if (!target && rule.option) target = g.options.find((o) => matches(rule.option, o.text));
            }
            if (!target) target = chooseSelectOption(g);
            if (!target) { s.notes.push('下拉第 ' + (i + 1) + ' 项未选择：' + (g.text || g.key).slice(0, 40)); continue; }
            setNativeValue(g.el, target.value);
            fire(g.el, 'input');
            fire(g.el, 'change');
            if (g.el.value === target.value) { s.selectsFilled++; if (CONFIG.highlight) g.el.classList.add('urp-eval-picked'); }
            else s.problems.push('下拉第 ' + (i + 1) + ' 项设置未生效：' + (g.text || g.key).slice(0, 40));
          } catch (e) {
            s.problems.push('下拉第 ' + (i + 1) + ' 项填写异常：' + (e && e.message ? e.message : e));
          }
        }
      }

      // 6.4 文本题
      const tfs = collectTextFields();
      const subMode = subjectiveMode();
      for (let i = 0; i < tfs.length; i++) {
        const f = tfs[i];
        try {
          const cur = (f.el.value || '').trim();
          // 已保存固定主观评价：直接读取并固定填入（空着或被改过都统一恢复成该固定值），不再要求用户填写
          if (subMode.fixed) {
            const want = fixedTextForField(f, subMode.fixed);
            if (cur === want) {
              s.textsKept++;
              if (CONFIG.highlight) f.el.classList.add('urp-eval-picked');
              continue;
            }
            setTextValue(f.el, want);
            await sleep(20);
            const nowFixed = (f.el.value || '').trim();
            if (nowFixed) {
              s.textsFixed++;
              if (CONFIG.highlight) f.el.classList.add('urp-eval-picked');
            } else {
              s.problems.push('主观题（固定评价）写入后仍为空（可能是富文本/特殊组件）：' + (f.text || f.key).slice(0, 40));
            }
            continue;
          }
          if (cur && CONFIG.respectExisting) {
            s.textsKept++;
            if (CONFIG.highlight) f.el.classList.add('urp-eval-picked');
            continue;
          }
          if (subMode.manual) {
            // 尚未保存固定值：首次留给使用者自己写，不写入任何内容，只用黄框标出提醒
            s.textsManual++;
            if (CONFIG.highlight) f.el.classList.add('urp-eval-manual');
            continue;
          }
          const built = buildTextFor(f);
          if (built.skip) { s.notes.push('文本第 ' + (i + 1) + ' 题按规则跳过：' + (f.text || f.key).slice(0, 40)); continue; }
          let text = built.text;
          if (f.el.maxLength > 0 && text.length > f.el.maxLength) text = text.slice(0, f.el.maxLength);
          setTextValue(f.el, text);
          await sleep(20);
          const now = (f.el.value || '').trim();
          if (now) {
            s.textsFilled++;
            if (CONFIG.highlight) f.el.classList.add('urp-eval-picked');
            if (now.length < text.length) s.notes.push('文本第 ' + (i + 1) + ' 题有字数限制，已按 ' + now.length + ' 字写入');
          } else {
            s.problems.push('文本第 ' + (i + 1) + ' 题写入后仍为空（可能是富文本/特殊组件）：' + (f.text || f.key).slice(0, 40));
          }
        } catch (e) {
          s.problems.push('文本第 ' + (i + 1) + ' 题填写异常：' + (e && e.message ? e.message : e));
        }
      }

      // 6.5 滑块/量表
      for (const r of collectRanges()) {
        try {
          const el = r.el;
          const min = Number(el.min || 0), max = Number(el.max || 100);
          const ratio = Math.max(0, Math.min(1, Number(CONFIG.rangeRatio)));
          const val = min + (max - min) * ratio;
          setNativeValue(el, String(val));
          fire(el, 'input');
          fire(el, 'change');
          s.rangesFilled++;
        } catch (e) {
          s.problems.push('滑块题填写异常：' + (e && e.message ? e.message : e));
        }
      }

      // 6.6 等待框架同步后复核（role="radio" 的 aria-checked 可能异步更新）
      await sleep(140);
      const chk = verifyAll();
      const allProblems = [...new Set([...s.problems, ...chk.problems])];
      if (chk.total === 0) allProblems.push('未识别到任何表单项：请确认已进入问卷页，或先点“诊断”查看页面结构。');

      const lines = [];
      lines.push({ text: '单选：新填 ' + s.radiosFilled + ' 题，保留已有 ' + s.radiosKept + ' 题', level: 'ok' });
      if (s.checksFilled || s.checksKept) lines.push({ text: '多选：新填 ' + s.checksFilled + ' 组，保留已有 ' + s.checksKept + ' 组', level: 'ok' });
      if (s.textsFilled || s.textsKept) lines.push({ text: '文本：新填 ' + s.textsFilled + ' 题，保留已有 ' + s.textsKept + ' 题', level: 'ok' });
      if (s.textsFixed) lines.push({ text: '主观题：已自动填入固定评价 ' + s.textsFixed + ' 题（首次提交后保存的值）', level: 'ok' });
      if (s.textsManual) lines.push({ text: '主观题 ' + s.textsManual + ' 题留给你自己填写（已用黄框标出；首次提交后会固定保存，后续课程自动沿用）', level: 'warn' });
      if (s.selectsFilled) lines.push({ text: '下拉：已选 ' + s.selectsFilled + ' 项', level: 'ok' });
      if (s.rangesFilled) lines.push({ text: '滑块：已设置 ' + s.rangesFilled + ' 个', level: 'ok' });
      s.notes.forEach((n) => lines.push({ text: n, level: 'warn' }));
      allProblems.forEach((p) => lines.push({ text: p, level: 'err' }));
      if (!allProblems.length) {
        lines.push({
          text: CONFIG.autoSubmit.enabled
            ? '未发现漏填项。' + Math.max(0, Math.ceil((Number(CONFIG.autoSubmit.delayMs) || 0) / 1000)) + ' 秒后自动提交（点“停止自动”可取消）。'
            : '未发现漏填项。请逐题核对后，自行点击页面上的提交按钮。',
          level: 'ok',
        });
      }

      setResult(lines);
      setStatus(allProblems.length ? '有 ' + allProblems.length + ' 项待处理' : '已填写');
      if (allProblems.length) notify('填写完成，但有 ' + allProblems.length + ' 项需人工处理，详见面板。', 'warn');
      else if (!CONFIG.autoSubmit.enabled) notify('填写完成，请核对后自行提交（脚本不会自动提交）。', 'ok');

      if (opts.auto) log('自动填写完成', { filled: s.radiosFilled + s.checksFilled + s.textsFilled, problems: allProblems.length });
    } catch (e) {
      console.error(LOG, e);
      notify('填写过程发生异常：' + (e && e.message ? e.message : e), 'err');
      setStatus('填写异常');
    } finally {
      filling = false;
    }
    if (CONFIG.autoSubmit.enabled) scheduleAutoSubmit('after-fill', 300);
    return s;
  }

  function runCheck(showNotify) {
    const chk = verifyAll();
    if (chk.total === 0) {
      setResult([{ text: '未识别到表单项：请确认已进入评教问卷页，或先点“诊断”。', level: 'warn' }]);
      setStatus('未识别到表单');
      if (showNotify) notify('未识别到表单项', 'warn');
      return chk;
    }
    const lines = [{ text: '共识别 ' + chk.total + ' 项，待处理 ' + chk.problems.length + ' 项', level: chk.problems.length ? 'err' : 'ok' }];
    chk.problems.forEach((p) => lines.push({ text: p, level: 'err' }));
    if (!chk.problems.length) lines.push({ text: '全部已作答。请人工核对后自行点击提交。', level: 'ok' });
    setResult(lines);
    setStatus(chk.problems.length ? '有 ' + chk.problems.length + ' 项待处理' : '检查通过');
    if (showNotify) notify(chk.problems.length ? '仍有 ' + chk.problems.length + ' 项待处理' : '检查通过，可人工核对后提交', chk.problems.length ? 'warn' : 'ok');
    return chk;
  }

  function findDraftButton() {
    const exclude = CONFIG.draftExcludePattern;
    const cands = [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')];
    for (const el of cands) {
      if (el.disabled) continue;
      if (el.closest('#urp-eval-assist-host')) continue;
      if (!isElementVisible(el)) continue; // 隐藏弹窗里的“保存”等按钮绝不点击
      const t = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
      if (!t || t.length > 12) continue;
      if (exclude.test(t)) continue;
      if (CONFIG.draftButtonTexts.some((x) => t.includes(x))) return el;
    }
    return null;
  }

  function saveDraft() {
    // 二次确认后才点击；绝不点击含“提交/确定/完成”等字样的按钮
    const btn = findDraftButton();
    if (!btn) {
      notify('未找到保存草稿按钮：请核对 CONFIG.draftButtonTexts，或手动点击页面保存。', 'warn');
      return false;
    }
    const label = clean(btn.innerText || btn.value || '保存草稿').slice(0, 10);
    const chk = verifyAll();
    const msg = chk.problems.length
      ? '当前有 ' + chk.problems.length + ' 项可能未填完整，仍要点击「' + label + '」保存草稿吗？'
      : '即将点击「' + label + '」保存草稿，确认继续？';
    if (!window.confirm(msg)) return false;
    try {
      btn.click();
      notify('已点击「' + label + '」，请留意页面提示。', 'ok');
      return true;
    } catch (e) {
      notify('点击保存按钮失败：' + (e && e.message ? e.message : e), 'err');
      return false;
    }
  }

  async function copyText(t) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(t); return true; }
    } catch (e) { /* 继续用兜底方案 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = t;
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  function downloadJson(name, obj) {
    try {
      const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1000);
      return true;
    } catch (e) {
      warnLog('下载诊断文件失败', e);
      return false;
    }
  }

  function diagnose() {
    const rgs = [...collectRadioGroups(), ...collectAriaRadioGroups()];
    const tfs = collectTextFields();
    const firstGroup = rgs[0];
    const firstText = tfs[0];
    const data = {
      url: location.href,
      inIframe: !isTop,
      urlMatched: CONFIG.urlPattern.test(location.href),
      time: new Date().toLocaleString(),
      raw: {
        radio: document.querySelectorAll('input[type="radio"]').length,
        radioVisible: [...document.querySelectorAll('input[type="radio"]')].filter(isFillable).length,
        checkbox: document.querySelectorAll('input[type="checkbox"]').length,
        textarea: document.querySelectorAll('textarea').length,
        select: document.querySelectorAll('select').length,
        range: document.querySelectorAll('input[type="range"]').length,
        roleRadio: document.querySelectorAll('[role="radio"]').length,
        editable: document.querySelectorAll('[contenteditable="true"]').length,
      },
      radioGroups: rgs.map((g, i) => ({
        no: i + 1, key: g.key, native: g.native, answered: isAnswered(g), question: g.text,
        options: g.options.map((o) => ({ text: o.text, core: optionCoreText(o.text), score: scoreOption(o.text), picked: isCheckedOption(g, o) })),
      })),
      checkboxGroups: collectCheckboxGroups().map((g, i) => ({
        no: i + 1, key: g.key, question: g.text,
        options: g.options.map((o) => ({ text: o.text, checked: !!o.el.checked })),
      })),
      textFields: tfs.map((f, i) => ({
        no: i + 1, question: f.text, value: f.el.value || '', maxLength: f.el.maxLength,
        tag: f.el.tagName.toLowerCase(), name: f.el.getAttribute('name') || '', id: f.el.id || '', placeholder: f.el.placeholder || '',
      })),
      selects: collectSelects().map((g, i) => ({
        no: i + 1, question: g.text, value: g.el.value,
        name: g.el.getAttribute('name') || '', id: g.el.id || '',
        visible: isElementVisible(g.el),
        options: g.options.map((o) => o.text),
      })),
      // 无条件列出页面上所有 <select> 的原始信息（含被 isSelectFillable 过滤掉的），用于定位隐藏必填下拉
      allSelectsRaw: [...document.querySelectorAll('select')].map((el, i) => {
        const st = window.getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        let p = el.parentElement, pChain = [];
        while (p && p !== document.body && pChain.length < 4) { pChain.push(p.tagName.toLowerCase() + (p.className ? '.' + String(p.className).trim().split(/\s+/).join('.') : '')); p = p.parentElement; }
        return {
          no: i + 1,
          name: el.getAttribute('name') || '', id: el.id || '', type: el.type || '',
          disabled: !!el.disabled, required: el.hasAttribute('required'),
          value: el.value,
          display: st.display, visibility: st.visibility,
          w: Math.round(rect.width), h: Math.round(rect.height),
          optCount: el.options.length,
          options: [...el.options].map((o) => ({ v: o.value, t: clean(o.textContent), d: !!o.disabled, sel: !!o.selected })),
          parentChain: pChain,
        };
      }),
      buttons: [...document.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')]
        .filter((b) => isElementVisible(b) && !b.closest('#urp-eval-assist-host'))
        .map((b) => ({
          text: clean(b.innerText || b.value || b.getAttribute('aria-label') || '').slice(0, 20),
          tag: b.tagName.toLowerCase(), type: b.getAttribute('type') || '', cls: String(b.className || '').slice(0, 60),
        }))
        .filter((b) => b.text)
        .slice(0, 80),
      // 新增：倒计时与提交按钮状态，用于定位“等待页面倒计时超时”卡点
      countdown: {
        fullTextSample: (() => {
          const b = document.body;
          if (!b) return '';
          const t = String(b.innerText || '').replace(/\s+/g, ' ');
          const i = t.search(/还差|还需|可以提交|倒计时|等待/);
          return i >= 0 ? t.slice(Math.max(0, i - 20), i + 80) : '';
        })(),
        parsedRemainSec: (() => { try { return readSubmitCountdown(); } catch (e) { return 'ERR:' + e.message; } })(),
      },
      submitButton: (() => {
        const btn = findSubmitButton();
        if (!btn) return { found: false };
        return {
          found: true,
          text: clean(btn.innerText || btn.value || '').slice(0, 20),
          disabled: btn.disabled,
          ariaDisabled: btn.getAttribute('aria-disabled'),
          cls: String(btn.className || '').slice(0, 60),
          inNav: !!btn.closest(NAV_SELECTORS),
        };
      })(),
      sampleHtml: {
        radioBlock: firstGroup && firstGroup.block ? String(firstGroup.block.outerHTML || '').slice(0, 5000) : '',
        radioBlockParent: firstGroup && firstGroup.block && firstGroup.block.parentElement
          ? String(firstGroup.block.parentElement.outerHTML || '').slice(0, 8000) : '',
        textBlockParent: firstText && firstText.block && firstText.block.parentElement
          ? String(firstText.block.parentElement.outerHTML || '').slice(0, 3000) : '',
      },
    };
    console.log(LOG, '诊断数据（可复制给脚本维护者）', data);
    try { window.__urpEvalDiagnostic = data; } catch (e) { /* 页面禁用扩展时忽略 */ }
    downloadJson('urp-eval-diagnose-' + Date.now() + '.json', data);
    copyText(JSON.stringify(data, null, 2));
    return data;
  }

  /* =====================================================================
   * 7. 交互入口
   * ===================================================================== */
  function updateStopBtn() {
    if (!ui) return;
    const b = ui.root.getElementById('stopBtn');
    if (b) {
      b.textContent = autoAborted ? '恢复自动' : '停止自动';
      b.classList.toggle('on', autoAborted);
    }
  }

  // “停止自动/恢复自动”：暂停后不再自动提交/自动进下一门，已填内容保留；恢复后重新走自动流程
  function toggleAuto() {
    autoAborted = !autoAborted;
    updateStopBtn();
    if (autoAborted) {
      notify('已停止自动：不会再自动提交/进入下一门；已填内容保留，可手动核对后自行提交。', 'warn');
      setStatus('已停止自动');
    } else {
      notify('已恢复自动流程。', 'ok');
      scheduleAutoFill('resume', 300);
      scheduleAutoSubmit('resume', 800);
      scheduleAutoNext('resume', 800);
    }
  }

  async function onAction(act) {
    try {
      if (act === 'fill') {
        if (filling) { notify('正在填写中，请稍候…', 'warn'); return; }
        notify('开始识别并填写…', 'info');
        const r = await fillAll({ manual: true });
        if (r) {
          lastSig = pageSignature();
          lastFillAnchor = fillAnchor();
        }
      } else if (act === 'check') {
        runCheck(true);
      } else if (act === 'draft') {
        saveDraft();
      } else if (act === 'diag') {
        const data = diagnose();
        notify('诊断完成：单选组 ' + data.radioGroups.length + '，多选组 ' + data.checkboxGroups.length
          + '，文本 ' + data.textFields.length + '。JSON 已下载并输出到控制台。', 'ok');
        setStatus('诊断完成');
      } else if (act === 'resetSubjective') {
        resetSubjectiveFromPanel();
      } else if (act === 'stop') {
        toggleAuto();
      }
    } catch (e) {
      console.error(LOG, e);
      notify('操作异常：' + (e && e.message ? e.message : e), 'err');
    }
  }

  /* =====================================================================
   * 8. 自动流程：填写（只填空题）→ 检查通过 → 倒计时提交 → 自动进入下一门
   *    可随时点面板“停止自动”暂停；每个问卷页只自动提交一次；达到 maxCourses 自动停
   * ===================================================================== */
  let lastSig = '';
  let lastFillAnchor = null;
  let autoRunning = false;
  let lastAutoAt = 0;
  let pageEnteredAt = 0;  // 进入当前评教页的墙钟时间戳（Date.now），用于“强制停留”计时，不依赖页面定时器
  let pageEnteredKey = ''; // pageEnteredAt 对应的问卷指纹，换课/换页时重新计时

  function pageLooksReady() {
    return !!document.querySelector('input[type="radio"], input[type="checkbox"], textarea, select, [role="radio"]');
  }

  // 当前问卷第一个可填控件（用于区分“同一页反复扫描”与“无刷新换了一门新课但文案相同”）
  function fillAnchor() {
    const g = collectRadioGroups()[0] || collectAriaRadioGroups()[0];
    if (g && g.inputs && g.inputs[0]) return g.inputs[0];
    const t = collectTextFields()[0];
    return t ? t.el : null;
  }

  function hasPendingWork() {
    const gs = [...collectRadioGroups(), ...collectAriaRadioGroups()];
    if (gs.some((g) => !isAnswered(g))) return true;
    if (collectCheckboxGroups().some((g) => !g.inputs.some((x) => x.checked))) return true;
    const subMode = subjectiveMode();
    const textsPending = collectTextFields().some((f) => {
      const v = (f.el.value || '').trim();
      if (subMode.fixed) return v !== fixedTextForField(f, subMode.fixed); // 已固定：必须等于固定值
      if (subMode.manual) return false; // 尚未固定：等用户首次手填，不算脚本待办
      return !v;
    });
    if (textsPending) return true;
    return false;
  }

  function pageSignature() {
    const rgs = [...collectRadioGroups(), ...collectAriaRadioGroups()];
    const firstQ = rgs.length ? rgs[0].text : '';
    return [location.href, rgs.length, collectCheckboxGroups().length, collectTextFields().length, firstQ].join('|');
  }

  async function autoFill(reason) {
    if (!CONFIG.autoFillOnLoad) return;
    if (!CONFIG.urlPattern.test(location.href)) return;
    if (autoRunning || filling) return;
    if (Date.now() - lastAutoAt < 800) return;
    autoRunning = true;
    try {
      if (reason === 'init') {
        const t0 = Date.now();
        while (Date.now() - t0 < CONFIG.maxWaitMs && !pageLooksReady()) await sleep(400);
        await sleep(CONFIG.autoFillDelay);
      }
      if (!hasPendingWork()) return;
      const sig = pageSignature();
      const anchor = fillAnchor();
      if (sig === lastSig && anchor === lastFillAnchor) return;
      lastAutoAt = Date.now();
      log('自动填写触发：' + reason);
      await fillAll({ auto: true });
      lastSig = pageSignature();
      lastFillAnchor = fillAnchor();
    } catch (e) {
      console.error(LOG, e);
      notify('自动填写异常：' + (e && e.message ? e.message : e), 'err');
    } finally {
      autoRunning = false;
    }
  }

  function scheduleAutoFill(reason, delay) {
    setTimeout(() => { autoFill(reason); }, delay);
  }

  /* ---------------------- 自动提交 / 自动进入下一门 ---------------------- */
  const NAV_SELECTORS = 'nav, aside, header, [role="navigation"], [role="menu"], [role="menubar"], .el-menu, .el-menu-item, .ant-menu, .layui-nav, .sidebar, .side-menu, .left-menu, .top-menu, .navbar, .top-nav, .app-header, .layout-header, .menu-wrapper, .left-nav, .header, .topbar, .top-bar';
  const DIALOG_SELECTORS = '[role="dialog"], [role="alertdialog"], .el-message-box, .el-dialog, .el-message, .ant-modal, .ant-message-notice, .ivu-modal, .layui-layer, .modal, .dialog, .swal2-popup, .confirm, .messager-window';
  const AUTO_STATE_KEY = '__urpEvalAssistAutoV2';

  let autoBusy = false;       // 正在倒计时/提交/进入下一门
  let autoAborted = false;    // 用户点了“停止自动”
  let maxNotified = false;
  let lastNextAt = 0;
  let lastSubmitWarnKey = '';

  function autoMaxCourses() {
    const n = Number(CONFIG.autoNext && CONFIG.autoNext.maxCourses);
    return n > 0 ? n : 20;
  }

  function loadAutoState() {
    try {
      const raw = sessionStorage.getItem(AUTO_STATE_KEY);
      if (raw) {
        const s = JSON.parse(raw);
        if (s && typeof s === 'object') {
          return { done: Number(s.done) || 0, submitted: Array.isArray(s.submitted) ? s.submitted : [] };
        }
      }
    } catch (e) { /* 存储不可用时退回内存态 */ }
    if (!window.__urpEvalAssistAutoMem) window.__urpEvalAssistAutoMem = { done: 0, submitted: [] };
    return window.__urpEvalAssistAutoMem;
  }

  function saveAutoState(st) {
    window.__urpEvalAssistAutoMem = st;
    try { sessionStorage.setItem(AUTO_STATE_KEY, JSON.stringify(st)); } catch (e) { /* ignore */ }
  }

  function hashStr(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  // 问卷页指纹：URL + 主区域前 320 字（数字归一化，避免倒计时/时钟变化导致指纹漂移）
  function pageKey() {
    const main = document.querySelector('main, .app-main, .el-main, .ant-layout-content, .layui-body, #app') || document.body;
    let txt = clean(main && main.innerText ? main.innerText.slice(0, 600) : '').slice(0, 320);
    txt = txt.replace(/\d+/g, '#');
    return hashStr(location.href + '|' + txt);
  }

  // 提交按钮：可见、非导航区、文案在白名单内且不含排除词；完全匹配优先、白名单顺序优先
  function findSubmitButton() {
    const cfg = CONFIG.autoSubmit;
    const sel = 'button, a, [role="button"], input[type="button"], input[type="submit"]';
    const hits = [];
    for (const el of document.querySelectorAll(sel)) {
      if (!isElementVisible(el)) continue;
      if (el.closest('#urp-eval-assist-host')) continue;
      if (el.closest(NAV_SELECTORS)) continue;
      const t = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
      if (!t || t.length > 12) continue;
      if (cfg.submitExcludePattern.test(t)) continue;
      const idx = cfg.submitButtonTexts.findIndex((x) => t.includes(x));
      if (idx < 0) continue;
      hits.push({ el, t, idx, exact: cfg.submitButtonTexts[idx] === t });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => (Number(b.exact) - Number(a.exact)) || (a.idx - b.idx));
    return hits[0].el;
  }

  // 只在“对话框容器”里找确认/提示按钮，避免误点页面上的其他“确定”
  function findDialogConfirmButton(clicked) {
    const cfg = CONFIG.autoSubmit;
    const roots = [...document.querySelectorAll(DIALOG_SELECTORS)].filter(isElementVisible);
    for (let i = roots.length - 1; i >= 0; i--) {
      const root = roots[i];
      if (root.closest('#urp-eval-assist-host')) continue;
      const btns = [...root.querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]')];
      for (const b of btns) {
        if (clicked.has(b)) continue;
        if (!isElementVisible(b)) continue;
        const t = clean(b.innerText || b.value || b.getAttribute('aria-label') || '');
        if (!t || t.length > 10) continue;
        if (cfg.confirmExcludePattern.test(t)) continue;
        if (!cfg.confirmDialogTexts.some((x) => t.includes(x))) continue;
        return b;
      }
    }
    return null;
  }

  // 仅在“自动提交”这一下点击期间，托管页面自己弹出的原生 confirm/alert，避免卡住
  function clickWithDialogs(el) {
    if (!CONFIG.autoSubmit.acceptNativeDialogs) { el.click(); return; }
    const origConfirm = window.confirm;
    const origAlert = window.alert;
    window.confirm = function (msg) { log('自动确认原生 confirm：' + clean(msg).slice(0, 80)); return true; };
    window.alert = function (msg) { log('自动关闭原生 alert：' + clean(msg).slice(0, 80)); };
    try { el.click(); } finally { window.confirm = origConfirm; window.alert = origAlert; }
  }

  async function handleSubmitDialogs() {
    const wait = Math.max(1000, Number(CONFIG.autoSubmit.waitAfterSubmitMs) || 4000);
    const end = Date.now() + wait;
    const clicked = new Set();
    let count = 0;
    while (Date.now() < end && count < 4) {
      if (autoAborted) return;
      if (!CONFIG.urlPattern.test(location.href)) return; // 已跳转离开问卷页
      const btn = findDialogConfirmButton(clicked);
      if (btn) {
        clicked.add(btn);
        count++;
        log('点击弹窗按钮：' + clean(btn.innerText || btn.value || '').slice(0, 10));
        try { clickWithDialogs(btn); } catch (e) { /* ignore */ }
        await sleep(650);
      } else {
        await sleep(300);
      }
    }
  }

  // 读取页面自带的“可提交倒计时”文案，例如：“距离可以提交还差 1分47秒”“还差 47 秒”
  // 返回剩余秒数；页面上没有这类文案时返回 null
  function readSubmitCountdown() {
    if (!document.body) return null;
    let text = '';
    try { text = document.body.innerText || ''; } catch (e) { return null; }
    text = text.replace(/\s+/g, ' ');
    const re = /(?:还差|还需(?:等待)?)\s*[:：]?\s*(?:(\d{1,2})\s*分(?:钟)?(?:\s*(\d{1,2})\s*秒)?|(\d{1,2})\s*秒)/g;
    let best = null;
    let m;
    while ((m = re.exec(text))) {
      const sec = m[1] != null ? Number(m[1]) * 60 + Number(m[2] || 0) : Number(m[3] || 0);
      if (best == null || sec > best) best = sec;
    }
    return best;
  }

  function formatRemain(sec) {
    const s = Math.max(0, Math.ceil(Number(sec) || 0));
    const m = Math.floor(s / 60);
    return m > 0 ? m + '分' + (s % 60) + '秒' : s + '秒';
  }

  function isControlDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    const cls = typeof el.className === 'string' ? el.className : '';
    return /\b(disabled|is-disabled)\b/.test(cls);
  }

  // 等页面“可提交倒计时”走完、且提交按钮可用；期间可被“停止自动”打断。
  // 策略（方案一·墙钟计时，抗后台节流）：
  //   放行的核心依据是“墙钟已停留满 minStayMs”，而非页面倒计时文字或定时器——
  //   因为切走/最小化后页面定时器被浏览器节流冻住，倒计时文字会停更，但 Date.now() 一直在走。
  //   每次唤醒时只要发现“墙钟已满 minStayMs 且提交按钮可用”，就立刻放行，不再傻等。
  async function waitUntilSubmittable(key) {
    const cfg = CONFIG.autoSubmit;
    const minStay = Math.max(0, Number(cfg.minStayMs) || 0);
    const maxWait = Math.max(minStay + 5000, Number(cfg.maxCountdownWaitMs) || 180000);
    const buffer = Math.max(0, Number(cfg.countdownBufferMs) || 0);
    const started = Date.now();
    let waited = false;
    let lastShown = '';
    while (true) {
      if (autoAborted) return { stop: 'aborted' };
      if (!CONFIG.urlPattern.test(location.href) || pageKey() !== key) return { stop: 'navigated' };

      const remain = readSubmitCountdown();
      const remainSec = remain && remain > 0 ? remain : 0;
      const btn = findSubmitButton();
      const disabled = !btn || isControlDisabled(btn);

      // 墙钟已过多久（若 pageEnteredAt 未记录，退化为用本函数 started 计时，至少不会卡死）
      const entered = pageEnteredAt && pageEnteredKey === key ? pageEnteredAt : started;
      const wallElapsed = Date.now() - entered;

      // —— 放行条件一：墙钟已满强制停留时长 ——
      const stayOk = wallElapsed >= minStay;

      // —— 放行条件二：页面自认已可提交（倒计时归零 且 按钮可用）——
      const pageOk = !remainSec && !disabled;

      // 墙钟到了之后，仍要求“提交按钮可用”才真正放行（按钮可用是点击成功的硬前提）。
      // 但不再要求“倒计时文字归零”，因为后台节流下倒计时文字可能停在旧值不更新。
      const btnOk = !disabled;
      if (stayOk && btnOk) {
        // 放行前强制留出缓冲（服务器时钟可能比页面倒计时慢）：每次放行都 sleep buffer，
        // 避免页面“0分0秒”但服务器“还没到时间”导致的点提交被拦、空转重试。
        if (buffer > 0) {
          setStatus('页面已可提交，缓冲等待服务器时钟…');
          await sleep(buffer);
          if (autoAborted) return { stop: 'aborted' };
          if (!CONFIG.urlPattern.test(location.href) || pageKey() !== key) return { stop: 'navigated' };
          const b2 = findSubmitButton();
          if (!b2 || isControlDisabled(b2)) { /* 缓冲后又不可用，继续等待 */ }
          else return { stop: null };
        } else {
          return { stop: null };
        }
      }

      // 超时仅约束“墙钟还没满”的阶段：用来发现“页面根本没有倒计时、按钮也永远不亮”的死局。
      // 墙钟一旦满了（stayOk），就转入“无限等按钮解锁”，不再受 maxWait 限制——这正是 v1.2.1 的核心：
      // 切走后页面定时器被节流、按钮解锁慢，脚本就持续耐心等，而不是被超时/重试次数逼着放弃。
      if (!stayOk && Date.now() - started > maxWait) {
        if (btnOk) return { stop: null };
        return { stop: 'timeout', remain: remainSec };
      }

      waited = true;
      let shown;
      if (!stayOk) {
        const left = Math.max(0, Math.ceil((minStay - wallElapsed) / 1000));
        shown = '等待停留时长 ' + formatRemain(left);
      } else if (remainSec > 0) {
        shown = '等待页面倒计时 ' + formatRemain(remainSec);
      } else {
        shown = '等待提交按钮解锁…';
      }
      if (shown !== lastShown) { lastShown = shown; setStatus(shown); }

      // 轮询间隔：墙钟未满时按剩余量取整；墙钟已满则短轮询等按钮解锁
      //（后台节流时定时器虽慢，但每次唤醒都会用 Date.now() 重算，不会漏）
      const poll = stayOk
        ? 500
        : Math.min(1000, Math.max(500, Math.ceil((minStay - wallElapsed) / 1000) * 1000));
      await sleep(Math.min(poll, 1000));
    }
  }

  async function maybeAutoSubmit(reason) {
    const cfg = CONFIG.autoSubmit;
    if (!cfg.enabled || autoAborted || autoBusy || filling) return;
    if (!CONFIG.urlPattern.test(location.href)) return;

    const st = loadAutoState();
    if (st.done >= autoMaxCourses()) {
      if (!maxNotified) {
        maxNotified = true;
        notify('已达自动处理上限 maxCourses=' + autoMaxCourses() + '，不再自动提交/进入下一门。', 'ok');
      }
      return;
    }

    const key = pageKey();
    if (st.submitted.includes(key)) {
      // 自愈：若“已登记提交”但页面仍停留在问卷页、且提交按钮可见可用，
      // 说明上次登记时实际并未提交成功（历史污染），自动撤回登记并继续，避免永久卡死。
      const btn = findSubmitButton();
      if (CONFIG.urlPattern.test(location.href) && btn && !isControlDisabled(btn)) {
        const idx = st.submitted.indexOf(key);
        if (idx >= 0) st.submitted.splice(idx, 1);
        saveAutoState(st);
        log('检测到历史误登记（页面仍可提交），已撤回并重新走提交流程');
      } else {
        return; // 确实已提交（已离开问卷页/无提交按钮），保持跳过
      }
    }

    // 方案一：记录“进入本问卷页”的墙钟时间戳（换课/换页时重置），用于强制停留时长计时，
    //         不依赖页面倒计时定时器，从而在切走/最小化（后台节流）时仍能按真实时间推进。
    if (pageEnteredKey !== key) {
      pageEnteredKey = key;
      pageEnteredAt = Date.now();
    }

    // 已保存固定主观评价时，提交前确保页面上的文本就是该固定值
    if (!ensureFixedSubjectiveOnPage()) {
      if (lastSubmitWarnKey !== key) {
        lastSubmitWarnKey = key;
        notify('自动提交等待中：主观评价已固定保存，但暂未能写入页面文本框，请人工检查。', 'warn');
        setStatus('主观评价固定值写入失败');
      }
      return;
    }

    const chk = verifyAll();
    if (chk.total === 0) {
      if (lastSubmitWarnKey !== key) {
        lastSubmitWarnKey = key;
        notify('自动提交待命：暂未识别到题目，稍候会自动重试。', 'warn');
      }
      return;
    }
    if (chk.problems.length && cfg.requireAllAnswered) {
      const subMode = subjectiveMode();
      const onlyManualText = subMode.manual && chk.problems.every((p) => p.indexOf('主观题') === 0);
      if (onlyManualText) {
        if (lastSubmitWarnKey !== key) {
          lastSubmitWarnKey = key;
          notify('自动提交等待中：请先自行填写主观评价（页面上的文本框，已用黄框标出）；首次提交后会固定记住，后续课程自动沿用；填好后会自动继续提交。', 'warn');
          setStatus('等你填写主观评价…');
        }
        return;
      }
      if (lastSubmitWarnKey !== key) {
        lastSubmitWarnKey = key;
        notify('自动提交已暂停：有 ' + chk.problems.length + ' 项未填/异常，请人工处理后点“提交前检查/保存草稿”。', 'err');
        setStatus('自动提交已暂停（' + chk.problems.length + ' 项待处理）');
      }
      return;
    }

    const btn = findSubmitButton();
    if (!btn) {
      if (lastSubmitWarnKey !== key) {
        lastSubmitWarnKey = key;
        notify('自动提交已暂停：未找到可见的提交按钮（请把 CONFIG.autoSubmit.submitButtonTexts 配成页面实际文案）。', 'warn');
        setStatus('未找到提交按钮');
      }
      return;
    }

    autoBusy = true;
    try {
      lastSubmitWarnKey = '';
      const label = clean(btn.innerText || btn.value || '提交').slice(0, 10);
      const waitSec = Math.max(0, Math.ceil((Number(cfg.delayMs) || 0) / 1000));
      notify('自动提交：全部 ' + chk.total + ' 项已通过检查，' + waitSec + ' 秒后点击「' + label + '」。点“停止自动”可取消。', 'warn');
      for (let t = waitSec; t > 0; t--) {
        if (autoAborted) { notify('已停止自动，本次未提交。', 'warn'); setStatus('已停止自动'); return; }
        setStatus('自动提交倒计时 ' + t + 's');
        await sleep(1000);
      }
      if (autoAborted) { notify('已停止自动，本次未提交。', 'warn'); setStatus('已停止自动'); return; }

      // v1.2.1：改为“持续尝试”，不再因达到 maxSubmitAttempts 就放弃。
      // attempt 仅用于日志与软提示计数；真正退出循环的只有：停止自动 / 页面跳转 / 提交成功。
      let attempt = 0;
      let lastRetryNoteAt = 0;
      while (true) {
        attempt++;
        // 等页面自带的“距离可以提交还差 X分Y秒”倒计时结束；墙钟满且按钮可用时立即通过
        const w = await waitUntilSubmittable(key);
        if (w.stop === 'aborted') { notify('已停止自动，本次未提交。', 'warn'); setStatus('已停止自动'); return; }
        if (w.stop === 'navigated') { log('等待页面倒计时期间页面已跳转，放弃本次提交'); return; }
        if (w.stop === 'timeout') {
          // 超时兜底：不再彻底暂停，而是“忽略 disabled 状态”直接尝试点提交按钮一次，
          // 若页面拦截（点完仍停留且仍在倒计时）会走下面的撤回重试；若成功则正常跳转。
          const forceBtn = findSubmitButton();
          if (forceBtn) {
            notify('等待页面倒计时超时，改为直接尝试点击「提交」…', 'warn');
            setStatus('超时兜底：尝试提交…');
            if (!st.submitted.includes(key)) st.submitted.push(key);
            saveAutoState(st);
            const subSnapshotForce = snapshotSubjectiveForPersist();
            clickWithDialogs(forceBtn);
            await handleSubmitDialogs();
            await sleep(500);
            const gone = !(CONFIG.urlPattern.test(location.href) && pageKey() === key);
            if (gone) {
              persistSubjectiveAfterSubmit(subSnapshotForce);
              st.done += 1;
              saveAutoState(st);
              notify('已自动提交完成（第 ' + st.done + '/' + autoMaxCourses() + ' 门）。' + (CONFIG.autoNext.enabled ? '正在前往下一门评教…' : ''), 'ok');
              setStatus('已提交，等待下一门');
              return;
            }
            // 仍在原页：撤回登记
            const idx = st.submitted.indexOf(key);
            if (idx >= 0) st.submitted.splice(idx, 1);
            saveAutoState(st);
          }
          notify('自动提交已暂停：等待页面可提交倒计时超过 ' + Math.round((Number(cfg.maxCountdownWaitMs) || 180000) / 1000)
            + ' 秒仍未结束（' + (w.remain ? '仍显示还差 ' + formatRemain(w.remain) : '提交按钮仍不可用') + '），请人工检查后提交。', 'err');
          setStatus('等待页面倒计时超时');
          return;
        }

        // 等待后再检查一次，防止期间页面/答案变化
        const chk2 = verifyAll();
        if (chk2.problems.length && cfg.requireAllAnswered) {
          notify('自动提交已取消：检查发现 ' + chk2.problems.length + ' 项待处理，请人工核对。', 'err');
          setStatus('自动提交已取消');
          return;
        }
        const btn2 = findSubmitButton();
        if (!btn2) { notify('自动提交已取消：提交按钮消失或不可见。', 'warn'); setStatus('自动提交已取消'); return; }

        setStatus('正在提交…');
        log('自动点击提交：' + label + '（' + reason + '，第 ' + attempt + ' 次尝试）');
        const subSnapshot = snapshotSubjectiveForPersist();
        clickWithDialogs(btn2);

        await handleSubmitDialogs();
        await sleep(500);

        const stillHere = CONFIG.urlPattern.test(location.href) && pageKey() === key;
        if (!stillHere) {
          // 仅在确认“已离开本问卷页（跳转成功）”后才登记 submitted + done，避免“点了但没成功”污染名单。
          if (!st.submitted.includes(key)) st.submitted.push(key);
          if (st.submitted.length > 80) st.submitted.splice(0, st.submitted.length - 80);
          st.done += 1;
          saveAutoState(st);
          persistSubjectiveAfterSubmit(subSnapshot);
          notify('已自动提交完成（第 ' + st.done + '/' + autoMaxCourses() + ' 门）。' + (CONFIG.autoNext.enabled ? '正在前往下一门评教…' : ''), 'ok');
          setStatus('已提交，等待下一门');
          return;
        }

        // 仍停留原问卷：说明这次点击没真正成功（被页面拦截/服务器未接受）。
        // v1.2.3：不登记 submitted（上面已不再提前登记），也不永久放弃——限频后 continue 继续尝试。
        const remainNow = readSubmitCountdown();
        const btnNow = findSubmitButton();
        const blocked = (remainNow != null && remainNow > 0) || (btnNow != null && isControlDisabled(btnNow));
        const why = (remainNow != null && remainNow > 0) ? '还差 ' + formatRemain(remainNow) : (btnNow ? '页面仍未跳转' : '提交按钮消失');
        // 为避免刷屏，软提示限频（至少间隔 5 秒再提示一次）。
        const now = Date.now();
        if (now - lastRetryNoteAt > 5000) {
          lastRetryNoteAt = now;
          notify('点击「' + label + '」后页面仍未跳转（' + why + '），继续等待并自动重试。点“停止自动”可暂停。', 'warn');
          setStatus(blocked ? '等待页面解锁并重试…' : '已点击未跳转，稍后重试…');
        }
        // 短暂等待后回到 while(true) 循环顶部，重新走 waitUntilSubmittable 再试，不再提前登记、不再永久 return。
        await sleep(1500);
        continue;
      }
    } catch (e) {
      console.error(LOG, e);
      notify('自动提交异常：' + (e && e.message ? e.message : e), 'err');
      setStatus('自动提交异常');
    } finally {
      autoBusy = false;
    }
  }

  function scheduleAutoSubmit(reason, delay) {
    if (!CONFIG.autoSubmit.enabled) return;
    setTimeout(() => {
      maybeAutoSubmit(reason).catch((e) => {
        console.error(LOG, e);
        notify('自动提交异常：' + (e && e.message ? e.message : e), 'err');
      });
    }, Math.max(0, delay || 0));
  }

  // 列表页“进入评教任务”按钮：可见、非导航区、默认要求在表格行/列表项内
  function findNextCourseButton() {
    const cfg = CONFIG.autoNext;
    const sel = 'a, button, [role="button"], input[type="button"], input[type="submit"]';
    const hits = [];
    for (const el of document.querySelectorAll(sel)) {
      if (!isElementVisible(el)) continue;
      if (el.closest('#urp-eval-assist-host')) continue;
      if (el.closest(NAV_SELECTORS)) continue;
      if (el.disabled) continue;
      const t = clean(el.innerText || el.value || el.getAttribute('aria-label') || '');
      if (!t || t.length > 8) continue;
      if (cfg.taskExcludePattern.test(t)) continue;
      const idx = cfg.taskButtonTexts.findIndex((x) => t.includes(x));
      if (idx < 0) continue;
      if (cfg.taskRequireInRow && !el.closest('tr, td, .el-table__row, .ant-table-row, .ivu-table-row, li, .list-item, .course-item, .task-item, .eval-item')) continue;
      hits.push({ el, t, idx, exact: cfg.taskButtonTexts[idx] === t });
    }
    if (!hits.length) return null;
    hits.sort((a, b) => (Number(b.exact) - Number(a.exact)) || (a.idx - b.idx));
    return hits[0].el;
  }

  async function maybeAutoNext(reason) {
    const cfg = CONFIG.autoNext;
    if (!cfg.enabled || autoAborted || autoBusy || filling) return;
    if (CONFIG.urlPattern.test(location.href)) return;       // 当前是问卷页，不点“评估”
    if (!cfg.listUrlPattern.test(location.href)) return;     // 不是评教列表页

    const st = loadAutoState();
    if (st.done >= autoMaxCourses()) {
      if (!maxNotified) {
        maxNotified = true;
        notify('已达自动处理上限 maxCourses=' + autoMaxCourses() + '，不再自动进入下一门。', 'ok');
      }
      return;
    }
    if (Date.now() - lastNextAt < 2000) return;

    const btn = findNextCourseButton();
    if (!btn) {
      setStatus('列表页：未找到可进入的评教任务');
      return;
    }

    autoBusy = true;
    try {
      const label = clean(btn.innerText || btn.value || '评估').slice(0, 10);
      lastNextAt = Date.now();
      const waitSec = Math.max(0, Math.ceil((Number(cfg.delayMs) || 0) / 1000));
      notify('准备进入下一门评教：' + waitSec + ' 秒后点击列表里的「' + label + '」。点“停止自动”可取消。', 'info');
      for (let t = waitSec; t > 0; t--) {
        if (autoAborted) { notify('已停止自动，未进入下一门。', 'warn'); setStatus('已停止自动'); return; }
        setStatus('进入下一门倒计时 ' + t + 's');
        await sleep(1000);
      }
      if (autoAborted) return;
      const btn2 = findNextCourseButton();
      if (!btn2) { notify('进入下一门已取消：列表里的任务按钮消失。', 'warn'); setStatus('已就绪'); return; }
      log('自动进入下一门评教：点击 ' + label + '（' + reason + '）');
      btn2.click();
      setStatus('正在进入下一门评教…');
    } catch (e) {
      console.error(LOG, e);
      notify('自动进入下一门异常：' + (e && e.message ? e.message : e), 'err');
    } finally {
      autoBusy = false;
    }
  }

  function scheduleAutoNext(reason, delay) {
    if (!CONFIG.autoNext.enabled) return;
    setTimeout(() => {
      maybeAutoNext(reason).catch((e) => {
        console.error(LOG, e);
        notify('自动进入下一门异常：' + (e && e.message ? e.message : e), 'err');
      });
    }, Math.max(0, delay || 0));
  }

  let lastHref = location.href;
  let lastMatched = null;

  // 监听 SPA 路由变化（pushState 不刷新页面）：切换路由时同步面板折叠状态并触发自动填写
  function syncUrlState(init) {
    if (!ui) return;
    const matched = CONFIG.urlPattern.test(location.href);
    const hrefChanged = location.href !== lastHref;
    lastHref = location.href;
    if (matched === lastMatched && !hrefChanged && !init) return;
    lastMatched = matched;
    if (matched) {
      if (foldedByAuto) { foldedByAuto = false; applyFold(false); }
      setStatus('已就绪');
      if (!init) {
        scheduleAutoFill('route-change', 300);
        scheduleAutoSubmit('route-change', 2200);
      }
    } else {
      if (CONFIG.autoFoldWhenIdle && !foldedByAuto) { foldedByAuto = true; applyFold(true); }
      setStatus('待命（非评教页）');
      if (!init && hrefChanged) scheduleAutoNext('route-change', 700);
    }
  }

  // 主观题（manual 模式）：尚未保存固定值时，使用者自己填写后让自动提交流程立即继续；
  // 已保存固定值后不再接受改写（提交前会恢复为固定值）。
  function watchManualText() {
    if (!CONFIG.subjective.manual) return;
    const onTextInput = (e) => {
      const t = e && e.target;
      if (!t || !t.tagName || t.tagName.toLowerCase() !== 'textarea') return;
      if (!CONFIG.urlPattern.test(location.href)) return;
      if (loadFixedSubjective()) return; // 已有固定值：忽略，固定值优先
      if ((t.value || '').trim()) {
        t.classList.remove('urp-eval-manual');
        if (CONFIG.highlight) t.classList.add('urp-eval-picked');
      }
      lastSubmitWarnKey = '';
      scheduleAutoSubmit('manual-text-input', 800);
    };
    document.addEventListener('input', onTextInput, true);
    document.addEventListener('change', onTextInput, true);
  }

  function boot() {
    if (!document.body) { setTimeout(boot, 200); return; }
    injectStyle();
    if (isTop) {
      buildPanel();
      syncUrlState(true);
      setInterval(() => syncUrlState(false), 800);
    }
    watchManualText();
    try {
      // 维护/重填用：在控制台执行 __urpEvalAssistResetSubjective() 可清除已固定的主观评价，下次重新手填
      window.__urpEvalAssistResetSubjective = function () {
        clearFixedSubjective();
        notify('已清除固定的主观评价，刷新页面后会重新让你手填一次。', 'ok');
        return true;
      };
    } catch (e) { /* ignore */ }
    const fixedNow = loadFixedSubjective();
    log('已加载：' + location.href + '｜主观评价：' + (fixedNow
      ? '已固定保存（' + fixedNow.length + ' 字），后续自动沿用'
      : (CONFIG.subjective.manual ? '尚未填写（首次手填，首次提交后固定保存）' : '按模板文本')));
    scheduleAutoFill('init', 300);
    scheduleAutoSubmit('init', Math.max(2600, (Number(CONFIG.autoFillDelay) || 0) + 2200));
    scheduleAutoNext('init', 1500);
    if (CONFIG.observeSpa && document.body) {
      let timer = null;
      const obs = new MutationObserver(() => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; scheduleAutoFill('dom-change', 0); }, 700);
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }
  }

  boot();
})();
