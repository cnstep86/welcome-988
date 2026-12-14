const API = 'https://59.kz.ci/api';

const state = {
  token: localStorage.getItem('uebar-token') || '',
  user: null,
  settings: {},
  editingPost: null,
  activeTheme: null,
  activePlugins: [],
  themeFeatures: [],
  themeBrandLogo: '',
  runtimeLoaded: false,
  captcha: { id: '', svg: '', question: '' },
};

// 主题能力包：功能只在上传并启用携带该能力的主题后挂载
function featureOn(name) {
  return Array.isArray(state.themeFeatures) && state.themeFeatures.includes(name);
}

/* ---------- 单主题内的浅色/深色切换（仅当主题包声明 tokens.dark） ---------- */
const MAG_MODE_KEY = 'zb-mag-mode';
function magMode() {
  return localStorage.getItem(MAG_MODE_KEY) === 'dark' ? 'dark' : 'light';
}
function magThemeSupportsSwitch() {
  const t = state.activeTheme?.tokens;
  return !!(t && t.mode_switch && t.dark && typeof t.dark === 'object');
}
function applyMagMode() {
  const root = document.documentElement;
  const on = magThemeSupportsSwitch();
  // 后台始终使用浅色，不跟随前台深色模式
  const isAdmin = document.body.classList.contains('admin-view');
  const mode = on && !isAdmin ? magMode() : 'light';
  root.dataset.magMode = mode;
  if (on) {
    // 深浅都显式写入，保证从后台返回前台、或前台进入后台时变量正确复位
    const palette = mode === 'dark' ? state.activeTheme.tokens.dark : state.activeTheme.tokens;
    for (const [key, varName] of Object.entries(THEME_TOKENS)) {
      const val = palette[key];
      if (val) root.style.setProperty(varName, String(val));
    }
    if (palette.radius) root.style.setProperty('--radius', `${palette.radius}px`);
  }
  return mode;
}

/* 主题 token → CSS 变量映射（上传主题包时按此表填写 tokens） */
const THEME_TOKENS = {
  primary: '--primary', accent: '--accent',
  primary_dark: '--primary-dark', primary_soft: '--primary-soft', accent_soft: '--accent-soft',
  bg: '--bg', bg_soft: '--bg-soft', card: '--card', card_soft: '--card-soft',
  text: '--text', text_soft: '--text-soft', muted: '--muted', border: '--border',
  success: '--success', warning: '--warning', danger: '--danger',
};
const THEME_TOKEN_DOCS = [
  ['primary', '主色', '按钮、链接、品牌标识、激活态', '#5b5bd6'],
  ['accent', '强调色', '徽章、高亮、渐变副色', '#e05b8a'],
  ['radius', '卡片圆角（数字，px）', '所有卡片与按钮的圆角大小', '16'],
  ['bg', '页面背景', '整站底色', '#f5f7fa'],
  ['bg_soft', '次级背景', '输入框、浅色区块', '#eef1f6'],
  ['card', '卡片背景', '文章卡片、面板底色', '#ffffff'],
  ['card_soft', '卡片次级背景', '卡片内嵌区块', '#f9fafc'],
  ['text', '正文颜色', '标题与正文', '#1f2430'],
  ['text_soft', '次要文字', '摘要、说明文字', '#5b6472'],
  ['muted', '弱化文字', '日期、计数、占位符', '#8a94a3'],
  ['border', '边框颜色', 'Divider、描边', '#e6eaf0'],
  ['success', '成功色', '成功状态徽章', '#2fa36b'],
  ['warning', '警告色', '提醒状态徽章', '#e39b2f'],
  ['danger', '危险色', 'Delete按钮、错误状态', '#e05252'],
  ['cover_1 … cover_8', '封面渐变', '每组填「起始色,结束色」，用于文章封面', '#5b5bd6,#8f7de8'],
  ['css', '自定义 CSS', '附加任意 CSS 覆盖，实时生效', '/* 自定义样式 */'],
];

// 封面样式默认值（与 seed.sql 保持一致）
const COVER_DEFAULTS = [
  '#5b5bd6,#8f7de8', '#2f80ed,#56ccf2', '#e05b8a,#f39c8f', '#f2994a,#f2c94c',
  '#11998e,#38ef7d', '#434343,#8e2de2', '#667eea,#764ba2', '#ff6b6b,#ffa36b',
];

// 取第 n 组封面渐变（优先设置项，其次主题包 token，最后默认值）
function coverGradient(n) {
  const s = state.settings || {};
  const active = state.activeTheme?.tokens || {};
  const fromTheme = active[`cover_${n}`];
  const val = s[`cover_gradient_${n}`] || fromTheme || COVER_DEFAULTS[n - 1];
  const [a, b] = String(val).split(',').map((x) => x.trim());
  return { a: a || '#5b5bd6', b: b || '#8f7de8', css: `linear-gradient(135deg, ${a || '#5b5bd6'}, ${b || '#8f7de8'})` };
}

/* ---------- 插件运行时：受控 API + 生命周期钩子 ---------- */
const pluginHooks = {};
const pluginErrors = [];

function registerHook(name, fn) {
  if (typeof fn !== 'function') return;
  (pluginHooks[name] = pluginHooks[name] || []).push(fn);
}

async function dispatchHooks(name, payload = {}) {
  const list = pluginHooks[name] || [];
  for (const fn of list) {
    try {
      await fn(payload);
    } catch (e) {
      console.error(`[Plugin hook ${name}]`, e);
      pluginErrors.push(`${name}: ${e.message}`);
    }
  }
}

// 목차交互：点击平滑滚动 + 滚动高亮当前小节（每次 shell 渲染后重建）
let tocScrollHandler = null;
function initPostToc() {
  if (tocScrollHandler) { window.removeEventListener('scroll', tocScrollHandler); tocScrollHandler = null; }
  const nav = document.querySelector('.post-toc');
  if (!nav) return;
  const links = [...nav.querySelectorAll('.post-toc-link')];
  // 高亮样式定义在 .post-toc-item（li）上，必须切换 li 的 active，而非 a
  const items = links.map((a) => a.closest('.post-toc-item')).filter(Boolean);
  const heads = links.map((a) => document.getElementById((a.getAttribute('href') || '').slice(1)));
  if (!heads.some(Boolean)) return;
  const headerOffset = () => parseInt(getComputedStyle(document.documentElement).getPropertyValue('--header-h'), 10) || 64;
  nav.addEventListener('click', (e) => {
    const a = e.target.closest('.post-toc-link');
    if (!a) return;
    e.preventDefault();
    const target = document.getElementById((a.getAttribute('href') || '').slice(1));
    if (!target) return;
    window.scrollTo({ top: target.getBoundingClientRect().top + window.scrollY - headerOffset() - 16, behavior: 'smooth' });
    links.forEach((l, i) => items[i]?.classList.toggle('active', l === a));
  });
  tocScrollHandler = () => {
    const line = headerOffset() + 90;
    let activeIdx = 0;
    heads.forEach((h, i) => {
      if (h && h.getBoundingClientRect().top <= line) activeIdx = i;
    });
    // 优先取最后一个已越过判定线的标题；若一个都没到则高亮第一项
    items.forEach((it, i) => it.classList.toggle('active', i === activeIdx));
  };
  window.addEventListener('scroll', tocScrollHandler, { passive: true });
  tocScrollHandler();
}

// 插件 API（受控，避免直接暴露内部全局变量）
function pluginApi() {
  return {
    version: '1.0',
    on: registerHook,
    api: (path, options) => api(path, options),
    toast: (msg, type) => toast(msg, type),
    navigate: (path) => navigate(path),
    esc: (text) => esc(text),
    q: (sel, root) => (root || document).querySelector(sel),
    qa: (sel, root) => Array.from((root || document).querySelectorAll(sel)),
    getState: () => ({
      path: location.pathname,
      user: state.user ? { ...state.user } : null,
      settings: { ...state.settings },
    }),
    // 在页面头部注入任意 CSS（插件自定义样式也可直接写在包内 css 字段）
    addCss: (id, css) => injectStyle(`plugin-extra-${id}`, css),
  };
}

function runPluginCode(plugin) {
  if (!plugin.code) return;
  try {
    // eslint-disable-next-line no-new-func
    const fn = new Function('Zb', `"use strict";\n${plugin.code}\n//# sourceURL=plugin-${plugin.id}`);
    fn(pluginApi());
  } catch (e) {
    console.error(`[Plugin ${plugin.name}] failed to run`, e);
    pluginErrors.push(`${plugin.name}: ${e.message}`);
  }
}

let runtimePromise = null;
function loadRuntimeAssets(force = false) {
  if (state.runtimeLoaded && !force) return Promise.resolve();
  if (runtimePromise && !force) return runtimePromise;
  runtimePromise = (async () => {
    try {
      const [themeRes, pluginsRes] = await Promise.all([
        api('/themes/active'),
        api('/plugins/active'),
      ]);
      state.activeTheme = themeRes.theme || null;
      state.themeFeatures = Array.isArray(state.activeTheme?.features) ? state.activeTheme.features : [];
      state.themeBrandLogo = state.activeTheme?.brand_logo || '';
      state.activePlugins = pluginsRes.items || [];
      applyThemeSettings();
      // 注入所有启用插件的自定义 CSS
      const css = state.activePlugins.map((p) => p.css || '').filter(Boolean).join('\n');
      injectStyle('active-plugin-css', css);
      // 执行插件代码（只执行一次，注册钩子）
      pluginErrors.length = 0;
      state.activePlugins.forEach(runPluginCode);
      await dispatchHooks('init', {});
    } catch (e) {
      console.warn('테마/플러그인 리소스를 불러오지 못했습니다', e);
    } finally {
      state.runtimeLoaded = true;
      runtimePromise = null;
    }
  })();
  return runtimePromise;
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function injectStyle(id, css) {
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('style');
    el.id = id;
    document.head.appendChild(el);
  }
  el.textContent = String(css || '');
}

function applyThemeTokens(tokens) {
  const root = document.documentElement;
  if (!tokens) return;
  for (const [key, varName] of Object.entries(THEME_TOKENS)) {
    const val = tokens[key];
    if (val) root.style.setProperty(varName, String(val));
  }
  if (tokens.radius) root.style.setProperty('--radius', `${tokens.radius}px`);
  for (let n = 1; n <= 8; n++) {
    const pair = String(tokens[`cover_${n}`] || '').split(',');
    const clean = pair.map((x) => x.trim()).filter(Boolean);
    if (clean[0]) root.style.setProperty(`--cover-${n}-a`, clean[0]);
    if (clean[1]) root.style.setProperty(`--cover-${n}-b`, clean[1]);
  }
}

function applyThemeSettings() {
  const root = document.documentElement;
  const s = state.settings || {};
  if (s.theme_primary) root.style.setProperty('--primary', s.theme_primary);
  if (s.theme_accent) root.style.setProperty('--accent', s.theme_accent);
  if (s.theme_radius) root.style.setProperty('--radius', `${s.theme_radius}px`);
  // 主题 token 作为基础配色先写入（其 cover_1…8 是主题的兜底封面色）
  const theme = state.activeTheme;
  if (theme) {
    applyThemeTokens(theme.tokens || {});
    injectStyle('active-theme-css', theme.css || '');
  } else {
    injectStyle('active-theme-css', '');
  }
  // 封面渐变统一走 coverGradient()：用户设置 > 主题 token > 默认值。
  // 必须在主题 token 之后写入，且取色逻辑与编辑器色块完全一致，
  // 否则「发表/编辑时选的颜色」会和「发布后封面颜色」对不上。
  for (let n = 1; n <= 8; n++) {
    const g = coverGradient(n);
    root.style.setProperty(`--cover-${n}-a`, g.a);
    root.style.setProperty(`--cover-${n}-b`, g.b);
  }
  // 单主题浅色/深色切换：在主题 token 之后叠加暗色映射
  applyMagMode();
}

/* ---------- 首页科技感动态背景：颜色跟随当前主题色 ---------- */

let heroFx = null;

function heroCssRgb(name, fallback) {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
  if (!m) return fallback;
  let hex = m[1];
  if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
  return {
    r: parseInt(hex.slice(0, 2), 16),
    g: parseInt(hex.slice(2, 4), 16),
    b: parseInt(hex.slice(4, 6), 16),
  };
}

function heroMix(a, b, k) {
  return { r: a.r + (b.r - a.r) * k, g: a.g + (b.g - a.g) * k, b: a.b + (b.b - a.b) * k };
}

function heroRgba(c, alpha) {
  return `rgba(${c.r | 0},${c.g | 0},${c.b | 0},${alpha})`;
}

function mountHeroFx() {
  if (heroFx) { heroFx.destroy(); heroFx = null; }
  const canvas = document.querySelector('.hero-canvas');
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const deepColor = { r: 8, g: 11, b: 26 };
  const readColors = () => ({
    p: heroCssRgb('--primary', { r: 91, g: 91, b: 214 }),
    a: heroCssRgb('--accent', { r: 224, g: 91, b: 138 }),
  });
  let colors = readColors();
  let w = 0, h = 0, dpr = 1, frame = 0, tick = 0, nodes = [];

  function resize() {
    const box = canvas.parentElement.getBoundingClientRect();
    w = Math.max(1, box.width);
    h = Math.max(1, box.height);
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const count = Math.max(16, Math.min(42, Math.round(w * h / 13000)));
    nodes = Array.from({ length: count }, () => ({
      x: Math.random() * w, y: Math.random() * h,
      vx: (Math.random() - .5) * .32, vy: (Math.random() - .5) * .32,
      r: .8 + Math.random() * 1.8, ph: Math.random() * Math.PI * 2,
    }));
    cancelAnimationFrame(frame);
    draw();
  }

  function draw() {
    tick += reduce ? 0 : 1;
    const { p, a } = colors;
    const bg = ctx.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, heroRgba(heroMix(p, deepColor, .70), 1));
    bg.addColorStop(.52, heroRgba(heroMix(heroMix(p, a, .42), deepColor, .60), 1));
    bg.addColorStop(1, heroRgba(heroMix(a, deepColor, .70), 1));
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // 呼吸光晕
    const glows = [
      { x: w * .82 + Math.sin(tick / 110) * w * .04, y: h * .24 + Math.cos(tick / 140) * h * .06, c: p, r: Math.min(w, h) * .55 },
      { x: w * .62 + Math.cos(tick / 130) * w * .05, y: h * .92 + Math.sin(tick / 100) * h * .05, c: a, r: Math.min(w, h) * .48 },
    ];
    glows.forEach((g) => {
      const gr = ctx.createRadialGradient(g.x, g.y, 0, g.x, g.y, g.r);
      gr.addColorStop(0, heroRgba(g.c, .34));
      gr.addColorStop(.45, heroRgba(g.c, .12));
      gr.addColorStop(1, heroRgba(g.c, 0));
      ctx.fillStyle = gr;
      ctx.fillRect(0, 0, w, h);
    });

    // 流动网格
    const step = 34, off = (tick * .28) % step;
    ctx.lineWidth = 1;
    ctx.strokeStyle = heroRgba(p, .10);
    ctx.beginPath();
    for (let x = -step + off; x < w + step; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = -step + off; y < h + step; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();

    // 右侧雷达环与扫描扇区
    const cx = w * .80, cy = h * .52, base = Math.min(w, h) * .22;
    for (let i = 0; i < 3; i++) {
      const rr = base * (.6 + i * .42) + Math.sin(tick / 70 + i) * 4;
      ctx.beginPath();
      ctx.arc(cx, cy, rr, 0, Math.PI * 2);
      ctx.strokeStyle = heroRgba(i % 2 ? a : p, .22 - i * .05);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    const ang = tick / 95;
    const scan = ctx.createLinearGradient(cx, cy, cx + Math.cos(ang) * base * 1.6, cy + Math.sin(ang) * base * 1.6);
    scan.addColorStop(0, heroRgba(a, .30));
    scan.addColorStop(1, heroRgba(a, 0));
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, base * 1.6, ang - .28, ang + .06);
    ctx.closePath();
    ctx.fillStyle = scan;
    ctx.fill();

    // 数据节点与连线
    nodes.forEach((n) => {
      if (reduce) return;
      n.x += n.vx; n.y += n.vy;
      if (n.x < -20) n.x = w + 20;
      if (n.x > w + 20) n.x = -20;
      if (n.y < -20) n.y = h + 20;
      if (n.y > h + 20) n.y = -20;
    });
    const link = heroMix(p, a, .5);
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      for (let j = i + 1; j < nodes.length; j++) {
        const m = nodes[j], dx = n.x - m.x, dy = n.y - m.y, d2 = dx * dx + dy * dy;
        if (d2 < 22500) {
          ctx.beginPath();
          ctx.moveTo(n.x, n.y);
          ctx.lineTo(m.x, m.y);
          ctx.strokeStyle = heroRgba(link, (1 - Math.sqrt(d2) / 150) * .22);
          ctx.lineWidth = .8;
          ctx.stroke();
        }
      }
      const pulse = .55 + .45 * Math.sin(tick / 38 + n.ph);
      ctx.beginPath();
      ctx.arc(n.x, n.y, n.r * pulse + .5, 0, Math.PI * 2);
      ctx.fillStyle = heroRgba(heroMix(p, a, (n.ph % (Math.PI * 2)) / (Math.PI * 2)), .55 + .35 * pulse);
      ctx.fill();
    }

    // 斜向流动光带
    const bandX = ((tick * 1.6) % (w + 400)) - 200;
    const band = ctx.createLinearGradient(bandX - 120, 0, bandX + 120, h);
    band.addColorStop(0, heroRgba(p, 0));
    band.addColorStop(.5, heroRgba(p, .05));
    band.addColorStop(1, heroRgba(p, 0));
    ctx.fillStyle = band;
    ctx.fillRect(0, 0, w, h);

    // 左侧压暗，保证标题清晰
    const shade = ctx.createLinearGradient(0, 0, w * .78, 0);
    shade.addColorStop(0, 'rgba(5,8,20,.58)');
    shade.addColorStop(.65, 'rgba(5,8,20,.20)');
    shade.addColorStop(1, 'rgba(5,8,20,0)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, w, h);

    if (!reduce) frame = requestAnimationFrame(draw);
  }

  const observer = typeof MutationObserver !== 'undefined'
    ? new MutationObserver(() => { colors = readColors(); if (reduce) draw(); }) : null;
  if (observer) {
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  }
  const onResize = () => resize();
  window.addEventListener('resize', onResize);
  resize();

  return {
    destroy() {
      cancelAnimationFrame(frame);
      if (observer) observer.disconnect();
      window.removeEventListener('resize', onResize);
    },
  };
}

const icons = {
  search: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  eye: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/></svg>',
  heart: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z"/></svg>',
  close: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  menu: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  moon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  sun: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  logout: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>',
  download: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/></svg>',
  play: '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
  pause: '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>',
  grid: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  zoomIn: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21M10.5 7.5v6M7.5 10.5h6"/></svg>',
  zoomOut: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21M7.5 10.5h6"/></svg>',
  original: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6"/><path d="m3 3 6 6M21 3l-6 6M3 21l6-6M21 21l-6-6"/></svg>',
  chevronLeft: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  chevronRight: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
};

/* ---------- 站点 Logo：单张完整Image，后台只需替换一个地址 ---------- */
const DEFAULT_LOGO = '/assets/ue8-logo.svg';

function logoSrc(value) {
  const v = String(value || '').trim();
  if (/^(https?:\/\/|\/api\/attachments\/file\/|\/assets\/)/i.test(v)) return v;
  if (/^data:image\/(png|jpe?g|gif|webp|svg\+xml);/i.test(v)) return v;
  return DEFAULT_LOGO;
}

// 当前 Logo 来源：后台自定义 > 主题可选默认 > 内置 UE8 图
function logoSource() {
  const custom = String((state.settings || {}).logo_image || '').trim();
  if (custom && custom !== DEFAULT_LOGO) return { src: logoSrc(custom), label: '사용자 로고' };
  if (state.themeBrandLogo) return { src: logoSrc(state.themeBrandLogo), label: '테마 기본 로고' };
  return { src: DEFAULT_LOGO, label: 'Built-in logo' };
}

// 返回 brand 内部内容；后台设置页也用它做Preview
function brandInner() {
  const logo = logoSource();
  return `<img class="brand-logo-img" src="${esc(logo.src)}" alt="UE8" onerror="this.onerror=null;this.src='${DEFAULT_LOGO}'">`;
}

// 设置页输入框实时Preview：留空时Preview主题默认 / Built-in logo
function logoPreviewSrc(value) {
  const v = String(value || '').trim();
  if (v && v !== DEFAULT_LOGO) return logoSrc(v);
  return state.themeBrandLogo ? logoSrc(state.themeBrandLogo) : DEFAULT_LOGO;
}

function brandHtml() {
  return `<a href="/" data-link class="brand" aria-label="홈으로 돌아가기">${brandInner()}</a>`;
}

/* ---------- helpers ---------- */

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[c]);
}

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' }).format(d);
}

function money(value) {
  const n = Number(value) || 0;
  return '$' + n.toFixed(2);
}

function initials(name) {
  const s = String(name || 'U').trim();
  return s.slice(0, 2).toUpperCase();
}

// 本站默认Avatar：QQ 经典风格（用 SVG data URI 绘制，无需外部Image）
const DEFAULT_AVATARS = [
  { id: 'qq-penguin', name: 'Classic Penguin', emoji: '🐧', color1: '#3b8ff0', color2: '#1c5fc7' },
  { id: 'qq-smile', name: 'Classic Smile', emoji: '😄', color1: '#ffd54f', color2: '#ffb300' },
  { id: 'qq-cool', name: 'Cool Shades', emoji: '😎', color1: '#4dd0e1', color2: '#0097a7' },
  { id: 'qq-cat', name: 'Cat', emoji: '🐱', color1: '#f8bbd0', color2: '#ec407a' },
  { id: 'qq-panda', name: 'Panda', emoji: '🐼', color1: '#eceff1', color2: '#90a4ae' },
  { id: 'qq-frog', name: 'Frog Prince', emoji: '🐸', color1: '#aed581', color2: '#558b2f' },
  { id: 'qq-rocket', name: 'Rocket', emoji: '🚀', color1: '#9575cd', color2: '#5e35b1' },
  { id: 'qq-star', name: 'Shining Star', emoji: '🌟', color1: '#fff176', color2: '#f9a825' },
];

function defaultAvatarById(id) {
  return DEFAULT_AVATARS.find((a) => a.id === id) || null;
}

function avatar(user, size = '') {
  const av = user?.avatar || '';
  if (av.startsWith('data:') || /^https?:\/\//i.test(av) || av.startsWith('/api/attachments/file/')) {
    return `<span class="avatar ${size} avatar-img"><img src="${esc(av)}" alt="Avatar"></span>`;
  }
  const def = defaultAvatarById(av);
  if (def) {
    return `<span class="avatar ${size} avatar-def" style="background:linear-gradient(135deg,${def.color1},${def.color2})">${def.emoji}</span>`;
  }
  return `<span class="avatar ${size}">${esc(initials(user?.username || 'G'))}</span>`;
}

function vipBadge(user) {
  if (!user) return '';
  if (user.role === 'admin') return '<span class="badge admin">관리자</span>';
  return '';
}

async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (state.token) headers.Authorization = `Bearer ${state.token}`;
  let requestBody;
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    requestBody = JSON.stringify(options.body);
  }
  const response = await fetch(API + path, { ...options, headers, body: requestBody });
  let data = {};
  try { data = await response.json(); } catch { /* empty */ }
  if (!response.ok || data.ok === false) throw new Error(data.message || `요청 실패 (${response.status})`);
  return data;
}

const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('파일을 읽지 못했습니다'));
    reader.readAsDataURL(file);
  });
}

async function uploadAttachmentFile(file, kind = 'file') {
  if (!file) throw new Error('파일을 선택해 주세요');
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('파일 크기는 2MB 이하여야 합니다');
  const data = await readFileAsDataUrl(file);
  const res = await api('/attachments', {
    method: 'POST',
    body: { filename: file.name, mime: file.type || 'application/octet-stream', kind, data },
  });
  return res.item;
}

async function uploadAttachmentFiles(files, kind = 'file') {
  const list = Array.from(files || []);
  if (!list.length) return 0;
  let count = 0;
  for (const file of list) {
    try { await uploadAttachmentFile(file, kind); count += 1; }
    catch (e) { toast(`${file.name}: ${e.message}`, 'error'); }
  }
  if (count) toast(`Uploaded ${count} files`, 'success');
  return count;
}

function fmtSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function attachmentTable(items, showUser = false) {
  if (!items.length) return empty('첨부 파일이 없습니다', '업로드한 파일이 여기에 표시됩니다.');
  return `
    <div class="att-bulk-bar">
      <label class="att-bulk-select"><input type="checkbox" data-att-select-all> 전체 선택</label>
      ${showUser ? '<button type="button" class="btn btn-sm btn-accent" data-action="select-unused-attachment" title="참조되지 않은 첨부 파일을 모두 자동 선택">⚡ 미참조 파일 선택</button>' : ''}
      <span class="att-bulk-count" data-att-selected-count>선택: 0개</span>
      <button type="button" class="btn btn-sm" data-action="bulk-copy-attachment">링크 일괄 복사</button>
      <button type="button" class="btn btn-sm btn-danger" data-action="bulk-delete-attachment">일괄 삭제</button>
    </div>
    <div class="table-wrap"><table class="attachment-table">
      <thead><tr><th style="width:36px"><input type="checkbox" data-att-select-all aria-label="전체 선택"></th><th>미리보기</th><th>파일명</th><th>형식 / 크기</th>${showUser ? '<th>업로더</th><th>사용 위치</th>' : ''}<th>업로드일</th><th>작업</th></tr></thead>
      <tbody>
        ${items.map((a) => {
          const usage = (a.usage || []).map((u) => `<a href="${esc(u.url)}" data-link class="att-usage-tag" title="${esc(u.title || '')}">${esc(u.label)}: ${esc(String(u.title || '').slice(0, 12))}</a>`).join('');
          return `<tr data-att-row="${esc(a.id)}" ${showUser && !(a.usage || []).length ? 'data-att-unused="1"' : ''}>
            <td><input type="checkbox" data-att-check="${esc(a.id)}" data-url="${esc(a.url)}" aria-label="선택 ${esc(a.filename)}"></td>
            <td>${a.is_image ? `<img src="${esc(a.url)}" class="att-thumb" alt="${esc(a.filename)}" loading="lazy">` : '<span class="att-file-icon">📄</span>'}</td>
            <td><div class="att-name" title="${esc(a.filename)}">${esc(a.filename)}</div><div class="form-hint">${esc(a.kind === 'avatar' ? 'Avatar' : a.kind === 'image' ? 'Image' : 'File')}</div></td>
            <td>${esc(a.mime)}<div class="form-hint">${fmtSize(a.size)}</div></td>
            ${showUser ? `<td>${esc(a.username || a.user_id || '-')}</td><td><div class="att-usage">${usage || '<span class="text-muted">참조 없음</span>'}</div></td>` : ''}
            <td>${fmtDate(a.created_at)}</td>
            <td>
              <div class="flex gap-8" style="flex-wrap:wrap">
                <a href="${esc(a.url)}" target="_blank" rel="noopener" class="btn btn-sm">보기</a>
                <button class="btn btn-sm" data-action="copy-attachment" data-url="${esc(a.url)}">링크 복사</button>
                ${!showUser && a.is_image ? `<button class="btn btn-sm" data-action="set-avatar" data-url="${esc(a.url)}">프로필 사진으로 설정</button>` : ''}
                <button class="btn btn-sm btn-danger" data-action="delete-attachment" data-id="${esc(a.id)}">삭제</button>
              </div>
            </td>
          </tr>`;
        }).join('')}
      </tbody>
    </table></div>`;
}

/** 收集Attachment表格当前勾选的Attachment（id + url） */
function selectedAttachments() {
  return Array.from(document.querySelectorAll('[data-att-check]:checked')).map((el) => ({
    id: el.getAttribute('data-att-check'),
    url: el.getAttribute('data-url') || '',
  }));
}

/** 刷新"Selected: N items"计数与전체 선택状态 */
function syncAttachmentSelection() {
  const checks = Array.from(document.querySelectorAll('[data-att-check]'));
  const selected = checks.filter((c) => c.checked).length;
  document.querySelectorAll('[data-att-selected-count]').forEach((el) => { el.textContent = `선택: ${selected}개`; });
  document.querySelectorAll('[data-att-select-all]').forEach((el) => {
    el.checked = checks.length > 0 && selected === checks.length;
    el.indeterminate = selected > 0 && selected < checks.length;
  });
}

function toast(message, type = 'info') {
  const stack = document.getElementById('toast-stack');
  if (!stack) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function openModal(html) {
  closeModal();
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.id = 'modal-root';
  wrap.innerHTML = `<div class="card modal">${html}</div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
  document.body.appendChild(wrap);
  initRichEditors(wrap);
}

function closeModal() {
  document.getElementById('modal-root')?.remove();
}

function navigate(path, replace = false) {
  if (replace) history.replaceState({}, '', path);
  else history.pushState({}, '', path);
  window.scrollTo({ top: 0, behavior: 'instant' });
  render();
}

function loading() {
  return '<div class="loading"><div class="spinner"></div>불러오는 중...</div>';
}

function empty(title, desc = '') {
  return `<div class="empty"><h3>${esc(title)}</h3><p>${esc(desc)}</p></div>`;
}

// 自定义固定链接反解：与后端 permalink.ts 保持一致
function parsePermalinkPath(path, structure) {
  const clean = String(path || '').split('?')[0].split('#')[0].replace(/\/+$/, '') || '/';
  const normalize = (s) => {
    s = String(s || '').trim() || '/post/%postname%';
    if (!s.startsWith('/')) s = '/' + s;
    return s.replace(/\/{2,}/g, '/');
  };
  const tpl = normalize(structure);
  const keys = [];
  let re = '^';
  let last = 0;
  const tokenPattern = /%(postname|post_id|year|monthnum|day|category|author)%/g;
  let m;
  while ((m = tokenPattern.exec(tpl))) {
    re += tpl.slice(last, m.index).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const raw = m[1];
    const key = raw === 'post_id' ? 'id' : raw;
    keys.push(key);
    re += (key === 'year') ? '(\\d{4})' : (key === 'monthnum' || key === 'day') ? '(\\d{1,2})' : '([^/]+)';
    last = m.index + m[0].length;
  }
  re += tpl.slice(last).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/?$';
  const match = new RegExp(re, 'i').exec(clean);
  if (!match) return null;
  const out = {};
  keys.forEach((k, i) => { try { out[k] = decodeURIComponent(match[i + 1]); } catch { out[k] = match[i + 1]; } });
  // 与后端 permalink.ts 对齐：postname → slug、post_id → id
  if (out.postname && !out.slug) out.slug = out.postname;
  if (out.post_id && !out.id) out.id = out.post_id;
  return out;
}

// 按后台固定链接设置生成文章规范地址，与后端 permalink.ts canonicalPath 保持一致。
// 页面（page）始终使用 /page/别名，不受文章固定链接结构影响。
function postHref(post) {
  if (!post) return '/';
  if (post.type === 'page') return `/page/${encodeURIComponent(post.slug || '')}`;
  const structure = ((state.settings || {}).permalink_structure) || '/post/%postname%';
  const d = new Date(String(post.published_at || post.created_at || Date.now()));
  const vars = {
    '%postname%': encodeURIComponent(String(post.slug || '')),
    '%post_id%': encodeURIComponent(String(post.id || '')),
    '%year%': String(d.getUTCFullYear()),
    '%monthnum%': String(d.getUTCMonth() + 1).padStart(2, '0'),
    '%day%': String(d.getUTCDate()).padStart(2, '0'),
    '%category%': encodeURIComponent(String((post.category && post.category.slug) || post.category_slug || 'uncategorized')),
    '%author%': 'author',
  };
  let out = String(structure || '').trim() || '/post/%postname%';
  if (!out.startsWith('/')) out = '/' + out;
  for (const k of Object.keys(vars)) out = out.split(k).join(vars[k]);
  return out.replace(/\/{2,}/g, '/') || '/';
}

function renderMarkdown(text) {
  const codeBlocks = [];
  // 兼容历史数据：把字面量 \n 序列还原为真实换行
  let s = esc(String(text || '').replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n'));
  s = s.replace(/```([\s\S]*?)```/g, (_, code) => {
    codeBlocks.push(code.trim());
    return `<pre><code>CODE_BLOCK_${codeBlocks.length - 1}</code></pre>`;
  });
  s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
  s = s.replace(/^### (.*)$/gm, '<h3>$1</h3>');
  s = s.replace(/^## (.*)$/gm, '<h2>$1</h2>');
  s = s.replace(/^# (.*)$/gm, '<h1>$1</h1>');
  s = s.replace(/^&gt; (.*)$/gm, '<blockquote>$1</blockquote>');
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // Image必须在链接之前处理，否则 ![alt](url) 会被链接正则拆成「! + <a>」
  s = s.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" loading="lazy" referrerpolicy="no-referrer">');
  s = s.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" data-link>$1</a>');

  const lines = s.split('\n');
  const out = [];
  let listType = null;
  for (const line of lines) {
    const ul = line.match(/^- (.*)$/);
    const ol = line.match(/^\d+\. (.*)$/);
    if (ul || ol) {
      const type = ul ? 'ul' : 'ol';
      if (listType !== type) {
        if (listType) out.push(`</${listType}>`);
        out.push(`<${type}>`);
        listType = type;
      }
      out.push(`<li>${(ul || ol)[1]}</li>`);
      continue;
    }
    if (listType) { out.push(`</${listType}>`); listType = null; }
    out.push(line);
  }
  if (listType) out.push(`</${listType}>`);
  s = out.join('\n');

  s = s.split(/\n{2,}/).map((block) => {
    const b = block.trim();
    if (!b) return '';
    if (/^<(h1|h2|h3|pre|blockquote|ul|ol)/.test(b)) return b;
    return `<p>${b.replace(/\n/g, '<br>')}</p>`;
  }).join('');
  return s.replace(/CODE_BLOCK_(\d+)/g, (_, i) => codeBlocks[Number(i)] || '');
}

/* ---------- 富文本编辑器（所见即所得，仿 Discuz 风格） ---------- */

// HTML 白名单过滤：防止存储型 XSS
function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<div>${String(html || '')}</div>`, 'text/html');
  const root = doc.body.firstChild || doc.createElement('div');
  const allow = new Set(['P','BR','DIV','SPAN','B','STRONG','I','EM','U','S','STRIKE','DEL','H1','H2','H3','H4','H5','H6',
    'UL','OL','LI','BLOCKQUOTE','PRE','CODE','A','IMG','HR','FONT','TABLE','THEAD','TBODY','TFOOT','TR','TD','TH','SUB','SUP']);
  const deny = new Set(['SCRIPT','STYLE','IFRAME','OBJECT','EMBED','LINK','META','FORM','INPUT','TEXTAREA','SELECT','BUTTON','SVG','MATH','VIDEO','AUDIO','SOURCE']);
  const styleOk = /^(color|background-color|font-size|text-align|font-weight|font-style|text-decoration|font-family)\s*:/i;
  function clean(node) {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName;
      if (deny.has(tag)) { child.remove(); continue; }
      if (!allow.has(tag)) {
        while (child.firstChild) node.insertBefore(child.firstChild, child);
        child.remove();
        continue;
      }
      for (const attr of Array.from(child.attributes)) {
        const n = attr.name.toLowerCase();
        let keep = ['href','src','alt','title','colspan','rowspan','color','size','face','width','height'].includes(n)
          || (n === 'style' && styleOk.test(attr.value.trim()));
        if (keep && (n === 'href' || n === 'src')) {
          const t = attr.value.trim().toLowerCase();
          if (/^(javascript|vbscript|data:text\/html)/.test(t)) keep = false;
        }
        if (!keep) { child.removeAttribute(attr.name); continue; }
        if (n === 'href') { child.setAttribute('target', '_blank'); child.setAttribute('rel', 'noopener noreferrer'); }
        if (n === 'src' && !/^(data:image\/|https?:\/\/|\/|blob:)/i.test(attr.value.trim())) child.removeAttribute(attr.name);
        // 外站Image（如WeChat CDN）去掉 Referer，避免被盗链替换成提示图
        if (tag === 'IMG' && n === 'src' && /^https?:\/\//i.test(attr.value.trim())) child.setAttribute('referrerpolicy', 'no-referrer');
      }
      clean(child);
    }
  }
  clean(root);
  return root.innerHTML;
}

// 智能渲染：富文本 HTML 直接过滤输出，旧 Markdown 走原渲染
function renderRichContent(text) {
  const s = String(text ?? '');
  if (/<\s*(p|div|br|span|b|strong|i|em|u|img|a|ul|ol|li|blockquote|pre|h[1-6]|font|hr|table)\b/i.test(s)) {
    return sanitizeHtml(s);
  }
  return renderMarkdown(s);
}

// 목차：给正文 h2/h3 注入锚点 id，并提取Contents项
function buildToc(html) {
  const items = [];
  let idx = 0;
  const out = String(html || '').replace(/<h([23])([^>]*)>([\s\S]*?)<\/h\1>/gi, (m, level, attrs, inner) => {
    const text = inner.replace(/<[^>]+>/g, '').replace(/&(?:nbsp|amp|lt|gt|quot);/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!text) return m;
    const id = `sec-${idx++}`;
    const cleanAttrs = String(attrs || '').replace(/\sid\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    items.push({ id, text, level: Number(level) });
    return `<h${level}${cleanAttrs} id="${id}">${inner}</h${level}>`;
  });
  return { html: out, items };
}

function renderTocNav(items) {
  if (!items || items.length < 2) return '';
  return `<nav class="post-toc" aria-label="목차">
    <div class="post-toc-title">목차</div>
    <ol class="post-toc-list">
      ${items.map((it) => `<li class="post-toc-item" data-level="${it.level}">
        <span class="post-toc-dot"></span>
        <a class="post-toc-link" href="#${it.id}" data-toc>${esc(it.text)}</a>
      </li>`).join('')}
    </ol>
  </nav>`;
}

/* ---------- 文章Image灯箱：点击正文Image看原图，支持缩放/下载/播放/Thumbnails/全屏 ---------- */
const lightboxState = { images: [], index: 0, zoom: 1, original: false, timer: null };
const lightboxRoot = () => document.getElementById('image-lightbox');

function stopLightboxSlideshow() {
  if (lightboxState.timer) { clearInterval(lightboxState.timer); lightboxState.timer = null; }
  const btn = lightboxRoot()?.querySelector('[data-lb-action="slideshow"]');
  if (btn) btn.innerHTML = icons.play;
}

function closeLightbox(clearTimer = true) {
  const wrap = lightboxRoot();
  if (wrap) wrap.remove();
  if (clearTimer) stopLightboxSlideshow();
}

function openLightbox(img) {
  const scope = img.closest('.article .markdown') || document;
  const all = Array.from(scope.querySelectorAll('img')).filter((i) => i.src && !i.closest('[data-rich-editor]'));
  lightboxState.images = all.length ? all : [img];
  lightboxState.index = Math.max(0, all.indexOf(img));
  lightboxState.zoom = 1;
  lightboxState.original = false;
  stopLightboxSlideshow();
  closeLightbox(false);
  const wrap = document.createElement('div');
  wrap.id = 'image-lightbox';
  wrap.className = 'image-lightbox';
  wrap.innerHTML = `
    <div class="lb-backdrop" data-lb-action="close"></div>
    <div class="lb-toolbar">
      <button type="button" data-lb-action="download" title="원본 이미지 다운로드">${icons.download}</button>
      <button type="button" data-lb-action="slideshow" title="Slideshow">${icons.play}</button>
      <button type="button" data-lb-action="thumbs" title="Thumbnails">${icons.grid}</button>
      <button type="button" data-lb-action="zoom-out" title="축소">${icons.zoomOut}</button>
      <button type="button" data-lb-action="zoom-in" title="확대">${icons.zoomIn}</button>
      <button type="button" data-lb-action="original" title="원본 크기">${icons.original}</button>
      <button type="button" data-lb-action="fullscreen" title="전체 화면으로 보기">${icons.original}</button>
      <button type="button" data-lb-action="close" title="닫기">${icons.close}</button>
    </div>
    <button type="button" class="lb-nav lb-prev" data-lb-action="prev" aria-label="이전 이미지">${icons.chevronLeft}</button>
    <button type="button" class="lb-nav lb-next" data-lb-action="next" aria-label="다음 이미지">${icons.chevronRight}</button>
    <div class="lb-stage"><img class="lb-image" alt=""></div>
    <div class="lb-counter"></div>
    <div class="lb-thumbs" hidden></div>
    <div class="lb-hint">스크롤로 확대/축소 · ← → 이동 · ESC 닫기</div>`;
  document.body.appendChild(wrap);
  updateLightbox();
}

function updateLightbox() {
  const wrap = lightboxRoot();
  if (!wrap) return;
  const { images, index, zoom, original } = lightboxState;
  const current = images[index];
  const img = wrap.querySelector('.lb-image');
  img.src = current?.currentSrc || current?.src || '';
  img.alt = current?.alt || '';
  img.classList.toggle('is-original', original);
  img.style.transform = `scale(${zoom})`;
  wrap.querySelector('.lb-counter').textContent = `${index + 1} / ${images.length}`;
  wrap.querySelector('.lb-prev').hidden = images.length < 2;
  wrap.querySelector('.lb-next').hidden = images.length < 2;
  const origBtn = wrap.querySelector('[data-lb-action="original"]');
  if (origBtn) origBtn.title = original ? '화면에 맞추기' : '원본 크기';
  const thumbs = wrap.querySelector('.lb-thumbs');
  if (thumbs && !thumbs.hidden) {
    thumbs.innerHTML = images.map((im, i) => `<img src="${esc(im.currentSrc || im.src)}" alt="" class="${i === index ? 'active' : ''}" data-lb-index="${i}">`).join('');
  }
}

function lbStep(delta) {
  const total = lightboxState.images.length;
  if (total < 2) return;
  lightboxState.index = (lightboxState.index + delta + total) % total;
  lightboxState.zoom = 1;
  updateLightbox();
}

function lbZoom(delta) {
  lightboxState.zoom = Math.min(4, Math.max(0.25, Number((lightboxState.zoom + delta).toFixed(2))));
  const img = lightboxRoot()?.querySelector('.lb-image');
  if (img) img.style.transform = `scale(${lightboxState.zoom})`;
}

function handleLightboxAction(action, el) {
  if (action === 'close') { closeLightbox(); return; }
  if (action === 'prev') { stopLightboxSlideshow(); lbStep(-1); return; }
  if (action === 'next') { stopLightboxSlideshow(); lbStep(1); return; }
  if (action === 'zoom-in') { lbZoom(0.15); return; }
  if (action === 'zoom-out') { lbZoom(-0.15); return; }
  if (action === 'original') {
    lightboxState.original = !lightboxState.original;
    lightboxState.zoom = 1;
    updateLightbox();
    return;
  }
  if (action === 'download') {
    const current = lightboxState.images[lightboxState.index];
    if (!current?.src) return;
    const a = document.createElement('a');
    a.href = current.src;
    a.download = current.alt || 'image';
    document.body.appendChild(a); a.click(); a.remove();
    return;
  }
  if (action === 'slideshow') {
    if (lightboxState.timer) { stopLightboxSlideshow(); return; }
    if (lightboxState.images.length < 2) { toast('There’s only one image', 'error'); return; }
    el.innerHTML = icons.pause;
    lightboxState.timer = setInterval(() => lbStep(1), 2500);
    return;
  }
  if (action === 'thumbs') {
    const box = lightboxRoot()?.querySelector('.lb-thumbs');
    if (!box) return;
    box.hidden = !box.hidden;
    updateLightbox();
    return;
  }
  if (action === 'fullscreen') {
    const wrap = lightboxRoot();
    if (!wrap) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else wrap.requestFullscreen?.();
  }
}

// 生成编辑器 HTML（name 决定提交字段名，直接存入现有 content_md/content 字段）
function richEditorHtml({ name = 'content', value = '', placeholder = '공유하고 싶은 내용을 작성해 보세요…', draftKey = '', minHeight = 240 } = {}) {
  const initial = String(value || '');
  const isHtml = /<\s*(p|div|br|span|b|strong|i|em|u|img|a|ul|ol|li|blockquote|pre|h[1-6]|font|hr|table)\b/i.test(initial);
  const initialHtml = isHtml ? sanitizeHtml(initial) : renderMarkdown(initial);
  const fonts = [
    ['Default', 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif'],
    ['Songti', 'SimSun, "Songti SC", serif'], ['Heiti', 'SimHei, "Heiti SC", sans-serif'],
    ['Microsoft YaHei', '"Microsoft YaHei", sans-serif'], ['Arial', 'Arial, sans-serif'],
    ['Times New Roman', '"Times New Roman", serif'],
  ];
  const emojis = ['😀','😃','😄','😁','😊','🙂','😉','😍','🥰','😘','😜','🤪','😎','🤓','🧐','😭','😢','😡','🤬','👍','👎','👏','🙏','💪','🎉','❤️','🔥','✨','🌟','🌈','☀️','🌙','🍀','🌸','🐱','🐶','🚀','💯','✅','💡'];
  return `
  <div class="rich-editor" data-rich-editor data-draft-key="${esc(draftKey)}" data-field="${esc(name)}">
    <div class="rich-toolbar">
      <div class="rich-tool-row">
        <select class="rich-font" data-cmd="fontName" title="글꼴">
          ${fonts.map(([l, v]) => `<option value="${esc(v)}" ${v.includes('system-ui') ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
        <select class="rich-size" data-cmd="fontSize" title="글자 크기">
          ${[['2','작게'],['3','보통'],['4','크게'],['5','더 크게'],['6','아주 크게'],['7','최대']].map(([v, l], i) => `<option value="${v}" ${i === 1 ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
        <span class="rich-sep"></span>
        <button type="button" class="rich-btn" data-cmd="bold" title="굵게"><b>B</b></button>
        <button type="button" class="rich-btn" data-cmd="italic" title="기울임"><i>I</i></button>
        <button type="button" class="rich-btn" data-cmd="underline" title="Underline"><u>U</u></button>
        <button type="button" class="rich-btn" data-cmd="strikeThrough" title="Strikethrough"><s>S</s></button>
        <span class="rich-sep"></span>
        <label class="rich-color" title="글자 색상">A<input type="color" data-cmd="foreColor" value="#e05b8a"></label>
        <label class="rich-color" title="형광펜 색상" style="text-decoration:underline">A<input type="color" data-cmd="hiliteColor" value="#fff2a8"></label>
        <span class="rich-sep"></span>
        <button type="button" class="rich-btn" data-cmd="justifyLeft" title="왼쪽 정렬">⬅</button>
        <button type="button" class="rich-btn" data-cmd="justifyCenter" title="가운데 정렬">⬍</button>
        <button type="button" class="rich-btn" data-cmd="justifyRight" title="오른쪽 정렬">➡</button>
        <button type="button" class="rich-btn" data-cmd="insertUnorderedList" title="글머리 기호 목록">•≡</button>
        <button type="button" class="rich-btn" data-cmd="insertOrderedList" title="번호 매기기 목록">☰</button>
        <span class="rich-sep"></span>
        <button type="button" class="rich-btn rich-emoji-btn" data-cmd="emoji" title="이모지">😊</button>
        <button type="button" class="rich-btn" data-cmd="image" title="이미지 삽입 (붙여넣기 또는 드래그하여 업로드)">🖼 이미지</button>
        <button type="button" class="rich-btn" data-cmd="attach" title="첨부 파일 삽입">📎 첨부</button>
        <button type="button" class="rich-btn" data-cmd="at" title="사용자 멘션">@</button>
        <button type="button" class="rich-btn" data-cmd="source" title="Markdown/HTML 소스">MD</button>
        <button type="button" class="rich-btn" data-cmd="hr" title="구분선">━</button>
        <span class="rich-sep"></span>
        <button type="button" class="rich-btn" data-cmd="undo" title="Undo">↶</button>
        <button type="button" class="rich-btn" data-cmd="redo" title="Redo">↷</button>
        <button type="button" class="rich-btn" data-cmd="removeFormat" title="서식 지우기">⌫</button>
      </div>
      <div class="rich-emoji-panel" style="display:none">${emojis.map((e) => `<button type="button" data-emoji="${e}">${e}</button>`).join('')}</div>
    </div>
    <div class="rich-body markdown" contenteditable="true" data-rich-body data-placeholder="${esc(placeholder)}" style="min-height:${Number(minHeight) || 240}px">${initialHtml}</div>
    <textarea class="rich-source mono input" data-rich-source style="display:none;min-height:${Number(minHeight) || 240}px" placeholder="HTML 또는 Markdown 소스를 직접 작성"></textarea>
    <input type="hidden" name="${esc(name)}" data-rich-input value="${esc(initialHtml)}">
    <input type="file" accept="image/*" multiple data-rich-image-input style="display:none">
    <input type="file" multiple data-rich-attach-input style="display:none">
    <div class="rich-status"><span data-rich-count>0자</span><span data-rich-save>편집 준비 완료</span></div>
  </div>`;
}

let richSavedRange = null;

function richSaveRange() {
  const sel = window.getSelection();
  if (!sel || !sel.rangeCount || !sel.anchorNode) return;
  const body = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
  if (body && body.closest && body.closest('[data-rich-body]')) {
    richSavedRange = sel.getRangeAt(0).cloneRange();
  }
}

function richRestore(editor) {
  editor.focus();
  const sel = window.getSelection();
  sel.removeAllRanges();
  if (richSavedRange && editor.contains(richSavedRange.commonAncestorContainer)) {
    sel.addRange(richSavedRange);
  } else {
    // 没有有效选区时，把光标放到编辑器末尾，确保 insertHTML 有落点
    try {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      sel.addRange(range);
    } catch (e) { /* ignore */ }
  }
}

function richSync(editor) {
  const wrap = editor.closest('[data-rich-editor]');
  if (!wrap) return;
  const body = wrap.querySelector('[data-rich-body]');
  const source = wrap.querySelector('[data-rich-source]');
  const input = wrap.querySelector('[data-rich-input]');
  const count = wrap.querySelector('[data-rich-count]');
  const val = source && source.style.display !== 'none' ? source.value : (body ? body.innerHTML : '');
  if (input) input.value = val;
  if (count) count.textContent = `${(body ? (body.innerText || '').replace(/\s+/g, '').length : 0)}자`;
}

async function richUploadImages(editor, files) {
  const list = Array.from(files || []).filter((f) => f.type && f.type.startsWith('image/'));
  if (!list.length) return;
  const saveEl = editor.closest('[data-rich-editor]')?.querySelector('[data-rich-save]');
  for (const file of list) {
    try {
      if (saveEl) saveEl.textContent = `Uploading ${file.name}…`;
      const item = await uploadAttachmentFile(file, 'image');
      richRestore(editor);
      document.execCommand('insertHTML', false, `<img src="${item.url}" alt="${esc(item.filename)}"><br>`);
      richSaveRange();
      richSync(editor);
    } catch (err) { toast(`${file.name}: ${err.message}`, 'error'); }
  }
  if (saveEl) saveEl.textContent = '이미지가 업로드되었습니다';
}

// 把远程Image URL 转存到本站Attachment库，返回本站 URL；失败时回退为原 URL
async function importImageUrl(url) {
  const src = String(url || '').trim();
  if (!/^https?:\/\//i.test(src)) return src;
  try {
    const res = await api('/attachments/import-url', { method: 'POST', body: { url: src } });
    return res.item?.url || src;
  } catch (e) { return src; }
}

// 处理粘贴进来的 HTML：把其中的远程Image逐张转存到本站并替换 src
async function richPasteHtml(editor, html) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const root = doc.body.firstChild || doc.createElement('div');
  const imgs = Array.from(root.querySelectorAll('img[src]'));
  const remote = imgs.filter((img) => /^https?:\/\//i.test(img.getAttribute('src') || ''));
  if (!remote.length) return false; // 没有远程Image，交回浏览器默认粘贴
  const saveEl = editor.closest('[data-rich-editor]')?.querySelector('[data-rich-save]');
  let done = 0;
  for (const img of remote) {
    const origin = img.getAttribute('src');
    if (saveEl) saveEl.textContent = `이미지 저장 중 ${done + 1}/${remote.length}…`;
    const local = await importImageUrl(origin);
    img.setAttribute('src', local);
    img.removeAttribute('srcset');
    img.removeAttribute('data-src');
    done += 1;
  }
  richRestore(editor);
  document.execCommand('insertHTML', false, sanitizeHtml(root.innerHTML));
  richSaveRange();
  richSync(editor);
  if (saveEl) saveEl.textContent = `Saved ${done} image(s) to this site`;
  return true;
}

// 初始化容器内所有富文本编辑器（在 shell / openModal 之后调用）
function initRichEditors(root = document) {
  const editors = root.querySelectorAll ? root.querySelectorAll('[data-rich-editor]') : [];
  editors.forEach((wrap) => {
    if (wrap.dataset.richInit === '1') return;
    wrap.dataset.richInit = '1';
    const body = wrap.querySelector('[data-rich-body]');
    const source = wrap.querySelector('[data-rich-source]');
    const saveEl = wrap.querySelector('[data-rich-save]');
    const key = wrap.dataset.draftKey;
    if (!body) return;

    // 恢复草稿
    if (key) {
      try {
        const draft = localStorage.getItem(`zb-draft:${key}`);
        if (draft) { body.innerHTML = sanitizeHtml(draft); if (saveEl) saveEl.textContent = '이전 임시 저장본을 불러왔습니다'; }
      } catch (e) { /* ignore */ }
    }
    richSync(body);

    //选区 + 草稿自动保存
    let timer = null;
    const onChange = () => {
      richSaveRange();
      richSync(body);
      if (!key) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          localStorage.setItem(`zb-draft:${key}`, body.innerHTML);
          if (saveEl) saveEl.textContent = `마지막 저장 ${new Date().toTimeString().slice(0, 5)}`;
        } catch (e) { /* ignore */ }
      }, 700);
    };
    body.addEventListener('keyup', richSaveRange);
    body.addEventListener('mouseup', richSaveRange);
    body.addEventListener('input', onChange);
    body.addEventListener('paste', (e) => {
      const cd = e.clipboardData;
      if (!cd) return;
      // 1) 剪贴板里直接是ImageFile（截图、复制的ImageFile）
      let files = Array.from(cd.files || []).filter((f) => f.type && f.type.startsWith('image/'));
      if (!files.length) {
        files = Array.from(cd.items || [])
          .filter((it) => it.kind === 'file' && it.type && it.type.startsWith('image/'))
          .map((it) => it.getAsFile())
          .filter(Boolean);
      }
      if (files.length) { e.preventDefault(); richUploadImages(body, files); return; }
      // 2) 从网页/WeChat复制的图文：HTML 里带远程 <img>，转存为本站Attachment
      const html = cd.getData('text/html') || '';
      if (html && /<img\b[^>]*\bsrc\s*=\s*["']https?:\/\//i.test(html)) {
        e.preventDefault();
        richPasteHtml(body, html);
      }
    });
    body.addEventListener('drop', (e) => {
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length) { e.preventDefault(); richUploadImages(body, files); }
    });
    source?.addEventListener('input', () => richSync(body));

    // Image/AttachmentFile输入
    wrap.querySelector('[data-rich-image-input]')?.addEventListener('change', (e) => {
      richUploadImages(body, e.target.files); e.target.value = '';
    });
    wrap.querySelector('[data-rich-attach-input]')?.addEventListener('change', async (e) => {
      for (const file of Array.from(e.target.files || [])) {
        try {
          const item = await uploadAttachmentFile(file, 'file');
          richRestore(body);
          document.execCommand('insertHTML', false, `<a href="${item.url}">📎 ${esc(item.filename)}</a>&nbsp;`);
          richSaveRange(); richSync(body);
        } catch (err) { toast(`${file.name}: ${err.message}`, 'error'); }
      }
      e.target.value = '';
    });
  });
}

function clearRichDraft(key) {
  if (!key) return;
  try { localStorage.removeItem(`zb-draft:${key}`); } catch (e) { /* ignore */ }
}

// 提交前把编辑器内容同步到 hidden 字段
function syncRichEditors(root = document) {
  (root.querySelectorAll ? root.querySelectorAll('[data-rich-editor]') : []).forEach((wrap) => {
    const body = wrap.querySelector('[data-rich-body]');
    if (body) richSync(body);
  });
}

/* ---------- layout ---------- */

/* ---------- 广告位：AdSense + 自定义广告代码 ---------- */
function adsOn() {
  if (state.settings.ads_enabled !== '1') return false;
  if (state.settings.ads_hide_for_logged === '1' && state.user) return false;
  return true;
}

// 生成一个 AdSense 广告单元（slot 为空或未配置发布商 ID 时不输出）
function adsenseUnit(slot, format = 'auto') {
  if (!adsOn()) return '';
  const pub = state.settings.adsense_pub_id || '';
  if (!pub || !slot) return '';
  return `<ins class="adsbygoogle" style="display:block" data-ad-client="${esc(pub)}" data-ad-slot="${esc(slot)}" data-ad-format="${esc(format)}" data-full-width-responsive="true"></ins>`;
}

// 自定义广告代码（第三方联盟脚本），仅在开启广告且非空时注入
function adsCustom(key) {
  return adsOn() ? (state.settings[key] || '') : '';
}

// 页头广告条（横幅 + 自定义代码）
function adsHeaderHtml() {
  if (!adsOn()) return '';
  const unit = adsenseUnit(state.settings.adsense_slot_header, 'auto');
  const custom = adsCustom('ads_custom_header');
  if (!unit && !custom) return '';
  return `<div class="ad-zone ad-header">${unit}${custom}</div>`;
}

// 侧栏Advertisement(中矩形 + 自定义代码)
function adsSidebarHtml() {
  if (!adsOn()) return '';
  const unit = adsenseUnit(state.settings.adsense_slot_sidebar, 'rectangle');
  const custom = adsCustom('ads_custom_sidebar');
  if (!unit && !custom) return '';
  return `<div class="card side-card ad-zone ad-sidebar"><h3>광고</h3>${unit}${custom}</div>`;
}

// Articles正文按段落数插入Advertisement(避免首屏,取中间位置)
function adsInjectInline(html) {
  if (!adsOn()) return html;
  const n = Math.max(1, parseInt(state.settings.ads_after_paragraphs || '3', 10) || 3);
  const unit = adsenseUnit(state.settings.adsense_slot_feed, 'in-feed');
  const custom = adsCustom('ads_custom_article');
  if (!unit && !custom) return html;
  const block = `<div class="ad-zone ad-inline">${unit}${custom}</div>`;
  let count = 0;
  return String(html).replace(/<\/p>/gi, (m) => {
    count += 1;
    return count === n ? m + block : m;
  });
}

// 加载 AdSense 脚本并 push 所有待展示Advertisement位(每次渲染后调用)
function pushAds() {
  if (!adsOn() || !state.settings.adsense_pub_id) return;
  if (!document.getElementById('adsense-script')) {
    const s = document.createElement('script');
    s.id = 'adsense-script';
    s.async = true;
    s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(state.settings.adsense_pub_id)}`;
    s.crossOrigin = 'anonymous';
    document.head.appendChild(s);
  }
  document.querySelectorAll('ins.adsbygoogle:not([data-adsbygoogle-status])').forEach(() => {
    try { (window.adsbygoogle = window.adsbygoogle || []).push({}); } catch (e) { /* 忽略脚本未加载完成 */ }
  });
}

/* ---------- 公告弹窗 ---------- */
function annSeenKey(a) {
  if (a.frequency === 'daily') {
    const day = new Date().toISOString().slice(0, 10);
    return `uebar-ann-${a.id}-${day}`;
  }
  return `uebar-ann-${a.id}`;
}

function annShouldShow(a) {
  if (a.status !== 'active') return false;
  const path = location.pathname;
  const isHome = path === '/' || path === '';
  const isBackend = path.startsWith('/admin') || path === '/editor' || path === '/editor/thread' || path === '/login' || path === '/register';
  if (isBackend) return false;
  if (a.display === 'login' && (!state.user || !isHome)) return false;
  if (a.display === 'home' && !isHome) return false;
  if (a.frequency === 'always') {
    // 同一浏览器会话内只弹一次,避免 SPA 路由切换反复打扰
    return !sessionStorage.getItem(`uebar-ann-always-${a.id}`);
  }
  return !localStorage.getItem(annSeenKey(a));
}

function annMarkSeen(a) {
  if (a.frequency === 'always') sessionStorage.setItem(`uebar-ann-always-${a.id}`, '1');
  else localStorage.setItem(annSeenKey(a), '1');
}

function showAnnouncementQueue(list, idx) {
  if (!list || idx >= list.length) { state._annQueue = null; state._annIdx = null; return; }
  const a = list[idx];
  annMarkSeen(a);
  const btn = a.link_text
    ? `<a href="${esc(a.link_url || '#')}" data-link class="btn btn-primary">${esc(a.link_text)}</a>` : '';
  const wrap = document.createElement('div');
  wrap.className = 'ann-backdrop';
  wrap.id = 'ann-root';
  wrap.innerHTML = `
    <div class="card ann-modal">
      <div class="ann-head"><h3>${esc(a.title)}</h3><button type="button" class="ann-close" aria-label="공지 닫기" data-action="close-announcement">&times;</button></div>
      <div class="ann-body markdown">${sanitizeHtml(a.content)}</div>
      <div class="ann-foot">
        <span class="text-muted text-sm">${list.length > 1 ? `${idx + 1} / ${list.length}` : ''}</span>
        <div class="flex gap-8">${btn}<button class="btn btn-primary" data-action="close-announcement">${a.link_text ? '닫기' : '확인'}</button></div>
      </div>
    </div>`;
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeAnnouncementModal(); });
  document.body.appendChild(wrap);
  state._annQueue = list;
  state._annIdx = idx;
}

function closeAnnouncementModal() {
  document.getElementById('ann-root')?.remove();
  const q = state._annQueue;
  const idx = state._annIdx;
  if (q && idx != null && idx + 1 < q.length) {
    state._annIdx = idx + 1;
    setTimeout(() => showAnnouncementQueue(q, state._annIdx), 80);
  } else {
    state._annQueue = null;
    state._annIdx = null;
  }
}

async function maybeShowAnnouncements() {
  if (state._annQueue) return;
  // 已有弹窗队列时不再触发,避免同页重复弹出
  try {
    const res = await api('/announcements');
    const list = (res.items || []).filter(annShouldShow);
    if (list.length) setTimeout(() => showAnnouncementQueue(list, 0), 400);
  } catch (e) { /* 公告接口不可用则静默 */ }
}

// 手机端汉堡按钮Content:Close态显示「Menu」图标+文字,展开态显示「Close」,让G客一看就知道触点会出Menu
function mobileNavBtnHtml(open) {
  return `${open ? icons.close : icons.menu}<span class="mobile-nav-btn-text">${open ? 'Close' : 'Menu'}</span>`;
}

function header(active = '') {
  let nav = getMenuSettings('header_menu', DEFAULT_HEADER_MENU).map((i) => [i.href, i.label]);
  if (state.settings.enable_forum === '0') nav = nav.filter(([href]) => href !== '/forum' && !href.startsWith('/forum/'));
  // Website Directory:后台Close后隐藏顶部 / 移动端导航入口
  if (state.settings.enable_links === '0') nav = nav.filter(([href]) => href !== '/links');
  if (state.settings.enable_shop === '0') nav = nav.filter(([href]) => href !== '/shop' && !href.startsWith('/product/'));
  if (state.settings.enable_recharge === '0') nav = nav.filter(([href]) => href !== '/recharge' && href !== '/vip');
  if (state.settings.enable_suggest === '0') nav = nav.filter(([href]) => href !== '/suggest');
  // Arcade Games库:仅在Topics能力包启用且开关打开时显示入口
  if (featureOn('arcade') && state.settings.arcade_enabled !== '0' && !nav.some(([href]) => href === '/games')) {
    nav.splice(1, 0, ['/games', '게임 라이브러리']);
  }
  if (!featureOn('arcade') || state.settings.arcade_enabled === '0') {
    nav = nav.filter(([href]) => href !== '/games' && href !== '/unlocked');
  }
  const userArea = state.user
    ? `<div class="header-user-wrap">
        <a href="/user" data-link class="header-user" title="내 계정">${avatar(state.user, 'sm')}<span>${esc(state.user.username)}</span>${vipBadge(state.user)}</a>
        <button type="button" class="header-logout" data-action="logout" title="로그아웃" aria-label="로그아웃">${icons.logout}<span>로그아웃</span></button>
      </div>`
    : `<a href="/login" data-link class="login-btn">로그인 / 회원가입</a>`;
  return `
    <header class="site-header">
      <div class="container header-inner">
        ${brandHtml()}
        <nav class="main-nav">
          ${nav.map(([href, label]) => `<a href="${href}" data-link class="${active === href ? 'active' : ''}">${label}</a>`).join('')}
        </nav>
        <div class="header-spacer"></div>
        <form data-form="search" class="search-box">${icons.search}<input name="q" placeholder="글 검색..." value=""></form>
        <button type="button" class="mobile-nav-toggle" data-action="toggle-mobile-nav" aria-label="메뉴 열기" aria-expanded="false">${mobileNavBtnHtml(false)}</button>
        ${magThemeSupportsSwitch() && !document.body.classList.contains('admin-view')
          ? `<button type="button" class="mag-mode-toggle" data-action="toggle-mag-mode" title="${magMode() === 'dark' ? '라이트 모드로 전환' : '다크 모드로 전환'}" aria-label="라이트/다크 모드 전환">${magMode() === 'dark' ? icons.sun : icons.moon}</button>`
          : ''}
        ${userArea}
      </div>
      <div class="mobile-nav-panel" id="mobile-nav-panel">
        <nav class="mobile-nav-links">
          ${nav.map(([href, label]) => `<a href="${href}" data-link class="${active === href ? 'active' : ''}">${label}</a>`).join('')}
        </nav>
        <form data-form="search" class="mobile-search-box">${icons.search}<input name="q" placeholder="글 검색..." value=""></form>
      </div>
    </header>`;
}

function footerLinksHtml() {
  const legal = [
    ['/page/about', '소개'], ['/page/privacy', '개인정보처리방침'],
    ['/page/terms', '이용약관'], ['/page/contact', '문의'],
    ['/page/disclaimer', '면책 고지'],
  ];
  const items = getMenuSettings('footer_menu', DEFAULT_FOOTER_MENU)
    .filter((i) => !(state.settings.enable_forum === '0' && (i.href === '/forum' || i.href.startsWith('/forum/'))))
    .filter((i) => !(state.settings.enable_links === '0' && i.href === '/links'))
    .filter((i) => !(state.settings.enable_shop === '0' && i.href === '/shop'))
    .filter((i) => !(state.settings.enable_recharge === '0' && (i.href === '/recharge' || i.href === '/vip')))
    .filter((i) => !(state.settings.enable_suggest === '0' && i.href === '/suggest'));
  const seen = new Set(items.map((i) => i.href));
  for (const [href, label] of legal) if (!seen.has(href)) items.push({ href, label });
  return items.map((i) => `<a href="${esc(i.href)}" data-link>${esc(i.label)}</a>`).join('');
}

const COOKIE_CONSENT_KEY = 'uebar-cookie-consent';
function maybeShowCookieBar() {
  if (document.body.classList.contains('admin-view')) return;
  try { if (localStorage.getItem(COOKIE_CONSENT_KEY) === 'accepted') return; } catch { return; }
  if (document.getElementById('cookie-bar')) return;
  const bar = document.createElement('div');
  bar.id = 'cookie-bar';
  bar.className = 'cookie-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', '쿠키 안내');
  bar.innerHTML = `<p>이 사이트는 서비스 운영, 방문 통계, Google AdSense를 포함한 광고 지원을 위해 쿠키를 사용합니다. 계속 이용하시면 다음 정책에 동의한 것으로 간주됩니다: <a href="/page/privacy" data-link>개인정보처리방침</a>.</p><button type="button" class="btn btn-primary" id="cookie-accept">동의</button>`;
  document.body.appendChild(bar);
  bar.querySelector('#cookie-accept').addEventListener('click', () => {
    try { localStorage.setItem(COOKIE_CONSENT_KEY, 'accepted'); } catch { /* ignore */ }
    bar.remove();
  });
}

function footer() {
  return `
    <footer class="site-footer">
      <div class="container footer-inner">
        <div>${esc(state.settings.footer_text || 'Cloudflare Workers, Pages, D1로 운영됩니다')}</div>
        <div class="footer-links">
          ${footerLinksHtml()}
          ${state.user?.role === 'admin' ? '<a href="/admin" data-link>관리자</a>' : ''}
        </div>
      </div>
    </footer>`;
}

// 全站 SEO:统一管理 title / description / keywords / canonical / OG / Twitter / JSON-LD
const SEO_SITE = () => ({
  name: state.settings.site_name || '테크 & 파이낸스 가이드',
  desc: state.settings.site_desc || '소프트웨어, 금융, 소상공인 성장을 위한 실용 가이드.',
  url: (state.settings.site_url || state.settings.wx_site_url || '').replace(/\/+$/, ''),
});
function applySeo({ title, description, keywords, path, type = 'website', image, jsonLd } = {}) {
  const site = SEO_SITE();
  const fullTitle = title ? `${title} - ${site.name}` : site.name;
  document.title = fullTitle;
  const absUrl = (p) => (site.url ? site.url + (p || '/') : (p || '/'));
  const canon = absUrl(path || location.pathname);
  const desc = String(description || site.desc).slice(0, 300);
  const setMeta = (attr, key, val) => {
    let el = document.head.querySelector(`meta[${attr}="${key}"]`);
    if (!el) { el = document.createElement('meta'); el.setAttribute(attr, key); document.head.appendChild(el); }
    el.setAttribute('content', val || '');
  };
  setMeta('name', 'description', desc);
  setMeta('name', 'keywords', keywords || state.settings.site_keywords || '');
  setMeta('property', 'og:type', type);
  setMeta('property', 'og:title', fullTitle);
  setMeta('property', 'og:description', desc);
  setMeta('property', 'og:url', canon);
  if (image) setMeta('property', 'og:image', /^https?:/.test(image) ? image : absUrl(image));
  setMeta('name', 'twitter:card', 'summary_large_image');
  setMeta('name', 'twitter:title', fullTitle);
  setMeta('name', 'twitter:description', desc);
  let link = document.head.querySelector('link[rel="canonical"]');
  if (!link) { link = document.createElement('link'); link.rel = 'canonical'; document.head.appendChild(link); }
  link.href = canon;
  let ld = document.getElementById('seo-jsonld');
  if (!ld) { ld = document.createElement('script'); ld.id = 'seo-jsonld'; ld.type = 'application/ld+json'; document.head.appendChild(ld); }
  ld.textContent = JSON.stringify(jsonLd || {
    '@context': 'https://schema.org', '@type': 'WebSite', name: site.name,
    description: site.desc, url: site.url || canon,
  });
}

function shell(content, active = '') {
  const app = document.getElementById('app');
  // 后台Use独立的 WordPress 风格外观,不跟随前台Topics
  // /editor(Articles/页面编辑)属于后台;/editor/thread(前台发帖)不算后台
  const isAdmin = location.pathname === '/admin' || location.pathname.startsWith('/admin/') || location.pathname === '/editor';
  document.body.classList.toggle('admin-view', isAdmin);
  // 后台视图变化后重新套用Topics明暗(后台强制浅色)
  applyMagMode();
  const topAds = isAdmin ? '' : adsHeaderHtml();
  app.innerHTML = header(active) + topAds + `<main class="main"><div class="container">${content}</div></main>` + footer();
  if (document.getElementById('post-bulk-bar')) syncPostBulkBar();
  mountHeroFx();
  initRichEditors(app);
  pushAds();
  if (!isAdmin && featureOn('announcements')) maybeShowAnnouncements();
  if (!isAdmin) maybeShowCookieBar();
  // 应用当前页面的 SEO 元信息(各页面在 shell 前设置 state.seo)
  const path = location.pathname;
  applySeo(state.seo ? { ...state.seo, path: state.seo.path || path } : { path });
  state.seo = null;
  // 触发插件「页面渲染后」钩子(异步,不阻塞渲染)
  dispatchHooks('render', { path, active });
  if (path === '/' || path === '') dispatchHooks('home:render', { path });
  else if (path.startsWith('/post/')) dispatchHooks('post:render', { path });
  else if (path.startsWith('/user')) dispatchHooks('user:render', { path });
  else if (path.startsWith('/admin')) dispatchHooks('admin:render', { path });
  initPostToc();
}

// 当前Topics的Home布局:default(现有卡片/Hero)或 magazine(Article头条杂志风)
function themeLayout() {
  return (state.activeTheme?.tokens?.layout === 'magazine') ? 'magazine' : 'default';
}

// 全站Topics感知的统一出口:杂志Topics下,内页侧栏/列表卡片/页头都跟随Home风格
function pageSidebar(data, opts = {}) {
  if (themeLayout() !== 'magazine') return sidebar(data, opts);
  // 杂志侧栏需要Popular榜数据:优先用传入 hot,否则按浏览量从최신 글派生
  const side = { ...(data || {}) };
  if (!side.hot) side.hot = [...(side.latest || [])].sort((a, b) => (b.views || 0) - (a.views || 0));
  return magazineSidebar(side, { ...opts, visitor: false });
}

function listPostCard(post) {
  return themeLayout() === 'magazine' ? magazineRowCard(post) : postCard(post);
}

// 杂志风内页页头:面包屑 + 可选Title + 可选描述;Title与面包屑/正文重复时不渲染
function pageHeadMag(title, desc, breadcrumb = '') {
  const titleHtml = title ? `<div class="mag-section-title"><span>${title}</span></div>` : '';
  const descHtml = desc ? `<p class="mag-inner-desc">${desc}</p>` : '';
  if (themeLayout() !== 'magazine') {
    const inner = `${title ? `<h1>${title}</h1>` : ''}${desc ? `<p>${desc}</p>` : ''}`;
    return `${breadcrumb ? `<div class="breadcrumb">${breadcrumb}</div>` : ''}
      ${inner ? `<div class="page-head">${inner}</div>` : ''}`;
  }
  if (!breadcrumb && !titleHtml && !descHtml) return '';
  return `<div class="mag-inner-head">
    ${breadcrumb ? `<div class="breadcrumb">${breadcrumb}</div>` : ''}
    ${titleHtml}
    ${descHtml}
  </div>`;
}

// 取Articles缩略图:真实封面 URL → 正文首图 → 空(回退渐变色块)
function postThumb(post) {
  const cover = String((post && post.cover) || '').trim();
  if (/^https?:\/\//i.test(cover) || cover.startsWith('/')) return cover;
  const html = String((post && (post.content_md || post.content)) || '');
  const m = /<img\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(html)
    || /!\[[^\]]*\]\(([^)\s]+)\)/.exec(html)
    || /https?:\/\/[^\s"')]+\.(?:png|jpe?g|webp|gif)/i.exec(html);
  return m ? m[1] : '';
}

// 缩略图元素(有图显示图片,无图或加载失败回退到Articles渐变色块)
function thumbMedia(post, cls = '') {
  const src = postThumb(post);
  const grad = coverGradient(Number(String(post?.cover || '').match(/cover-(\d)/)?.[1]) || 1);
  const ph = `<div class="mag-thumb-ph ${cls}" style="background:${grad.css}${src ? ';display:none' : ''}"><span>${esc(((post.category?.name || '글').split(/\s+/).map((w) => w[0]).join('').slice(0, 3) || 'A').toUpperCase())}</span></div>`;
  if (!src) return ph;
  return `<img class="mag-thumb-img ${cls}" src="${esc(src)}" alt="${esc(post.title || '')}" loading="lazy" referrerpolicy="no-referrer" onerror="this.style.display='none';this.nextElementSibling.style.display='flex'">` + ph;
}

// Articles页顶部封面:无论有无摘要都渲染所选渐变色块,保证「封面样式」选择始终可见
function articleCover(post) {
  // cover 可能是 cover-N 渐变标识,也可能是图片 URL;后者回退到默认渐变块,避免 class 失效
  const raw = String(post.cover || '').trim();
  const cls = /^cover-\d+$/.test(raw) ? raw : 'cover-1';
  const excerpt = String(post.excerpt || '').trim();
  // 无摘要时用Categories/Title节选作为导读,仍然显示渐变封面,避免「选了封面却看不到」
  if (!excerpt) {
    const lead = String(post.category?.name || '') || 'In this article';
    return `<div class="cover big article-summary-cover ${cls}">
      <div class="summary-inner"><span class="summary-tag">${esc(lead)}</span><p>${esc(String(post.title || '').slice(0, 60))}</p></div>
    </div>`;
  }
  return `<div class="cover big article-summary-cover ${cls}">
    <div class="summary-inner"><span class="summary-tag">요약</span><p>${esc(excerpt)}</p></div>
  </div>`;
}

function postCard(post) {
  const tags = (post.tags || []).slice(0, 3).map((t) => `<a href="/tag/${encodeURIComponent(t.slug)}" data-link class="tag">#${esc(t.name)}</a>`).join('');
  const badge = post.is_paid
    ? `<span class="cover-label vip">★ ${Number(post.point_price ?? post.price) || 0} 포인트</span>`
    : (post.category
      ? (post.category.slug
        ? `<a href="/category/${encodeURIComponent(post.category.slug)}" data-link class="cover-label" title="카테고리 글 보기: "${esc(post.category.name)}"">${esc(post.category.name)}</a>`
        : `<span class="cover-label">${esc(post.category.name)}</span>`)
      : '');
  return `
    <article class="post-card">
      <div class="post-body">
        <h3><a href="${postHref(post)}" data-link>${esc(post.title)}</a></h3>
        <p class="post-excerpt">${esc(post.excerpt || '')}</p>
        <div class="post-meta">
          ${badge}
          <span>${fmtDate(post.published_at || post.created_at)}</span>
          <span class="dot"></span><span>${icons.eye} ${post.views || 0}</span>
          <span class="dot"></span><span>${icons.heart} ${post.likes || 0}</span>
        </div>
        ${tags ? `<div class="tag-row">${tags}</div>` : ''}
      </div>
    </article>`;
}

/* ---------- 杂志风Home(Topics layout=magazine 时启用) ---------- */

// 头条区:1 张大图 + 2 张小图,图片上叠加Categories与Title
function magazineHeroSection(posts) {
  const list = (posts || []).slice(0, 3);
  if (!list.length) return '';
  const slide = (post, big) => {
    const cat = post.category?.name || '추천';
    return `<a href="${postHref(post)}" data-link class="mag-hero ${big ? 'big' : ''}">
      ${thumbMedia(post, 'mag-hero-media')}
      <span class="mag-hero-shade"></span>
      <span class="mag-hero-cat">${esc(cat)}</span>
      <span class="mag-hero-title">${esc(post.title)}</span>
    </a>`;
  };
  return `<section class="mag-headline">
    ${slide(list[0], true)}
    <div class="mag-headline-side">${list.slice(1).map((p) => slide(p, false)).join('')}</div>
  </section>`;
}

// 横向Article列表卡片:缩略图在左,Title/摘要/元信息在右
function magazineRowCard(post) {
  const cat = post.category?.name || '글';
  return `<article class="mag-row">
    <a href="${postHref(post)}" data-link class="mag-row-thumb">${thumbMedia(post)}</a>
    <div class="mag-row-body">
      <a href="${postHref(post)}" data-link class="mag-row-title">${esc(post.title)}</a>
      <p class="mag-row-excerpt">${esc(post.excerpt || '')}</p>
      <div class="mag-row-meta">
        ${post.category?.slug ? `<a href="/category/${encodeURIComponent(post.category.slug)}" data-link class="mag-cat" title="카테고리 글 보기: "${esc(cat)}"">${esc(cat)}</a>` : `<span class="mag-cat">${esc(cat)}</span>`}
        <span>${fmtDate(post.published_at || post.created_at)}</span>
        <span>${icons.eye} ${post.views || 0}</span>
        <span>${icons.heart} ${post.likes || 0}</span>
      </div>
    </div>
  </article>`;
}

// 带缩略图的侧栏:인기 글 + 최신 글 + Tags
function magazineSidebar(side, opts = {}) {
  const visitorCard = opts.visitor ? `
      <div class="mag-widget">
        <h3 class="mag-widget-title">방문자 정보</h3>
        <div class="visitor-row"><span>내 IP</span><b>${esc(side.visitor?.ip || '알 수 없음')}</b></div>
        <div class="visitor-row"><span>위치</span><b>${esc(side.visitor?.location || '알 수 없음')}</b></div>
      </div>` : '';
  const latest = (side.latest || []).map((p) => `
    <a href="${postHref(p)}" data-link class="mag-mini">
      <span class="mag-mini-thumb">${thumbMedia(p)}</span>
      <span class="mag-mini-text"><b>${esc(p.title)}</b><small>${fmtDate(p.published_at || p.created_at)}</small></span>
    </a>`).join('');
  const hot = (side.hot || side.latest || []).slice(0, 5).map((p, i) => `
    <a href="${postHref(p)}" data-link class="mag-rank">
      <span class="mag-rank-no ${i < 3 ? 'top' : ''}">${i + 1}</span>
      <span class="mag-rank-title">${esc(p.title)}</span>
    </a>`).join('');
  const cats = (side.cats || []).map((c) => `
    <a href="/category/${encodeURIComponent(c.slug)}" data-link class="mag-cat">
      <span class="mag-cat-main"><span>${esc(c.name)}</span><b>${Number(c.post_count) || 0}</b></span>
    </a>`).join('');
  return `<aside class="mag-sidebar">
    ${opts.tocHtml ? `<div class="mag-widget toc-widget">${opts.tocHtml}</div>` : ''}
    ${visitorCard}
    ${adsSidebarHtml()}
    <div class="mag-widget">
      <h3 class="mag-widget-title mag-widget-title--cats">카테고리</h3>
      <div class="mag-cat-list">${cats || '<div class="text-muted text-sm">카테고리가 없습니다</div>'}</div>
    </div>
    <div class="mag-widget mag-tabs-widget">
      <div class="mag-widget-title mag-tabs"><span class="active">인기 글</span></div>
      <div class="mag-rank-list">${hot || '<div class="text-muted text-sm">아직 글이 없습니다</div>'}</div>
    </div>
    <div class="mag-widget">
      <h3 class="mag-widget-title">최신 글</h3>
      <div class="mag-mini-list">${latest || '<div class="text-muted text-sm">아직 글이 없습니다</div>'}</div>
    </div>
    <div class="mag-widget">
      <h3 class="mag-widget-title">인기 태그</h3>
      <div class="tag-cloud">${(side.tags || []).map((t) => `<a href="/tag/${encodeURIComponent(t.slug)}" data-link class="tag">#${esc(t.name)}</a>`).join('')}</div>
    </div>
  </aside>`;
}

async function magazineHomePage() {
  const page = Math.max(1, Number(new URLSearchParams(location.search).get('page') || 1) || 1);
  const [postsRes, featuredRes, side, heroRes] = await Promise.all([
    api(`/posts?type=post&limit=8&page=${page}`),
    api('/posts?type=post&featured=1&limit=3'), sidebarData(),
    api('/posts?type=post&hero=1&limit=3').catch(() => ({ items: [] })),
  ]);
  const posts = postsRes.items || [];
  // 头条区优先用后台指定的头条位(左大图/右上/右下),不足 3 posts时用Featured, 再用Latest补足
  const assigned = (heroRes.items || []).slice(0, 3);
  const usedIds = new Set(assigned.map((p) => p.id));
  const fillers = [...(featuredRes.items || []), ...posts].filter((p) => !usedIds.has(p.id));
  const headline = assigned.concat(fillers).slice(0, 3);
  const list = posts;
  const side2 = { ...side, hot: [...posts].sort((a, b) => (b.views || 0) - (a.views || 0)) };
  const content = `
    <div class="mag-layout">
      <div class="mag-main">
        ${magazineHeroSection(headline)}
        <section class="mag-list-section">
          <div class="mag-section-title"><span>최신 글</span></div>
          <div class="mag-row-list">${list.map(magazineRowCard).join('') || '<div class="text-muted">더 이상 글이 없습니다</div>'}</div>
          ${pagination(postsRes.total, page, 8, '/')}
        </section>
      </div>
      ${magazineSidebar(side2, { visitor: false })}
    </div>`;
  shell(content, '/');
}

function pagination(total, page, limit, basePath) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (pages <= 1) return '';
  const url = (p) => `${basePath}${basePath.includes('?') ? '&' : '?'}page=${p}`;
  let out = '<div class="pagination">';
  out += `<button data-link data-href="${url(Math.max(1, page - 1))}">이전</button>`;
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) {
      out += `<a href="${url(p)}" data-link><button class="${p === page ? 'active' : ''}">${p}</button></a>`;
    }
  }
  out += `<button data-link data-href="${url(Math.min(pages, page + 1))}">다음</button>`;
  return out + '</div>';
}

async function sidebarData() {
  const [cats, tags, latest, visitor] = await Promise.all([
    api('/categories'), api('/tags'), api('/posts?type=post&limit=5'),
    api('/visitor').catch(() => ({ ip: '알 수 없음', location: '알 수 없음' })),
  ]);
  return { cats: cats.items || [], tags: (tags.items || []).slice(0, 12), latest: latest.items || [], visitor };
}

function sidebar(data, opts = {}) {
  const visitorCard = opts.visitor ? `
      <div class="card side-card visitor-card">
        <h3>방문자 정보</h3>
        <div class="visitor-row"><span>내 IP</span><b>${esc(data.visitor?.ip || '알 수 없음')}</b></div>
        <div class="visitor-row"><span>위치</span><b>${esc(data.visitor?.location || '알 수 없음')}</b></div>
      </div>` : '';
  const profile = state.user
    ? `${avatar(state.user, 'lg')}<h4>${esc(state.user.username)} ${vipBadge(state.user)}</h4><p>${esc(state.user.bio || '아직 자기소개가 없습니다.')}</p>
       <div class="profile-stats"><div><b>${state.user.points}</b><span>포인트</span></div><div><b>${esc(state.user.username)}</b><span>회원</span></div><div><b>0</b><span>즐겨찾기</span></div></div>
       <a href="/user" data-link class="btn btn-primary btn-block">내 계정</a>`
    : `<span class="avatar lg">G</span><h4>Welcome to 테크 & 파이낸스 가이드</h4><p>로그인하면 댓글, 즐겨찾기, 포인트 충전을 이용할 수 있습니다.</p>
       <a href="/login" data-link class="btn btn-primary btn-block">로그인</a>`;
  return `
    <aside class="sidebar">
      ${opts.tocHtml ? `<div class="card side-card toc-widget">${opts.tocHtml}</div>` : ''}
      <div class="card side-card profile-card">${profile}</div>
      ${visitorCard}
      ${adsSidebarHtml()}
      <div class="card side-card">
        <h3>카테고리</h3>
        <ul class="list-clean">
          ${data.cats.map((c) => `<li><a href="/category/${encodeURIComponent(c.slug)}" data-link>${esc(c.name)}</a><span class="count">${Number(c.post_count) || 0}개 글</span></li>`).join('') || '<li class="text-muted">카테고리가 없습니다</li>'}
        </ul>
      </div>
      <div class="card side-card">
        <h3>인기 태그</h3>
        <div class="tag-cloud">${data.tags.map((t) => `<a href="/tag/${encodeURIComponent(t.slug)}" data-link class="tag">#${esc(t.name)}</a>`).join('')}</div>
      </div>
      <div class="vip-promo">
        <h3>포인트 충전으로 프리미엄 콘텐츠 열기</h3>
        <p>포인트는 충전으로만 얻을 수 있으며, 사이트의 유료 글을 구매하는 데 사용할 수 있습니다.</p>
        <a href="/recharge" data-link class="btn btn-block" style="background:#fff;color:var(--primary-dark);border:0">지금 충전하기</a>
      </div>
      <div class="card side-card">
        <h3>최근 업데이트</h3>
        <ul class="list-clean">
          ${data.latest.map((p) => `<li><a href="${postHref(p)}" data-link class="text-ellipsis" title="${esc(p.title)}">${esc(p.title)}</a><span class="count">${fmtDate(p.created_at)}</span></li>`).join('')}
        </ul>
      </div>
    </aside>`;
}

/* ---------- Community Forum ---------- */

async function forumHomePage() {
  const res = await api('/forum/boards');
  const boards = res.items || [];
  const content = `
    <div class="page-head"><h1>커뮤니티 게시판</h1><p>Chat, connect, and share resources with fellow enthusiasts</p></div>
    ${state.user ? '<div class="mb-16"><button class="btn btn-primary" data-action="new-thread">새 글 작성</button></div>' : '<div class="mb-16 text-muted text-sm">로그인하면 글을 작성하고 답글을 달 수 있습니다. <a href="/login" data-link style="color:var(--primary)">로그인</a></div>'}
    <div class="board-grid">
      ${boards.map((b) => `
        <a href="/forum/${encodeURIComponent(b.slug)}" data-link class="card board-card">
          <div class="board-icon">${esc(b.icon || '💬')}</div>
          <div class="board-info">
            <h3>${esc(b.name)}</h3>
            <p>${esc(b.description || '')}</p>
            <div class="board-stats"><span>${b.thread_count || 0} topics</span><span>${b.reply_count || 0} replies</span></div>
          </div>
        </a>`).join('') || empty('No boards yet')}
    </div>`;
  shell(content, '/forum');
}

async function forumBoardPage(slug) {
  const page = Number(new URLSearchParams(location.search).get('page') || 1);
  const [res, boardsRes] = await Promise.all([api(`/forum/board/${encodeURIComponent(slug)}?page=${page}`), api('/forum/boards')]);
  const board = res.board || {};
  const basePath = `/forum/${encodeURIComponent(slug)}`;
  const content = `
    <div class="breadcrumb"><a href="/forum" data-link>게시판</a><span>/</span><span>${esc(board.name || slug)}</span></div>
    ${board.description ? `<p class="text-muted mb-16">${esc(board.description)}</p>` : ''}
    <div class="mb-16"><button class="btn btn-primary" data-action="new-thread" data-board="${esc(slug)}">새 글 작성</button></div>
    <div class="card">
      ${(res.items || []).map((t) => `
        <a href="/forum/thread/${encodeURIComponent(t.id)}" data-link class="thread-row">
          <span class="avatar sm">${esc((t.username || 'A').slice(0, 1))}</span>
          <div class="thread-main">
            <div class="thread-title">${t.is_top ? '<span class="badge vip">고정</span> ' : ''}${esc(t.title)}</div>
            <div class="thread-meta">${esc(t.username)} · ${fmtDate(t.created_at)} · ${t.views || 0} views</div>
          </div>
          <span class="thread-replies">${t.replies || 0}</span>
        </a>`).join('') || empty('No threads yet — be the first to post')}
    </div>
    ${pagination(res.total, page, res.limit, basePath)}`;
  shell(content, '/forum');
}

async function forumThreadPage(id) {
  const res = await api(`/forum/thread/${encodeURIComponent(id)}`);
  const item = res.item || {};
  const replies = res.replies || [];
  const content = `
    <div class="breadcrumb"><a href="/forum" data-link>게시판</a><span>/</span><a href="/forum/${encodeURIComponent(item.board_slug || '')}" data-link>${esc(item.board_name || 'Board')}</a><span>/</span><span>글</span></div>
    <div class="card pad mb-16">
      <h1 style="margin:0 0 10px;font-size:24px">${esc(item.title)}</h1>
      <div class="text-muted text-sm mb-16">${esc(item.username)} · ${fmtDate(item.created_at)} · ${item.views || 0} views · ${replies.length} replies</div>
      <div class="markdown">${renderRichContent(item.content)}</div>
      ${state.user && (state.user.id === item.user_id || state.user.role === 'admin')
        ? `<div class="mt-16"><button class="btn btn-sm btn-danger" data-action="delete-thread" data-id="${esc(item.id)}">글 삭제</button></div>` : ''}
    </div>
    <div class="card pad mb-16">
      <h3 style="margin-top:0">답글 (${replies.length})</h3>
      ${replies.map((r) => `
        <div class="reply-row" style="padding:12px 0;border-bottom:1px solid var(--border)">
          <div class="flex between center"><b>${esc(r.username)} <span class="text-muted text-sm">#${r.floor}</span></b>
            <span class="text-muted text-sm">${fmtDate(r.created_at)}</span></div>
          <div class="markdown" style="margin-top:6px">${renderRichContent(r.content)}</div>
          ${state.user && (state.user.id === r.user_id || state.user.role === 'admin')
            ? `<button class="btn btn-sm btn-danger mt-8" data-action="delete-reply" data-id="${esc(r.id)}">삭제</button>` : ''}
        </div>`).join('') || '<p class="text-muted">No replies yet — be the first to reply.</p>'}
    </div>
    ${state.user
      ? `<form data-form="thread-reply" class="card pad">
           <input type="hidden" name="thread_id" value="${esc(item.id)}">
           <h3 style="margin-top:0">답글 작성</h3>
           ${richEditorHtml({ name: 'content', value: '', draftKey: `reply-${item.id}`, placeholder: '답글을 작성해 보세요… 이미지를 붙여넣거나 드래그하면 자동으로 업로드됩니다', minHeight: 140 })}
           <div class="mt-16"><button class="btn btn-primary">답글 등록</button></div>
         </form>`
      : '<div class="card pad text-muted"><a href="/login" data-link style="color:var(--primary)">로그인</a>  후 답글을 달 수 있습니다.</div>'}`;
  shell(content, '/forum');
}

/* ---------- Arcade Games库(移植自Classic Arcade CollectionTopics) ---------- */

const ARCADE_DRIVE_ICONS = {
  tianyi: '☁', baidu: 'B', quark: 'Q', aliyun: 'A', lanzou: 'L', 123: '123', uc: 'UC',
};

function arcadeDriveIcon(d) {
  const icon = ARCADE_DRIVE_ICONS[d.key] || '◈';
  return `<span class="dl-logo dl-logo-${esc(String(d.key).replace(/[^a-z0-9]/gi, ''))}">${esc(icon)}</span>`;
}

// Games列表 / 筛选 / Search
async function arcadeHomePage() {
  const q = new URLSearchParams(location.search);
  const params = new URLSearchParams();
  if (q.get('q')) params.set('q', q.get('q'));
  if (q.get('category')) params.set('category', q.get('category'));
  if (q.get('platform')) params.set('platform', q.get('platform'));
  if (q.get('page')) params.set('page', q.get('page'));
  const [res, stats] = await Promise.all([
    api(`/arcade/games?${params.toString()}`),
    api('/arcade/stats').catch(() => ({ games: 0, downloads: 0 })),
  ]);
  const games = res.items || [];
  const categories = res.categories || [];
  const platforms = res.platforms || [];
  const cur = q.get('category') || '';
  const curPlat = q.get('platform') || '';
  const kw = q.get('q') || '';
  const page = Number(q.get('page') || 1);
  const pages = Math.max(1, Math.ceil((res.total || 0) / (res.limit || 12)));

  const chip = (label, value, key) => {
    const active = (key === 'category' ? cur : curPlat) === value;
    const u = new URLSearchParams();
    if (kw) u.set('q', kw);
    if (key === 'category') { if (curPlat) u.set('platform', curPlat); if (value) u.set('category', value); }
    else { if (cur) u.set('category', cur); if (value) u.set('platform', value); }
    return `<a href="/games?${u.toString()}" data-link class="chip ${active ? 'chip-active' : ''}">${esc(label)}</a>`;
  };

  const content = `
    <section class="arcade-hero">
      <div class="arcade-hero-grid"></div>
      <div class="arcade-hero-inner">
        <div class="arcade-eyebrow"><span class="dot"></span> ARCADE VAULT · Classic Arcade Collection</div>
        <h1>다운로드 가능한 클래식 아케이드 게임</h1>
        <p>킹 오브 파이터즈, 스트리트 파이터, 메탈슬러그 등 클래식 아케이드 게임을 모았습니다. 회원가입 후 로그인하면 다운로드 코드를 확인할 수 있습니다.</p>
        <div class="arcade-hero-stats">
          <div class="stat"><strong>${stats.games || 0}</strong><span>게임</span></div>
          <div class="stat"><strong>7</strong><span>다운로드 소스</span></div>
          <div class="stat"><strong>${stats.downloads || 0}</strong><span>총 다운로드</span></div>
        </div>
      </div>
    </section>
    <div class="arcade-toolbar">
      <form data-form="arcade-search" class="arcade-search">
        <input class="input" name="q" value="${esc(kw)}" placeholder="게임 제목 / 플랫폼으로 검색…">
        <button class="btn btn-primary" type="submit">검색</button>
      </form>
      <div class="arcade-filters">
        ${chip('전체', '', 'category')}
        ${categories.map((c) => chip(c, c, 'category')).join('')}
      </div>
      ${platforms.length ? `<div class="arcade-filters arcade-platforms">
        <span class="arcade-filter-label">Platform:</span>
        ${chip('모든 플랫폼', '', 'platform')}
        ${platforms.map((p) => chip(p, p, 'platform')).join('')}
      </div>` : ''}
    </div>
    <div class="arcade-game-grid">
      ${games.map(arcadeGameCard).join('') || empty('No games found', '다른 키워드나 카테고리를 시도해 보세요.')}
    </div>
    ${arcadePagination(pages, page, (p) => {
      const u = new URLSearchParams();
      if (kw) u.set('q', kw); if (cur) u.set('category', cur); if (curPlat) u.set('platform', curPlat);
      if (p > 1) u.set('page', String(p));
      return `/games?${u.toString()}`;
    })}`;
  shell(content, '/games');
}

function arcadeGameCard(g) {
  const score = g.rating_avg || g.rating || 0;
  const cover = g.cover
    ? `<img src="${esc(g.cover)}" alt="${esc(g.title)}" loading="lazy">`
    : `<div class="arcade-cover-ph"><span>${esc((g.category || 'ROM').slice(0, 6))}</span></div>`;
  return `
    <a href="/game/${encodeURIComponent(g.slug)}" data-link class="arcade-card">
      <div class="arcade-card-cover">
        ${cover}
        <span class="arcade-rating">★ ${Number(score).toFixed(1)}</span>
        ${g.points_price > 0 ? `<span class="arcade-lock-badge">💎 ${g.points_price} 포인트</span>` : ''}
        <span class="arcade-card-play">▶</span>
      </div>
      <div class="arcade-card-body">
        <h3>${esc(g.title)}</h3>
        <div class="arcade-card-meta">
          <span>${esc(g.platform || 'Arcade')}</span><span class="dot"></span>
          <span>${esc(g.year || 'Classic')}</span><span class="dot"></span>
          <span>${esc(g.players || '1P')}</span>
        </div>
      </div>
    </a>`;
}

function arcadePagination(pages, page, url) {
  if (pages <= 1) return '';
  let out = '<div class="pagination">';
  if (page > 1) out += `<a href="${esc(url(page - 1))}" data-link><button>이전</button></a>`;
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 1) {
      out += `<a href="${esc(url(p))}" data-link><button class="${p === page ? 'active' : ''}">${p}</button></a>`;
    }
  }
  if (page < pages) out += `<a href="${esc(url(page + 1))}" data-link><button>다음</button></a>`;
  return out + '</div>';
}

// Games详情:信息栏 / Screenshot画廊 / 다운로드 링크 / points / Rating / 反馈
async function arcadeGamePage(slug) {
  let res;
  try { res = await api(`/arcade/game/${encodeURIComponent(slug)}`); }
  catch (e) { shell(`<div class="empty"><h3>게임을 찾을 수 없습니다</h3><p>${esc(e.message)}</p><a href="/games" data-link class="btn btn-primary" style="margin-top:12px">게임 라이브러리로 돌아가기</a></div>`, '/games'); return; }
  const g = res.item;
  const screens = (g.screens || []).filter(Boolean);
  const coverHtml = g.cover
    ? `<img src="${esc(g.cover)}" alt="${esc(g.title)}">`
    : `<div class="arcade-cover-ph"><span>${esc((g.category || 'ROM').slice(0, 6))}</span></div>`;
  const infoRows = [
    ['버전 / 지역', g.version], ['파일 크기', g.size_text], ['출시 연도', g.year],
    ['에뮬레이터', g.emulator], ['플레이어 수', g.players], ['언어', g.language], ['플랫폼', g.platform],
  ].filter(([, v]) => v);

  const driveCards = g.drives.map((d) => {
    let codeBlock;
    if (!d.hasCode) {
      codeBlock = `<div class="dl-code dl-code-empty"><span class="dl-code-label">다운로드 코드</span><span class="dl-code-none">코드 없이 다운로드 가능</span></div>`;
    } else if (!g.unlocked) {
      codeBlock = g.points_price > 0
        ? `<div class="dl-code dl-code-points"><span class="dl-code-label">다운로드 코드</span>
             ${state.user
               ? `<button class="dl-reveal dl-buy-btn" data-action="arcade-unlock" data-id="${esc(g.id)}" data-price="${g.points_price}"><span>💎</span><span>${g.points_price} 포인트로 잠금 해제</span></button>`
               : `<a href="/login" data-link class="dl-reveal is-locked"><span>🔒</span><span>로그인 후 잠금 해제</span></a>`}
           </div>`
        : `<div class="dl-code dl-code-points"><span class="dl-code-label">다운로드 코드</span>
             ${state.user ? `<button class="dl-reveal" data-action="arcade-reveal"><span>👁</span><span>코드 보기</span></button>`
               : `<a href="/login" data-link class="dl-reveal is-locked"><span>🔒</span><span>로그인 후 확인</span></a>`}
             <code class="dl-code-text" data-code-text hidden></code>
           </div>`;
    } else {
      codeBlock = `<div class="dl-code"><span class="dl-code-label">다운로드 코드</span>
        <code class="dl-code-text">${esc(d.code)}</code>
        <button class="btn btn-sm" data-action="arcade-copy-code" data-code="${esc(d.code)}">복사</button>
      </div>`;
    }
    return `
      <div class="dl-card">
        <div class="dl-top">
          ${arcadeDriveIcon(d)}
          <div class="dl-name"><strong>${esc(d.label)}</strong><span>${esc(d.host)}</span></div>
        </div>
        ${codeBlock}
        <a class="dl-open" href="${esc(d.url)}" target="_blank" rel="noopener noreferrer nofollow" data-action="arcade-download" data-id="${esc(g.id)}" data-key="${esc(d.key)}">지금 다운로드 →</a>
      </div>`;
  }).join('');

  const ratingStars = [1, 2, 3, 4, 5].map((n) =>
    `<button class="rating-star ${n <= (g.my_rating || 0) ? 'is-active' : ''}" data-action="arcade-rate" data-id="${esc(g.id)}" data-score="${n}" title="${n} stars">★</button>`
  ).join('');

  const content = `
    <div class="breadcrumb"><a href="/games" data-link>게임 라이브러리</a><span>/</span><span>${esc(g.category || 'Arcade Games')}</span><span>/</span><span>${esc(g.title)}</span></div>
    <div class="arcade-detail">
      <div class="arcade-detail-main">
        <div class="arcade-detail-cover">${coverHtml}</div>
        <div class="arcade-detail-info">
          <div class="arcade-eyebrow"><span class="dot"></span> ${esc(g.platform || 'ARCADE')} · ${esc(g.category || 'Classic Games')}</div>
          <h1>${esc(g.title)}</h1>
          <div class="arcade-detail-score"><span>★ ${Number(g.rating_avg || g.rating || 0).toFixed(1)}</span><small>${g.rating_count || 0} ratings · ${g.views || 0} views</small></div>
          <div class="arcade-info-grid">
            ${infoRows.map(([k, v]) => `<div><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join('')}
          </div>
        </div>
      </div>
      <section class="arcade-section">
        <h2>게임 소개</h2>
        <div class="markdown">${renderMarkdown(g.description)}</div>
      </section>
      ${screens.length ? `<section class="arcade-section">
        <h2>스크린샷</h2>
        <div class="arcade-gallery">${screens.map((s) => `<a href="${esc(s)}" target="_blank" rel="noopener"><img src="${esc(s)}" alt="Screenshot" loading="lazy"></a>`).join('')}</div>
      </section>` : ''}
      ${g.video_url ? `<section class="arcade-section"><a href="${esc(g.video_url)}" target="_blank" rel="noopener" class="btn">▶ 플레이 영상 보기</a></section>` : ''}
      <section class="arcade-section">
        <div class="arcade-section-head"><h2>다운로드 링크</h2><span class="text-muted text-sm">총 ${g.drives.length}개 다운로드 옵션${g.dl_note ? ' · ' + esc(g.dl_note) : ''}</span></div>
        <div class="dl-grid">${driveCards || '<p class="text-muted">다운로드 링크가 없습니다</p>'}</div>
      </section>
      <section class="arcade-section">
        <h2>평점</h2>
        <div class="arcade-rate-box">
          <div class="rating-stars">${ratingStars}</div>
          <span class="text-muted text-sm">${state.user ? (g.my_rating ? `${g.my_rating}점을 주셨습니다 — 클릭하여 변경` : '별을 클릭해 평가해 주세요') : '<a href="/login" data-link style="color:var(--primary)">로그인</a>  후 이 게임을 평가할 수 있습니다'}</span>
        </div>
      </section>
      <section class="arcade-section">
        <h2>깨진 링크 신고</h2>
        <button class="btn btn-sm" data-action="arcade-report-form" data-id="${esc(g.id)}">깨진 링크 신고</button>
      </section>
    </div>`;
  shell(content, '/games');
}

async function arcadeUnlockedPage() {
  if (!state.user) { toast('먼저 로그인해 주세요', 'error'); location.href = '/login'; return; }
  const res = await api('/arcade/unlocked');
  const games = res.items || [];
  const content = `
    <div class="page-head"><h1>내가 잠금 해제한 게임</h1><p>이 게임들의 코드는 영구적으로 열려 있습니다</p></div>
    <div class="arcade-game-grid">${games.map(arcadeGameCard).join('') || empty('잠금 해제한 게임이 없습니다', '게임 라이브러리에서 마음에 드는 게임을 골라 보세요.')}</div>`;
  shell(content, '/unlocked');
}

/* ---------- Website Directory ---------- */

async function linksPage() {
  const res = await api('/links');
  const categories = res.items || [];
  const content = `
    <div class="page-head"><h1>사이트 모음</h1><p>A curated directory of quality websites — click to visit</p></div>
    ${categories.map((c) => `
      <section class="link-section">
        <h2 class="link-section-title"><span class="link-section-icon">${esc(c.icon || '🔗')}</span>${esc(c.name)}</h2>
        <div class="link-grid">
          ${(c.links || []).map((l) => `
            <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" class="card link-card" data-track="${esc(l.id)}">
              <span class="link-logo">${esc(l.icon || l.name.slice(0, 2))}</span>
              <span class="link-body"><b>${esc(l.name)}</b><small>${esc(l.description || '')}</small></span>
            </a>`).join('') || '<p class="text-muted">등록된 사이트가 없습니다</p>'}
        </div>
      </section>`).join('') || empty('카테고리가 없습니다')}`;
  shell(content, '/links');
}

/* ---------- pages ---------- */

async function homePage() {
  if (themeLayout() === 'magazine') return await magazineHomePage();
  const homePageNum = Math.max(1, Number(new URLSearchParams(location.search).get('page') || 1) || 1);
  const [postsRes, featuredRes, plansRes, side, gamesRes] = await Promise.all([
    api(`/posts?type=post&limit=8&page=${homePageNum}`),
    api('/posts?type=post&featured=1&limit=3'), api('/point-packages'), sidebarData(),
    (!featureOn('arcade') || state.settings.arcade_enabled === '0') ? Promise.resolve({ items: [] }) : api('/arcade/games?limit=4').catch(() => ({ items: [] })),
  ]);
  const featuredGames = gamesRes.items || [];
  const posts = postsRes.items || [];
  // FeaturedFeatured从全站挑选,与分页解耦;未设置Featured时回退到Latest 3 posts
  const featured = (featuredRes.items || []).length ? featuredRes.items.slice(0, 3) : posts.slice(0, 3);
  const rest = posts;
  const content = `
    <section class="hero">
      <canvas class="hero-canvas" aria-hidden="true"></canvas>
      <div class="hero-inner">
        <h1>${esc(state.settings.site_name || '테크 & 파이낸스 가이드')}</h1>
        <p>${esc(state.settings.site_desc || 'Cloudflare로 운영되는 블로그')}</p>
        <div class="hero-actions">
          <a href="/page/about" data-link class="hero-btn">읽기 시작</a>
          <a href="/recharge" data-link class="hero-btn ghost">포인트 구매</a>
        </div>
        <div class="hero-meta">
          <div><b>${postsRes.total || 0}</b>개 글</div>
          <div><b>${(plansRes.items || []).length}</b>개 포인트 패키지</div>
        </div>
      </div>
    </section>
    <div class="layout">
      <div>
        <section class="mb-24">
          <div class="section-title"><h2>추천 <span>글</span></h2><a href="/categories" data-link>카테고리 보기 →</a></div>
          <div class="post-grid three">${featured.map(postCard).join('') || empty('추천 콘텐츠가 없습니다')}</div>
        </section>
        <section id="latest">
          <div class="section-title"><h2>최신 <span>글</span></h2><a href="/search?q=" data-link>전체 보기 →</a></div>
          <div class="post-grid">${rest.map(postCard).join('') || empty('더 이상 글이 없습니다')}</div>
          ${pagination(postsRes.total, homePageNum, 8, '/')}
        </section>
        ${featuredGames.length ? `<section class="mt-24">
          <div class="section-title"><h2>인기 <span>게임</span></h2><a href="/games" data-link>게임 라이브러리 보기 →</a></div>
          <div class="arcade-game-grid">${featuredGames.map(arcadeGameCard).join('')}</div>
        </section>` : ''}
      </div>
      ${sidebar(side, { visitor: false })}
    </div>`;
  shell(content, '/');
}

async function archivePage(title, query, basePath, breadcrumb = '', catSlug = '') {
  const [res, side] = await Promise.all([api(`/posts?${query}`), sidebarData()]);
  const page = Number(new URLSearchParams(query).get('page') || 1);
  const mag = themeLayout() === 'magazine';
  // Categories页把英文 slug 换成中文Categories名(用侧栏已加载的Categories列表,无需额外请求)
  let crumbLabel = breadcrumb;
  if (catSlug) {
    const cat = (side.cats || []).find((c) => c.slug === catSlug);
    if (cat) crumbLabel = `카테고리: ${cat.name}`;
  }
  const crumb = breadcrumb ? `<a href="/" data-link>홈</a><span>/</span><span>${esc(crumbLabel)}</span>` : '';
  const content = `
    ${pageHeadMag('', `총 ${res.total || 0}개 글`, crumb)}
    <div class="${mag ? 'mag-layout mag-inner-layout' : 'layout'}">
      <div class="${mag ? 'mag-main' : ''}">
        <div class="${mag ? 'mag-row-list' : 'post-grid'}">${(res.items || []).map(listPostCard).join('') || empty('아직 콘텐츠가 없습니다', '다른 키워드나 카테고리를 시도해 보세요.')}</div>
        ${pagination(res.total, page, res.limit || 12, basePath)}
      </div>
      ${pageSidebar(side)}
    </div>`;
  shell(content, '/');
}

async function categoriesPage() {
  const [cats, side] = await Promise.all([api('/categories'), sidebarData()]);
  const mag = themeLayout() === 'magazine';
  const content = `
    ${pageHeadMag('', '', '<a href="/" data-link>홈</a><span>/</span><span>카테고리</span>')}
    <div class="${mag ? 'mag-layout mag-inner-layout' : 'layout'}">
      <div class="${mag ? 'mag-main' : ''}">
        <div class="post-grid three">
          ${(cats.items || []).map((c) => `
            <a href="/category/${encodeURIComponent(c.slug)}" data-link class="card pad" style="display:block">
              <h3 style="margin:0 0 6px">${esc(c.name)}</h3>
              <p class="text-muted text-sm" style="margin:0">${esc(c.description || '설명이 없습니다')}</p>
            </a>`).join('')}
        </div>
      </div>
      ${pageSidebar(side)}
    </div>`;
  shell(content, '/categories');
}

async function postPage(slug, opts = {}) {
  const query = opts.byId ? '?by_id=1' : '';
  const [res, side] = await Promise.all([
    api(`/posts/${encodeURIComponent(slug)}${query}`), sidebarData(),
  ]);
  // 旧 slug 命中重定向映射:前端 301 跳转到规范地址,避免重复Content与权重分散
  if (res.canonical_slug && res.canonical_slug !== slug) {
    // 规范地址跟随后台固定Link设置;用已返回的Articles对象生成
    const target = res.item ? postHref({ ...res.item, slug: res.canonical_slug }) : `/post/${encodeURIComponent(res.canonical_slug)}`;
    navigate(target, true);
    return;
  }
  const post = res.item;
  const comments = res.comments || [];
  const paywall = post.can_read ? '' : `
    <div class="paywall">
      <h3>유료 콘텐츠</h3>
      <p>이 글은 전체 내용을 보려면 ${Number(post.point_price ?? post.price) || 0} 포인트가 필요합니다. 포인트는 충전으로만 얻을 수 있습니다.</p>
      <button class="btn btn-accent" data-action="buy" data-type="post" data-id="${esc(post.id)}">${Number(post.point_price ?? post.price) || 0} 포인트로 구매</button>
    </div>`;
  const commentForm = state.user
    ? `<form data-form="comment" class="card pad mt-24">
        <input type="hidden" name="post_id" value="${esc(post.id)}">
        <div class="form-row"><label>댓글 남기기</label><textarea class="input" name="content" placeholder="의견을 남겨 주세요..."></textarea></div>
        <button class="btn btn-primary">댓글 등록</button>
      </form>`
    : `<div class="card pad mt-24 text-muted"><a href="/login" data-link style="color:var(--primary)">로그인</a>  후 토론에 참여할 수 있습니다.</div>`;
  const mag = themeLayout() === 'magazine';
  // Articles目录:从正文Title自动生成,插入正文上方
  const toc = buildToc(renderRichContent(post.content_md));
  const tocHtml = renderTocNav(toc.items);
  const crumb = `<a href="/" data-link>홈</a><span>/</span><a href="/category/${encodeURIComponent(post.category?.slug || 'tech')}" data-link>${esc(post.category?.name || '글')}</a><span>/</span><span>${esc(post.title)}</span>`;
  const content = `
    ${mag ? `<div class="mag-inner-head"><div class="breadcrumb">${crumb}</div></div>` : `<div class="breadcrumb">${crumb}</div>`}
    <div class="${mag ? 'mag-layout mag-inner-layout' : 'layout'}">
      <article class="card article mag-article">
        <h1 class="article-title">${esc(post.title)}${post.is_paid ? ` <span class="badge vip">${Number(post.point_price ?? post.price) || 0} 포인트</span>` : ''}</h1>
        <div class="article-meta">
          ${avatar(post.author, 'sm')}<b>${esc(post.author?.username || '익명')}</b>
          <span>${fmtDate(post.published_at || post.created_at)}</span>
          <span>${icons.eye} ${post.views || 0}회 조회</span>
          <span>${icons.heart} ${post.likes || 0}개 좋아요</span>
        </div>
        ${articleCover(post)}
        ${adsOn() && state.settings.adsense_slot_article_top ? `<div class="ad-zone ad-article-top">${adsenseUnit(state.settings.adsense_slot_article_top, 'auto')}</div>` : ''}
        <div class="markdown">${adsInjectInline(toc.html)}</div>
        ${paywall}
        ${adsOn() && (state.settings.adsense_slot_article_bottom || adsCustom('ads_custom_article')) ? `<div class="ad-zone ad-article-bottom">${adsenseUnit(state.settings.adsense_slot_article_bottom, 'auto')}${adsCustom('ads_custom_article')}</div>` : ''}
        <div class="article-actions">
          <button class="btn btn-sm" data-action="like" data-id="${esc(post.id)}">${icons.heart} ${post.likes || 0}개 좋아요</button>
          <button class="btn btn-sm" data-action="share">공유</button>
        </div>
        <section class="mt-24">
          <div class="section-title"><h2>댓글 <span style="color:var(--primary)">${comments.length}</span></h2></div>
          ${commentForm}
          <div class="mt-16">
            ${comments.map((c) => `
              <div class="comment-item">
                ${avatar(c, 'sm')}
                <div class="comment-main">
                  <div class="comment-head"><b>${esc(c.username)}</b><time>${fmtDate(c.created_at)}</time></div>
                  <p>${esc(c.content)}</p>
                </div>
              </div>`).join('') || empty('아직 댓글이 없습니다', '첫 댓글을 남겨 보세요.')}
          </div>
        </section>
      </article>
      ${pageSidebar(side, { tocHtml })}
    </div>`;
  // Articles页 SEO:优先用后台填写的 SEO 字段,正文图片取第一张作为 og:image
  const site = SEO_SITE();
  const seoTitle = post.seo_title || post.title;
  const seoDesc = post.seo_description || post.excerpt || '';
  const firstImg = (String(post.content_md || '').match(/(?:src="|!\[[^\]]*\]\()([^")\s]+)/) || [])[1] || '';
  const canonicalPath = postHref(post);
  state.seo = {
    title: seoTitle, description: seoDesc, keywords: post.seo_keywords || '',
    path: canonicalPath, type: 'article', image: firstImg,
    jsonLd: {
      '@context': 'https://schema.org', '@type': 'BlogPosting',
      headline: post.title, description: seoDesc,
      image: firstImg ? (site.url ? site.url + firstImg : firstImg) : undefined,
      datePublished: post.published_at || post.created_at,
      dateModified: post.updated_at || post.published_at,
      author: { '@type': 'Person', name: post.author?.username || '익명' },
      publisher: { '@type': 'Organization', name: site.name },
      mainEntityOfPage: { '@type': 'WebPage', '@id': site.url ? `${site.url}${canonicalPath}` : canonicalPath },
    },
  };
  shell(content, '/');
}

async function loadCaptcha() {
  try {
    const res = await api('/captcha');
    state.captcha = { id: res.id, svg: res.svg, question: res.question };
    const box = document.querySelector('.captcha-preview');
    if (box) box.innerHTML = res.svg;
  } catch (e) {
    const box = document.querySelector('.captcha-preview');
    if (box) box.textContent = '클릭하여 새로고침';
  }
}

function authPage(mode = 'login') {
  const regClosed = state.settings.allow_registration === '0';
  const isLogin = regClosed || mode === 'login';
  const wxError = new URLSearchParams(location.search).get('wx_error') || '';
  const content = `
    <div class="auth-wrap">
      <div class="card auth-card">
        <div class="auth-tabs">
          <button class="${isLogin ? 'active' : ''}" data-action="auth-tab" data-mode="login">로그인</button>
          ${regClosed ? '' : `<button class="${!isLogin ? 'active' : ''}" data-action="auth-tab" data-mode="register">회원가입</button>`}
        </div>
        <h2 style="margin:0 0 18px">${isLogin ? '다시 오신 것을 환영합니다' : '테크 & 파이낸스 가이드 가입'}</h2>
        <form data-form="${isLogin ? 'login' : 'register'}">
          <div class="form-row"><label>사용자 이름</label><input class="input" name="username" required placeholder="사용자 이름을 입력하세요"></div>
          ${!isLogin ? '<div class="form-row"><label>Email (선택)</label><input class="input" name="email" type="email" placeholder="name@example.com"></div>' : ''}
          <div class="form-row"><label>비밀번호</label><input class="input" name="password" type="password" required placeholder="최소 6자"></div>
          <div class="form-row"><label>보안 문자</label>
            <div class="captcha-row">
              <input class="input" name="captcha_code" required autocomplete="off" placeholder="정답을 입력하세요">
              <button type="button" class="captcha-preview" data-action="refresh-captcha" title="클릭하여 보안 문자 새로고침" aria-label="보안 문자 새로고침">${state.captcha.svg || '<span class="captcha-loading">불러오는 중…</span>'}</button>
            </div>
          </div>
          <button class="btn btn-primary btn-block">${isLogin ? '로그인' : '계정 만들기'}</button>
        </form>
        ${wxError ? `<p class="text-danger text-sm mt-16" style="text-align:center">${esc(wxError)}</p>` : ''}
        ${regClosed ? '<p class="text-muted text-sm mt-16" style="text-align:center">현재 회원가입이 중단되었습니다. 계정이 필요하시면 관리자에게 문의해 주세요.</p>' : ''}
        <!-- WeChat QR login is hidden in the English edition; the backend flow is kept for the admin. -->
      </div>
    </div>`;
  shell(content, '');
  loadCaptcha();
}

// Suggestions:G客按模板건의 제출,一起把本站变得更好
function suggestPage() {
  const categories = ['기능 요청', '콘텐츠 제안', '사용성 개선', '버그 신고', '기타'];
  const content = `
    <div class="suggest-wrap">
      <div class="suggest-hero">
        <h1>건의하기</h1>
        <p>사이트를 더 좋게 만드는 데 도움을 주세요. 여러분의 의견이 방향을 정합니다.</p>
      </div>
      <div class="suggest-grid">
        <form data-form="suggest" class="card pad suggest-form">
          <div class="suggest-form-title">건의 내용 작성</div>
          <div class="form-row"><label>건의 유형</label>
            <select class="input" name="category">${categories.map((c) => `<option value="${c}">${c}</option>`).join('')}</select>
          </div>
          <div class="form-row"><label>한 줄 제목</label><input class="input" name="title" required maxlength="120" placeholder="예: 글 북마크 기능을 추가해 주세요"></div>
          <div class="form-row"><label>상세 내용 <span class="text-muted text-sm">(아래 양식을 사용해 주세요. 최소 10자)</span></label>
            <textarea class="input" name="content" rows="9" required placeholder="[현재 상황] 지금 어떤 문제가 있나요?&#10;[원하는 결과] 어떻게 바뀌면 좋을까요?&#10;[제안] 어떻게 개선하면 좋을까요?&#10;[기타] 스크린샷, 링크 등 (선택)"></textarea>
          </div>
          <div class="grid-2">
            <div class="form-row"><label>이름 <span class="text-muted text-sm">(선택)</span></label><input class="input" name="nickname" maxlength="60" placeholder="${state.user ? esc(state.user.username) : '익명 방문자'}"></div>
            <div class="form-row"><label>연락처 <span class="text-muted text-sm">(선택, 후속 안내용)</span></label><input class="input" name="contact" maxlength="200" placeholder="이메일"></div>
          </div>
          <div class="form-row"><label>보안 문자</label>
            <div class="captcha-row">
              <input class="input" name="captcha_code" required autocomplete="off" placeholder="정답을 입력하세요">
              <button type="button" class="captcha-preview" data-action="refresh-captcha" title="클릭하여 보안 문자 새로고침" aria-label="보안 문자 새로고침">${state.captcha.svg || '<span class="captcha-loading">불러오는 중…</span>'}</button>
            </div>
          </div>
          <button class="btn btn-primary btn-block">건의 제출</button>
          <p class="text-muted text-sm suggest-tip">By submitting, you agree that we may use your suggestion to improve the site. We read every piece of feedback.</p>
        </form>
        <aside class="suggest-aside">
          <div class="card pad">
            <div class="suggest-form-title">작성 양식 안내</div>
            <ol class="suggest-guide">
              <li><b>현재 상황</b>: 겪고 있는 문제나 불편함을 설명해 주세요</li>
              <li><b>원하는 결과</b>: 기대하는 결과를 설명해 주세요</li>
              <li><b>제안</b>: 구체적인 개선 아이디어를 공유해 주세요 (선택)</li>
              <li><b>기타</b>: 스크린샷, 참고 링크 등 (선택)</li>
            </ol>
          </div>
          <div class="card pad">
            <div class="suggest-form-title">건의할 수 있는 내용</div>
            <ul class="suggest-guide">
              <li>새 기능: 이 사이트에 어떤 기능이 있으면 좋을까요?</li>
              <li>콘텐츠: 어떤 글과 주제를 보고 싶으신가요?</li>
              <li>사용 경험: 레이아웃, 색상, 사용성 개선</li>
              <li>문제: 버그나 깨져 보이는 부분</li>
            </ul>
          </div>
        </aside>
      </div>
    </div>`;
  shell(content, '');
  loadCaptcha();
}

async function userPage(tab = 'overview') {
  if (!state.user) { toast('먼저 로그인해 주세요', 'error'); navigate('/login'); return; }
  const data = await api('/users/me');
  const user = data.user;
  const tabs = [['overview', '개요'], ['profile', '프로필'], ['attachments', '내 파일'], ['orders', '내 주문'], ['points', '포인트 내역']];
  let panel = '';
  if (tab === 'overview') {
    panel = `
      <div class="stat-grid">
        <div class="card stat-card"><b>${user.points}</b><span>보유 포인트</span></div>
        <div class="card stat-card"><b>${money((data.orders || []).filter((o) => o.item_type === 'points' && o.status === 'paid').reduce((s, o) => s + Number(o.amount || 0), 0))}</b><span>총 충전 금액</span></div>
        <div class="card stat-card"><b>${(data.orders || []).filter((o) => o.item_type === 'post' && o.status === 'paid').length}</b><span>구매한 글</span></div>
        <div class="card stat-card"><b>${fmtDate(user.created_at)}</b><span>가입일</span></div>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">최근 주문</h3>
        ${(data.orders || []).slice(0, 5).map(orderRow).join('') || empty('주문 내역이 없습니다', '포인트를 충전하거나 스토어를 둘러보세요.')}
      </div>`;
  } else if (tab === 'profile') {
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">내 프로필 사진</h3>
        <div class="flex center gap-16" style="margin-bottom:14px">
          <div id="avatar-preview">${avatar(user, 'lg')}</div>
          <div>
            <label class="btn btn-sm btn-primary" style="cursor:pointer;display:inline-flex;align-items:center">
              이미지 업로드
              <input type="file" id="avatar-upload" accept="image/png,image/jpeg,image/gif,image/webp" style="display:none">
            </label>
            <div class="form-hint">PNG / JPG / GIF / WebP를 지원합니다. 2MB 이하의 정사각형 이미지가 가장 좋습니다. 업로드하면 자동 저장되어 내 파일에 추가됩니다.</div>
          </div>
        </div>
        <div class="form-hint" style="margin-bottom:8px">Or choose a default avatar (classic QQ style):</div>
        <div class="avatar-picker">
          ${DEFAULT_AVATARS.map((a) => `<button type="button" class="avatar-choice ${user.avatar === a.id ? 'selected' : ''}" data-action="pick-avatar" data-id="${a.id}" title="${a.name}" style="background:linear-gradient(135deg,${a.color1},${a.color2})">${a.emoji}</button>`).join('')}
        </div>
      </div>
      <form data-form="profile" class="card pad">
        <div class="form-row"><label>사용자 이름</label><input class="input" value="${esc(user.username)}" disabled></div>
        <div class="form-row"><label>이메일</label><input class="input" name="email" value="${esc(user.email)}"></div>
        <input type="hidden" name="avatar" id="avatar-field" value="${esc(user.avatar)}">
        <div class="form-row"><label>자기소개</label><textarea class="input" name="bio">${esc(user.bio)}</textarea></div>
        <button class="btn btn-primary">프로필 저장</button>
      </form>
      <form data-form="password" class="card pad mt-16">
        <h3 style="margin-top:0">비밀번호 변경</h3>
        <div class="form-row"><label>현재 비밀번호</label><input class="input" name="old_password" type="password" required placeholder="현재 비밀번호를 입력하세요"></div>
        <div class="form-row"><label>새 비밀번호</label><input class="input" name="new_password" type="password" required minlength="6" placeholder="최소 6자"></div>
        <div class="form-row"><label>새 비밀번호 확인</label><input class="input" name="confirm_password" type="password" required minlength="6" placeholder="새 비밀번호를 다시 입력하세요"></div>
        <button class="btn btn-primary">비밀번호 변경</button>
      </form>`;
  } else if (tab === 'attachments') {
    const attRes = await api('/attachments?limit=200');
    const items = attRes.items || [];
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">파일 업로드</h3>
        <label class="btn btn-primary" style="cursor:pointer;display:inline-flex;align-items:center">
          파일 선택
          <input type="file" id="attachment-upload" multiple style="display:none">
        </label>
        <div class="form-hint">이미지, 문서 등 일반 파일을 개당 2MB까지 지원합니다. 업로드 후 링크 복사, 프로필 사진 설정, 삭제가 가능합니다.</div>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">내 파일 (${items.length})</h3>
        ${attachmentTable(items, false)}
      </div>`;
  } else if (tab === 'orders') {
    panel = `<div class="card pad"><h3 style="margin-top:0">내 주문</h3>${(data.orders || []).map(orderRow).join('') || empty('주문 내역이 없습니다')}</div>`;
  } else {
    panel = `<div class="card pad mb-16">
      <div class="flex between center" style="flex-wrap:wrap;gap:10px">
        <div><h3 style="margin:0">포인트 내역</h3><div class="form-hint">현재 잔액: ${user.points} 포인트. 포인트는 충전으로만 얻을 수 있습니다.</div></div>
        <a href="/recharge" data-link class="btn btn-primary btn-sm">충전</a>
      </div>
    </div>
    <div class="card pad">
      <div class="table-wrap"><table><thead><tr><th>날짜</th><th>설명</th><th>points</th></tr></thead><tbody>
      ${(data.point_logs || []).map((l) => `<tr><td>${fmtDate(l.created_at)}</td><td>${esc(l.reason)}</td><td style="color:${l.change_value > 0 ? 'var(--success)' : 'var(--danger)'}">${l.change_value > 0 ? '+' : ''}${l.change_value}</td></tr>`).join('') || '<tr><td colspan="3" class="text-muted">기록이 없습니다</td></tr>'}
      </tbody></table></div></div>`;
  }
  const content = `
    <div class="page-head"><h1>내 계정</h1><p>Hello, ${esc(user.username)} ${vipBadge(user)}</p></div>
    <div class="user-layout">
      <aside class="card user-side">
        ${tabs.map(([key, label]) => `<a href="/user/${key}" data-link class="${tab === key ? 'active' : ''}">${label}</a>`).join('')}
      </aside>
      <div>${panel}</div>
    </div>`;
  shell(content, '');
}

function orderRow(order) {
  const statusMap = { pending: '<span class="badge pending">결제 대기</span>', paid: '<span class="badge paid">완료</span>', cancelled: '<span class="badge">취소됨</span>' };
  const typeLabel = order.item_type === 'points' ? '포인트 충전' : order.item_type === 'post' ? '포인트 구매' : '상품 주문';
  const amountText = order.payment_method === 'points'
    ? `${Number(order.amount) || 0} points`
    : money(order.amount);
  return `<div class="flex between center" style="padding:12px 0;border-bottom:1px solid var(--border);gap:12px;flex-wrap:wrap">
    <div><b>${esc(order.title)}</b><div class="text-muted text-sm">${typeLabel} · ${fmtDate(order.created_at)} · ${amountText}</div></div>
    <div class="flex center gap-8">${statusMap[order.status] || ''}
      ${order.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-action="pay" data-id="${esc(order.id)}">결제</button>` : ''}
    </div>
  </div>`;
}

async function rechargePage() {
  const [packagesRes, side] = await Promise.all([api('/point-packages'), sidebarData()]);
  const packages = packagesRes.items || [];
  let me = state.user;
  if (me) {
    try { me = (await api('/auth/me')).user || me; state.user = me; } catch { /* Use本地缓存 */ }
  }
  const content = `
    <div class="page-head"><h1>포인트 구매</h1><p>포인트를 충전해 사이트의 유료 글을 구매하세요</p></div>
    <div class="layout">
      <div>
        <div class="card pad mb-16">
          <div class="flex between center" style="flex-wrap:wrap;gap:12px">
            <div><b style="font-size:18px">현재 포인트: ${me?.points ?? 0}</b><div class="form-hint">포인트는 충전 패키지로만 얻을 수 있으며, 출석·글·댓글로는 지급되지 않습니다.</div></div>
            <a href="/user/points" data-link class="btn btn-sm">포인트 내역 보기</a>
          </div>
        </div>
        <div class="pricing-grid">
          ${packages.map((p, i) => {
            const total = (Number(p.points) || 0) + (Number(p.bonus) || 0);
            return `
            <div class="card price-card ${i === packages.length - 1 ? 'popular' : ''}">
              ${i === packages.length - 1 ? '<span class="badge">추천</span>' : ''}
              <h3>${esc(p.name)}</h3>
              <div class="price">${money(p.price)}<small> / ${total} points</small></div>
              <p class="text-muted text-sm">${esc(p.description || '')}</p>
              <ul>${String(p.features || '').split('|').filter(Boolean).map((f) => `<li>${esc(f)}</li>`).join('') || `<li>${total} 포인트 지급</li>`}</ul>
              <button class="btn btn-primary btn-block" data-action="buy" data-type="points" data-id="${esc(p.id)}">지금 충전하기</button>
            </div>`;
          }).join('') || empty('이용 가능한 포인트 패키지가 없습니다', '관리자 페이지에서 포인트 패키지를 먼저 추가해 주세요.')}
        </div>
      </div>
      ${pageSidebar(side)}
    </div>`;
  shell(content, '/recharge');
}

async function shopPage() {
  const [res, side] = await Promise.all([api('/products'), sidebarData()]);
  const content = `
    <div class="page-head"><h1>자료 스토어</h1><p>테마 소스 코드, 전자책 등 디지털 자료</p></div>
    <div class="layout">
      <div class="product-grid">
        ${(res.items || []).map((p) => `
          <article class="card product-card">
            <div class="cover ${esc(p.cover || 'cover-7')}"></div>
            <div class="product-info">
              <h3>${esc(p.name)}</h3>
              <p>${esc(p.description || '')}</p>
              <div class="flex between center">
                <span class="product-price">${money(p.price)}</span>
                <button class="btn btn-sm btn-accent" data-action="buy" data-type="product" data-id="${esc(p.id)}">구매</button>
              </div>
              <div class="text-muted text-sm mt-8">In stock: ${p.stock}</div>
            </div>
          </article>`).join('') || empty('스토어가 아직 비어 있습니다')}
      </div>
      ${pageSidebar(side)}
    </div>`;
  shell(content, '/shop');
}

function openAnnouncementEditor(ann = null) {
  const a = ann || {};
  openModal(`
    <div class="modal-head"><h3>${a.id ? '编辑公告' : '新建公告'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="announcement" style="padding:0">
      <input type="hidden" name="id" value="${esc(a.id || '')}">
      <div class="form-row"><label>公告标题</label><input class="input" name="title" required value="${esc(a.title || '')}" placeholder="例如：站点升级公告"></div>
      <div class="form-row"><label>公告内容</label><textarea class="input" name="content" required rows="6" placeholder="支持 HTML，例如 &lt;p&gt;公告正文&lt;/p&gt;">${esc(a.content || '')}</textarea><div class="form-hint">支持基础 HTML 标签（段落、链接、加粗等），弹窗内安全渲染。</div></div>
      <div class="form-row"><label>按钮文字（选填）</label><input class="input" name="link_text" value="${esc(a.link_text || '')}" placeholder="例如：查看详情"></div>
      <div class="form-row"><label>按钮链接（选填）</label><input class="input" name="link_url" value="${esc(a.link_url || '')}" placeholder="/page/about 或 https://..."></div>
      <div class="form-row"><label>显示位置</label><select class="input" name="display"><option value="login" ${a.display === 'login' ? 'selected' : ''}>登录后首页</option><option value="home" ${a.display === 'home' ? 'selected' : ''}>首页（含游客）</option><option value="all" ${a.display === 'all' ? 'selected' : ''}>全站所有页面</option></select></div>
      <div class="form-row"><label>展示频率</label><select class="input" name="frequency"><option value="always" ${a.frequency === 'always' ? 'selected' : ''}>每次访问</option><option value="daily" ${a.frequency === 'daily' ? 'selected' : ''}>每天一次</option><option value="once" ${a.frequency === 'once' ? 'selected' : ''}>仅一次</option></select><div class="form-hint">按浏览器本地记录去重。多条公告会依次排列，可逐条关闭。</div></div>
      <div class="form-row"><label>排序权重</label><input class="input" name="sort_order" type="number" value="${esc(a.sort_order ?? 0)}"><div class="form-hint">数值越大越靠前。</div></div>
      <div class="form-row"><label>状态</label><select class="input" name="status"><option value="active" ${a.status !== 'inactive' ? 'selected' : ''}>启用</option><option value="inactive" ${a.status === 'inactive' ? 'selected' : ''}>停用</option></select></div>
      <div class="mt-16"><button class="btn btn-primary">${a.id ? '保存修改' : '创建公告'}</button></div>
    </form>`);
}

function openCategoryEditor(cat = null) {
  const c = cat || {};
  openModal(`
    <div class="modal-head"><h3>${c.id ? '编辑分类' : '新增分类'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="category" style="padding:0">
      <input type="hidden" name="id" value="${esc(c.id || '')}">
      <div class="form-row"><label>分类名称</label><input class="input" name="name" required value="${esc(c.name || '')}" placeholder="例如：技术随笔"></div>
      <div class="form-row"><label>别名（Slug）</label><input class="input" name="slug" value="${esc(c.slug || '')}" placeholder="留空自动生成，英文小写"><div class="form-hint">用于分类页地址 /category/别名</div></div>
      <div class="form-row"><label>描述</label><textarea class="input" name="description" style="min-height:70px" placeholder="这个分类的简介">${esc(c.description || '')}</textarea></div>
      <div class="form-row"><label>排序</label><input class="input" name="sort_order" type="number" value="${esc(c.sort_order ?? 0)}"><div class="form-hint">数字越小越靠前，前台侧栏与分类页按此顺序显示；相同数字按名称排序。</div></div>
      <div class="mt-16"><button class="btn btn-primary">${c.id ? '保存修改' : '添加分类'}</button></div>
    </form>`);
}

function openPointPackageEditor(pkg = null) {
  const p = pkg || {};
  openModal(`
    <div class="modal-head"><h3>${p.id ? '编辑积分套餐' : '新增积分套餐'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="point-package" style="padding:0">
      <input type="hidden" name="id" value="${esc(p.id || '')}">
      <div class="form-row"><label>套餐名称</label><input class="input" name="name" required value="${esc(p.name || '')}" placeholder="例如：常用积分包"></div>
      <div class="form-row"><label>积分数量</label><input class="input" name="points" type="number" min="1" step="1" value="${esc(p.points ?? 100)}"></div>
      <div class="form-row"><label>赠送积分</label><input class="input" name="bonus" type="number" min="0" step="1" value="${esc(p.bonus ?? 0)}"></div>
      <div class="form-row"><label>售价（元）</label><input class="input" name="price" type="number" min="0" step="0.01" value="${esc(p.price ?? 9.9)}"></div>
      <div class="form-row"><label>排序</label><input class="input" name="sort_order" type="number" value="${esc(p.sort_order ?? 0)}"></div>
      <div class="form-row"><label>简介</label><input class="input" name="description" value="${esc(p.description || '')}" placeholder="一句话介绍"></div>
      <div class="form-row"><label>套餐说明</label><textarea class="input" name="features" style="min-height:80px" placeholder="每项一行，或用 | 分隔">${esc(String(p.features || '').split('|').join('\n'))}</textarea><div class="form-hint">每行一项，保存后自动以 | 连接。</div></div>
      <div class="form-row"><label>状态</label><select class="input" name="status"><option value="active" ${p.status !== 'disabled' ? 'selected' : ''}>启用</option><option value="disabled" ${p.status === 'disabled' ? 'selected' : ''}>停用</option></select></div>
      <div class="mt-16"><button class="btn btn-primary">${p.id ? '保存修改' : '添加套餐'}</button></div>
    </form>`);
}

function openThemeEditor(theme = null) {
  const t = theme || {};
  const tokens = t.tokens || {};
  const pv = t.preview || {};
  const features = Array.isArray(t.features) ? t.features : [];
  const colorFields = [
    ['primary', '主色'], ['accent', '强调色'], ['bg', '页面背景'], ['card', '卡片背景'],
    ['text', '正文颜色'], ['muted', '弱化文字'], ['border', '边框颜色'],
  ];
  openModal(`
    <div class="modal-head"><h3>${t.id ? '编辑主题' : '新建主题'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="theme-package" style="padding:0">
      <input type="hidden" name="id" value="${esc(t.id || '')}">
      <div class="grid-2">
        <div class="form-row"><label>主题名称</label><input class="input" name="name" required value="${esc(t.name || '')}" placeholder="例如：深空蓝"></div>
        <div class="form-row"><label>版本</label><input class="input" name="version" value="${esc(t.version || '1.0.0')}"></div>
      </div>
      <div class="grid-2">
        <div class="form-row"><label>作者</label><input class="input" name="author" value="${esc(t.author || '')}"></div>
        <div class="form-row"><label>标签（逗号分隔）</label><input class="input" name="tags" value="${esc((t.tags || []).join(','))}" placeholder="科技,深色,极简"></div>
      </div>
      <div class="form-row"><label>描述</label><input class="input" name="description" value="${esc(t.description || '')}" placeholder="一句话介绍主题风格"></div>
      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
      <p class="text-muted text-sm" style="margin-top:0"><b>主题能力包</b>（仅启用该主题时生效）</p>
      <div class="form-row"><label>随主题启用的功能</label>
        <div class="flex gap-8" style="flex-wrap:wrap">
          ${[['arcade', '街机游戏库'], ['announcements', '公告弹窗']].map(([k, label]) => `<label class="chip" style="cursor:pointer"><input type="checkbox" name="feature" value="${k}" ${features.includes(k) ? 'checked' : ''}> ${label}</label>`).join('')}
        </div>
        <div class="form-hint">未勾选的能力即使数据库里有数据也不会启用；Logo 与广告属于博客全局设置，不随主题开关变化。</div>
      </div>
      <div class="form-row"><label>首页布局</label>
        <select class="input" name="layout">
          <option value="default" ${(tokens.layout || 'default') === 'default' ? 'selected' : ''}>默认（卡片 + Hero 科技背景）</option>
          <option value="magazine" ${tokens.layout === 'magazine' ? 'selected' : ''}>杂志风（1 大 2 小头条 + 图文列表）</option>
        </select>
        <div class="form-hint">杂志风为图文密排布局，适合文章配图较多的站点；不影响文章页、后台与游戏库。</div>
      </div>
      <div class="form-row"><label>主题自带 Logo（可选默认值）</label>
        <textarea class="input mono" name="brand_logo" rows="3" placeholder="data URI 或图片地址；留空则使用内置 UE8 Logo">${esc(t.brand_logo || '')}</textarea>
        <div class="form-hint">仅当后台「博客设置 → 站点 Logo」留空时使用；后台一旦设置图片地址即覆盖此默认值。</div>
      </div>
      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
      <p class="text-muted text-sm" style="margin-top:0"><b>配色 Tokens</b>（留空则使用默认值）</p>
      <div class="grid-2">
        ${colorFields.map(([k, label]) => `<div class="form-row"><label>${label}</label><input class="input" name="tk_${k}" type="color" value="${esc(tokens[k] || '#5b5bd6')}"></div>`).join('')}
        <div class="form-row"><label>卡片圆角（px）</label><input class="input" name="tk_radius" type="number" min="0" max="48" value="${esc(tokens.radius ?? 16)}"></div>
      </div>
      <p class="form-hint">更多 token（success / warning / danger / cover_1…8 等）可通过上传主题包 JSON 完整设置。</p>
      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
      <p class="text-muted text-sm" style="margin-top:0"><b>预览色</b>（主题卡片展示用）</p>
      <div class="grid-2">
        <div class="form-row"><label>预览主色</label><input class="input" name="pv_primary" type="color" value="${esc(pv.primary || tokens.primary || '#5b5bd6')}"></div>
        <div class="form-row"><label>预览强调色</label><input class="input" name="pv_accent" type="color" value="${esc(pv.accent || tokens.accent || '#e05b8a')}"></div>
        <div class="form-row"><label>预览背景</label><input class="input" name="pv_bg" type="color" value="${esc(pv.bg || '#12151c')}"></div>
      </div>
      <div class="form-row"><label>自定义 CSS</label><textarea class="input mono" name="css" style="min-height:120px" placeholder="/* 追加到页面的自定义样式 */">${esc(t.css || '')}</textarea></div>
      <div class="mt-16"><button class="btn btn-primary">${t.id ? '保存修改' : '创建主题'}</button></div>
    </form>`);
}

function openPluginEditor(plugin = null) {
  const p = plugin || {};
  const hooks = Array.isArray(p.hooks) ? p.hooks : [];
  const hookOptions = ['init', 'render', 'home:render', 'post:render', 'user:render', 'admin:render'];
  openModal(`
    <div class="modal-head"><h3>${p.id ? '编辑插件' : '新建插件'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="plugin-package" style="padding:0">
      <input type="hidden" name="id" value="${esc(p.id || '')}">
      <div class="grid-2">
        <div class="form-row"><label>插件名称</label><input class="input" name="name" required value="${esc(p.name || '')}" placeholder="例如：文章页提示条"></div>
        <div class="form-row"><label>版本</label><input class="input" name="version" value="${esc(p.version || '1.0.0')}"></div>
      </div>
      <div class="grid-2">
        <div class="form-row"><label>作者</label><input class="input" name="author" value="${esc(p.author || '')}"></div>
        <div class="form-row"><label>标签（逗号分隔）</label><input class="input" name="tags" value="${esc((p.tags || []).join(','))}" placeholder="增强,文章页"></div>
      </div>
      <div class="form-row"><label>描述</label><input class="input" name="description" value="${esc(p.description || '')}"></div>
      <div class="form-row"><label>生命周期钩子（可多选）</label>
        <div class="hook-checks">
          ${hookOptions.map((h) => `<label class="hook-check"><input type="checkbox" name="hook" value="${h}" ${hooks.includes(h) ? 'checked' : ''}> <code>${h}</code></label>`).join('')}
        </div>
        <div class="form-hint">声明仅用于展示；实际监听由代码中 <code>Zb.on('钩子名', fn)</code> 决定。</div>
      </div>
      <div class="form-row"><label>JavaScript 代码</label><textarea class="input mono" name="code" style="min-height:180px" placeholder="Zb.on('render', ({ path }) => { ... });">${esc(p.code || '')}</textarea></div>
      <div class="form-row"><label>自定义 CSS</label><textarea class="input mono" name="css" style="min-height:90px" placeholder="/* 插件样式 */">${esc(p.css || '')}</textarea></div>
      <div class="grid-2">
        <div class="form-row"><label>排序</label><input class="input" name="sort_order" type="number" value="${esc(p.sort_order ?? 0)}"></div>
        <div class="form-row"><label>启用</label><select class="input" name="enabled"><option value="0" ${p.enabled ? '' : 'selected'}>停用</option><option value="1" ${p.enabled ? 'selected' : ''}>启用</option></select></div>
      </div>
      <div class="mt-16"><button class="btn btn-primary">${p.id ? '保存修改' : '创建插件'}</button></div>
    </form>`);
}

async function postEditorPage(type = 'post', id = '') {
  if (!state.user || state.user.role !== 'admin') {
    shell(`<div class="empty"><h3>无权访问</h3><p>只有管理员可以编辑文章或页面。</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">返回首页</a></div>`);
    return;
  }
  const [catsRes, tagsRes] = await Promise.all([api('/categories'), api('/tags')]);
  const cats = catsRes.items || [];
  const tags = tagsRes.items || [];
  let p = {};
  if (id) {
    const all = await api(`/posts?type=${type}&limit=50&include_drafts=1`);
    p = (all.items || []).find((x) => x.id === id) || {};
  }
  const isPage = type === 'page';
  const backHref = isPage ? '/admin/pages' : '/admin/posts';
  const coverOptions = ['cover-1','cover-2','cover-3','cover-4','cover-5','cover-6','cover-7','cover-8'];
  shell(`
    <div class="admin-layout">
      <aside class="card admin-side">${adminSideMenu(isPage ? 'pages' : 'posts')}</aside>
      <div>
      <form data-form="post" class="card pad editor-form" style="padding:24px">
        <input type="hidden" name="id" value="${esc(p.id || '')}">
        <input type="hidden" name="type" value="${type}">
        <div class="form-row"><label>标题</label><input class="input" name="title" required value="${esc(p.title || '')}"></div>
        <div class="form-row"><label>别名（Slug）</label><input class="input" name="slug" value="${esc(p.slug || '')}" placeholder="留空则根据标题自动生成"><div class="form-hint">用于文章/页面地址，如 /post/my-post；留空自动生成。</div></div>
        <div class="form-row"><label>摘要</label><textarea class="input" name="excerpt" style="min-height:60px">${esc(p.excerpt || '')}</textarea></div>
        <div class="form-row"><label>SEO 设置（留空则用标题 / 摘要自动填充）</label>
          <input class="input" name="seo_title" value="${esc(p.seo_title || '')}" placeholder="SEO 标题，留空用文章标题" style="margin-bottom:8px">
          <textarea class="input" name="seo_description" style="min-height:50px;margin-bottom:8px" placeholder="SEO 描述，留空用摘要">${esc(p.seo_description || '')}</textarea>
          <input class="input" name="seo_keywords" value="${esc(p.seo_keywords || '')}" placeholder="SEO 关键词，多个用英文逗号分隔">
          <div class="form-hint">用于页面 title / description / keywords 与社交分享卡片，利于搜索引擎收录。</div>
        </div>
        ${isPage ? '' : `<div class="form-row"><label>首页头条位</label><select class="input" name="hero_slot">
          <option value="0" ${(p.hero_slot || 0) == 0 ? 'selected' : ''}>不设</option>
          <option value="1" ${p.hero_slot == 1 ? 'selected' : ''}>1 - 左大图</option>
          <option value="2" ${p.hero_slot == 2 ? 'selected' : ''}>2 - 右上图</option>
          <option value="3" ${p.hero_slot == 3 ? 'selected' : ''}>3 - 右下图</option>
        </select><div class="form-hint">仅杂志风首页生效；也可在「后台 → 文章」列表直接设置。</div></div>`}
        <div class="form-row"><label>正文（所见即所得编辑）</label>
          ${richEditorHtml({ name: 'content_md', value: p.content_md || '', draftKey: p.id ? `post-${p.id}` : `post-new-${type}`, placeholder: '开始写作…可直接粘贴或拖拽图片，自动上传' })}
          <div class="form-hint">工具栏支持字体/颜色/对齐/列表/图片等；粘贴或拖拽图片会自动上传到附件库。点「MD」可切换源码编辑。</div>
        </div>
        <div class="form-row"><label>封面样式</label>
          <input type="hidden" name="cover" value="${esc(p.cover || 'cover-1')}">
          <div class="cover-picker" data-cover-picker>
            ${coverOptions.map((c, i) => {
              const n = i + 1;
              const g = coverGradient(n);
              const selected = (p.cover || 'cover-1') === c;
              return `<button type="button" class="cover-swatch ${selected ? 'active' : ''}" data-cover="${c}" title="${c}" style="background:${g.css}">
                <span class="cover-swatch-label">${n}</span><span class="cover-swatch-check">✓</span>
              </button>`;
            }).join('')}
          </div>
          <div class="form-hint">点击色块选择封面渐变，颜色可在「后台 → 主题 → 封面样式」中修改。</div>
        </div>
        ${isPage ? '' : `
        <div class="form-row"><label>分类</label><select class="input" name="category_id"><option value="">未分类</option>${cats.map((c) => `<option value="${esc(c.id)}" ${p.category_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
        <div class="form-row"><label>标签</label><div class="flex gap-8" style="flex-wrap:wrap">${tags.map((t) => `<label class="badge" style="cursor:pointer"><input type="checkbox" name="tag_ids" value="${esc(t.id)}" ${(p.tags || []).some((x) => x.id === t.id) ? 'checked' : ''}> ${esc(t.name)}</label>`).join('')}</div>
          <input class="input" name="new_tags" style="margin-top:10px" placeholder="输入新标签，多个用逗号分隔（保存时自动创建）">
          <div class="form-hint">可勾选上方已有标签，也可输入新标签名，用逗号分隔。</div>
        </div>`}
        <div class="form-row"><label>状态</label><select class="input" name="status"><option value="published" ${p.status === 'published' ? 'selected' : ''}>发布</option><option value="draft" ${p.status === 'draft' ? 'selected' : ''}>草稿</option></select></div>
        ${isPage ? '' : `
        <label class="text-sm"><input type="checkbox" name="is_featured" ${p.is_featured ? 'checked' : ''}> 设为首页头条精选（选中后显示在首页顶部头条区，与分页无关）</label>`}
        ${isPage ? '' : `
        <div class="form-row"><label>积分价格（0 表示免费）</label><input class="input" name="point_price" type="number" min="0" step="1" value="${esc(p.point_price ?? p.price ?? 0)}"><div class="form-hint">付费文章用积分购买，积分仅通过充值获得。</div></div>
        <label class="text-sm"><input type="checkbox" name="is_paid" ${p.is_paid ? 'checked' : ''}> 标记为付费内容</label>`}
        <div class="mt-16 flex gap-8"><button class="btn btn-primary">${p.id ? '保存修改' : '发布'}</button><a href="${backHref}" data-link class="btn">取消</a></div>
      </form>
      </div>
    </div>
  `);
}

async function threadEditorPage(boardSlug = '') {
  if (!state.user) {
    toast('请先登录', 'error'); navigate('/login'); return;
  }
  const res = await api('/forum/boards');
  const boards = res.items || [];
  shell(`
    <div class="editor-page">
      <div class="editor-page-head">
        <div>
          <h1 class="editor-title">发起新主题</h1>
          <p class="text-muted text-sm editor-subtitle">图片可直接粘贴或拖拽自动上传</p>
        </div>
        <a href="/forum" data-link class="btn">← 返回贴吧</a>
      </div>
      <form data-form="thread" class="card pad">
        <div class="form-row"><label>板块</label><select class="input" name="board_slug" required>
          ${boards.map((b) => `<option value="${esc(b.slug)}" ${b.slug === boardSlug ? 'selected' : ''}>${esc(b.icon || '')} ${esc(b.name)}</option>`).join('')}
        </select></div>
        <div class="form-row"><label>标题</label><input class="input" name="title" required maxlength="80" placeholder="给主题起个标题"><div class="form-hint">还可输入 <b data-title-count>80</b> 个字符</div></div>
        <div class="form-row"><label>内容（所见即所得编辑）</label>
          ${richEditorHtml({ name: 'content', value: '', draftKey: `thread-${boardSlug || 'new'}`, placeholder: '写下你想分享的内容…图片可直接粘贴/拖拽自动上传', minHeight: 260 })}
        </div>
        <div class="mt-16 flex gap-8"><button class="btn btn-primary">发布主题</button><a href="/forum" data-link class="btn">取消</a></div>
      </form>
    </div>
  `, '/forum');
}

const DEFAULT_HEADER_MENU = [
  { label: '홈', href: '/' }, { label: '카테고리', href: '/categories' },
  { label: '소프트웨어 리뷰', href: '/category/software-reviews' },
  { label: '소상공인', href: '/category/small-business' },
  { label: '금융', href: '/category/finance' },
  { label: '소개', href: '/page/about' },
];
const DEFAULT_FOOTER_MENU = [
  { label: '소개', href: '/page/about' },
  { label: '개인정보처리방침', href: '/page/privacy' },
  { label: '이용약관', href: '/page/terms' },
  { label: '문의', href: '/page/contact' },
  { label: '면책 고지', href: '/page/disclaimer' },
];
function getMenuSettings(key, defaults) {
  try {
    const raw = state.settings[key];
    if (!raw) return defaults;
    const items = JSON.parse(raw);
    return Array.isArray(items) && items.length ? items : defaults;
  } catch { return defaults; }
}
function menuLines(items) {
  return items.map((i) => `${i.label}|${i.href}`).join('\n');
}

/* ---------- 主题与插件管理：展示组件 ---------- */

function themeCard(t, active) {
  const pv = t.preview || {};
  const a = pv.primary || (t.tokens || {}).primary || '#5b5bd6';
  const b = pv.accent || (t.tokens || {}).accent || '#e05b8a';
  const bg = pv.bg || (t.tokens || {}).bg || '#12151c';
  const tags = (t.tags || []).map((x) => `<span class="chip">${esc(x)}</span>`).join('');
  const featureLabels = { arcade: '游戏库', announcements: '公告弹窗' };
  let featureBadges = (t.features || []).map((f) => `<span class="badge">${esc(featureLabels[f] || f)}</span>`).join('');
  if ((t.tokens || {}).layout === 'magazine') featureBadges += '<span class="badge">杂志布局</span>';
  return `
    <div class="theme-card ${active ? 'active' : ''}">
      <div class="theme-card-preview" style="background:linear-gradient(135deg,${esc(bg)},${esc(a)})">
        <span class="theme-card-dot" style="background:${esc(a)}"></span>
        <span class="theme-card-dot" style="background:${esc(b)}"></span>
        ${active ? '<span class="badge approved theme-active-badge">使用中</span>' : ''}
      </div>
      <div class="theme-card-body">
        <div class="flex between center"><b>${esc(t.name)}</b><span class="text-muted text-sm">v${esc(t.version || '1.0.0')}</span></div>
        <div class="text-muted text-sm">${esc(t.author || '匿名作者')}</div>
        <p class="text-muted text-sm" style="min-height:36px;margin:6px 0">${esc(t.description || '暂无描述')}</p>
        <div class="chip-row">${tags || '<span class="text-muted text-sm">无标签</span>'}</div>
        ${featureBadges ? `<div class="chip-row mt-8">${featureBadges}</div>` : ''}
        <div class="flex gap-8" style="margin-top:12px;flex-wrap:wrap">
          ${active ? '<button class="btn btn-sm" disabled>已启用</button>' : `<button class="btn btn-sm btn-primary" data-action="activate-theme" data-id="${esc(t.id)}">启用</button>`}
          <button class="btn btn-sm" data-action="edit-theme" data-id="${esc(t.id)}">编辑</button>
          <button class="btn btn-sm" data-action="export-theme" data-id="${esc(t.id)}">导出</button>
          ${t.builtin ? '' : `<button class="btn btn-sm btn-danger" data-action="delete-theme" data-id="${esc(t.id)}">删除</button>`}
        </div>
      </div>
    </div>`;
}

function themeTokenDocs() {
  return `
    <div class="card pad">
      <h3 style="margin-top:0">主题包字段与标签说明</h3>
      <p class="text-muted text-sm">主题包是一个 JSON 文件，可上传或在线编辑。下面列出 tokens 中可填写的字段、含义与示例值；<b>tags</b> 为自由标签（如「科技」「深色」「极简」），仅用于展示与检索。</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>字段 (tokens 键名)</th><th>说明</th><th>用途</th><th>示例值</th></tr></thead>
          <tbody>
            ${THEME_TOKEN_DOCS.map(([k, label, desc, ex]) => `<tr><td><code>${esc(k)}</code></td><td>${esc(label)}</td><td>${esc(desc)}</td><td><code>${esc(ex)}</code></td></tr>`).join('')}
          </tbody>
        </table>
      </div>
      <p class="form-hint" style="margin-top:12px">主题包结构：<code>{ "name", "version", "author", "description", "tags": [], "tokens": {}, "css": "", "preview": {} }</code>。自定义 CSS 会追加到页面，可覆盖任意样式。</p>
    </div>`;
}

function pluginRow(p) {
  const tags = (p.tags || []).map((x) => `<span class="chip">${esc(x)}</span>`).join('');
  const hooks = (p.hooks || []).map((x) => `<code>${esc(x)}</code>`).join(' ');
  return `
    <div class="plugin-row">
      <div class="plugin-row-main">
        <div class="flex between center" style="flex-wrap:wrap;gap:8px">
          <div><b>${esc(p.name)}</b> <span class="text-muted text-sm">v${esc(p.version || '1.0.0')}</span> ${p.enabled ? '<span class="badge approved">已启用</span>' : '<span class="badge">已停用</span>'}</div>
          <label class="switch" title="启用 / 停用">
            <input type="checkbox" data-toggle-plugin data-id="${esc(p.id)}" ${p.enabled ? 'checked' : ''}>
            <span class="switch-track"></span>
          </label>
        </div>
        <div class="text-muted text-sm">${esc(p.author || '匿名作者')} · ${esc(p.description || '暂无描述')}</div>
        <div class="chip-row" style="margin-top:6px">${tags}${hooks ? `<span class="text-muted text-sm">钩子：${hooks}</span>` : ''}</div>
      </div>
      <div class="flex gap-8" style="flex-wrap:wrap">
        <button class="btn btn-sm" data-action="edit-plugin" data-id="${esc(p.id)}">编辑</button>
        <button class="btn btn-sm" data-action="export-plugin" data-id="${esc(p.id)}">导出</button>
        ${p.builtin ? '' : `<button class="btn btn-sm btn-danger" data-action="delete-plugin" data-id="${esc(p.id)}">删除</button>`}
      </div>
    </div>`;
}

function pluginDocs() {
  const hooks = [
    ['init', '插件代码首次加载后执行一次'],
    ['render', '每次页面渲染完成后（data: { path, active }）'],
    ['home:render', '首页渲染后'],
    ['post:render', '文章详情页渲染后'],
    ['user:render', '会员中心渲染后'],
    ['admin:render', '管理后台渲染后'],
  ];
  const example = `// 在文章标题后追加一行提示
Zb.on('post:render', ({ path }) => {
  const title = Zb.q('.article-title');
  if (title) {
    const tip = document.createElement('div');
    tip.className = 'plugin-tip';
    tip.textContent = '本文由插件增强 · ' + path;
    title.after(tip);
  }
});`;
  return `
    <div class="card pad">
      <h3 style="margin-top:0">插件制作说明</h3>
      <p class="text-muted text-sm">插件包是一个 JSON 文件，包含元数据与 <code>code</code>（JavaScript）、<code>css</code>（样式）。上传并启用后，<code>code</code> 会在全局函数作用域执行，可用受控对象 <code>Zb</code> 注册生命周期钩子。</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>生命周期钩子</th><th>触发时机</th></tr></thead>
          <tbody>${hooks.map(([h, d]) => `<tr><td><code>Zb.on('${h}', fn)</code></td><td>${esc(d)}</td></tr>`).join('')}</tbody>
        </table>
      </div>
      <p class="form-hint" style="margin-top:12px"><b>Zb API：</b> <code>on</code> <code>api(path, options)</code> <code>toast</code> <code>navigate</code> <code>esc</code> <code>q(sel)</code> <code>qa(sel)</code> <code>getState()</code> <code>addCss(id, css)</code></p>
      <div class="plugin-code-example"><pre>${esc(example)}</pre></div>
      <p class="form-hint">插件包结构：<code>{ "name", "version", "author", "description", "tags": [], "hooks": [], "code": "", "css": "" }</code>。请仅使用可信插件——插件脚本在访客浏览器中运行。</p>
    </div>`;
}

/* ---------- 街机游戏编辑器 ---------- */
const ARCADE_DRIVE_FALLBACK = [
  { key: 'tianyi', label: '天翼云盘' }, { key: 'baidu', label: '百度网盘' },
  { key: 'quark', label: '夸克网盘' }, { key: 'aliyun', label: '阿里云盘' },
  { key: 'lanzou', label: '蓝奏云' }, { key: '123', label: '123云盘' }, { key: 'uc', label: 'UC网盘' },
];

function arcadeDriveDefs() {
  try {
    const v = JSON.parse(state.settings.arcade_drives || '');
    return Array.isArray(v) && v.length ? v : ARCADE_DRIVE_FALLBACK;
  } catch { return ARCADE_DRIVE_FALLBACK; }
}

function openArcadeGameEditor(g = null) {
  const isEdit = !!(g && g.id);
  const drives = arcadeDriveDefs();
  const dv = (g && g.drives) || [];
  const driveOf = (k) => dv.find((d) => d.key === k) || {};
  const screens = ((g && g.screens) || []).join('\n');
  openModal(`
    <div class="modal-head"><h3>${isEdit ? '编辑游戏' : '新增游戏'}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
    <form data-form="arcade-game" style="padding:0">
      <input type="hidden" name="id" value="${esc(g?.id || '')}">
      <div class="grid-2">
        <div class="form-row"><label>游戏名称 *</label><input class="input" name="title" required value="${esc(g?.title || '')}" placeholder="例如：拳皇 97"></div>
        <div class="form-row"><label>别名（Slug）</label><input class="input" name="slug" value="${esc(g?.slug || '')}" placeholder="留空自动生成"></div>
      </div>
      <div class="form-row"><label>摘要</label><input class="input" name="excerpt" value="${esc(g?.excerpt || '')}" placeholder="一句话介绍"></div>
      <div class="form-row"><label>游戏简介（支持 Markdown）</label><textarea class="input" name="description" rows="5">${esc(g?.description || '')}</textarea></div>
      <div class="grid-2">
        <div class="form-row"><label>分类</label><input class="input" name="category" value="${esc(g?.category || '')}" placeholder="格斗 / 动作 / 射击"></div>
        <div class="form-row"><label>机种</label><input class="input" name="platform" value="${esc(g?.platform || '')}" placeholder="MAME / CPS1 / NEOGEO"></div>
        <div class="form-row"><label>版本 / 区域</label><input class="input" name="version" value="${esc(g?.version || '')}" placeholder="日版 v1.0"></div>
        <div class="form-row"><label>文件大小</label><input class="input" name="size_text" value="${esc(g?.size_text || '')}" placeholder="36 MB"></div>
        <div class="form-row"><label>发行年份</label><input class="input" name="year" value="${esc(g?.year || '')}" placeholder="1997"></div>
        <div class="form-row"><label>模拟器 / 运行说明</label><input class="input" name="emulator" value="${esc(g?.emulator || '')}" placeholder="MAME 0.263 / FBA"></div>
        <div class="form-row"><label>支持人数</label><select class="input" name="players">${['1P','2P','3P','4P'].map((p) => `<option ${g?.players === p ? 'selected' : ''}>${p}</option>`).join('')}</select></div>
        <div class="form-row"><label>语言</label><select class="input" name="language">${['中文','英文','日文','多语言'].map((l) => `<option ${(g?.language || '中文') === l ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
        <div class="form-row"><label>推荐评分（0–10）</label><input class="input" name="rating" type="number" step="0.1" min="0" max="10" value="${esc(g?.rating ?? 0)}"></div>
        <div class="form-row"><label>积分解锁价格（0=免费）</label><input class="input" name="points_price" type="number" min="0" value="${g?.points_price ?? 0}"></div>
      </div>
      <div class="form-row"><label>封面图片地址（可用附件库图片）</label>
        <div class="flex gap-8" style="align-items:center">
          <input class="input" name="cover" value="${esc(g?.cover || '')}" placeholder="/api/attachments/file/... 或 https://...">
          <label class="btn btn-sm" style="cursor:pointer;margin:0;white-space:nowrap">上传封面<input type="file" id="arcade-cover-upload" accept="image/*" style="display:none"></label>
        </div>
      </div>
      <div class="form-row"><label>游戏截图地址（每行一个）</label><textarea class="input" name="screens" rows="3" placeholder="https://...">${esc((g?.screens || []).join('\n'))}</textarea></div>
      <div class="grid-2">
        <div class="form-row"><label>演示视频链接</label><input class="input" name="video_url" value="${esc(g?.video_url || '')}" placeholder="https://www.bilibili.com/video/BV..."></div>
        <div class="form-row"><label>排序权重（越大越靠前）</label><input class="input" name="sort_order" type="number" value="${g?.sort_order ?? 0}"></div>
      </div>
      <hr style="border:0;border-top:1px solid var(--border);margin:16px 0">
      <p class="text-muted text-sm" style="margin-top:0"><b>网盘下载</b>（填写链接与提取码；提取码留空表示无需提取码）</p>
      ${drives.map((d) => {
        const s = (g && g.drives) ? (g.drives.find((x) => x.key === d.key) || {}) : {};
        return `<div class="arcade-drive-row">
          <div class="arcade-drive-title">${esc(d.label)} <span class="text-muted text-sm">${esc(d.host || '')}</span></div>
          <div class="grid-2">
            <div class="form-row"><label>分享链接</label><input class="input" name="drive_url_${esc(d.key)}" value="${esc(s.url || '')}" placeholder="https://..."></div>
            <div class="form-row"><label>提取码</label><input class="input" name="drive_code_${esc(d.key)}" value="${esc(s.code || '')}" placeholder="留空表示无需提取码"></div>
          </div>
        </div>`;
      }).join('')}
      <div class="form-row"><label>下载说明</label><textarea class="input" name="dl_note" rows="2" placeholder="如：解压密码 xxx，推荐使用 MAME 运行">${esc(g?.dl_note || '')}</textarea></div>
      <div class="form-row"><label>状态</label><select class="input" name="status">
        <option value="published" ${(g?.status || 'published') === 'published' ? 'selected' : ''}>发布</option>
        <option value="draft" ${g?.status === 'draft' ? 'selected' : ''}>草稿</option>
      </select></div>
      <div class="mt-16"><button class="btn btn-primary">${isEdit ? '保存修改' : '创建游戏'}</button></div>
    </form>`);
}

const ADMIN_TABS = [
  ['overview', '仪表盘'], ['posts', '文章'], ['categories', '分类管理'], ['pages', '页面'], ['comments', '评论'],
  ['forum', '贴吧管理'], ['links', '网址管理'], ['announcements', '公告管理'], ['ads', '广告设置'],
  ['games', '游戏管理'], ['reports', '失效反馈'],
  ['points', '积分套餐'], ['payments', '支付设置'], ['menus', '菜单管理'], ['wechat', '微信公众号'], ['attachments', '附件管理'], ['theme', '主题'], ['plugins', '插件'], ['users', '用户'],
  ['ai-write', 'AI 写作'],
  ['backup', '备份恢复'], ['logs', '操作日志'], ['suggestions', '建言献策'], ['settings', '博客设置'],
];

// 主题未携带对应能力时，后台菜单也隐藏（广告设置属于博客全局设置，始终保留）
function visibleAdminTabs() {
  return ADMIN_TABS.filter(([key]) => {
    if (key === 'announcements') return featureOn('announcements');
    if (key === 'games' || key === 'reports') return featureOn('arcade');
    return true;
  });
}

/* 后台侧栏：WordPress 风格分组菜单（图标 + 紧凑 + 分组标题） */
const ai = (d) => `<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ADMIN_ICONS = {
  dash: ai('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  post: ai('<path d="M6 3h9l3 3v15H6z"/><path d="M15 3v4h3M9 11h6M9 15h6M9 18h4"/>'),
  page: ai('<path d="M5 3h10l4 4v14H5z"/><path d="M15 3v4h4M8 12h8M8 16h6"/>'),
  folder: ai('<path d="M3 6h7l2 2h9v11H3z"/>'),
  comment: ai('<path d="M4 4h16v12H9l-5 4z"/><path d="M8 9h8M8 12h5"/>'),
  image: ai('<rect x="3" y="4" width="18" height="16" rx="1"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m4 18 5-5 4 4 3-3 4 4"/>'),
  forum: ai('<path d="M4 4h16v11H8l-4 4z"/><path d="M8 9h8M8 12h5"/>'),
  flag: ai('<path d="M5 21V4m0 1h11l-2 4 2 4H5"/>'),
  idea: ai('<path d="M9 18h6m-5 3h4M12 2a7 7 0 0 0-4 12c1 1 1 2 1 3h6c0-1 0-2 1-3a7 7 0 0 0-4-12z"/>'),
  mega: ai('<path d="M3 10v4h4l8 5V5l-8 5z"/><path d="M19 9a4 4 0 0 1 0 6"/>'),
  brush: ai('<path d="M14 4l6 6-8 8-6-6z"/><path d="M6 12c-2 0-3 2-3 4 0 1 1 2 2 2 2 0 4-1 4-3"/>'),
  grid: ai('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  menu: ai('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  ads: ai('<circle cx="12" cy="12" r="9"/><path d="M15 9c-1-1-5-1-6 1s1 3 3 3 4 1 3 3-5 2-6 1M12 6v2m0 8v2"/>'),
  users: ai('<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3 3-5 6-5s6 2 6 5"/><path d="M16 5a3 3 0 0 1 0 6m2 9c0-2-1-4-3-5"/>'),
  star: ai('<path d="m12 3 3 6 6 1-4.5 4 1 6-5.5-3-5.5 3 1-6L3 10l6-1z"/>'),
  card: ai('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20"/>'),
  chat: ai('<path d="M12 4c5 0 9 3.5 9 8s-4 8-9 8c-1 0-2-.2-3-.5L5 21l1-4c-1.5-1.5-2-3-2-5 0-4.5 4-8 8-8z"/>'),
  link: ai('<path d="M10 14a4 4 0 0 0 6 .5l2-2a4 4 0 0 0-6-6l-1 1"/><path d="M14 10a4 4 0 0 0-6-.5l-2 2a4 4 0 0 0 6 6l1-1"/>'),
  game: ai('<path d="M7 8h10a5 5 0 0 1 5 5v2a3 3 0 0 1-5 2l-2-2H9l-2 2a3 3 0 0 1-5-2v-2a5 5 0 0 1 5-5z"/><path d="M7 12v3M5.5 13.5h3M16 12.5h.01M18.5 15h.01"/>'),
  backup: ai('<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>'),
  list: ai('<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>'),
  gear: ai('<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9l2.1 2.1m10 10 2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/>'),
};
const ADMIN_MENU = [
  { title: '概览', items: [['overview', '仪表盘', 'dash']] },
  { title: '内容', items: [['posts', '文章', 'post'], ['pages', '页面', 'page'], ['categories', '分类管理', 'folder'], ['comments', '评论', 'comment'], ['attachments', '附件管理', 'image']] },
  { title: '互动', items: [['forum', '贴吧管理', 'forum'], ['reports', '失效反馈', 'flag'], ['suggestions', '建言献策', 'idea'], ['announcements', '公告管理', 'mega']] },
  { title: '外观', items: [['theme', '主题', 'brush'], ['menus', '菜单管理', 'menu'], ['ads', '广告设置', 'ads'], ['plugins', '插件', 'grid']] },
  { title: '用户与资金', items: [['users', '用户', 'users'], ['points', '积分套餐', 'star'], ['payments', '支付设置', 'card']] },
  { title: '拓展', items: [['ai-write', 'AI 写作', 'idea'], ['wechat', '微信公众号', 'chat'], ['links', '网址管理', 'link'], ['games', '游戏管理', 'game']] },
  { title: '系统', items: [['backup', '备份恢复', 'backup'], ['logs', '操作日志', 'list'], ['settings', '博客设置', 'gear']] },
];

const ADMIN_GROUP_KEY = 'uebar-admin-groups';
function adminCollapsedGroups() {
  try {
    const v = JSON.parse(localStorage.getItem(ADMIN_GROUP_KEY) || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch (e) { return []; }
}
function saveAdminCollapsedGroups(list) {
  try { localStorage.setItem(ADMIN_GROUP_KEY, JSON.stringify(list)); } catch (e) { /* ignore */ }
}

function adminSideMenu(activeTab = '') {
  const visible = new Set(visibleAdminTabs().map(([k]) => k));
  const collapsed = new Set(adminCollapsedGroups());
  const chevron = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const linkHtml = ([k, label, ico]) => `<a href="/admin/${k}" data-link class="${activeTab === k ? 'active' : ''}">${ADMIN_ICONS[ico] || ADMIN_ICONS.dash}<span>${label}</span></a>`;
  const groups = ADMIN_MENU.map((g) => {
    const items = g.items.filter(([k]) => visible.has(k));
    if (!items.length) return '';
    // 「概览」组只有仪表盘一项：不显示分组标题，直接置顶展示菜单项
    if (g.title === '概览') return `<div class="admin-side-quick">${items.map(linkHtml).join('')}</div>`;
    const hasActive = items.some(([k]) => k === activeTab);
    // 当前所在分组始终展开，避免用户进入页面后看不到自己所在的菜单项
    const isCollapsed = hasActive ? false : collapsed.has(g.title);
    const title = esc(g.title);
    return `<div class="admin-side-group${isCollapsed ? ' collapsed' : ''}${hasActive ? ' has-active' : ''}">
      <button type="button" class="admin-side-group-title" data-action="toggle-admin-group" data-group="${title}" aria-expanded="${!isCollapsed}" title="点击折叠/展开">
        <span>${title}</span>${chevron}
      </button>
      <div class="admin-side-group-items">${items.map(linkHtml).join('')}</div>
    </div>`;
  }).join('');
  return groups;
}

function syncPostBulkBar() {
  const count = document.querySelectorAll('.post-row-check:checked').length;
  const label = document.getElementById('post-bulk-count');
  if (label) label.textContent = `已选 ${count} 篇`;
  document.querySelectorAll('#post-bulk-bar [data-action="bulk-post"]').forEach((btn) => {
    if (btn.dataset.op !== 'category') btn.disabled = count === 0;
  });
  const catSelect = document.getElementById('post-bulk-category');
  if (catSelect) catSelect.disabled = count === 0;
}

function fmtBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
  return (b / 1024 / 1024).toFixed(2) + ' MB';
}

/* ---------- 备份恢复面板 ---------- */
async function backupPanel() {
  let res;
  try { res = await api('/admin/backups'); }
  catch (e) { return `<div class="card pad">备份接口加载失败：${esc(e.message)}</div>`; }
  const items = res.items || [];
  return `
    <div class="card pad mb-16">
      <div class="flex between center mb-16" style="flex-wrap:wrap;gap:10px">
        <div>
          <h3 style="margin:0">备份与恢复</h3>
          <div class="form-hint">将全站数据（文章、分类、用户、订单、设置、主题等）打包成快照保存到服务器，可随时下载留档或一键恢复。恢复前会自动生成安全快照。</div>
        </div>
      </div>
      <form data-form="backup-create" class="grid-2" style="align-items:end">
        <div class="form-row" style="margin:0"><label>备份名称</label><input class="input" name="name" placeholder="留空自动生成，如：更新前备份" required></div>
        <div class="form-row" style="margin:0"><label>备注（选填）</label><input class="input" name="note" placeholder="这次备份的说明"></div>
        <div style="grid-column:1/-1;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-primary">创建备份</button>
          <label class="btn btn-sm" style="cursor:pointer;margin:0;display:inline-flex;align-items:center">
            从 JSON 文件恢复
            <input type="file" id="backup-import-file" accept="application/json,.json" style="display:none">
          </label>
          <span class="text-muted text-sm">导入会覆盖当前数据，操作前请确认已创建备份。</span>
        </div>
      </form>
    </div>
    <div class="card pad">
      <h3 style="margin-top:0">备份列表（${items.length}）</h3>
      ${items.length ? `<div class="table-wrap"><table>
        <thead><tr><th>名称</th><th>记录数</th><th>大小</th><th>创建人</th><th>时间</th><th>操作</th></tr></thead>
        <tbody>${items.map((b) => `<tr>
          <td><b>${esc(b.name)}</b>${b.note ? `<div class="text-muted text-sm">${esc(b.note)}</div>` : ''}</td>
          <td>${b.row_count} 条 / ${b.table_count} 表</td>
          <td>${fmtBytes(b.size)}</td>
          <td>${esc(b.created_by || '系统')}</td>
          <td class="text-muted text-sm">${esc(fmtDate(b.created_at))}</td>
          <td><div class="flex gap-8" style="flex-wrap:wrap">
            <button class="btn btn-sm" data-action="backup-download" data-id="${esc(b.id)}">下载</button>
            <button class="btn btn-sm" data-action="backup-restore" data-id="${esc(b.id)}" data-name="${esc(b.name)}">恢复</button>
            <button class="btn btn-sm" data-action="backup-delete" data-id="${esc(b.id)}">删除</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>` : empty('暂无备份', '点击上方「创建备份」生成第一份站点快照。')}
    </div>`;
}

/* ---------- 操作日志面板 ---------- */
async function logsPanel() {
  const q = new URLSearchParams(location.search);
  const page = Math.max(1, parseInt(q.get('page') || '1', 10) || 1);
  const pageSize = 20;
  const category = q.get('category') || '';
  const status = q.get('status') || '';
  const search = q.get('search') || '';
  const query = `/admin/logs?page=${page}&limit=${pageSize}${category ? `&category=${encodeURIComponent(category)}` : ''}${status ? `&status=${encodeURIComponent(status)}` : ''}${search ? `&search=${encodeURIComponent(search)}` : ''}`;
  let res, stats;
  try {
    [res, stats] = await Promise.all([api(query), api('/admin/logs/stats')]);
  } catch (e) {
    return `<div class="card pad">日志接口加载失败：${esc(e.message)}</div>`;
  }
  const items = res.items || [];
  const total = res.total || 0;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const cats = stats.byCategory || [];
  const catOptions = [['', '全部类型'], ...cats.map((c) => [c.category, c.category])];
  const pageHref = (p) => {
    const u = new URLSearchParams();
    u.set('page', String(p));
    if (category) u.set('category', category);
    if (status) u.set('status', status);
    if (search) u.set('search', search);
    return `/admin/logs?${u.toString()}`;
  };
  return `
    <div class="stat-grid mb-16">
      <div class="card stat-card"><b>${stats.total || 0}</b><span>日志总数</span></div>
      <div class="card stat-card"><b>${stats.today || 0}</b><span>今日操作</span></div>
      <div class="card stat-card"><b>${cats.length}</b><span>操作类型</span></div>
    </div>
    <div class="card pad mb-16">
      <div class="flex between center mb-16" style="flex-wrap:wrap;gap:10px">
        <div>
          <h3 style="margin:0">操作日志</h3>
          <div class="form-hint">记录登录、内容编辑、设置修改、备份恢复等关键操作，便于追溯。</div>
        </div>
        <button class="btn btn-sm" data-action="logs-clear">清空日志</button>
      </div>
      <form data-form="log-filter" class="flex gap-8" style="flex-wrap:wrap;align-items:flex-end">
        <div class="form-row" style="margin:0;min-width:140px"><label>类型</label>
          <select class="input" name="category">${catOptions.map(([val, label]) => `<option value="${esc(val)}" ${category === val ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>
        </div>
        <div class="form-row" style="margin:0;min-width:120px"><label>状态</label>
          <select class="input" name="status"><option value="">全部</option><option value="success" ${status === 'success' ? 'selected' : ''}>成功</option><option value="fail" ${status === 'fail' ? 'selected' : ''}>失败</option></select>
        </div>
        <div class="form-row" style="margin:0;min-width:160px"><label>搜索</label><input class="input" name="search" value="${esc(search)}" placeholder="用户/操作/目标"></div>
        <button class="btn btn-sm">筛选</button>
      </form>
    </div>
    <div class="card pad">
      <h3 style="margin-top:0">记录（${total}）</h3>
      ${items.length ? `<div class="table-wrap"><table>
        <thead><tr><th>时间</th><th>用户</th><th>类型</th><th>操作</th><th>目标</th><th>详情</th><th>状态</th></tr></thead>
        <tbody>${items.map((l) => `<tr>
          <td class="text-muted text-sm" style="white-space:nowrap">${esc(fmtDate(l.created_at))}</td>
          <td>${esc(l.username || '系统')}</td>
          <td><span class="badge">${esc(l.category || 'system')}</span></td>
          <td><b>${esc(l.action)}</b></td>
          <td style="max-width:180px;word-break:break-all">${esc(l.target || '-')}</td>
          <td class="text-muted text-sm" style="max-width:260px;word-break:break-all">${esc(l.detail || '-')}</td>
          <td>${l.status === 'fail' ? '<span class="badge pending">失败</span>' : '<span class="badge approved">成功</span>'}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : empty('暂无日志记录')}
      ${pages > 1 ? `<div class="flex between center mt-16" style="flex-wrap:wrap;gap:8px">
        <span class="text-muted text-sm">第 ${page} / ${pages} 页</span>
        <div class="flex gap-8">
          ${page > 1 ? `<a href="${pageHref(page - 1)}" data-link class="btn btn-sm">上一页</a>` : ''}
          ${page < pages ? `<a href="${pageHref(page + 1)}" data-link class="btn btn-sm">下一页</a>` : ''}
        </div>
      </div>` : ''}
    </div>`;
}

/* ---------- 建言献策管理面板 ---------- */
async function suggestionsPanel() {
  const q = new URLSearchParams(location.search);
  const status = q.get('status') || '';
  const search = q.get('search') || '';
  const query = `/admin/suggestions${status || search ? `?${status ? `status=${encodeURIComponent(status)}` : ''}${status && search ? '&' : ''}${search ? `search=${encodeURIComponent(search)}` : ''}` : ''}`;
  let res;
  try {
    res = await api(query);
  } catch (e) {
    return `<div class="card pad">建议列表加载失败：${esc(e.message)}</div>`;
  }
  const items = res.items || [];
  const statusMap = { pending: '待处理', reviewing: '处理中', adopted: '已采纳', closed: '已关闭' };
  const statusBadge = (s) => `<span class="badge ${s === 'adopted' ? 'approved' : s === 'pending' ? 'pending' : ''}">${esc(statusMap[s] || s)}</span>`;
  return `
    <div class="card pad mb-16">
      <form data-form="suggest-filter" class="flex gap-8" style="flex-wrap:wrap;align-items:flex-end">
        <div class="form-row" style="margin:0;min-width:140px"><label>状态</label>
          <select class="input" name="status"><option value="">全部</option>${Object.entries(statusMap).map(([v, l]) => `<option value="${v}" ${status === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
        </div>
        <div class="form-row" style="margin:0;min-width:200px"><label>搜索</label><input class="input" name="search" value="${esc(search)}" placeholder="标题 / 内容 / 昵称"></div>
        <button class="btn btn-sm">筛选</button>
        <a href="/suggest" data-link class="btn btn-sm" style="margin-left:auto">查看提交页面</a>
      </form>
    </div>
    <div class="card pad">
      <h3 style="margin-top:0">建议列表（${items.length}）</h3>
      ${items.length ? `<div class="table-wrap"><table>
        <thead><tr><th>时间</th><th>提交人</th><th>类型</th><th>标题</th><th>建议内容</th><th>联系方式</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>${items.map((s) => `<tr>
          <td class="text-muted text-sm" style="white-space:nowrap">${esc(fmtDate(s.created_at))}</td>
          <td>${esc(s.nickname || s.username || '匿名访客')}</td>
          <td><span class="badge">${esc(s.category)}</span></td>
          <td><b>${esc(s.title)}</b></td>
          <td class="text-muted text-sm" style="max-width:320px;word-break:break-all;white-space:pre-wrap">${esc(s.content)}</td>
          <td class="text-muted text-sm" style="max-width:140px;word-break:break-all">${esc(s.contact || '-')}</td>
          <td>${statusBadge(s.status)}</td>
          <td><div class="flex gap-8" style="flex-wrap:wrap">
            <button class="btn btn-sm" data-action="suggest-edit" data-id="${esc(s.id)}" data-status="${esc(s.status)}" data-note="${esc(s.admin_note || '')}" data-title="${esc(s.title)}">处理</button>
            <button class="btn btn-sm" data-action="suggest-delete" data-id="${esc(s.id)}">删除</button>
          </div></td>
        </tr>`).join('')}</tbody>
      </table></div>` : empty('暂无建议', '访客通过「建言献策」页面提交后会显示在这里。')}
    </div>`;
}

/* ---------- AI 写作通道（Meta Muse）后台面板 ---------- */
async function aiWritePanel(cats = []) {
  let cfg;
  try { cfg = (await api('/admin/muse/config')).config || {}; }
  catch (e) { cfg = {}; }
  const draft = state.aiDraft;
  const batch = state.aiBatch;
  const presets = cfg.presets || {};
  const curProvider = cfg.provider || 'zhipu';
  const imageModel = cfg.imageModel || '';
  const presetOptions = Object.entries(presets).map(([k, v]) => `<option value="${esc(k)}" ${curProvider === k ? 'selected' : ''}>${esc(v.label || k)}</option>`).join('');

  // 批量结果列表：每篇可勾选、展开编辑，失败项高亮提示
  const batchHtml = batch ? `
    <div class="card pad mb-16" id="muse-batch-result">
      <div class="flex between center mb-16">
        <h3 style="margin:0">批量生成结果</h3>
        <span class="badge ${batch.failed ? '' : 'approved'}">成功 ${batch.succeeded} / ${batch.total}${batch.failed ? ' · 失败 ' + batch.failed : ''}</span>
      </div>
      <p class="text-muted text-sm" style="margin-top:0">勾选需要发布的文章，展开可修改标题、摘要和正文。失败项不改变其他文章。</p>
      ${(batch.items || []).map((it) => `
        <details class="batch-item ${it.ok ? '' : 'batch-item-failed'}" ${it.ok ? 'open' : ''} style="border:1px solid var(--border);border-radius:8px;margin-bottom:8px;overflow:hidden">
          <summary style="cursor:pointer;padding:10px 12px;display:flex;align-items:center;gap:8px;background:var(--bg-soft,transparent)">
            ${it.ok ? `<input type="checkbox" data-batch-check="${it.index}" checked>` : '<span style="color:var(--danger)">✕</span>'}
            <b>${it.ok ? esc(it.article?.title || it.topic) : esc(it.topic)}</b>
            ${it.ok ? `<span class="text-muted text-sm" style="margin-left:auto">${esc(it.model || 'AI')}${it.images?.length ? ' · ' + it.images.length + ' 张配图' : ''}</span>` : '<span class="text-danger text-sm" style="margin-left:auto">生成失败</span>'}
          </summary>
          <div style="padding:12px">
            ${it.ok ? `
              <div class="form-row"><label>标题</label><input class="input" id="batch-title-${it.index}" value="${esc(it.article?.title || '')}"></div>
              <div class="form-row"><label>摘要</label><textarea class="input" id="batch-excerpt-${it.index}" style="min-height:56px">${esc(it.article?.excerpt || '')}</textarea></div>
              <div class="form-row"><label>正文（Markdown）</label><textarea class="input" id="batch-content-${it.index}" style="min-height:160px;font-family:monospace">${esc(it.article?.content_md || '')}</textarea></div>
            ` : `<p class="text-danger text-sm" style="margin:0">${esc(it.error || '未知错误')}</p>`}
          </div>
        </details>
      `).join('')}
      <div class="flex gap-8" style="flex-wrap:wrap;margin-top:12px">
        <button class="btn btn-primary" data-action="muse-bulk-publish" data-status="published">批量发布选中</button>
        <button class="btn" data-action="muse-bulk-publish" data-status="draft">选中存入草稿箱</button>
        <button class="btn" data-action="muse-bulk-clear">清空结果</button>
      </div>
    </div>` : '';
  return `
    <div class="card pad mb-16">
      <div class="flex between center mb-16"><h3 style="margin:0">AI 写作通道</h3><span class="badge ${cfg.mode === 'mock' ? '' : 'approved'}">${cfg.mode === 'mock' ? '模拟模式' : 'AI 已连接'}</span></div>
      <p class="text-muted text-sm" style="margin-top:0">自动生成文章草稿，可选自动配图。默认使用智谱 GLM（<b>glm-4.7-flash 永久免费</b>，国内直连），使用同一个 Key 即可调用免费生图模型配图。未填密钥时进入本地模拟模式，便于先跑通流程。</p>
      <form data-form="muse-config">
        <div class="form-row"><label>服务商预设</label>
          <select class="input" name="provider" data-muse-provider>
            ${presetOptions || '<option value="zhipu">智谱 GLM（国内免费）</option><option value="muse">Meta Muse</option><option value="custom">自定义</option>'}
          </select>
          <div class="form-hint">选预设会自动填好接口地址与模型，保存即可生效。选「自定义」后可手动填写下面两项。</div>
        </div>
        <div class="form-row"><label>API Key</label><input class="input" name="api_key" type="password" autocomplete="off" placeholder="${cfg.hasApiKey ? esc(cfg.apiKeyMasked) + '（留空保留原值）' : '智谱 Key：xxx.xxx，在 bigmodel.cn 控制台创建'}"><div class="form-hint">密钥保存在服务端，仅管理员可见，不会下发到前台。${cfg.hasApiKey ? '如需清除，勾选下方选项。' : ''}</div></div>
        ${cfg.hasApiKey ? '<div class="form-row"><label class="chip" style="cursor:pointer"><input type="checkbox" name="clear_api_key" value="1"> 清除已保存的密钥</label></div>' : ''}
        <div class="form-row"><label>接口地址（base_url）</label><input class="input" name="base_url" value="${esc(cfg.baseUrl || '')}" placeholder="https://open.bigmodel.cn/api/paas/v4"></div>
        <div class="form-row"><label>写作模型</label><input class="input" name="model" value="${esc(cfg.model || '')}" placeholder="glm-4.7-flash"><div class="form-hint">智谱免费模型 glm-4.7-flash 效果足够写博客；换成其他 OpenAI 兼容模型也可以。</div></div>
        <div class="form-row"><label>生图模型（选填）</label><input class="input" name="image_model" value="${esc(imageModel)}" placeholder="cogview-3-flash"><div class="form-hint">留空则用服务商默认。智谱 cogview-3-flash 免费；不需要配图可清空此项并把配图数量设为 0。</div></div>
        <div class="form-row"><label>运行模式</label><select class="input" name="mock"><option value="1" ${cfg.mock ? 'selected' : ''}>模拟模式（本地模板，不调用外部接口）</option><option value="0" ${!cfg.mock ? 'selected' : ''}>真实调用（使用 AI 接口）</option></select></div>
        <div class="flex gap-8" style="flex-wrap:wrap"><button class="btn btn-primary">保存配置</button><button type="button" class="btn" data-action="muse-test">测试连接</button></div>
      </form>
    </div>
    <div class="card pad mb-16">
      <h3 style="margin-top:0">生成文章</h3>
      <form data-form="muse-generate">
        <div class="form-row"><label>文章主题 <span class="text-danger">*</span></label><input class="input" name="topic" required placeholder="例如：如何做好个人知识管理"></div>
        <div class="form-row"><label>写作风格</label><select class="input" name="style">${['技术随笔', '生活碎记', '资源分享'].map((s) => `<option value="${s}">${s}</option>`).join('')}</select></div>
        <div class="form-row"><label>正文字数</label><input class="input" name="length" type="number" min="300" max="4000" step="100" value="900"></div>
        <div class="form-row"><label>自动配图数量</label><select class="input" name="image_count"><option value="0">不配图</option><option value="1">1 张</option><option value="2" selected>2 张</option><option value="3">3 张</option></select><div class="form-hint">生成后自动按主题生图并存入本站附件库，图片直接插入正文。需真实模式且配置了生图模型。</div></div>
        <div class="form-row"><label>关键词（选填）</label><input class="input" name="keywords" placeholder="多个关键词用逗号分隔"></div>
        <div class="form-row"><label>分类</label><select class="input" name="category_id"><option value="">不指定</option>${cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
        <button class="btn btn-primary">生成草稿</button>
      </form>
    </div>
    <div class="card pad mb-16">
      <div class="flex between center mb-16"><h3 style="margin:0">批量生成文章</h3><span class="badge">最多 10 篇</span></div>
      <p class="text-muted text-sm" style="margin-top:0">每行输入一个主题，一次生成多篇文章。各篇共用下面的风格/字数/配图/分类设置。生成后可在列表中逐篇修改再批量发布；单篇失败不影响其他篇。</p>
      <form data-form="muse-bulk">
        <div class="form-row"><label>文章主题列表 <span class="text-danger">*</span></label>
          <textarea class="input" name="topics" required style="min-height:150px;font-family:monospace" placeholder="如何做好个人知识管理&#10;我用过的十个效率工具&#10;从零开始学写作&#10;（每行一个主题，最多 10 个）"></textarea>
          <div class="form-hint" id="muse-topic-count">已输入 0 个主题</div>
        </div>
        <div class="form-row"><label>写作风格</label><select class="input" name="style">${['技术随笔', '生活碎记', '资源分享'].map((s) => `<option value="${s}">${s}</option>`).join('')}</select></div>
        <div class="form-row"><label>每篇正文字数</label><input class="input" name="length" type="number" min="300" max="4000" step="100" value="900"></div>
        <div class="form-row"><label>每篇配图数量</label><select class="input" name="image_count"><option value="0">不配图</option><option value="1">1 张</option><option value="2" selected>2 张</option><option value="3">3 张</option></select><div class="form-hint">批量配图耗时较长，建议设为 0 或 1 以加快速度。需真实模式且配置了生图模型。</div></div>
        <div class="form-row"><label>关键词（选填）</label><input class="input" name="keywords" placeholder="多个关键词用逗号分隔（会加到每篇）"></div>
        <div class="form-row"><label>分类</label><select class="input" name="category_id"><option value="">不指定</option>${cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></div>
        <button class="btn btn-primary" type="submit">批量生成</button>
      </form>
    </div>
    ${batchHtml}
    ${draft ? `
    <div class="card pad" id="muse-result">
      <div class="flex between center mb-16"><h3 style="margin:0">生成结果预览</h3><span class="badge ${draft.usedMock ? '' : 'approved'}">${draft.usedMock ? '模拟生成' : 'AI 生成'} · ${esc(draft.model || 'AI')}${draft.images?.length ? ' · ' + draft.images.length + ' 张配图' : ''}</span></div>
      <div class="form-row"><label>标题</label><input class="input" id="muse-title" value="${esc(draft.article.title || '')}"></div>
      <div class="form-row"><label>摘要</label><textarea class="input" id="muse-excerpt" style="min-height:60px">${esc(draft.article.excerpt || '')}</textarea></div>
      <div class="form-row"><label>正文（Markdown）</label><textarea class="input" id="muse-content" style="min-height:220px;font-family:monospace">${esc(draft.article.content_md || '')}</textarea></div>
      <div class="flex gap-8" style="flex-wrap:wrap">
        <button class="btn btn-primary" data-action="muse-publish" data-status="published">直接发布</button>
        <button class="btn" data-action="muse-publish" data-status="draft">存入草稿箱</button>
        <button class="btn" data-action="muse-clear">清空预览</button>
      </div>
    </div>` : ''}`;
}

async function adminPage(tab = 'overview') {
  if (!state.user || state.user.role !== 'admin') {
    toast('需要管理员权限', 'error');
    navigate('/login');
    return;
  }
  const tabs = visibleAdminTabs();
  if (![...tabs.map((t) => t[0]), 'orders'].includes(tab)) tab = 'overview';
  const [catsRes, tagsRes, settingsRes] = await Promise.all([api('/categories'), api('/tags'), api('/settings')]);
  const cats = catsRes.items || [];
  const tags = tagsRes.items || [];
  const v = settingsRes.settings || {};
  let panel = '';

  if (tab === 'overview') {
    const [s, orderRes] = await Promise.all([api('/admin/stats'), api('/orders')]);
    panel = `
      <div class="stat-grid">
        <div class="card stat-card"><b>${s.users}</b><span>用户数</span></div>
        <div class="card stat-card"><b>${s.posts}</b><span>内容总数</span></div>
        <div class="card stat-card"><b>${s.comments}</b><span>评论数</span></div>
        <div class="card stat-card"><b>${money(s.revenue)}</b><span>累计收入（沙箱）</span></div>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">快捷操作</h3>
        <div class="flex gap-8" style="flex-wrap:wrap">
          <button class="btn btn-primary" data-action="new-post">写文章</button>
          <button class="btn" data-action="new-page">新建页面</button>
          <a href="/admin/categories" data-link class="btn">分类管理</a>
          <a href="/admin/comments" data-link class="btn">审核评论（${s.pendingComments}）</a>
          <a href="/admin/orders" data-link class="btn">查看订单</a>
        </div>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">最近订单</h3>
        ${(orderRes.items || []).slice(0, 5).map((o) => `<div class="flex between center" style="padding:8px 0;border-bottom:1px solid var(--border)"><span>${esc(o.title)} · ${esc(o.username)}</span><span>${money(o.amount)} ${o.status === 'paid' ? '<span class="badge paid">已支付</span>' : '<span class="badge pending">待支付</span>'}</span></div>`).join('') || empty('暂无订单')}
      </div>`;
  } else if (tab === 'ai-write') {
    panel = await aiWritePanel(cats);
  } else if (tab === 'posts') {
    const [res, syncRes] = await Promise.all([api('/posts?type=post&limit=50&include_drafts=1'), api('/wechat/syncs')]);
    const wxSyncMap = Object.fromEntries((syncRes.items || []).map((x) => [x.post_id, x]));
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">文章</h3><div class="flex gap-8"><button class="btn btn-sm" data-action="migrate-slugs" title="把含中文的文章别名批量转成拼音英文，并建立旧链接跳转">别名转英文</button><button class="btn btn-sm btn-primary" data-action="new-post">写文章</button></div></div>
        <div class="bulk-toolbar" id="post-bulk-bar">
          <label class="bulk-all"><input type="checkbox" class="post-select-all"> 全选</label>
          <span class="bulk-count" id="post-bulk-count">已选 0 篇</span>
          <span class="bulk-sep"></span>
          <select class="input" id="post-bulk-category" style="width:auto;padding:4px 8px"><option value="">批量改分类…</option>${(catsRes.items || []).map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>
          <button class="btn btn-sm" data-action="bulk-post" data-op="category">应用分类</button>
          <button class="btn btn-sm" data-action="bulk-post" data-op="publish">批量发布</button>
          <button class="btn btn-sm" data-action="bulk-post" data-op="draft">转草稿</button>
          <button class="btn btn-sm" data-action="bulk-post" data-op="clear-hero">取消头条</button>
          <button class="btn btn-sm btn-danger" data-action="bulk-post" data-op="delete">批量删除</button>
        </div>
        <div class="table-wrap"><table><thead><tr><th style="width:36px"><input type="checkbox" class="post-select-all" aria-label="全选"></th><th>标题</th><th>分类</th><th>状态</th><th>头条位</th><th>公众号</th><th>浏览</th><th>操作</th></tr></thead><tbody>
        ${(res.items || []).map((p) => {
          const wx = wxSyncMap[p.id];
          const slot = Number(p.hero_slot) || 0;
          return `<tr>
          <td><input type="checkbox" class="post-row-check" value="${esc(p.id)}"></td>
          <td>${esc(p.title)}</td><td>${esc(p.category?.name || '-')}</td>
          <td>${p.status === 'published' ? '<span class="badge approved">已发布</span>' : '<span class="badge">草稿</span>'}</td>
          <td><select class="input hero-slot-select" data-action="hero-slot" data-id="${esc(p.id)}" title="首页头条位置" style="width:auto;padding:4px 8px">
            <option value="0" ${slot === 0 ? 'selected' : ''}>不设</option>
            <option value="1" ${slot === 1 ? 'selected' : ''}>左大图</option>
            <option value="2" ${slot === 2 ? 'selected' : ''}>右上图</option>
            <option value="3" ${slot === 3 ? 'selected' : ''}>右下图</option>
          </select></td>
          <td>${wx?.status === 'success' ? '<span class="badge approved">已同步</span>' : (wx?.status === 'failed' ? `<span class="badge" title="${esc(wx.error)}">同步失败</span>` : '<span class="text-muted">-</span>')}</td>
          <td>${p.views}</td>
          <td class="flex gap-8"><button class="btn btn-sm" data-action="wechat-sync" data-id="${esc(p.id)}">同步公众号</button><button class="btn btn-sm" data-action="edit-post" data-id="${esc(p.id)}">编辑</button><button class="btn btn-sm btn-danger" data-action="delete-post" data-id="${esc(p.id)}">删除</button></td>
        </tr>`;
        }).join('') || '<tr><td colspan="8" class="text-muted">暂无文章</td></tr>'}
        </tbody></table></div>
      </div>
      <p class="text-muted text-sm">头条位用于杂志风首页：左大图 1 篇、右侧 2 篇；同一位置自动互斥（设定后其它文章该位会清空）。分类与标签请前往「分类管理」维护；同步公众号前请先在「微信公众号」完成凭证配置。</p>`;
  } else if (tab === 'categories') {
    const catRes = await api('/categories');
    const catItems = catRes.items || [];
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">分类管理</h3><button class="btn btn-sm btn-primary" data-action="new-category">+ 新增分类</button></div>
        <p class="text-muted text-sm" style="margin-top:0">分类用于归类文章，会显示在文章卡片与侧栏中。用「排序」数字或上移/下移按钮调整前台显示顺序。</p>
        <div class="table-wrap"><table><thead><tr><th style="width:56px">排序</th><th>分类名称</th><th>别名</th><th>描述</th><th>操作</th></tr></thead><tbody>
        ${catItems.map((c, i) => `<tr>
          <td class="text-muted">${Number(c.sort_order) || 0}</td>
          <td><b>${esc(c.name)}</b></td><td><span class="text-muted">/${esc(c.slug)}</span></td><td>${esc(c.description || '-')}</td>
          <td class="flex gap-8">
            <button class="btn btn-sm" data-action="move-category" data-id="${esc(c.id)}" data-dir="up" ${i === 0 ? 'disabled title="已是第一个"' : 'title="上移"'}>↑</button>
            <button class="btn btn-sm" data-action="move-category" data-id="${esc(c.id)}" data-dir="down" ${i === catItems.length - 1 ? 'disabled title="已是最后一个"' : 'title="下移"'}>↓</button>
            <button class="btn btn-sm" data-action="edit-category" data-id="${esc(c.id)}">编辑</button><button class="btn btn-sm btn-danger" data-action="delete-category" data-id="${esc(c.id)}">删除</button>
          </td>
        </tr>`).join('') || '<tr><td colspan="5" class="text-muted">暂无分类</td></tr>'}
        </tbody></table></div>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">标签管理</h3>
        <form data-form="tag" class="flex gap-8 mb-16"><input class="input" name="name" placeholder="标签名称" required><button class="btn">添加标签</button></form>
        <div class="tag-cloud">${tags.map((t) => `<span class="tag">#${esc(t.name)}</span>`).join('') || '<span class="text-muted">暂无标签</span>'}</div>
      </div>`;
  } else if (tab === 'pages') {
    const res = await api('/posts?type=page&limit=50&include_drafts=1');
    panel = `<div class="card pad">
      <div class="flex between center mb-16"><h3 style="margin:0">页面</h3><button class="btn btn-sm btn-primary" data-action="new-page">新建页面</button></div>
      <p class="text-muted text-sm">页面用于展示「关于我们」「联系我们」等固定内容，前台地址格式为 /page/别名。</p>
      <div class="table-wrap"><table><thead><tr><th>标题</th><th>别名</th><th>状态</th><th>操作</th></tr></thead><tbody>
      ${(res.items || []).map((p) => `<tr>
        <td>${esc(p.title)}</td><td><a href="/page/${encodeURIComponent(p.slug)}" data-link style="color:var(--primary)">/${esc(p.slug)}</a></td>
        <td>${p.status === 'published' ? '<span class="badge approved">已发布</span>' : '<span class="badge">草稿</span>'}</td>
        <td class="flex gap-8"><button class="btn btn-sm" data-action="edit-page" data-id="${esc(p.id)}">编辑</button><button class="btn btn-sm btn-danger" data-action="delete-page" data-id="${esc(p.id)}">删除</button></td>
      </tr>`).join('') || '<tr><td colspan="4" class="text-muted">暂无页面</td></tr>'}
      </tbody></table></div></div>`;
  } else if (tab === 'comments') {
    const res = await api('/comments');
    panel = `<div class="card pad"><h3 style="margin-top:0">评论管理</h3>
      ${(res.items || []).map((c) => `<div class="flex between center" style="padding:12px 0;border-bottom:1px solid var(--border);gap:12px;flex-wrap:wrap">
        <div><b>${esc(c.username)}</b> <span class="text-muted text-sm">${fmtDate(c.created_at)}</span><div>${esc(c.content)}</div></div>
        <div class="flex gap-8"><button class="btn btn-sm" data-action="approve-comment" data-id="${esc(c.id)}">通过</button><button class="btn btn-sm btn-danger" data-action="delete-comment" data-id="${esc(c.id)}">删除</button></div>
      </div>`).join('') || empty('暂无评论')}</div>`;
  } else if (tab === 'theme') {
    const themesRes = await api('/themes');
    const themes = themesRes.items || [];
    const activeId = themesRes.active_id || '';
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-8" style="flex-wrap:wrap;gap:8px">
          <div><h3 style="margin:0">主题管理</h3><p class="text-muted text-sm" style="margin:4px 0 0">上传主题包或在线新建，点击「启用」即可全站生效，无需改代码。</p></div>
          <div class="flex gap-8">
            <button class="btn btn-sm" data-action="import-theme">上传主题包 (.json)</button>
            <button class="btn btn-sm btn-primary" data-action="new-theme">+ 新建主题</button>
          </div>
        </div>
        <input type="file" id="theme-upload" accept=".json,application/json" style="display:none">
        <div class="theme-grid">
          ${themes.map((t) => themeCard(t, t.id === activeId)).join('') || '<p class="text-muted">暂无主题，点击「新建主题」或上传主题包。</p>'}
        </div>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">快速配色（无主题包时生效）</h3>
        <p class="text-muted text-sm">当没有启用主题包时，以下配色直接作用于站点；启用主题包后以主题包为准。</p>
        <form data-form="theme" class="grid-2">
          <div class="form-row"><label>主色调</label><input class="input" name="theme_primary" type="color" value="${esc(v.theme_primary || '#5b5bd6')}"></div>
          <div class="form-row"><label>强调色</label><input class="input" name="theme_accent" type="color" value="${esc(v.theme_accent || '#e05b8a')}"></div>
          <div class="form-row"><label>卡片圆角（px）</label><input class="input" name="theme_radius" type="number" min="0" max="32" value="${esc(v.theme_radius || '16')}"></div>
          <div class="form-row" style="grid-column:1/-1"><button class="btn btn-primary">保存快速配色</button></div>
        </form>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">封面样式</h3>
        <p class="text-muted text-sm">设置 8 组封面渐变色，文章/页面发表时可直观选择。修改后全站封面立即更新。</p>
        <form data-form="cover-colors">
          <div class="cover-color-grid">
            ${COVER_DEFAULTS.map((def, i) => {
              const n = i + 1;
              const g = coverGradient(n);
              return `<div class="cover-color-item">
                <div class="cover-color-preview" style="background:${g.css}"><span>封面 ${n}</span></div>
                <div class="cover-color-inputs">
                  <label>起始 <input type="color" name="cover_${n}_a" value="${esc(g.a)}" data-cover-pair="${n}"></label>
                  <label>结束 <input type="color" name="cover_${n}_b" value="${esc(g.b)}" data-cover-pair="${n}"></label>
                </div>
              </div>`;
            }).join('')}
          </div>
          <div class="form-row" style="margin-top:16px"><button class="btn btn-primary">保存封面样式</button></div>
        </form>
      </div>
      ${themeTokenDocs()}`;
  } else if (tab === 'plugins') {
    const pluginsRes = await api('/plugins?admin=1');
    const plugins = pluginsRes.items || [];
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-8" style="flex-wrap:wrap;gap:8px">
          <div><h3 style="margin:0">插件管理</h3><p class="text-muted text-sm" style="margin:4px 0 0">上传自定义插件（JS + CSS），开启后自动注入全站。插件本质是浏览器端脚本，仅安装可信来源。</p></div>
          <div class="flex gap-8">
            <button class="btn btn-sm" data-action="import-plugin">上传插件包 (.json)</button>
            <button class="btn btn-sm btn-primary" data-action="new-plugin">+ 新建插件</button>
          </div>
        </div>
        <input type="file" id="plugin-upload" accept=".json,application/json" style="display:none">
        <div class="plugin-list">
          ${plugins.map((p) => pluginRow(p)).join('') || '<p class="text-muted">暂无插件，点击「新建插件」或上传插件包。</p>'}
        </div>
        ${pluginErrors.length ? `<div class="form-hint" style="color:var(--danger);margin-top:12px">最近运行异常：${esc(pluginErrors.join('；'))}</div>` : ''}
      </div>
      ${pluginDocs()}`;
  } else if (tab === 'users') {
    const res = await api('/users');
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">添加用户</h3>
        <form data-form="user" class="flex gap-8" style="flex-wrap:wrap">
          <input class="input" name="username" placeholder="用户名" required style="flex:1;min-width:150px">
          <input class="input" name="email" placeholder="邮箱" style="flex:1;min-width:150px">
          <input class="input" name="password" placeholder="密码（至少 6 位）" required style="flex:1;min-width:150px">
          <select class="input" name="role" style="width:100px"><option value="user">普通用户</option><option value="admin">管理员</option></select>
          <button class="btn btn-primary">添加</button>
        </form>
        <div class="form-hint">即使关闭前台注册，管理员仍可在此添加用户。</div>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">用户列表</h3>
        <div class="table-wrap"><table><thead><tr><th>用户名</th><th>邮箱</th><th>积分</th><th>角色 / 状态</th></tr></thead><tbody>
        ${(res.items || []).map((u) => `<tr>
          <td>${esc(u.username)}</td><td>${esc(u.email || '-')}</td><td>${u.points}</td>
          <td><form data-form="user-update" class="flex gap-8" style="flex-wrap:wrap">
            <input type="hidden" name="id" value="${esc(u.id)}">
            <select class="input" name="role" style="width:95px"><option value="user" ${u.role === 'user' ? 'selected' : ''}>用户</option><option value="admin" ${u.role === 'admin' ? 'selected' : ''}>管理员</option></select>
            <select class="input" name="status" style="width:90px"><option value="active" ${u.status === 'active' ? 'selected' : ''}>正常</option><option value="disabled" ${u.status === 'disabled' ? 'selected' : ''}>禁用</option></select>
            <button class="btn btn-sm">保存</button>
          </form></td>
        </tr>`).join('')}
        </tbody></table></div>
      </div>`;
  } else if (tab === 'points') {
    const res = await api('/point-packages?admin=1');
    const packages = res.items || [];
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">积分套餐</h3>
        <div class="form-hint">积分只能通过充值兑换获得。用户付款后，套餐积分与赠送积分自动到账；付费文章使用积分购买。</div>
      </div>
      <div class="card pad">
        <div class="flex between center mb-16"><h3 style="margin:0">套餐列表</h3><button class="btn btn-sm btn-primary" data-action="new-point-package">+ 新增套餐</button></div>
        <div class="table-wrap"><table><thead><tr><th>套餐名称</th><th>积分 / 赠送</th><th>售价</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${packages.map((p) => `<tr>
          <td><b>${esc(p.name)}</b><div class="text-muted text-sm">${esc(p.description || '')}</div></td>
          <td>${p.points} / +${p.bonus}</td>
          <td>${money(p.price)}</td>
          <td>${p.status === 'active' ? '<span class="badge approved">启用</span>' : '<span class="badge">停用</span>'}</td>
          <td class="flex gap-8"><button class="btn btn-sm" data-action="edit-point-package" data-id="${esc(p.id)}">编辑</button><button class="btn btn-sm btn-danger" data-action="delete-point-package" data-id="${esc(p.id)}">删除</button></td>
        </tr>`).join('') || '<tr><td colspan="5" class="text-muted">暂无积分套餐</td></tr>'}
        </tbody></table></div>
      </div>`;
  } else if (tab === 'menus') {
    const headerItems = getMenuSettings('header_menu', DEFAULT_HEADER_MENU);
    const footerItems = getMenuSettings('footer_menu', DEFAULT_FOOTER_MENU);
    panel = `
      <p class="text-muted text-sm mb-16">每行一个菜单项，格式「显示名称|链接地址」。修改后保存，前台立即生效。</p>
      <form data-form="header-menu" class="card pad mb-16">
        <h3 style="margin-top:0">头部菜单</h3>
        <div class="form-row"><label>菜单项</label><textarea class="input" name="items" style="min-height:160px;font-family:monospace">${esc(menuLines(headerItems))}</textarea><div class="form-hint">例如：首页|/　关于本站|/page/about</div></div>
        <button class="btn btn-primary">保存头部菜单</button>
      </form>
      <form data-form="footer-menu" class="card pad">
        <h3 style="margin-top:0">底部菜单</h3>
        <div class="form-row"><label>菜单项</label><textarea class="input" name="items" style="min-height:160px;font-family:monospace">${esc(menuLines(footerItems))}</textarea></div>
        <button class="btn btn-primary">保存底部菜单</button>
      </form>`;
  } else if (tab === 'orders') {
    const res = await api('/orders');
    panel = `<div class="card pad"><h3 style="margin-top:0">订单管理</h3>
      <div class="flex between center mb-16"><span class="text-muted">共 ${(res.items || []).length} 笔订单</span><a href="/admin/overview" data-link class="btn btn-sm">返回仪表盘</a></div>
      <div class="table-wrap"><table><thead><tr><th>订单号</th><th>用户</th><th>内容</th><th>金额</th><th>状态</th></tr></thead><tbody>
      ${(res.items || []).map((o) => `<tr><td class="text-sm">${esc(o.id)}</td><td>${esc(o.username)}</td><td>${esc(o.title)}</td><td>${money(o.amount)}</td><td>${o.status === 'paid' ? '<span class="badge paid">已支付</span>' : o.status === 'cancelled' ? '<span class="badge">已取消</span>' : '<span class="badge pending">待支付</span>'}</td></tr>`).join('') || '<tr><td colspan="5" class="text-muted">暂无订单</td></tr>'}
      </tbody></table></div></div>`;
  } else if (tab === 'forum') {
    const boardsRes = await api('/forum/boards');
    const boards = boardsRes.items || [];
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">新增板块</h3>
        <form data-form="forum-board" class="flex gap-8" style="flex-wrap:wrap">
          <input class="input" name="name" placeholder="板块名称" required style="flex:1;min-width:140px">
          <input class="input" name="icon" placeholder="图标 Emoji" value="💬" style="width:90px">
          <input class="input" name="description" placeholder="板块描述" style="flex:1;min-width:160px">
          <input class="input" name="sort_order" type="number" value="0" style="width:80px" title="排序">
          <button class="btn btn-primary">添加板块</button>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">贴吧板块</h3>
        ${boards.map((b) => `
          <div class="flex between center" style="padding:10px 0;border-bottom:1px solid var(--border);gap:10px;flex-wrap:wrap">
            <div><b>${esc(b.icon || '')} ${esc(b.name)}</b> <span class="text-muted text-sm">/${esc(b.slug)} · ${b.thread_count || 0} 主题 / ${b.reply_count || 0} 回复</span><div class="text-sm text-muted">${esc(b.description || '')}</div></div>
            <button class="btn btn-sm btn-danger" data-action="delete-forum-board" data-id="${esc(b.id)}">删除</button>
          </div>`).join('') || empty('暂无板块')}
      </div>`;
  } else if (tab === 'links') {
    const res = await api('/links?admin=1');
    const cats = res.items || [];
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">新增分类</h3>
        <form data-form="link-category" class="flex gap-8" style="flex-wrap:wrap">
          <input class="input" name="name" placeholder="分类名称" required style="flex:1;min-width:140px">
          <input class="input" name="icon" placeholder="图标 Emoji" value="🔗" style="width:90px">
          <input class="input" name="sort_order" type="number" value="0" style="width:80px" title="排序">
          <button class="btn btn-primary">添加分类</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">添加网址</h3>
        <form data-form="link" class="flex gap-8" style="flex-wrap:wrap">
          <select class="input" name="category_id" style="width:150px">${cats.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select>
          <input class="input" name="name" placeholder="网站名称" required style="flex:1;min-width:130px">
          <input class="input" name="url" placeholder="https://..." required style="flex:1;min-width:180px">
          <input class="input" name="icon" placeholder="缩写/图标" style="width:100px">
          <input class="input" name="description" placeholder="描述" style="flex:1;min-width:140px">
          <input class="input" name="sort_order" type="number" value="0" style="width:74px" title="排序">
          <button class="btn btn-primary">添加网址</button>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">网址列表</h3>
        ${cats.map((c) => `
          <div style="margin-bottom:14px">
            <div class="flex between center"><b>${esc(c.icon || '')} ${esc(c.name)}</b><button class="btn btn-sm btn-danger" data-action="delete-link-category" data-id="${esc(c.id)}">删除分类</button></div>
            ${(c.links || []).map((l) => `
              <div class="flex between center" style="padding:6px 0 6px 12px;border-left:2px solid var(--primary-soft);gap:10px">
                <div class="text-sm"><b>${esc(l.name)}</b> <span class="text-muted">${esc(l.url)}</span></div>
                <button class="btn btn-sm btn-danger" data-action="delete-link" data-id="${esc(l.id)}">删除</button>
              </div>`).join('') || '<div class="text-muted text-sm" style="padding-left:12px">暂无网址</div>'}
          </div>`).join('') || empty('暂无分类')}
      </div>`;
  } else if (tab === 'payments') {
    const [cfg, cards] = await Promise.all([api('/pay/config'), api('/pay/cards')]);
    const alipay = cfg.alipay || {}, wechat = cfg.wechat || {};
    const cardItems = cards.items || [];
    const unusedCount = cardItems.filter((c) => c.status === 'unused').length;
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">支付方式</h3><span class="text-muted text-sm">共 ${cardItems.length} 张卡密，${unusedCount} 张未使用</span></div>
        <div class="pay-method-grid">
          <div class="pay-method ${cfg.sandboxEnabled ? 'on' : ''}">
            <div class="flex between center"><b>演示支付（沙箱）</b><span class="badge ${cfg.sandboxEnabled ? 'approved' : ''}">${cfg.sandboxEnabled ? '已开启' : '已关闭'}</span></div>
            <p class="text-muted text-sm">模拟支付成功，不产生真实扣款，适合演示。</p>
          </div>
          <div class="pay-method ${cfg.cardEnabled ? 'on' : ''}">
            <div class="flex between center"><b>卡密支付</b><span class="badge ${cfg.cardEnabled ? 'approved' : ''}">${cfg.cardEnabled ? '已开启' : '已关闭'}</span></div>
            <p class="text-muted text-sm">用户输入后台生成的卡密完成支付。</p>
          </div>
          <div class="pay-method ${cfg.alipayEnabled && cfg.alipayReady ? 'on' : ''}">
            <div class="flex between center"><b>支付宝</b><span class="badge ${cfg.alipayEnabled && cfg.alipayReady ? 'approved' : ''}">${cfg.alipayEnabled ? (cfg.alipayReady ? '已就绪' : '待配置') : '已关闭'}</span></div>
            <p class="text-muted text-sm">电脑网站支付，RSA2 签名，支持沙箱环境。</p>
          </div>
          <div class="pay-method ${cfg.wechatEnabled && cfg.wechatReady ? 'on' : ''}">
            <div class="flex between center"><b>微信支付</b><span class="badge ${cfg.wechatEnabled && cfg.wechatReady ? 'approved' : ''}">${cfg.wechatEnabled ? (cfg.wechatReady ? '已就绪' : '待配置') : '已关闭'}</span></div>
            <p class="text-muted text-sm">微信支付 v3 Native 扫码支付。</p>
          </div>
        </div>
        <form data-form="pay-config" class="mt-16">
          <div class="form-row"><label>演示支付（沙箱）</label><select class="input" name="pay_sandbox_enabled"><option value="1" ${cfg.sandboxEnabled ? 'selected' : ''}>开启</option><option value="0" ${!cfg.sandboxEnabled ? 'selected' : ''}>关闭</option></select></div>
          <div class="form-row"><label>卡密支付</label><select class="input" name="pay_card_enabled"><option value="1" ${cfg.cardEnabled ? 'selected' : ''}>开启</option><option value="0" ${!cfg.cardEnabled ? 'selected' : ''}>关闭</option></select></div>
          <div class="form-row"><label>支付宝支付</label><select class="input" name="pay_alipay_enabled"><option value="1" ${cfg.alipayEnabled ? 'selected' : ''}>开启</option><option value="0" ${!cfg.alipayEnabled ? 'selected' : ''}>关闭</option></select></div>
          <div class="form-row"><label>微信支付</label><select class="input" name="pay_wechat_enabled"><option value="1" ${cfg.wechatEnabled ? 'selected' : ''}>开启</option><option value="0" ${!cfg.wechatEnabled ? 'selected' : ''}>关闭</option></select></div>
          <button class="btn btn-primary">保存开关</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">支付宝配置</h3><button type="button" class="btn btn-sm" data-action="pay-check" data-provider="alipay">检查配置</button></div>
        <p class="text-muted text-sm">回调地址：<code>${esc(cfg.callbackUrls?.alipay || '')}</code>（需在支付宝开放平台配置）</p>
        <form data-form="pay-alipay">
          <div class="form-row"><label>AppID</label><input class="input" name="pay_alipay_appid" value="${esc(alipay.appid || '')}" placeholder="2021..."></div>
          <div class="form-row"><label>应用私钥</label><textarea class="input" name="pay_alipay_private_key" rows="3" placeholder="${alipay.hasPrivateKey ? esc(alipay.privateKeyMasked) + '，留空不修改' : 'PKCS#8 或 PKCS#1 格式，粘贴完整内容'}"></textarea></div>
          <div class="form-row"><label>支付宝公钥</label><textarea class="input" name="pay_alipay_public_key" rows="3" placeholder="${alipay.hasPublicKey ? esc(alipay.publicKeyMasked) + '，留空不修改' : '用于验签回调，粘贴完整内容'}"></textarea></div>
          <div class="form-row"><label>沙箱环境</label><select class="input" name="pay_alipay_sandbox"><option value="0" ${!alipay.sandbox ? 'selected' : ''}>正式环境</option><option value="1" ${alipay.sandbox ? 'selected' : ''}>支付宝沙箱</option></select></div>
          <button class="btn btn-primary">保存支付宝配置</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">微信支付配置（v3）</h3><button type="button" class="btn btn-sm" data-action="pay-check" data-provider="wechat">检查配置</button></div>
        <p class="text-muted text-sm">回调地址：<code>${esc(cfg.callbackUrls?.wechat || '')}</code>（需为微信可访问的 HTTPS 域名）</p>
        <form data-form="pay-wechat">
          <div class="form-row"><label>AppID</label><input class="input" name="pay_wechat_appid" value="${esc(wechat.appid || '')}" placeholder="wx..."></div>
          <div class="form-row"><label>商户号 MCHID</label><input class="input" name="pay_wechat_mchid" value="${esc(wechat.mchid || '')}"></div>
          <div class="form-row"><label>商户证书序列号</label><input class="input" name="pay_wechat_serial_no" value="${esc(wechat.serialNo || '')}"></div>
          <div class="form-row"><label>商户 API 证书私钥</label><textarea class="input" name="pay_wechat_private_key" rows="3" placeholder="${wechat.hasPrivateKey ? esc(wechat.privateKeyMasked) + '，留空不修改' : 'apiclient_key.pem 的内容'}"></textarea></div>
          <div class="form-row"><label>API v3 密钥</label><input class="input" name="pay_wechat_api_v3_key" placeholder="${wechat.hasApiV3Key ? esc(wechat.apiV3KeyMasked) + '，留空不修改' : '32 位密钥'}"></div>
          <div class="form-row"><label>微信支付平台公钥</label><textarea class="input" name="pay_wechat_platform_key" rows="3" placeholder="${wechat.hasPlatformKey ? esc(wechat.platformKeyMasked) + '，留空不修改' : '用于验签回调，粘贴完整内容'}"></textarea></div>
          <div class="form-row"><label>平台证书序列号（选填）</label><input class="input" name="pay_wechat_platform_serial" value="${esc(wechat.platformSerial || '')}"></div>
          <button class="btn btn-primary">保存微信支付配置</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">生成卡密</h3>
        <p class="text-muted text-sm">卡密可抵扣任意订单，面额需不小于订单金额；生成后可复制发给用户。</p>
        <form data-form="pay-cards" class="flex gap-8" style="flex-wrap:wrap;align-items:flex-end">
          <div class="form-row" style="margin:0"><label>数量</label><input class="input" name="count" type="number" value="10" min="1" max="200" style="width:90px"></div>
          <div class="form-row" style="margin:0"><label>面额（元）</label><input class="input" name="amount" type="number" value="10" min="0.01" step="0.01" style="width:110px"></div>
          <div class="form-row" style="flex:1;min-width:160px;margin:0"><label>备注</label><input class="input" name="note" placeholder="例如：活动赠送"></div>
          <button class="btn btn-primary">生成卡密</button>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">卡密列表</h3>
        <div class="table-wrap"><table><thead><tr><th>卡密</th><th>面额</th><th>状态</th><th>使用人</th><th>备注</th><th>操作</th></tr></thead><tbody>
        ${cardItems.map((c) => `<tr>
          <td><code class="text-sm">${esc(c.code)}</code></td><td>${money(c.amount)}</td>
          <td>${c.status === 'unused' ? '<span class="badge approved">未使用</span>' : '<span class="badge">已使用</span>'}</td>
          <td>${esc(c.used_by_name || '-')}</td><td>${esc(c.note || '-')}</td>
          <td class="flex gap-8"><button class="btn btn-sm" data-action="copy-card" data-code="${esc(c.code)}">复制</button>${c.status === 'unused' ? `<button class="btn btn-sm btn-danger" data-action="delete-card" data-id="${esc(c.id)}">删除</button>` : ''}</td>
        </tr>`).join('') || '<tr><td colspan="6" class="text-muted">暂无卡密</td></tr>'}
        </tbody></table></div>
      </div>`;
  } else if (tab === 'wechat') {
    const s = await api('/wechat/status');
    let kwLines = '';
    try { kwLines = JSON.parse(s.keywordReplies || '[]').map((r) => `${r.keyword}|${r.reply}`).join('\n'); } catch { kwLines = ''; }
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16"><h3 style="margin:0">微信公众号通道</h3><button class="btn btn-sm" data-action="wechat-test">测试连接</button></div>
        <p class="text-muted text-sm">已认证订阅号支持：文章同步到草稿箱、自定义菜单、消息自动回复。微信扫码登录需要开放平台的「网站应用」，公众号网页授权仅认证服务号可用。</p>
        <div class="wx-info mb-16">
          <div><b>消息回调地址</b><code>${esc(s.callbackUrl)}</code></div>
          <div><b>扫码登录回调</b><code>${esc(s.loginCallbackUrl)}</code></div>
          <div><b>连接状态</b><span class="badge ${s.tokenCached ? 'approved' : ''}">${s.configured ? (s.tokenCached ? '凭证已缓存' : '凭证已保存') : '未配置'}</span></div>
        </div>
        <form data-form="wechat-config">
          <div class="form-row"><label>公众号 AppID</label><input class="input" name="wx_appid" value="${esc(s.appid || '')}" placeholder="wx..."></div>
          <div class="form-row"><label>公众号 AppSecret</label><input class="input" name="wx_appsecret" value="" placeholder="${s.hasAppsecret ? '已配置，留空表示不修改' : '公众号后台获取'}"></div>
          <div class="form-row"><label>服务器 Token</label><input class="input" name="wx_token" value="" placeholder="${s.hasToken ? '已配置，留空表示不修改' : '自定义英文或数字'}"><div class="form-hint">需与公众号后台「服务器配置」中的 Token 一致。</div></div>
          <div class="form-row"><label>站点域名</label><input class="input" name="wx_site_url" value="${esc(s.siteUrl || '')}" placeholder="https://your-domain.com"><div class="form-hint">用于文章「原文链接」，请填写不带斜杠结尾的完整域名。</div></div>
          <div class="form-row"><label>默认作者</label><input class="input" name="wx_author" value="${esc(s.author || '')}" placeholder="本站"></div>
          <div class="form-row"><label>默认封面图地址</label><input class="input" name="wx_cover_url" value="${esc(s.coverUrl || '')}" placeholder="https://.../cover.png"><div class="form-hint">同步草稿需要封面图；留空将使用内置占位图，建议填写自己的图片地址。</div></div>
          <div class="form-row"><label>开放平台网站应用 AppID</label><input class="input" name="wx_login_appid" value="${esc(s.loginAppid || '')}" placeholder="扫码登录专用，非公众号 AppID"></div>
          <div class="form-row"><label>开放平台网站应用 AppSecret</label><input class="input" name="wx_login_secret" value="" placeholder="${s.hasLoginSecret ? '已配置，留空表示不修改' : '开放平台获取'}"></div>
          <button class="btn btn-primary">保存配置</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">自定义菜单</h3>
        <p class="text-muted text-sm">每行一个一级菜单，最多 3 个。格式：<code>名称|view|网址</code> 或 <code>名称|click|按键KEY</code>。</p>
        <form data-form="wechat-menu">
          <textarea class="input" name="items" rows="5" style="font-family:monospace">${esc(s.menuLines || '')}</textarea>
          <div class="flex gap-8 mt-16" style="flex-wrap:wrap">
            <button class="btn btn-primary">发布到微信</button>
            <button type="button" class="btn" data-action="wechat-menu-pull">从微信读取</button>
            <button type="button" class="btn btn-danger" data-action="wechat-menu-delete">删除微信菜单</button>
          </div>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">自动回复</h3>
        <form data-form="wechat-reply">
          <div class="form-row"><label>关注自动回复</label><textarea class="input" name="follow_reply" rows="3" placeholder="感谢关注本站...">${esc(s.followReply || '')}</textarea></div>
          <div class="form-row"><label>关键词自动回复</label><textarea class="input" name="keyword_replies" rows="5" style="font-family:monospace" placeholder="关键词|回复内容">${esc(kwLines)}</textarea><div class="form-hint">每行一条，用户消息包含关键词时回复对应内容。</div></div>
          <button class="btn btn-primary">保存自动回复</button>
        </form>
      </div>`;
  } else if (tab === 'games') {
    const res = await api('/arcade/games?admin=1&limit=60');
    const games = res.items || [];
    const statusLabel = { published: '<span class="badge approved">已发布</span>', draft: '<span class="badge">草稿</span>', pending: '<span class="badge" style="background:#dba617;color:#fff">待审核</span>', rejected: '<span class="badge">已拒绝</span>' };
    panel = `
      <div class="card pad">
        <div class="flex between center mb-16" style="flex-wrap:wrap;gap:10px">
          <div><h3 style="margin:0">街机游戏库</h3><div class="form-hint">管理游戏条目、网盘链接与提取码。提取码仅登录会员且满足积分解锁条件时在前台显示。</div></div>
          <button class="btn btn-sm btn-primary" data-action="arcade-new-game">+ 新增游戏</button>
        </div>
        <div class="table-wrap"><table><thead><tr><th>游戏</th><th>分类 / 机种</th><th>积分价</th><th>下载/浏览</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${games.map((g) => `<tr>
          <td><b>${esc(g.title)}</b><div class="text-muted text-sm">/${esc(g.slug)} · ★ ${Number(g.rating_avg || g.rating || 0).toFixed(1)}</div></td>
          <td>${esc(g.category || '-')} / ${esc(g.platform || '-')}</td>
          <td>${g.points_price > 0 ? '💎 ' + g.points_price : '免费'}</td>
          <td>${g.downloads} / ${g.views}</td>
          <td>${statusLabel[g.status] || esc(g.status)}</td>
          <td class="flex gap-8" style="flex-wrap:wrap">
            ${g.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-action="arcade-publish" data-id="${esc(g.id)}">通过</button>` : ''}
            <button class="btn btn-sm" data-action="arcade-edit-game" data-id="${esc(g.id)}">编辑</button>
            <button class="btn btn-sm btn-danger" data-action="arcade-delete-game" data-id="${esc(g.id)}">删除</button>
          </td>
        </tr>`).join('') || '<tr><td colspan="6" class="text-muted">暂无游戏，点击「新增游戏」开始。</td></tr>'}
        </tbody></table></div>
      </div>`;
  } else if (tab === 'reports') {
    const res = await api('/arcade/reports');
    const reports = res.items || [];
    const st = { pending: '<span class="badge" style="background:#dba617;color:#fff">待处理</span>', resolved: '<span class="badge approved">已处理</span>', ignored: '<span class="badge">已忽略</span>' };
    panel = `
      <div class="card pad">
        <h3 style="margin-top:0">失效链接反馈</h3>
        <div class="form-hint">会员提交的游戏链接失效反馈，处理后可标记为已处理或忽略。</div>
        <div class="table-wrap"><table><thead><tr><th>游戏</th><th>网盘</th><th>反馈人</th><th>原因</th><th>状态</th><th>操作</th></tr></thead><tbody>
        ${reports.map((r) => `<tr>
          <td><b>${esc(r.game_title || '-')}</b></td>
          <td>${esc(r.drive_key || '-')}</td>
          <td>${esc(r.username || '匿名')}</td>
          <td>${esc(r.reason || '-')}</td>
          <td>${st[r.status] || esc(r.status)}</td>
          <td class="flex gap-8">${r.status === 'pending' ? `<button class="btn btn-sm btn-primary" data-action="arcade-handle-report" data-id="${esc(r.id)}" data-status="resolved">处理</button><button class="btn btn-sm" data-action="arcade-handle-report" data-id="${esc(r.id)}" data-status="ignored">忽略</button>` : '-'}</td>
        </tr>`).join('') || '<tr><td colspan="6" class="text-muted">暂无反馈。</td></tr>'}
        </tbody></table></div>
      </div>`;
  } else if (tab === 'announcements') {
    const annRes = await api('/announcements?admin=1');
    const anns = annRes.items || [];
    const displayLabels = { login: '登录后首页', home: '首页', all: '全站' };
    const freqLabels = { always: '每次显示', daily: '每天一次', once: '仅一次' };
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16" style="flex-wrap:wrap;gap:10px">
          <div>
            <h3 style="margin:0">公告弹窗管理</h3>
            <div class="form-hint">访客进入站点时以弹窗展示公告。可设置显示位置与展示频率，支持多条公告按权重排序。</div>
          </div>
          <button class="btn btn-primary btn-sm" data-action="new-announcement">+ 新建公告</button>
        </div>
        <div style="overflow-x:auto"><table class="table">
          <thead><tr><th>标题</th><th>显示位置</th><th>频率</th><th>状态</th><th>排序</th><th>操作</th></tr></thead>
          <tbody>
            ${anns.map((a) => `
              <tr>
                <td><b>${esc(a.title)}</b><div class="text-muted text-sm">${esc(String(a.content).replace(/<[^>]+>/g, '').slice(0, 40))}</div></td>
                <td>${esc(displayLabels[a.display] || a.display)}</td>
                <td>${esc(freqLabels[a.frequency] || a.frequency)}</td>
                <td><span class="badge ${a.status === 'active' ? 'approved' : ''}">${a.status === 'active' ? '启用' : '停用'}</span></td>
                <td>${a.sort_order}</td>
                <td class="flex gap-8">
                  <button class="btn btn-sm" data-action="edit-announcement" data-id="${esc(a.id)}">编辑</button>
                  <button class="btn btn-sm" data-action="toggle-announcement" data-id="${esc(a.id)}">${a.status === 'active' ? '停用' : '启用'}</button>
                  <button class="btn btn-sm btn-danger" data-action="delete-announcement" data-id="${esc(a.id)}">删除</button>
                </td>
              </tr>`).join('') || '<tr><td colspan="6" class="text-muted">暂无公告，点「新建公告」添加。</td></tr>'}
          </tbody>
        </table></div>
      </div>`;
  } else if (tab === 'ads') {
    const s = v;
    panel = `
      <div class="card pad mb-16">
        <h3 style="margin-top:0">Google AdSense 设置</h3>
        <p class="text-muted text-sm">填写发布商 ID 与各广告单元 ID 后，站点会在对应位置自动插入广告。广告位 ID 在 AdSense 后台「广告 → 广告单元」中获取，格式为纯数字。自定义广告代码可放任意第三广告联盟脚本。</p>
        <form data-form="ads-config">
          <div class="form-row"><label>启用广告</label><select class="input" name="ads_enabled"><option value="1" ${s.ads_enabled === '1' ? 'selected' : ''}>开启</option><option value="0" ${s.ads_enabled !== '1' ? 'selected' : ''}>关闭</option></select><div class="form-hint">总开关，关闭后本站所有广告位均不展示。</div></div>
          <div class="form-row"><label>AdSense 发布商 ID</label><input class="input" name="adsense_pub_id" value="${esc(s.adsense_pub_id || '')}" placeholder="ca-pub-xxxxxxxxxxxxxxxx"><div class="form-hint">形如 ca-pub- 开头的 16 位数字，可在 AdSense 账户设置中找到。</div></div>
          <div class="form-row"><label>自动广告（AdSense Auto Ads）</label><select class="input" name="adsense_auto_ads"><option value="1" ${s.adsense_auto_ads === '1' ? 'selected' : ''}>开启</option><option value="0" ${s.adsense_auto_ads !== '1' ? 'selected' : ''}>关闭</option></select><div class="form-hint">由 Google 自动决定广告位置；开启后会在全站自动插入，与下方手动广告位可共存。</div></div>
          <div class="form-row"><label>登录用户隐藏广告</label><select class="input" name="ads_hide_for_logged"><option value="1" ${s.ads_hide_for_logged === '1' ? 'selected' : ''}>隐藏</option><option value="0" ${s.ads_hide_for_logged !== '1' ? 'selected' : ''}>显示</option></select><div class="form-hint">主流站点常见规则：登录会员不展示广告，提升会员体验。</div></div>
          <button class="btn btn-primary">保存基础设置</button>
        </form>
      </div>
      <div class="card pad mb-16">
        <h3 style="margin-top:0">广告单元位置</h3>
        <p class="text-muted text-sm">在需要的位置填写广告单元 ID（留空则不在该位置展示）。广告位按主流博客布局预设。</p>
        <form data-form="ads-slots">
          <div class="form-row"><label>页头横幅（自适应）</label><input class="input" name="adsense_slot_header" value="${esc(s.adsense_slot_header || '')}" placeholder="广告单元 ID"><div class="form-hint">页面顶部导航下方，适合 728x90 / 自适应展示广告。</div></div>
          <div class="form-row"><label>文章页顶部（文章内广告）</label><input class="input" name="adsense_slot_article_top" value="${esc(s.adsense_slot_article_top || '')}" placeholder="广告单元 ID"><div class="form-hint">文章标题与摘要之后、正文之前。</div></div>
          <div class="form-row"><label>正文中插入（每 N 段）</label><input class="input" name="adsense_slot_feed" value="${esc(s.adsense_slot_feed || '')}" placeholder="广告单元 ID"><div class="form-hint">在文章正文达到一定段数后插入信息流广告，避免影响首屏阅读。</div></div>
          <div class="form-row"><label>插入段落数</label><input class="input" name="ads_after_paragraphs" type="number" min="1" max="20" value="${esc(s.ads_after_paragraphs || '3')}"><div class="form-hint">正文超过该段落数时在中间插入一次广告。</div></div>
          <div class="form-row"><label>文章页底部</label><input class="input" name="adsense_slot_article_bottom" value="${esc(s.adsense_slot_article_bottom || '')}" placeholder="广告单元 ID"><div class="form-hint">正文结束后、评论区之前。</div></div>
          <div class="form-row"><label>侧边栏</label><input class="input" name="adsense_slot_sidebar" value="${esc(s.adsense_slot_sidebar || '')}" placeholder="广告单元 ID"><div class="form-hint">适合 300x250 中矩形广告。</div></div>
          <button class="btn btn-primary">保存广告位</button>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">自定义广告代码（可选）</h3>
        <p class="text-muted text-sm">可粘贴任意第三方广告联盟的 HTML/JS 代码。仅在开启广告时注入；留空不注入。请确保代码来源可信。</p>
        <form data-form="ads-custom">
          <div class="form-row"><label>页头自定义代码</label><textarea class="input" name="ads_custom_header" rows="3" style="font-family:monospace" placeholder="&lt;script&gt;...&lt;/script&gt;">${esc(s.ads_custom_header || '')}</textarea></div>
          <div class="form-row"><label>文章页自定义代码</label><textarea class="input" name="ads_custom_article" rows="3" style="font-family:monospace">${esc(s.ads_custom_article || '')}</textarea></div>
          <div class="form-row"><label>侧边栏自定义代码</label><textarea class="input" name="ads_custom_sidebar" rows="3" style="font-family:monospace">${esc(s.ads_custom_sidebar || '')}</textarea></div>
          <button class="btn btn-primary">保存自定义代码</button>
        </form>
      </div>`;
  } else if (tab === 'attachments') {
    const filterUserId = new URLSearchParams(location.search).get('user_id') || '';
    const query = `/attachments?all=1&with_usage=1&limit=200${filterUserId ? `&user_id=${encodeURIComponent(filterUserId)}` : ''}`;
    const [attRes, usersRes] = await Promise.all([api(query), api('/users')]);
    const items = attRes.items || [];
    const users = usersRes.items || [];
    panel = `
      <div class="card pad mb-16">
        <div class="flex between center mb-16" style="flex-wrap:wrap;gap:10px">
          <div>
            <h3 style="margin:0">附件管理</h3>
            <div class="form-hint">共 ${attRes.total || items.length} 个文件，来自 ${users.length} 位用户。可查看、复制链接或删除任意用户的文件。</div>
          </div>
          <label class="btn btn-primary btn-sm" style="cursor:pointer;margin:0;display:inline-flex;align-items:center">
            上传文件
            <input type="file" id="admin-attachment-upload" multiple style="display:none">
          </label>
        </div>
        <form data-form="attachment-filter" class="flex gap-8" style="flex-wrap:wrap;align-items:flex-end">
          <div class="form-row" style="margin:0;min-width:180px"><label>按用户筛选</label>
            <select class="input" name="user_id">
              <option value="">全部用户</option>
              ${users.map((u) => `<option value="${esc(u.id)}" ${filterUserId === u.id ? 'selected' : ''}>${esc(u.username)}</option>`).join('')}
            </select>
          </div>
          <button class="btn btn-sm">筛选</button>
        </form>
      </div>
      <div class="card pad">
        <h3 style="margin-top:0">文件列表（${items.length}）</h3>
        ${attachmentTable(items, true)}
      </div>`;
  } else if (tab === 'backup') {
    panel = await backupPanel();
  } else if (tab === 'logs') {
    panel = await logsPanel();
  } else if (tab === 'suggestions') {
    panel = await suggestionsPanel();
  } else {
    panel = `<form data-form="logo" class="card pad">
      <h3 style="margin-top:0">站点 Logo</h3>
      <div class="form-hint mb-16">整张 Logo 图片（标识 + 文字一体），前后台头部同步生效。当前来源：<b id="logo-source">${esc(logoSource().label)}</b></div>
      <div class="logo-preview mb-16" id="logo-preview">${brandInner()}</div>
      <div class="form-row">
        <label>Logo 图片地址</label>
        <div class="flex gap-8" style="align-items:center">
          <input class="input" name="logo_image" value="${esc(v.logo_image || '')}" placeholder="留空使用主题默认 / 内置 UE8 Logo，或填写图片地址">
          <label class="btn btn-sm" style="cursor:pointer;margin:0;white-space:nowrap">上传图片<input type="file" id="logo-upload" accept="image/png,image/jpeg,image/webp,image/svg+xml" style="display:none"></label>
        </div>
        <div class="form-hint">支持 PNG / JPG / WEBP / SVG（≤2MB）；主题自带 Logo 仅作为留空时的默认值。建议宽高比约 4:1，头部会自动等比缩放。</div>
      </div>
      <div class="flex gap-8"><button class="btn btn-primary">保存 Logo</button><button type="button" class="btn" data-action="reset-logo">恢复默认</button></div>
    </form>
    <form data-form="settings" class="card pad mt-16">
      <h3 style="margin-top:0">博客设置</h3>
      <div class="form-row"><label>站点名称</label><input class="input" name="site_name" value="${esc(v.site_name || '')}"></div>
      <div class="form-row"><label>站点描述</label><input class="input" name="site_desc" value="${esc(v.site_desc || '')}"></div>
      <div class="form-row"><label>站点域名（SEO 必填）</label><input class="input" name="site_url" value="${esc(v.site_url || '')}" placeholder="https://www.example.com"><div class="form-hint">用于 canonical、sitemap.xml 与社交分享绝对地址；留空则使用访问域名。填写时不要带结尾斜杠。</div></div>
      <div class="form-row"><label>站点关键词（SEO）</label><input class="input" name="site_keywords" value="${esc(v.site_keywords || '')}" placeholder="多个关键词用英文逗号分隔"><div class="form-hint">作为全站默认 keywords，文章可在编辑页单独覆盖。</div></div>
      <div class="form-row"><label>固定链接结构（SEO）</label>
        <select class="input" name="permalink_structure">
          ${[['/post/%postname%', '/post/别名（默认，兼容现有链接）'], ['/%postname%.html', '/别名.html（静态化风格）'], ['/archives/%post_id%.html', '/archives/文章ID.html（数字型）'], ['/%year%/%monthnum%/%postname%.html', '/年/月/别名.html（日期归档）'], ['/%category%/%postname%.html', '/分类/别名.html（分类目录）']].map(([val, label]) => `<option value="${esc(val)}" ${(v.permalink_structure || '/post/%postname%') === val ? 'selected' : ''}>${esc(label)}</option>`).join('')}
        </select>
        <div class="form-hint">仿 WordPress 固定链接。保存后：新结构自动生效，旧地址由服务端 <b>301 跳转</b>到规范地址；爬虫将收到带正文的完整页面。sitemap.xml 同步使用规范地址。页面固定为 /page/别名。</div>
      </div>
      <div class="form-row"><label>联系邮箱</label><input class="input" name="contact_email" value="${esc(v.contact_email || '')}"></div>
      <div class="form-row"><label>ICP 备案号（选填）</label><input class="input" name="icp" value="${esc(v.icp || '')}"></div>
      <div class="form-row"><label>页脚文字</label><input class="input" name="footer_text" value="${esc(v.footer_text || '')}"></div>
      <div class="form-row"><label>允许用户注册</label><select class="input" name="allow_registration"><option value="1" ${v.allow_registration !== '0' ? 'selected' : ''}>允许</option><option value="0" ${v.allow_registration === '0' ? 'selected' : ''}>关闭</option></select><div class="form-hint">关闭后访客无法自行注册，管理员仍可在「用户」中添加。</div></div>
      <div class="form-row"><label>开启论坛 / 贴吧</label><select class="input" name="enable_forum"><option value="1" ${v.enable_forum !== '0' ? 'selected' : ''}>开启</option><option value="0" ${v.enable_forum === '0' ? 'selected' : ''}>关闭</option></select><div class="form-hint">关闭后前台隐藏贴吧入口，访问贴吧页面会提示已关闭。</div></div>
      <div class="form-row"><label>开启网址大全</label><select class="input" name="enable_links"><option value="1" ${v.enable_links !== '0' ? 'selected' : ''}>开启</option><option value="0" ${v.enable_links === '0' ? 'selected' : ''}>关闭</option></select><div class="form-hint">关闭后前台隐藏网址大全入口，访问该页面会提示已关闭。后台仍可继续管理网址数据。</div></div>
      <button class="btn btn-primary">保存设置</button>
    </form>
    <form data-form="admin-password" class="card pad mt-16">
      <h3 style="margin-top:0">修改管理员密码</h3>
      <p class="text-muted text-sm">修改当前登录管理员（${esc(state.user?.username || 'admin')}）的登录密码。</p>
      <div class="form-row"><label>当前密码</label><input class="input" name="old_password" type="password" required></div>
      <div class="form-row"><label>新密码</label><input class="input" name="new_password" type="password" required minlength="6" placeholder="至少 6 位"></div>
      <div class="form-row"><label>确认新密码</label><input class="input" name="confirm_password" type="password" required minlength="6"></div>
      <button class="btn btn-primary">修改密码</button>
    </form>`;
  }

  const content = `
    <div class="admin-layout">
      <aside class="card admin-side">
        ${adminSideMenu(tab)}
      </aside>
      <div>${panel}</div>
    </div>`;
  shell(content, '');
}

/* ---------- actions ---------- */

async function buyItem(type, id) {
  if (!state.user) { toast('구매 전에 로그인해 주세요', 'error'); navigate('/login'); return; }
  try {
    let title = 'Confirm Order';
    let priceText = '';
    let extra = '';
    let methods = [];

    if (type === 'post') {
      const all = await api('/posts?type=post&limit=200');
      const post = (all.items || []).find((p) => p.id === id) || {};
      const me = (await api('/auth/me')).user || state.user;
      state.user = me;
      const cost = Number(post.point_price ?? post.price) || 0;
      title = '포인트로 글 구매';
      priceText = `${cost} points`;
      extra = `<p class="text-muted text-sm">글: ${esc(post.title || '')}. 현재 포인트: ${me?.points ?? 0}. 포인트가 즉시 차감되고 전체 내용이 열립니다.</p>`;
    } else if (type === 'points') {
      const res = await api('/point-packages');
      const pkg = (res.items || []).find((p) => p.id === id) || {};
      title = 'Confirm Top-Up';
      priceText = money(pkg.price || 0);
      const total = (Number(pkg.points) || 0) + (Number(pkg.bonus) || 0);
      extra = `<p class="text-muted text-sm">${esc(pkg.name || '포인트 패키지')} — ${total} 포인트가 계정에 충전됩니다. 결제 수단을 선택해 주세요.</p>`;
      methods = (await api('/pay/methods')).items || [];
    } else {
      const res = await api('/products');
      const product = (res.items || []).find((p) => p.id === id) || {};
      title = 'Confirm Order';
      priceText = money(product.price || 0);
      extra = `<p class="text-muted text-sm">${esc(product.name || '상품')}. 결제 수단을 선택해 주세요.</p>`;
      methods = (await api('/pay/methods')).items || [];
    }

    openModal(`
      <div class="modal-head"><h3>${title}</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
      <form data-form="checkout">
        <input type="hidden" name="item_type" value="${esc(type)}">
        <input type="hidden" name="item_id" value="${esc(id)}">
        <p class="product-price">${priceText}</p>
        ${extra}
        ${type === 'post'
          ? '<input type="hidden" name="payment_method" value="points">'
          : `<div class="pay-choice">
              ${methods.map((m, i) => `
                <label class="pay-choice-item ${i === 0 ? 'active' : ''}">
                  <input type="radio" name="payment_method" value="${esc(m.id)}" ${i === 0 ? 'checked' : ''}>
                  <span><b>${esc(m.label)}</b><small>${esc(m.hint || '')}</small></span>
                </label>`).join('')}
            </div>`}
        <div class="flex gap-8 mt-16">
          <button class="btn btn-primary" type="submit">${type === 'post' ? 'Confirm Purchase' : 'Place Order'}</button>
          <button class="btn" type="button" data-action="close-modal">취소</button>
        </div>
      </form>`);
  } catch (e) { toast(e.message, 'error'); }
}

async function submitCheckout(data) {
  const res = await api('/orders', { method: 'POST', body: {
    item_type: data.item_type, item_id: data.item_id, payment_method: data.payment_method,
  } });
  const order = res.item;
  const method = data.payment_method;
  if (order.status === 'paid') {
    closeModal();
    try { state.user = (await api('/auth/me')).user || state.user; } catch { /* ignore */ }
    toast(`${order.title} purchased successfully`, 'success');
    render();
    return;
  }
  if (method === 'sandbox') {
    openModal(`
      <div class="modal-head"><h3>Confirm Payment</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
      <p>${esc(order.title)}</p><p class="product-price">${money(order.amount)}</p>
      <p class="text-muted text-sm">데모 결제로 실제 청구되지 않습니다.</p>
      <div class="flex gap-8 mt-16">
        <button class="btn btn-primary" data-action="pay" data-id="${esc(order.id)}">Confirm Payment</button>
        <button class="btn" data-action="close-modal">취소</button>
      </div>`);
    return;
  }
  if (method === 'card') {
    openModal(`
      <div class="modal-head"><h3>Redemption Code Payment</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
      <p>${esc(order.title)} <span class="product-price">${money(order.amount)}</span></p>
      <form data-form="card-redeem">
        <input type="hidden" name="order_id" value="${esc(order.id)}">
        <div class="form-row"><label>Redemption Code</label><input class="input" name="code" placeholder="KM-XXXX-XXXX-XXXX-XXXX" required autocomplete="off"></div>
        <div class="flex gap-8 mt-16"><button class="btn btn-primary">코드 사용 및 결제</button><button type="button" class="btn" data-action="close-modal">취소</button></div>
      </form>`);
    return;
  }
  if (method === 'alipay' || method === 'wechat') {
    const pay = await api(`/pay/create/${method}/${encodeURIComponent(order.id)}`, { method: 'POST' });
    if (pay.already_paid) { toast('이미 결제된 주문입니다', 'success'); render(); return; }
    if (method === 'alipay') {
      openModal(`
        <div class="modal-head"><h3>Alipay로 결제</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
        <p>${esc(order.title)} <span class="product-price">${money(order.amount)}</span></p>
        <p class="text-muted text-sm">Alipay로 이동해 결제를 완료하면 자동으로 이 사이트로 돌아옵니다.</p>
        <div class="flex gap-8 mt-16">
          <a class="btn btn-primary" href="${esc(pay.url)}" target="_blank" rel="noopener" data-action="alipay-open">Alipay 열어 결제하기</a>
          <button class="btn" data-action="pay-status" data-id="${esc(order.id)}">I’ve Paid</button>
        </div>`);
    } else {
      openModal(`
        <div class="modal-head"><h3>WeChat Pay</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
        <p>${esc(order.title)} <span class="product-price">${money(order.amount)}</span></p>
        <div class="wx-qr" id="wx-qr"></div>
        <p class="text-muted text-sm" style="text-align:center">WeChat으로 코드를 스캔해 결제한 뒤 아래 버튼을 눌러 주세요.</p>
        <div class="flex gap-8 mt-16" style="justify-content:center">
          <button class="btn btn-primary" data-action="pay-status" data-id="${esc(order.id)}">I’ve Paid</button>
          <button class="btn" data-action="close-modal">Pay Later</button>
        </div>`);
      await renderWxQr(pay.codeUrl);
    }
    return;
  }
  throw new Error('지원하지 않는 결제 수단입니다');
}

async function renderWxQr(codeUrl) {
  const box = document.getElementById('wx-qr');
  if (!box) return;
  try {
    if (typeof window.qrcode !== 'function') throw new Error('The QR code component failed to load');
    const qr = window.qrcode(0, 'M');
    qr.addData(codeUrl);
    qr.make();
    box.innerHTML = qr.createImgTag(6, 8);
  } catch (e) {
    box.innerHTML = `<div class="text-muted text-sm" style="word-break:break-all">Scan URL: <code>${esc(codeUrl)}</code></div>`;
  }
}

async function payOrder(id) {
  // 订单页的支付按钮：沿用该订单记录的支付方式
  try {
    const res = await api('/orders');
    const order = (res.items || []).find((o) => o.id === id);
    const method = order?.payment_method || 'sandbox';
    if (method === 'card') {
      openModal(`
        <div class="modal-head"><h3>Redemption Code Payment</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
        <p>${esc(order?.title || '')} <span class="product-price">${money(order?.amount || 0)}</span></p>
        <form data-form="card-redeem"><input type="hidden" name="order_id" value="${esc(id)}">
          <div class="form-row"><label>Redemption Code</label><input class="input" name="code" placeholder="KM-XXXX-XXXX-XXXX-XXXX" required></div>
          <div class="flex gap-8 mt-16"><button class="btn btn-primary">코드 사용 및 결제</button><button type="button" class="btn" data-action="close-modal">취소</button></div>
        </form>`);
      return;
    }
    if (method === 'alipay' || method === 'wechat') {
      const pay = await api(`/pay/create/${method}/${encodeURIComponent(id)}`, { method: 'POST' });
      if (method === 'alipay' && pay.url) { window.open(pay.url, '_blank', 'noopener'); toast('Alipay가 열렸습니다. 결제 완료 후 주문 내역을 새로고침해 주세요.', 'success'); return; }
      if (method === 'wechat' && pay.codeUrl) {
        openModal(`
          <div class="modal-head"><h3>WeChat Pay</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
          <div class="wx-qr" id="wx-qr"></div>
          <div class="flex gap-8 mt-16" style="justify-content:center"><button class="btn btn-primary" data-action="pay-status" data-id="${esc(id)}">I’ve Paid</button></div>`);
        await renderWxQr(pay.codeUrl);
        return;
      }
    }
    await api(`/orders/${id}/pay`, { method: 'POST' });
    closeModal();
    toast('결제가 완료되었습니다. 이용 권한이 활성화되었습니다.', 'success');
    const me = await api('/auth/me');
    state.user = me.user;
    render();
  } catch (e) { toast(e.message, 'error'); }
}

async function payResultPage() {
  const params = new URLSearchParams(location.search);
  const orderId = params.get('order') || '';
  let html = `<div class="empty"><h3>결제 확인 중</h3><p>서버에서 주문 상태를 확인 중입니다. 잠시만 기다려 주세요…</p></div>`;
  shell(html, '/pay/result');
  if (!orderId) return;
  for (let i = 0; i < 8; i++) {
    try {
      const res = await api(`/pay/status/${encodeURIComponent(orderId)}`);
      if (res.order?.status === 'paid') {
        const me = await api('/auth/me');
        state.user = me.user;
        shell(`<div class="empty"><h3>Payment Successful</h3><p>Order ${esc(orderId)} has been paid, and your access is now active.</p><a href="/user/orders" data-link class="btn btn-primary" style="margin-top:12px">View My Orders</a></div>`, '/pay/result');
        return;
      }
    } catch { /* 未登录或订单不可读，继续等待 */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  shell(`<div class="empty"><h3>Payment Not Confirmed Yet</h3><p>If you’ve already paid, check "My Orders" in a moment. If you haven’t paid yet, you can start the payment again.</p><a href="/user/orders" data-link class="btn btn-primary" style="margin-top:12px">View My Orders</a></div>`, '/pay/result');
}

async function checkPayStatus(id) {
  try {
    const res = await api(`/pay/status/${encodeURIComponent(id)}`);
    const order = res.order || {};
    if (order.status !== 'paid') { toast('아직 결제 결과를 받지 못했습니다. 잠시 후 다시 시도해 주세요.', 'error'); return; }
    closeModal();
    toast('결제가 완료되었습니다. 이용 권한이 활성화되었습니다.', 'success');
    const me = await api('/auth/me');
    state.user = me.user;
    render();
  } catch (e) { toast(e.message, 'error'); }
}

async function submitForm(form) {
  syncRichEditors(form);
  const kind = form.dataset.form;
  const data = Object.fromEntries(new FormData(form).entries());
  try {
    if (kind === 'logo') {
      const res = await api('/settings', { method: 'PUT', body: data });
      state.settings = res.settings;
      applyThemeSettings();
      toast('Logo saved', 'success');
      render();
      return;
    }
    if (kind === 'search') {
      navigate(`/search?q=${encodeURIComponent(data.q || '')}`);
      return;
    }
    if (kind === 'arcade-search') {
      const u = new URLSearchParams();
      if (data.q) u.set('q', data.q);
      const cur = new URLSearchParams(location.search);
      if (cur.get('category')) u.set('category', cur.get('category'));
      if (cur.get('platform')) u.set('platform', cur.get('platform'));
      navigate(`/games${u.toString() ? '?' + u.toString() : ''}`);
      return;
    }
    if (kind === 'arcade-game') {
      const id = data.id; delete data.id; delete data.screens;
      // 收集网盘链接与提取码
      const drives = {};
      for (const key of Object.keys(data)) {
        const m = key.match(/^drive_(url|code)_(.+)$/);
        if (m) {
          const [, field, dk] = m;
          if (!drives[dk]) drives[dk] = { url: '', code: '' };
          drives[dk][field] = data[key];
          delete data[key];
        }
      }
      data.drives = drives;
      data.screens = String(form.querySelector('[name="screens"]')?.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
      data.rating = Number(data.rating) || 0;
      data.points_price = Number(data.points_price) || 0;
      data.sort_order = Number(data.sort_order) || 0;
      try {
        await api(id ? `/arcade/games/${id}` : '/arcade/games', { method: id ? 'PUT' : 'POST', body: data });
        closeModal();
        toast(id ? 'Game updated' : 'Game created', 'success');
        render();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (kind === 'login' || kind === 'register') {
      try {
        const res = await api(`/auth/${kind}`, { method: 'POST', body: {
          ...data,
          captcha_id: state.captcha.id,
          captcha_code: data.captcha_code,
        } });
        state.token = res.token;
        localStorage.setItem('uebar-token', res.token);
        state.user = res.user;
        toast(kind === 'login' ? '로그인되었습니다' : '계정이 생성되었습니다. 환영합니다!', 'success');
        navigate('/user');
      } catch (err) {
        const input = document.querySelector('[name="captcha_code"]');
        if (input) input.value = '';
        await loadCaptcha();
        throw err;
      }
      return;
    }
    if (kind === 'suggest') {
      try {
        await api('/suggestions', { method: 'POST', body: {
          ...data,
          captcha_id: state.captcha.id,
          captcha_code: data.captcha_code,
        } });
        toast('건의가 제출되었습니다. 사이트 개선에 도움을 주셔서 감사합니다!', 'success');
        form.reset();
      } catch (err) {
        const input = document.querySelector('[name="captcha_code"]');
        if (input) input.value = '';
        await loadCaptcha();
        throw err;
      }
      await loadCaptcha();
      return;
    }
    if (kind === 'comment') {
      await api('/comments', { method: 'POST', body: data });
      toast('댓글이 등록되었습니다', 'success');
      render();
      return;
    }
    if (kind === 'thread') {
      const res = await api('/forum/thread', { method: 'POST', body: data });
      clearRichDraft(form.querySelector('[data-rich-editor]')?.dataset.draftKey);
      closeModal();
      toast('글이 등록되었습니다', 'success');
      navigate(`/forum/thread/${res.id}`);
      return;
    }
    if (kind === 'thread-reply') {
      const threadId = data.thread_id;
      delete data.thread_id;
      await api(`/forum/thread/${threadId}/reply`, { method: 'POST', body: data });
      clearRichDraft(form.querySelector('[data-rich-editor]')?.dataset.draftKey);
      toast('답글이 등록되었습니다', 'success');
      render();
      return;
    }
    if (kind === 'forum-board') {
      await api('/forum/boards', { method: 'POST', body: data });
      toast('Board added', 'success');
      render();
      return;
    }
    if (kind === 'link-category') {
      await api('/link-categories', { method: 'POST', body: data });
      toast('Category added', 'success');
      render();
      return;
    }
    if (kind === 'link') {
      await api('/links', { method: 'POST', body: data });
      toast('Link added', 'success');
      render();
      return;
    }
    if (kind === 'attachment-filter') {
      const q = data.user_id ? `?user_id=${encodeURIComponent(data.user_id)}` : '';
      navigate(`/admin/attachments${q}`);
      return;
    }
    if (kind === 'profile') {
      const res = await api('/users/me', { method: 'PUT', body: data });
      state.user = res.user;
      toast('프로필이 저장되었습니다', 'success');
      render();
      return;
    }
    if (kind === 'post') {
      const tagIds = Array.from(form.querySelectorAll('input[name="tag_ids"]:checked')).map((el) => el.value);
      const newTagNames = String(data.new_tags || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      const type = data.type || 'post';
      const payload = {
        title: data.title, slug: data.slug || undefined, excerpt: data.excerpt, content_md: data.content_md,
        cover: data.cover, category_id: data.category_id || null,
        status: data.status, point_price: Math.max(0, Math.floor(Number(data.point_price) || 0)), price: 0,
        is_paid: !!form.querySelector('input[name="is_paid"]:checked'),
        is_featured: !!form.querySelector('input[name="is_featured"]:checked'),
        hero_slot: Number(data.hero_slot) || 0,
        seo_title: data.seo_title || '', seo_description: data.seo_description || '', seo_keywords: data.seo_keywords || '',
        tag_ids: tagIds, tag_names: newTagNames, type,
      };
      if (data.id) await api(`/posts/${data.id}`, { method: 'PUT', body: payload });
      else await api('/posts', { method: 'POST', body: payload });
      clearRichDraft(form.querySelector('[data-rich-editor]')?.dataset.draftKey);
      closeModal();
      state.editingPost = null;
      toast(data.id ? 'Content updated' : 'Content published', 'success');
      navigate(type === 'page' ? '/admin/pages' : '/admin/posts');
      return;
    }
    if (kind === 'user') {
      await api('/users', { method: 'POST', body: data });
      toast('User added', 'success');
      render();
      return;
    }
    if (kind === 'user-update') {
      const id = data.id;
      await api(`/users/${id}`, { method: 'PUT', body: data });
      toast('User profile updated', 'success');
      render();
      return;
    }
    if (kind === 'theme') {
      for (let n = 1; n <= 8; n++) {
        const a = data[`cover_${n}_a`];
        const b = data[`cover_${n}_b`];
        if (a && b) {
          data[`cover_gradient_${n}`] = `${a},${b}`;
          delete data[`cover_${n}_a`];
          delete data[`cover_${n}_b`];
        }
      }
      const res = await api('/settings', { method: 'PUT', body: data });
      state.settings = res.settings;
      applyThemeSettings();
      toast('Theme saved', 'success');
      render();
      return;
    }
    if (kind === 'cover-colors') {
      const payload = {};
      for (let n = 1; n <= 8; n++) {
        const a = data[`cover_${n}_a`];
        const b = data[`cover_${n}_b`];
        if (a && b) payload[`cover_gradient_${n}`] = `${a},${b}`;
      }
      const res = await api('/settings', { method: 'PUT', body: payload });
      state.settings = res.settings;
      applyThemeSettings();
      toast('Cover style saved', 'success');
      render();
      return;
    }
    if (kind === 'theme-package') {
      const id = data.id;
      delete data.id;
      data.features = Array.from(form.querySelectorAll('input[name="feature"]:checked')).map((el) => el.value);
      // 编辑已有主题时保留非表单字段 (如同一主题内的 dark 配色, mode_switch)，
      // 否则后台Save一次就会把嵌套配色结构冲掉。
      let tokens = {};
      let originPreview = {};
      if (id) {
        try {
          const all = await api('/themes?admin=1');
          const origin = (all.items || []).find((t) => t.id === id);
          if (origin?.tokens && typeof origin.tokens === 'object') tokens = { ...origin.tokens };
          if (origin?.preview && typeof origin.preview === 'object') originPreview = { ...origin.preview };
        } catch (e) { /* 拉取失败则按表单重建 */ }
      }
      for (const key of Object.keys(data)) {
        if (key.startsWith('tk_')) {
          const name = key.slice(3);
          tokens[name] = name === 'radius' ? Number(data[key]) || 0 : data[key];
          delete data[key];
        }
      }
      const preview = { ...originPreview };
      for (const key of Object.keys(data)) {
        if (key.startsWith('pv_')) {
          preview[key.slice(3)] = data[key];
          delete data[key];
        }
      }
      data.tokens = tokens;
      data.preview = preview;
      data.tags = String(data.tags || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      try {
        if (id) await api(`/themes/${id}`, { method: 'PUT', body: data });
        else await api('/themes', { method: 'POST', body: data });
        closeModal();
        toast(id ? 'Theme updated' : 'Theme created', 'success');
        if (state.activeTheme?.id === id) state.runtimeLoaded = false;
        render();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (kind === 'plugin-package') {
      const id = data.id;
      delete data.id;
      const hookEls = form.querySelectorAll('input[name="hook"]:checked');
      data.hooks = Array.from(hookEls).map((el) => el.value);
      data.tags = String(data.tags || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean);
      data.enabled = data.enabled === '1' || data.enabled === 1;
      data.sort_order = Number(data.sort_order) || 0;
      try {
        if (id) await api(`/plugins/${id}`, { method: 'PUT', body: data });
        else await api('/plugins', { method: 'POST', body: data });
        closeModal();
        toast(id ? 'Plugin updated' : 'Plugin created', 'success');
        state.runtimeLoaded = false;
        render();
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (kind === 'category') {
      if (data.id) {
        await api(`/categories/${data.id}`, { method: 'PUT', body: data });
        toast('Category updated', 'success');
      } else {
        await api('/categories', { method: 'POST', body: data });
        toast('Category added', 'success');
      }
      closeModal();
      render();
      return;
    }
    if (kind === 'tag') {
      await api('/tags', { method: 'POST', body: data });
      toast('Tag added', 'success');
      render();
      return;
    }
    if (kind === 'settings') {
      const res = await api('/settings', { method: 'PUT', body: data });
      state.settings = res.settings;
      applyThemeSettings();
      toast('Settings saved', 'success');
      render();
      return;
    }
    if (kind === 'muse-config') {
      // 空密钥且未勾选清除时不提交该字段，服务端会保留原值
      const payload = { ...data };
      if (!payload.api_key) delete payload.api_key;
      const res = await api('/admin/muse/config', { method: 'PUT', body: payload });
      state.museConfig = res.config;
      toast(res.config?.mode === 'mock' ? 'Settings saved (demo mode)' : 'Settings saved (live mode)', 'success');
      render();
      return;
    }
    if (kind === 'muse-generate') {
      const btn = form.querySelector('button[type="submit"], .btn-primary');
      if (btn) { btn.disabled = true; btn.textContent = 'Generating…'; }
      try {
        const res = await api('/admin/muse/generate', {
          method: 'POST',
          body: {
            topic: data.topic,
            style: data.style,
            length: Number(data.length) || 900,
            keywords: data.keywords || '',
            category_id: data.category_id || '',
            image_count: Number(data.image_count) || 0,
          },
        });
        state.aiDraft = { article: res.article, usedMock: res.usedMock, model: res.model, images: res.images || [], category_id: data.category_id || '' };
        render();
        const box = document.getElementById('muse-result');
        if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast(res.usedMock ? 'Draft generated (demo mode)' : 'Draft generated', 'success');
      } catch (e) {
        toast(e.message || 'Generation failed', 'error');
        if (btn) { btn.disabled = false; btn.textContent = 'Generate Draft'; }
      }
      return;
    }
    if (kind === 'muse-bulk') {
      const topics = String(data.topics || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 10);
      if (!topics.length) { toast('Please enter at least one topic', 'error'); return; }
      const btn = form.querySelector('button[type="submit"]');
      if (btn) { btn.disabled = true; btn.textContent = `Generating… (${topics.length} articles)`; }
      try {
        const res = await api('/admin/muse/bulk', {
          method: 'POST',
          body: {
            topics,
            style: data.style,
            length: Number(data.length) || 900,
            keywords: data.keywords || '',
            category_id: data.category_id || '',
            image_count: Number(data.image_count) || 0,
          },
        });
        state.aiBatch = { items: res.items || [], total: res.total || 0, succeeded: res.succeeded || 0, failed: res.failed || 0, category_id: data.category_id || '' };
        render();
        const box = document.getElementById('muse-batch-result');
        if (box) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
        toast(`Generation complete — succeeded: ${res.succeeded} article(s)${res.failed ? ', failed: ' + res.failed + ' article(s)' : ''}`, res.failed ? 'error' : 'success');
      } catch (e) {
        toast(e.message || 'Bulk generation failed', 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = 'Generate in Bulk'; }
      }
      return;
    }
    if (kind === 'announcement') {
      const payload = { ...data, sort_order: Number(data.sort_order) || 0 };
      if (data.id) await api(`/announcements/${data.id}`, { method: 'PUT', body: payload });
      else await api('/announcements', { method: 'POST', body: payload });
      closeModal();
      toast(data.id ? 'Announcement updated' : 'Announcement created', 'success');
      render();
      return;
    }
    if (kind === 'ads-config' || kind === 'ads-slots' || kind === 'ads-custom') {
      // 只Save当前表单包含的字段，避免覆盖其他分组
      const res = await api('/settings', { method: 'PUT', body: data });
      state.settings = res.settings;
      toast('Ad settings saved', 'success');
      render();
      return;
    }
    if (kind === 'point-package') {
      data.features = String(data.features || '').split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean).join('|');
      data.points = Number(data.points) || 0;
      data.bonus = Number(data.bonus) || 0;
      data.price = Number(data.price) || 0;
      data.sort_order = Number(data.sort_order) || 0;
      if (data.id) await api(`/point-packages/${data.id}`, { method: 'PUT', body: data });
      else await api('/point-packages', { method: 'POST', body: data });
      closeModal();
      toast(data.id ? 'Points package updated' : 'Points package added', 'success');
      render();
      return;
    }
    if (kind === 'password' || kind === 'admin-password') {
      if (data.new_password !== data.confirm_password) throw new Error('새 비밀번호가 일치하지 않습니다');
      await api('/users/me/password', { method: 'POST', body: data });
      form.reset();
      toast(kind === 'admin-password' ? 'Admin password changed. Please sign in with your new password.' : '비밀번호가 변경되었습니다. 새 비밀번호로 로그인해 주세요.', 'success');
      return;
    }
    if (kind === 'header-menu' || kind === 'footer-menu') {
      const key = kind === 'header-menu' ? 'header_menu' : 'footer_menu';
      const items = String(data.items || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const sep = line.indexOf('|');
        if (sep < 0) return { label: line, href: '/' };
        return { label: line.slice(0, sep).trim(), href: line.slice(sep + 1).trim() || '/' };
      });
      const res = await api('/settings', { method: 'PUT', body: { [key]: JSON.stringify(items) } });
      state.settings = res.settings;
      toast('Menu saved', 'success');
      render();
      return;
    }
    if (kind === 'checkout') {
      await submitCheckout(data);
      return;
    }
    if (kind === 'card-redeem') {
      await api('/pay/cards/redeem', { method: 'POST', body: data });
      closeModal();
      toast('코드가 적용되었습니다. 이용 권한이 활성화되었습니다.', 'success');
      const me = await api('/auth/me');
      state.user = me.user;
      render();
      return;
    }
    if (kind === 'pay-config' || kind === 'pay-alipay' || kind === 'pay-wechat') {
      await api('/pay/config', { method: 'PUT', body: data });
      toast('Payment settings saved', 'success');
      render();
      return;
    }
    if (kind === 'pay-cards') {
      const res = await api('/pay/cards', { method: 'POST', body: {
        count: Number(data.count) || 1, amount: Number(data.amount) || 0, note: data.note || '',
      } });
      closeModal();
      const codes = (res.items || []).map((c) => c.code).join('\n');
      render();
      openModal(`
        <div class="modal-head"><h3>Redemption Codes Generated</h3><button class="icon-btn" data-action="close-modal">${icons.close}</button></div>
        <p class="text-muted text-sm">Total of ${(res.items || []).length} code(s) — copy them to share with users.</p>
        <textarea class="input" rows="10" readonly id="generated-codes">${esc(codes)}</textarea>
        <div class="flex gap-8 mt-16"><button class="btn btn-primary" data-action="copy-generated-codes">Copy All</button><button class="btn" data-action="close-modal">Close</button></div>`);
      return;
    }
    if (kind === 'wechat-config') {
      const payload = {};
      for (const [key, value] of Object.entries(data)) {
        if (String(value).trim()) payload[key] = value;
      }
      await api('/wechat/config', { method: 'PUT', body: payload });
      toast('WeChat Official Account settings saved', 'success');
      render();
      return;
    }
    if (kind === 'wechat-menu') {
      await api('/wechat/menu', { method: 'POST', body: { items: data.items || '' } });
      toast('Menu published to WeChat', 'success');
      return;
    }
    if (kind === 'wechat-reply') {
      const keywords = String(data.keyword_replies || '').split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
        const sep = line.indexOf('|');
        if (sep < 0) return { keyword: line, reply: line };
        return { keyword: line.slice(0, sep).trim(), reply: line.slice(sep + 1).trim() };
      });
      await api('/wechat/config', { method: 'PUT', body: {
        wx_follow_reply: data.follow_reply || '',
        wx_keyword_replies: JSON.stringify(keywords),
      } });
      toast('Auto-reply saved', 'success');
      return;
    }
    if (kind === 'backup-create') {
      const res = await api('/admin/backups', { method: 'POST', body: { name: data.name, note: data.note } });
      toast(`Backup created: ${res.item.row_count} record(s)`, 'success');
      render();
      return;
    }
    if (kind === 'suggest-update') {
      const sid = String(form.dataset.id || '');
      await api(`/admin/suggestions/${encodeURIComponent(sid)}`, { method: 'PUT', body: data });
      closeModal();
      toast('Status saved', 'success');
      render();
      return;
    }
    if (kind === 'suggest-filter') {
      const u = new URLSearchParams();
      if (data.status) u.set('status', data.status);
      if (data.search) u.set('search', data.search);
      navigate(`/admin/suggestions${u.toString() ? '?' + u.toString() : ''}`);
      return;
    }
    if (kind === 'log-filter') {
      const u = new URLSearchParams();
      if (data.category) u.set('category', data.category);
      if (data.status) u.set('status', data.status);
      if (data.search) u.set('search', data.search);
      navigate(`/admin/logs${u.toString() ? '?' + u.toString() : ''}`);
      return;
    }
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function handleAction(el) {
  const action = el.dataset.action;
  const id = el.dataset.id;

  // 主题能力包未启用时，即使残留旧按钮也不执行对应动作
  if (action?.startsWith('arcade-') && !featureOn('arcade')) { toast('이 기능은 활성화되지 않았습니다', 'error'); return; }
  if (['new-announcement', 'edit-announcement', 'toggle-announcement', 'delete-announcement'].includes(action) && !featureOn('announcements')) {
    toast('이 기능은 활성화되지 않았습니다', 'error'); return;
  }

  // 后台侧栏：分组菜单折叠 / 展开 (状态本地持久化)
  if (action === 'toggle-admin-group') {
    const group = el.dataset.group || '';
    const wrap = el.closest('.admin-side-group');
    if (!wrap || !group) return;
    const isCollapsed = wrap.classList.toggle('collapsed');
    el.setAttribute('aria-expanded', String(!isCollapsed));
    const list = adminCollapsedGroups().filter((x) => x !== group);
    if (isCollapsed) list.push(group);
    saveAdminCollapsedGroups(list);
    return;
  }

  // 手机端折叠导航开关
  if (action === 'toggle-mobile-nav') {
    const header = el.closest('.site-header');
    const panel = header?.querySelector('.mobile-nav-panel');
    if (!panel) return;
    const willOpen = !header.classList.contains('mobile-nav-open');
    header.classList.toggle('mobile-nav-open', willOpen);
    el.setAttribute('aria-expanded', String(willOpen));
    el.setAttribute('aria-label', willOpen ? '메뉴 닫기' : '메뉴 열기');
    el.innerHTML = mobileNavBtnHtml(willOpen);
    return;
  }

  // 单主题浅色/深色切换 (前台，主题支持时)
  if (action === 'toggle-mag-mode') {
    if (!magThemeSupportsSwitch() || document.body.classList.contains('admin-view')) return;
    const next = magMode() === 'dark' ? 'light' : 'dark';
    localStorage.setItem(MAG_MODE_KEY, next);
    applyMagMode();
    render();
    toast(next === 'dark' ? '다크 모드로 전환했습니다' : '라이트 모드로 전환했습니다', 'success');
    return;
  }

  // 退出登录：调用后端销毁会话，并清理本地登录态
  if (action === 'logout') {
    try { await api('/auth/logout', { method: 'POST' }); } catch (e) { /* 接口异常也要清本地 */ }
    state.user = null;
    state.token = '';
    try { localStorage.removeItem('uebar-token'); } catch (e) { /* ignore */ }
    toast('로그아웃되었습니다', 'success');
    navigate('/');
    return;
  }

  /* 街机游戏库 */
  if (action === 'arcade-unlock') {
    if (!state.user) { toast('먼저 로그인해 주세요', 'error'); location.href = '/login'; return; }
    const price = Number(el.dataset.price || 0);
    if (!confirm(`${price} 포인트를 사용해 이 사이트의 모든 다운로드 코드를 열까요? 한 번 열면 영구적으로 유지됩니다.`)) return;
    try {
      const res = await api(`/arcade/games/${id}/unlock`, { method: 'POST' });
      if (state.user) state.user.points = res.balance;
      toast('Unlocked — access codes are now shown', 'success');
      render();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-reveal') {
    // 免费但需登录：重新拉取详情即可拿到提取码
    const codeEls = document.querySelectorAll('.arcade-detail [data-code-text]');
    const slug = location.pathname.slice('/game/'.length);
    try {
      const res = await api(`/arcade/game/${encodeURIComponent(slug)}`);
      const unlocked = res.item.unlocked;
      if (!unlocked) { toast('먼저 로그인해 주세요', 'error'); return; }
      // 用接口返回的提取码按网盘顺序填充
      const pairs = res.item.drives.filter((d) => d.hasCode && d.code);
      codeEls.forEach((c, i) => {
        if (pairs[i]) { c.textContent = pairs[i].code; c.hidden = false; }
      });
      toast('코드가 표시되었습니다', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-copy-code') {
    const code = el.dataset.code || '';
    try { await navigator.clipboard.writeText(code); toast('코드가 복사되었습니다', 'success'); }
    catch { toast('복사에 실패했습니다. 직접 복사해 주세요.', 'error'); }
    return;
  }
  if (action === 'arcade-download') {
    try { await api(`/arcade/games/${id}/download`, { method: 'POST' }).catch(() => {}); } catch { /* ignore */ }
    return;
  }
  if (action === 'arcade-rate') {
    if (!state.user) { toast('평가하려면 로그인해 주세요', 'error'); return; }
    const score = Number(el.dataset.score || 5);
    try {
      const res = await api(`/arcade/games/${id}/rate`, { method: 'POST', body: { score } });
      document.querySelectorAll('.arcade-detail .rating-star').forEach((s) => {
        s.classList.toggle('is-active', Number(s.dataset.score || 0) <= score);
      });
      const scoreLabel = document.querySelector('.arcade-detail-score span');
      if (scoreLabel) scoreLabel.textContent = `★ ${res.avg.toFixed(1)}`;
      toast('평가가 제출되었습니다', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-report-form') {
    const reason = prompt('문제를 설명해 주세요 (예: 만료된 링크, 잘못된 코드):');
    if (!reason || !reason.trim()) return;
    const driveKeys = Array.from(document.querySelectorAll('.arcade-detail .dl-card')).map((c) => c.dataset.key || '');
    try {
      await api(`/arcade/games/${id}/report`, { method: 'POST', body: { reason: reason.trim(), drive_key: driveKeys[0] || '' } });
      toast('피드백이 제출되었습니다. 감사합니다!', 'success');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }

  /* 街机游戏后台管理 */
  if (action === 'arcade-new-game') { openArcadeGameEditor(null); return; }
  if (action === 'arcade-edit-game') {
    try {
      const res = await api('/arcade/games?admin=1&limit=100');
      const g = (res.items || []).find((x) => x.id === id);
      if (g) openArcadeGameEditor(g); else toast('게임을 찾을 수 없습니다', 'error');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-delete-game') {
    if (!confirm('Delete this game? Its unlocks, ratings, and feedback will also be deleted.')) return;
    try { await api(`/arcade/games/${id}`, { method: 'DELETE' }); toast('Game deleted', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-publish') {
    if (!confirm('Approve this submission and publish it to the game library?')) return;
    try { await api(`/arcade/games/${id}/publish`, { method: 'POST', body: { status: 'published' } }); toast('Approved and published', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'arcade-handle-report') {
    const status = el.dataset.status || 'resolved';
    try { await api(`/arcade/reports/${id}`, { method: 'POST', body: { status } }); toast(status === 'ignored' ? 'Ignored' : 'Marked as handled', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }

  if (action === 'new-announcement') { openAnnouncementEditor(null); return; }
  if (action === 'edit-announcement') {
    try {
      const res = await api('/announcements?admin=1');
      const a = (res.items || []).find((x) => x.id === id);
      if (a) openAnnouncementEditor(a); else toast('Announcement not found', 'error');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'toggle-announcement') {
    try { await api(`/announcements/${id}/toggle`, { method: 'POST' }); toast('Status updated', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'delete-announcement') {
    if (!confirm('Delete this announcement?')) return;
    try { await api(`/announcements/${id}`, { method: 'DELETE' }); toast('Announcement deleted', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'close-announcement') { closeAnnouncementModal(); return; }
  if (action === 'reset-logo') {
    try {
      const res = await api('/settings', { method: 'PUT', body: { logo_image: '' } });
      state.settings = res.settings;
      toast('Default logo restored', 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'new-theme') { openThemeEditor(null); return; }
  if (action === 'edit-theme') {
    try {
      const res = await api('/themes');
      const t = (res.items || []).find((x) => x.id === id);
      if (t) openThemeEditor(t); else toast('Theme not found', 'error');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'activate-theme') {
    try {
      await api(`/themes/${id}/activate`, { method: 'POST' });
      state.runtimeLoaded = false;
      await loadRuntimeAssets(true);
      toast('Theme activated', 'success');
      render();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'export-theme') {
    try {
      const res = await api('/themes');
      const t = (res.items || []).find((x) => x.id === id);
      if (t) downloadJson(`theme-${t.id}.json`, t);
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'delete-theme') {
    if (!confirm('Delete this theme? This can’t be undone.')) return;
    try { await api(`/themes/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'import-theme') { const input = document.getElementById('theme-upload'); if (input) input.click(); return; }
  if (action === 'new-plugin') { openPluginEditor(null); return; }
  if (action === 'edit-plugin') {
    try {
      const res = await api('/plugins?admin=1');
      const p = (res.items || []).find((x) => x.id === id);
      if (p) openPluginEditor(p); else toast('Plugin not found', 'error');
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'export-plugin') {
    try {
      const res = await api('/plugins?admin=1');
      const p = (res.items || []).find((x) => x.id === id);
      if (p) downloadJson(`plugin-${p.id}.json`, p);
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'delete-plugin') {
    if (!confirm('Delete this plugin? This can’t be undone.')) return;
    try { await api(`/plugins/${id}`, { method: 'DELETE' }); state.runtimeLoaded = false; toast('Deleted', 'success'); render(); }
    catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (action === 'import-plugin') { const input = document.getElementById('plugin-upload'); if (input) input.click(); return; }
  if (action === 'auth-tab') { navigate(`/${el.dataset.mode}`); return; }
  if (action === 'refresh-captcha') { loadCaptcha(); return; }
  if (action === 'close-modal') { closeModal(); return; }
  if (action === 'buy') { await buyItem(el.dataset.type, id); return; }
  if (action === 'pay') { await payOrder(id); return; }
  if (action === 'pay-status') { await checkPayStatus(id); return; }
  if (action === 'pay-check') {
    try {
      const provider = el.dataset.provider;
      const res = await api(`/pay/config/check?provider=${encodeURIComponent(provider)}`);
      if (res.ok) toast(`${provider === 'alipay' ? 'Alipay' : 'WeChat Pay'} is fully configured${res.sandbox ? ' (sandbox)' : ''}`, 'success');
      else toast(`Missing settings: ${(res.missing || []).join(', ')}`, 'error');
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'copy-card' || action === 'copy-generated-codes') {
    const text = action === 'copy-card' ? el.dataset.code : (document.getElementById('generated-codes')?.value || '');
    try { await navigator.clipboard.writeText(text); toast('Copied', 'success'); }
    catch { toast('복사에 실패했습니다. 선택하여 직접 복사해 주세요.', 'error'); }
    return;
  }
  if (action === 'delete-card') {
    if (!confirm('Delete this unused redemption code?')) return;
    try { await api(`/pay/cards/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'share') {
    try { await navigator.clipboard.writeText(location.href); toast('링크가 복사되었습니다', 'success'); }
    catch { toast('복사에 실패했습니다. 주소창에서 링크를 복사해 주세요.', 'error'); }
    return;
  }
  if (action === 'like') {
    if (!state.user) { toast('먼저 로그인해 주세요', 'error'); navigate('/login'); return; }
    try {
      await api(`/posts/${id}/like`, { method: 'POST' });
      toast('좋아요 감사합니다!', 'success');
      const btn = el;
      btn.textContent = 'Liked';
      btn.disabled = true;
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'muse-test') {
    try {
      const res = await api('/admin/muse/test', { method: 'POST' });
      toast(res.message || 'Connected successfully', 'success');
    } catch (e) { toast(e.message || 'Connection failed', 'error'); }
    return;
  }
  if (action === 'muse-clear') {
    state.aiDraft = null;
    render();
    return;
  }
  if (action === 'muse-publish') {
    const draft = state.aiDraft;
    if (!draft) { toast('Please generate a draft first', 'error'); return; }
    const title = document.getElementById('muse-title')?.value.trim();
    const excerpt = document.getElementById('muse-excerpt')?.value || '';
    const contentMd = document.getElementById('muse-content')?.value || '';
    if (!title || !contentMd) { toast('Title and body can’t be empty', 'error'); return; }
    const status = el.dataset.status === 'draft' ? 'draft' : 'published';
    if (status === 'published' && !confirm('Publish this article now?')) return;
    try {
      const res = await api('/posts', {
        method: 'POST',
        body: {
          title,
          excerpt,
          content_md: contentMd,
          category_id: draft.category_id || null,
          tag_names: draft.article.tags || [],
          type: 'post',
          status,
        },
      });
      state.aiDraft = null;
      toast(status === 'published' ? 'Article published' : 'Saved to drafts', 'success');
      navigate('/admin/posts');
      return;
    } catch (e) { toast(e.message || 'Save failed', 'error'); }
    return;
  }
  if (action === 'muse-bulk-clear') {
    state.aiBatch = null;
    render();
    return;
  }
  if (action === 'muse-bulk-publish') {
    const batch = state.aiBatch;
    if (!batch) { toast('Please run bulk generation first', 'error'); return; }
    const status = el.dataset.status === 'draft' ? 'draft' : 'published';
    // 收集勾选的成功项，逐篇读取用户编辑后的内容
    const picked = [];
    document.querySelectorAll('[data-batch-check]:checked').forEach((c) => {
      const i = Number(c.dataset.batchCheck);
      const title = document.getElementById(`batch-title-${i}`)?.value.trim() || '';
      const excerpt = document.getElementById(`batch-excerpt-${i}`)?.value || '';
      const contentMd = document.getElementById(`batch-content-${i}`)?.value || '';
      const item = (batch.items || [])[i];
      if (item?.ok && title && contentMd) picked.push({ title, excerpt, contentMd, tags: item.article?.tags || [] });
    });
    if (!picked.length) { toast('No articles selected to publish (or the title/body is empty)', 'error'); return; }
    if (status === 'published' && !confirm(`Publish the ${picked.length} selected article(s) now?`)) return;
    const original = el.textContent;
    let okCount = 0, failCount = 0;
    try {
      for (let i = 0; i < picked.length; i++) {
        const p = picked[i];
        el.disabled = true;
        el.textContent = `Saving ${i + 1}/${picked.length}…`;
        try {
          await api('/posts', {
            method: 'POST',
            body: {
              title: p.title,
              excerpt: p.excerpt,
              content_md: p.contentMd,
              category_id: batch.category_id || null,
              tag_names: p.tags,
              type: 'post',
              status,
            },
          });
          okCount++;
        } catch (e) { failCount++; }
      }
      state.aiBatch = null;
      const msg = `${status === 'published' ? 'Published' : 'Saved to drafts'} ${okCount} article(s)${failCount ? ', failed: ' + failCount + ' article(s)' : ''}`;
      toast(msg, failCount ? 'error' : 'success');
      if (okCount) navigate('/admin/posts');
      else render();
    } finally {
      el.disabled = false;
      el.textContent = original;
    }
    return;
  }
  if (action === 'migrate-slugs') {
    if (!confirm('Convert Chinese article slugs to pinyin in bulk? Old links will redirect to the new URLs automatically, so SEO value is preserved.')) return;
    try {
      const res = await api('/posts/migrate-slugs', { method: 'POST' });
      toast(`Converted ${res.converted} article(s), skipped ${res.skipped} article(s)`, 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'bulk-post') {
    const ids = [...document.querySelectorAll('.post-row-check:checked')].map((c) => c.value);
    const op = el.dataset.op;
    if (!ids.length) { toast('Please select articles first', 'error'); return; }
    const labels = { publish: 'Publish in Bulk', draft: 'Move to Drafts', 'clear-hero': 'Remove from Featured Slot', delete: 'Delete in Bulk' };
    const body = { action: op, ids };
    if (op === 'category') {
      const catId = document.getElementById('post-bulk-category')?.value || '';
      if (!catId) { toast('Please choose a destination category', 'error'); return; }
      body.category_id = catId;
    } else if (op === 'delete') {
      if (!confirm(`Delete the ${ids.length} selected article(s)? This can’t be undone.`)) return;
    } else {
      if (!confirm(`Apply this action to the ${ids.length} selected article(s): "${labels[op] || op}"?`)) return;
    }
    try {
      const res = await api('/posts/bulk', { method: 'POST', body });
      toast(`Processed ${res.affected} article(s) (${op === 'category' ? 'Category changed' : labels[op] || op})`, 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'new-post') { navigate('/editor?type=post'); return; }
  if (action === 'new-page') { navigate('/editor?type=page'); return; }
  if (action === 'edit-post') { navigate(`/editor?type=post&id=${encodeURIComponent(id)}`); return; }
  if (action === 'edit-page') { navigate(`/editor?type=page&id=${encodeURIComponent(id)}`); return; }
  if (action === 'delete-post' || action === 'delete-page') {
    const label = action === 'delete-page' ? 'page' : 'article';
    if (!confirm(`Delete this ${label}? This can’t be undone.`)) return;
    try { await api(`/posts/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'new-category') {
    openCategoryEditor(null);
    return;
  }
  if (action === 'edit-category') {
    const res = await api('/categories');
    const cat = (res.items || []).find((c) => c.id === id);
    if (!cat) { toast('Category not found', 'error'); return; }
    openCategoryEditor(cat);
    return;
  }
  if (action === 'delete-category') {
    if (!confirm('Delete this category? Its articles will become "Uncategorized" and won’t be deleted.')) return;
    try { await api(`/categories/${id}`, { method: 'DELETE', body: {} }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'move-category') {
    try {
      const res = await api('/categories');
      const list = (res.items || []).slice();
      const idx = list.findIndex((c) => c.id === id);
      const target = idx + (el.dataset.dir === 'up' ? -1 : 1);
      if (idx < 0 || target < 0 || target >= list.length) return;
      [list[idx], list[target]] = [list[target], list[idx]];
      for (let i = 0; i < list.length; i++) {
        const next = (i + 1) * 10;
        if (Number(list[i].sort_order) !== next) {
          await api(`/categories/${list[i].id}`, { method: 'PUT', body: { ...list[i], sort_order: next } });
        }
      }
      toast('Order updated', 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'approve-comment') {
    try { await api(`/comments/${id}`, { method: 'PUT', body: { status: 'approved' } }); toast('Comment approved', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-comment') {
    if (!confirm('Delete this comment?')) return;
    try { await api(`/comments/${id}`, { method: 'DELETE', body: {} }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'new-thread') {
    if (!state.user) { toast('먼저 로그인해 주세요', 'error'); navigate('/login'); return; }
    navigate(`/editor/thread?board=${encodeURIComponent(el.dataset.board || '')}`);
    return;
  }
  if (action === 'delete-thread') {
    if (!confirm('이 글과 모든 답글을 삭제할까요?')) return;
    try { await api(`/forum/thread/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); navigate('/forum'); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-reply') {
    if (!confirm('이 답글을 삭제할까요?')) return;
    try { await api(`/forum/reply/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-forum-board') {
    if (!confirm('Delete this board and all its topics? This can’t be undone.')) return;
    try { await api(`/forum/boards/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-link-category') {
    if (!confirm('Delete this category and all links in it?')) return;
    try { await api(`/link-categories/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-link') {
    try { await api(`/links/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'new-point-package') {
    openPointPackageEditor(null);
    return;
  }
  if (action === 'edit-point-package') {
    const res = await api('/point-packages?admin=1');
    const pkg = (res.items || []).find((p) => p.id === id);
    if (!pkg) { toast('Package not found', 'error'); return; }
    openPointPackageEditor(pkg);
    return;
  }
  if (action === 'delete-point-package') {
    if (!confirm('Delete this points package? Existing orders won’t be affected.')) return;
    try { await api(`/point-packages/${id}`, { method: 'DELETE' }); toast('Deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'pick-avatar') {
    try {
      const res = await api('/users/me', { method: 'PUT', body: { avatar: id } });
      state.user = res.user;
      const field = document.getElementById('avatar-field');
      if (field) field.value = id;
      const preview = document.getElementById('avatar-preview');
      if (preview) preview.innerHTML = avatar(state.user, 'lg');
      document.querySelectorAll('.avatar-choice').forEach((b) => b.classList.toggle('selected', b.dataset.id === id));
      toast('프로필 사진이 업데이트되었습니다', 'success');
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-attachment') {
    if (!confirm('이 파일을 삭제할까요? 되돌릴 수 없습니다.')) return;
    try { await api(`/attachments/${id}`, { method: 'DELETE' }); toast('파일이 삭제되었습니다', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'select-unused-attachment') {
    const unused = Array.from(document.querySelectorAll('tr[data-att-unused="1"]'));
    if (!unused.length) { toast('No unreferenced attachments right now', 'info'); return; }
    let count = 0;
    unused.forEach((row) => {
      const box = row.querySelector('[data-att-check]');
      if (box && !box.checked) { box.checked = true; count += 1; }
    });
    syncAttachmentSelection();
    toast(`Selected ${unused.length} unreferenced attachment(s)${count ? ` (${count} newly added)` : ' (all were already selected)'}`, 'success');
    return;
  }
  if (action === 'bulk-copy-attachment') {
    const picked = selectedAttachments();
    if (!picked.length) { toast('복사할 파일을 선택해 주세요', 'error'); return; }
    const text = picked.map((a) => location.origin + a.url).join('\n');
    try { await navigator.clipboard.writeText(text); toast(`Copied ${picked.length} link(s)`, 'success'); }
    catch { toast('복사에 실패했습니다. 직접 복사해 주세요.', 'error'); }
    return;
  }
  if (action === 'bulk-delete-attachment') {
    const picked = selectedAttachments();
    if (!picked.length) { toast('삭제할 파일을 선택해 주세요', 'error'); return; }
    if (!confirm(`선택한 파일 ${picked.length}개를 삭제할까요? 되돌릴 수 없습니다.`)) return;
    try {
      const res = await api('/attachments/batch-delete', { method: 'POST', body: { ids: picked.map((a) => a.id) } });
      toast(`Deleted ${res.deleted} file(s)${res.skipped ? `, skipped ${res.skipped} (no permission or unchanged)` : ''}`, 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'copy-attachment') {
    const url = el.dataset.url || '';
    try { await navigator.clipboard.writeText(location.origin + url); toast('링크가 복사되었습니다', 'success'); }
    catch { toast('복사에 실패했습니다. 링크를 직접 복사해 주세요.', 'error'); }
    return;
  }
  if (action === 'set-avatar') {
    try {
      const res = await api('/users/me', { method: 'PUT', body: { avatar: el.dataset.url || '' } });
      state.user = res.user;
      toast('프로필 사진이 업데이트되었습니다', 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'delete-menu-item') {
    const menu = el.dataset.menu;
    const idx = Number(el.dataset.index);
    const key = menu === 'header' ? 'header_menu' : 'footer_menu';
    let items = [];
    try { items = JSON.parse(state.settings[key] || '[]'); } catch { items = []; }
    if (!Array.isArray(items)) items = [];
    items.splice(idx, 1);
    try {
      const res = await api('/settings', { method: 'PUT', body: { [key]: JSON.stringify(items) } });
      state.settings = res.settings; toast('Menu item deleted', 'success'); render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'wechat-login') {
    try {
      const res = await api('/auth/wechat/url');
      location.href = res.url;
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'wechat-test') {
    try {
      await api('/wechat/test', { method: 'POST', body: { force: true }, silent: true });
      toast('WeChat Official Account connection is working', 'success');
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'wechat-menu-pull') {
    try {
      const res = await api('/wechat/menu');
      const area = document.querySelector('[data-form="wechat-menu"] textarea');
      if (area) area.value = res.lines || '';
      toast('WeChat menu loaded', 'success');
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'wechat-menu-delete') {
    if (!confirm('Delete the Official Account’s current custom menu?')) return;
    try { await api('/wechat/menu', { method: 'DELETE' }); toast('WeChat menu deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'wechat-sync') {
    try {
      await api('/wechat/sync', { method: 'POST', body: { post_id: id } });
      toast('Synced to the Official Account drafts', 'success');
      render();
    } catch (e) { toast(e.message, 'error'); render(); }
    return;
  }
  if (action === 'backup-download') {
    try {
      const token = state.token || '';
      const resp = await fetch(`${API}/admin/backups/${encodeURIComponent(id)}/download`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!resp.ok) throw new Error('Download failed');
      const blob = await resp.blob();
      const cd = resp.headers.get('content-disposition') || '';
      const m = cd.match(/filename="?([^";]+)"?/);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = m ? m[1] : `backup-${id}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      toast('Backup download started', 'success');
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'backup-restore') {
    const name = el.dataset.name || 'this backup';
    if (!confirm(`Restore from backup "${name}"?\n\nAll current site data will be overwritten with the backup data. A "pre-restore snapshot" will be created automatically first, which you can find in the backup list to roll back.`)) return;
    try {
      const res = await api(`/admin/backups/${encodeURIComponent(id)}/restore`, { method: 'POST', body: { safety_backup: true } });
      toast(`Restore complete: ${res.tables} table(s), ${res.rows} record(s)`, 'success');
      render();
    } catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'backup-delete') {
    if (!confirm('Delete this backup? The snapshot file can’t be recovered.')) return;
    try { await api(`/admin/backups/${encodeURIComponent(id)}`, { method: 'DELETE' }); toast('Backup deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'logs-clear') {
    if (!confirm('Clear all activity logs? This can’t be undone.')) return;
    try { await api('/admin/logs', { method: 'DELETE' }); toast('Logs cleared', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
  if (action === 'suggest-edit') {
    const note = el.dataset.note || '';
    const cur = el.dataset.status || 'pending';
    const curTitle = el.dataset.title || 'this suggestion';
    openModal(`
      <h3 style="margin-top:0">Review Suggestion</h3>
      <p class="text-muted text-sm">${esc(curTitle)}</p>
      <form data-form="suggest-update" data-id="${esc(id)}">
        <div class="form-row"><label>Status</label>
          <select class="input" name="status">
            ${[['pending', 'Pending'], ['reviewing', 'In Review'], ['adopted', 'Adopted'], ['closed', 'Closed']].map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('')}
          </select>
        </div>
        <div class="form-row"><label>Admin Notes <span class="text-muted text-sm">(optional, admin only)</span></label>
          <textarea class="input" name="admin_note" rows="4" placeholder="e.g., Planned for the next release">${esc(note)}</textarea>
        </div>
        <div class="flex gap-8 mt-16"><button class="btn btn-primary">Save</button><button type="button" class="btn" data-action="close-modal">취소</button></div>
      </form>`);
    return;
  }
  if (action === 'suggest-delete') {
    if (!confirm('Delete this suggestion? It can’t be recovered.')) return;
    try { await api(`/admin/suggestions/${encodeURIComponent(id)}`, { method: 'DELETE' }); toast('Suggestion deleted', 'success'); render(); }
    catch (e) { toast(e.message, 'error'); }
    return;
  }
}

document.addEventListener('click', (e) => {
  // 图片灯箱：工具条 / 缩略图 / 正文图片 / 点击遮罩Close
  const lbThumb = e.target.closest('[data-lb-index]');
  if (lbThumb) {
    e.preventDefault();
    lightboxState.index = Number(lbThumb.dataset.lbIndex) || 0;
    lightboxState.zoom = 1;
    stopLightboxSlideshow();
    updateLightbox();
    return;
  }
  const lbActionEl = e.target.closest('[data-lb-action]');
  if (lbActionEl) {
    e.preventDefault();
    handleLightboxAction(lbActionEl.dataset.lbAction, lbActionEl);
    return;
  }
  const articleImg = e.target.closest('.article .markdown img');
  if (articleImg && !articleImg.closest('[data-rich-editor]')) {
    e.preventDefault();
    openLightbox(articleImg);
    return;
  }
  if (lightboxRoot() && !e.target.closest('.image-lightbox')) closeLightbox();
  // 手机端导航：点击面板外或导航链接后收起 (面板内按钮交给各自逻辑)
  const openHeader = document.querySelector('.site-header.mobile-nav-open');
  if (openHeader && !e.target.closest('.mobile-nav-panel') && !e.target.closest('[data-action="toggle-mobile-nav"]')) {
    openHeader.classList.remove('mobile-nav-open');
    const btn = openHeader.querySelector('.mobile-nav-toggle');
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('aria-label', '메뉴 열기');
      btn.innerHTML = mobileNavBtnHtml(false);
    }
  }
  // 富文本编辑器工具栏
  const emojiBtn = e.target.closest('[data-emoji]');
  if (emojiBtn) {
    const editor = emojiBtn.closest('[data-rich-editor]')?.querySelector('[data-rich-body]');
    if (editor) { richRestore(editor); document.execCommand('insertText', false, emojiBtn.dataset.emoji); richSaveRange(); richSync(editor); }
    return;
  }
  const cmdEl = e.target.closest('[data-cmd]');
  if (cmdEl && cmdEl.closest('[data-rich-editor]')) {
    // 字体/字号下拉框, 颜色选择器依赖原生交互 (点击展开面板)，
    // 不能 preventDefault 或把焦点抢回正文，否则无法选择；它们的值由下方 change 事件处理。
    if (cmdEl.tagName === 'SELECT' || (cmdEl.tagName === 'INPUT' && cmdEl.type === 'color')) return;
    e.preventDefault();
    const editor = cmdEl.closest('[data-rich-editor]').querySelector('[data-rich-body]');
    if (!editor) return;
    const cmd = cmdEl.dataset.cmd;
    if (cmd === 'emoji') {
      const panel = cmdEl.closest('.rich-toolbar')?.querySelector('.rich-emoji-panel');
      if (panel) panel.style.display = panel.style.display === 'none' ? 'flex' : 'none';
      return;
    }
    if (cmd === 'image') { cmdEl.closest('[data-rich-editor]').querySelector('[data-rich-image-input]')?.click(); return; }
    if (cmd === 'attach') { cmdEl.closest('[data-rich-editor]').querySelector('[data-rich-attach-input]')?.click(); return; }
    if (cmd === 'at') { richRestore(editor); document.execCommand('insertText', false, '@'); richSaveRange(); richSync(editor); return; }
    if (cmd === 'hr') { richRestore(editor); document.execCommand('insertHTML', false, '<hr>'); richSaveRange(); richSync(editor); return; }
    if (cmd === 'source') {
      const wrap = cmdEl.closest('[data-rich-editor]');
      const source = wrap.querySelector('[data-rich-source]');
      const showingSource = source.style.display !== 'none';
      if (showingSource) { editor.innerHTML = sanitizeHtml(source.value); source.style.display = 'none'; editor.style.display = ''; cmdEl.textContent = 'MD'; }
      else { source.value = editor.innerHTML; editor.style.display = 'none'; source.style.display = 'block'; cmdEl.textContent = 'WYSIWYG'; }
      richSync(editor);
      return;
    }
    richRestore(editor);
    if (cmd === 'formatBlock') document.execCommand('formatBlock', false, cmdEl.dataset.value || 'blockquote');
    else document.execCommand(cmd, false, null);
    richSaveRange();
    richSync(editor);
    return;
  }
  const coverSwatch = e.target.closest('.cover-swatch');
  if (coverSwatch) {
    const picker = coverSwatch.closest('[data-cover-picker]');
    picker.querySelectorAll('.cover-swatch').forEach((el) => el.classList.toggle('active', el === coverSwatch));
    const form = coverSwatch.closest('form');
    const hidden = form?.querySelector('input[name="cover"]');
    if (hidden) hidden.value = coverSwatch.dataset.cover;
    return;
  }
  const trackEl = e.target.closest('[data-track]');
  if (trackEl) {
    api(`/links/click/${trackEl.dataset.track}`, { method: 'POST' }).catch(() => {});
    return;
  }
  const actionEl = e.target.closest('[data-action]');
  if (actionEl) {
    e.preventDefault();
    handleAction(actionEl);
    return;
  }
  const link = e.target.closest('[data-link]');
  if (link) {
    e.preventDefault();
    const href = link.getAttribute('data-href') || link.getAttribute('href');
    if (href) navigate(href);
  }
});

document.addEventListener('keydown', (e) => {
  if (!lightboxRoot()) return;
  if (e.key === 'Escape') { e.preventDefault(); closeLightbox(); }
  else if (e.key === 'ArrowRight') { e.preventDefault(); stopLightboxSlideshow(); lbStep(1); }
  else if (e.key === 'ArrowLeft') { e.preventDefault(); stopLightboxSlideshow(); lbStep(-1); }
  else if (e.key === '+' || e.key === '=') { e.preventDefault(); lbZoom(0.15); }
  else if (e.key === '-') { e.preventDefault(); lbZoom(-0.15); }
});

document.addEventListener('wheel', (e) => {
  if (!lightboxRoot()) return;
  e.preventDefault();
  lbZoom(e.deltaY < 0 ? 0.1 : -0.1);
}, { passive: false });

document.addEventListener('input', (e) => {
  if (e.target?.name === 'title' && e.target.maxLength > 0) {
    const counter = e.target.closest('.form-row')?.querySelector('[data-title-count]');
    if (counter) counter.textContent = Math.max(0, e.target.maxLength - e.target.value.length);
  }
  // Generate in Bulk：实时统计主题数 (最多 10 newly added)
  if (e.target?.name === 'topics' && e.target.closest('form[data-form="muse-bulk"]')) {
    const counter = document.getElementById('muse-topic-count');
    const lines = String(e.target.value || '').split('\n').map((s) => s.trim()).filter(Boolean);
    if (counter) counter.textContent = lines.length > 10 ? `You’ve entered ${lines.length} topics · only the first 10 will be used` : `You’ve entered ${lines.length} topic(s)`;
  }
  // 封面样式：颜色选择实时预览
  if (e.target?.dataset?.coverPair) {
    const n = e.target.dataset.coverPair;
    const item = e.target.closest('.cover-color-item');
    const preview = item?.querySelector('.cover-color-preview');
    const a = item?.querySelector(`input[name="cover_${n}_a"]`)?.value || '#5b5bd6';
    const b = item?.querySelector(`input[name="cover_${n}_b"]`)?.value || '#8f7de8';
    if (preview) preview.style.background = `linear-gradient(135deg, ${a}, ${b})`;
  }
  // Logo 地址输入实时预览 (留空回退主题默认 / Built-in Logo)
  if (e.target?.closest('form[data-form="logo"]') && e.target.name === 'logo_image') {
    const box = document.getElementById('logo-preview');
    const label = document.getElementById('logo-source');
    const raw = String(e.target.value || '').trim();
    if (label) label.textContent = raw && raw !== DEFAULT_LOGO ? 'Custom Logo' : (state.themeBrandLogo ? 'Theme Default Logo' : 'Built-in Logo');
    if (box) {
      const src = logoPreviewSrc(raw);
      box.innerHTML = `<img class="brand-logo-img" src="${esc(src)}" alt="UE8" onerror="this.onerror=null;this.src='${DEFAULT_LOGO}'">`;
    }
  }
});

document.addEventListener('submit', (e) => {
  const form = e.target.closest('[data-form]');
  if (!form) return;
  e.preventDefault();
  submitForm(form);
});

// AI 写作服务商预设 (与后端 muse.ts PROVIDER_PRESETS 保持一致)
const MUSE_PRESETS = {
  zhipu: { baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.7-flash', imageModel: 'cogview-3-flash' },
  muse: { baseUrl: 'https://api.meta.ai/v1', model: 'muse-wonder-1.0', imageModel: '' },
  custom: { baseUrl: '', model: '', imageModel: '' },
};

document.addEventListener('change', (e) => {
  const radio = e.target;
  // AI 写作：选服务商预设自动填入接口地址/模型/生图模型
  if (radio && radio.matches && radio.matches('[data-muse-provider]')) {
    const form = radio.closest('form');
    const p = MUSE_PRESETS[radio.value];
    if (form && p) {
      const setVal = (name, val) => { const el = form.querySelector(`[name="${name}"]`); if (el) el.value = val; };
      if (p.baseUrl) setVal('base_url', p.baseUrl);
      if (p.model) setVal('model', p.model);
      setVal('image_model', p.imageModel);
    }
  }
  // 后台article列表：全选 / 单选同步计数
  if (radio && radio.matches && radio.matches('.post-select-all')) {
    document.querySelectorAll('.post-row-check').forEach((c) => { c.checked = radio.checked; });
    syncPostBulkBar();
  } else if (radio && radio.matches && radio.matches('.post-row-check')) {
    const all = document.querySelector('.post-select-all');
    const rows = [...document.querySelectorAll('.post-row-check')];
    if (all) all.checked = rows.length > 0 && rows.every((c) => c.checked);
    syncPostBulkBar();
  }
  // 附件多选：全选 / 单选后同步计数与全选状态
  if (radio && radio.matches && radio.matches('[data-att-select-all]')) {
    document.querySelectorAll('[data-att-check]').forEach((c) => { c.checked = radio.checked; });
    syncAttachmentSelection();
  } else if (radio && radio.matches && radio.matches('[data-att-check]')) {
    syncAttachmentSelection();
  }
  if (radio && radio.name === 'payment_method') {
    document.querySelectorAll('.pay-choice-item').forEach((el) => el.classList.toggle('active', el.contains(radio)));
  }
  // 富文本编辑器：字体 / 字号 / 颜色
  const cmdEl = e.target?.closest?.('[data-cmd]');
  if (cmdEl && cmdEl.closest('[data-rich-editor]') && ['fontName', 'fontSize', 'foreColor', 'hiliteColor'].includes(cmdEl.dataset.cmd)) {
    const editor = cmdEl.closest('[data-rich-editor]').querySelector('[data-rich-body]');
    if (editor) {
      richRestore(editor);
      document.execCommand(cmdEl.dataset.cmd, false, cmdEl.value);
      richSaveRange();
      richSync(editor);
    }
  }
});

document.addEventListener('change', async (e) => {
  const input = e.target;
  // 后台article列表：设置首页头条位
  if (input?.matches?.('[data-action="hero-slot"]')) {
    const postId = input.getAttribute('data-id');
    const slot = Number(input.value) || 0;
    try {
      await api('/posts/hero-slot', { method: 'POST', body: { post_id: postId, hero_slot: slot } });
      toast(slot ? `Set as featured slot ${slot}` : 'Removed from featured slot', 'success');
      // 同位置互斥：刷新列表以同步其它行的下拉状态
      if (slot) render();
    } catch (err) { toast(err.message, 'error'); }
    return;
  }
  if (!input?.id) return;

  if (input.id === 'avatar-upload') {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const item = await uploadAttachmentFile(file, 'avatar');
      const res = await api('/users/me', { method: 'PUT', body: { avatar: item.url } });
      state.user = res.user;
      const field = document.getElementById('avatar-field');
      if (field) field.value = item.url;
      const preview = document.getElementById('avatar-preview');
      if (preview) preview.innerHTML = avatar(state.user, 'lg');
      document.querySelectorAll('.avatar-choice').forEach((b) => b.classList.remove('selected'));
      toast('Profile photo uploaded and saved to the media library', 'success');
    } catch (err) { toast(err.message, 'error'); }
    input.value = '';
    return;
  }

  if (input.id === 'logo-upload') {
    const file = input.files && input.files[0];
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp|svg\+xml)$/i.test(file.type)) {
      toast('Logo must be PNG, JPG, WEBP, or SVG', 'error'); input.value = ''; return;
    }
    if (file.size > 2 * 1024 * 1024) {
      toast('Logo image must be 2 MB or smaller', 'error'); input.value = ''; return;
    }
    const box = document.getElementById('logo-preview');
    const label = document.getElementById('logo-source');
    const objUrl = URL.createObjectURL(file);
    if (box) box.innerHTML = `<img class="brand-logo-img" src="${esc(objUrl)}" alt="Logo preview">`;
    if (label) label.textContent = 'Upload preview…';
    try {
      const item = await uploadAttachmentFile(file, 'logo');
      const res = await api('/settings', { method: 'PUT', body: { logo_image: item.url } });
      state.settings = res.settings;
      const field = document.querySelector('form[data-form="logo"] input[name="logo_image"]');
      if (field) field.value = item.url;
      if (box) { const img = box.querySelector('img'); if (img) img.src = item.url; }
      if (label) label.textContent = 'Custom Logo';
      toast('Logo uploaded and activated', 'success');
      render();
    } catch (err) {
      toast(err.message, 'error');
      if (box) box.innerHTML = `<img class="brand-logo-img" src="${esc(logoPreviewSrc((state.settings || {}).logo_image))}" alt="UE8">`;
      if (label) label.textContent = logoSource().label;
    } finally {
      URL.revokeObjectURL(objUrl);
      input.value = '';
    }
    return;
  }

  if (input.id === 'arcade-cover-upload') {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const item = await uploadAttachmentFile(file, 'arcade-cover');
      const field = document.querySelector('[data-form="arcade-game"] [name="cover"]');
      if (field) field.value = item.url;
      toast('Cover uploaded. It will take effect after you save the game.', 'success');
    } catch (err) { toast(err.message, 'error'); }
    input.value = '';
    return;
  }

  if (input.id === 'attachment-upload' || input.id === 'admin-attachment-upload') {
    try { await uploadAttachmentFiles(input.files, 'file'); }
    catch (err) { toast(err.message, 'error'); }
    input.value = '';
    render();
    return;
  }

  if (input.id === 'theme-upload' || input.id === 'plugin-upload') {
    const file = input.files && input.files[0];
    if (!file) return;
    const isTheme = input.id === 'theme-upload';
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      if (!json || typeof json !== 'object' || !json.name) throw new Error('This file isn’t a valid theme/plugin package (missing the name field)');
      if (isTheme) {
        await api('/themes', { method: 'POST', body: json });
        toast(`Theme "${json.name}" uploaded`, 'success');
      } else {
        await api('/plugins', { method: 'POST', body: json });
        state.runtimeLoaded = false;
        toast(`Plugin "${json.name}" uploaded`, 'success');
      }
      render();
    } catch (err) { toast(`Import failed: ${err.message}`, 'error'); }
    input.value = '';
    return;
  }
});

document.addEventListener('change', async (e) => {
  const input = e.target;
  if (!input || !input.hasAttribute('data-toggle-plugin')) return;
  const id = input.dataset.id;
  try {
    await api(`/plugins/${id}/toggle`, { method: 'POST', body: { enabled: input.checked } });
    state.runtimeLoaded = false;
    toast(input.checked ? 'Plugin enabled' : 'Plugin disabled', 'success');
    render();
  } catch (err) {
    input.checked = !input.checked;
    toast(err.message, 'error');
  }
});

document.addEventListener('change', async (e) => {
  const input = e.target;
  if (!input || input.id !== 'backup-import-file') return;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  if (!confirm(`Restore data from file "${file.name}"?\n\nAll current site data will be overwritten. A pre-restore snapshot will be created automatically first.`)) return;
  try {
    const text = await file.text();
    const res = await api('/admin/backups', { method: 'PUT', body: { file: text, name: file.name } });
    toast(`Import complete: ${res.tables} table(s), ${res.rows} record(s)`, 'success');
    render();
  } catch (err) { toast(err.message, 'error'); }
});

window.addEventListener('popstate', () => render());

/* ---------- router ---------- */

async function render() {
  const app = document.getElementById('app');
  app.innerHTML = header() + `<main class="main"><div class="container">${loading()}</div></main>` + footer();
  try {
    const wxParams = new URLSearchParams(location.search);
    const wxToken = wxParams.get('wx_token');
    if (wxToken) {
      state.token = wxToken;
      localStorage.setItem('uebar-token', wxToken);
      history.replaceState({}, '', location.pathname);
      toast('WeChat으로 로그인되었습니다', 'success');
    }
    const settings = await api('/settings');
    state.settings = settings.settings || {};
    applyThemeSettings();
    await loadRuntimeAssets();
    if (state.token && !state.user) {
      try {
        const me = await api('/auth/me');
        state.user = me.user;
        if (!state.user) { state.token = ''; localStorage.removeItem('uebar-token'); }
      } catch { state.token = ''; localStorage.removeItem('uebar-token'); }
    }
    const path = decodeURIComponent(location.pathname.replace(/\/+$/, '') || '/');
    if (path === '/') return await homePage();
    if (path === '/categories') return await categoriesPage();
    if (path === '/suggest') {
      if (state.settings.enable_suggest === '0') {
        shell(`<div class="empty"><h3>이 페이지는 이용할 수 없습니다</h3><p><a href="/page/contact" data-link>문의 페이지</a>를 이용해 주세요.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/suggest');
        return;
      }
      return suggestPage();
    }
    if (path === '/login' || path === '/register') return authPage(path === '/login' ? 'login' : 'register');
    if (path === '/search') {
      const q = new URLSearchParams(location.search).get('q') || '';
      const page = new URLSearchParams(location.search).get('page') || '1';
      return await archivePage(`Search: ${q || 'All'}`, `search=${encodeURIComponent(q)}&page=${page}`, `/search?q=${encodeURIComponent(q)}`, `Search: ${q || 'All'}`);
    }
    if (path.startsWith('/category/')) {
      const slug = path.slice('/category/'.length);
      return await archivePage(`Category: ${slug}`, `category=${encodeURIComponent(slug)}&page=${new URLSearchParams(location.search).get('page') || 1}`, `/category/${slug}`, `Category: ${slug}`, slug);
    }
    if (path.startsWith('/tag/')) {
      const slug = path.slice('/tag/'.length);
      return await archivePage(`Tag: #${slug}`, `tag=${encodeURIComponent(slug)}&page=${new URLSearchParams(location.search).get('page') || 1}`, `/tag/${slug}`, `Tag: #${slug}`);
    }
    if (path.startsWith('/post/') || path.startsWith('/page/')) {
      const slug = (path.startsWith('/post/') ? path.slice(6) : path.slice(6));
      return await postPage(slug);
    }
    // 自定义固定链接：按后台模板反解规范地址到article slug / ID
    const permalink = (state.settings.permalink_structure || '/post/%postname%');
    if (permalink !== '/post/%postname%') {
      const parsed = parsePermalinkPath(path, permalink);
      if (parsed && (parsed.slug || parsed.id)) {
        return await postPage(parsed.slug || parsed.id, { byId: !!parsed.id && !parsed.slug });
      }
    }
    if (path === '/user' || path.startsWith('/user/')) return await userPage(path.split('/')[2] || 'overview');
    if (path === '/vip' || path === '/recharge') {
      if (state.settings.enable_recharge === '0') {
        shell(`<div class="empty"><h3>이 페이지는 이용할 수 없습니다</h3><p>이 사이트에서는 포인트 충전을 이용할 수 없습니다.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/recharge');
        return;
      }
      if (path === '/vip') history.replaceState({}, '', '/recharge');
      return await rechargePage();
    }
    if (path === '/shop') {
      if (state.settings.enable_shop === '0') {
        shell(`<div class="empty"><h3>이 페이지는 이용할 수 없습니다</h3><p>이 사이트에서는 스토어를 이용할 수 없습니다.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/shop');
        return;
      }
      return await shopPage();
    }
    if (path === '/forum' || path.startsWith('/forum/')) {
      if (state.settings.enable_forum === '0') {
        shell(`<div class="empty"><h3>게시판 종료</h3><p>현재 게시판을 이용할 수 없습니다. 나중에 다시 확인해 주세요.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/forum');
        return;
      }
      if (path === '/forum') return await forumHomePage();
      if (path.startsWith('/forum/thread/')) return await forumThreadPage(path.slice('/forum/thread/'.length));
      return await forumBoardPage(path.slice('/forum/'.length));
    }
    if (path === '/pay/result') return await payResultPage();
    if (featureOn('arcade') && state.settings.arcade_enabled !== '0') {
      if (path === '/games') return await arcadeHomePage();
      if (path.startsWith('/game/')) return await arcadeGamePage(path.slice('/game/'.length));
      if (path === '/unlocked') return await arcadeUnlockedPage();
    }
    if (path === '/links') {
      if (state.settings.enable_links === '0') {
        shell(`<div class="empty"><h3>링크 모음 종료</h3><p>현재 링크 모음을 이용할 수 없습니다. 나중에 다시 확인해 주세요.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/links');
        return;
      }
      return await linksPage();
    }
    if (path === '/editor') {
      const q = new URLSearchParams(location.search);
      return await postEditorPage(q.get('type') === 'page' ? 'page' : 'post', q.get('id') || '');
    }
    if (path === '/editor/thread') {
      const q = new URLSearchParams(location.search);
      return await threadEditorPage(q.get('board') || '');
    }
    if (path.startsWith('/product/')) {
      if (state.settings.enable_shop === '0') {
        shell(`<div class="empty"><h3>이 페이지는 이용할 수 없습니다</h3><p>이 사이트에서는 스토어를 이용할 수 없습니다.</p><a href="/" data-link class="btn btn-primary" style="margin-top:12px">홈으로 돌아가기</a></div>`, '/shop');
        return;
      }
      const id = path.slice('/product/'.length);
      await shopPage();
      return await buyItem('product', id);
    }
    if (path === '/admin' || path.startsWith('/admin/')) return await adminPage(path.split('/')[2] || 'overview');
    shell(`<div class="empty"><h3>페이지를 찾을 수 없습니다</h3><p><a href="/" data-link style="color:var(--primary)">홈으로 돌아가기</a></p></div>`);
  } catch (e) {
    shell(`<div class="empty"><h3>불러오지 못했습니다</h3><p>${esc(e.message)}</p><button class="btn btn-primary" data-action="retry">다시 시도</button></div>`);
  }
}

document.addEventListener('click', (e) => {
  if (e.target.closest('[data-action="retry"]')) render();
});

render();
