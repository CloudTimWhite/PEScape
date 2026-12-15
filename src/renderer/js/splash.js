// 启动页：标志（与工具栏 / 欢迎页同一份 logo.js）+ 入场动画 + 状态。主进程通过 window.qfSplash 更新状态、淡出
import { logoSVG, LOGO_BADGE_CENTER } from './logo.js';

const q = new URLSearchParams(location.search);
const still = q.get('still') === '1';
const intro = !still && q.get('intro') !== '0';
const root = document.documentElement;
if (still) root.classList.add('still');
if (!intro) root.classList.add('no-intro');

// 额外的两个动画元素：过渡态 ‡ 周围的呼吸光环；沿势能面曲线“翻越过渡态”的发光小球（反应坐标）
const [cx, cy] = LOGO_BADGE_CENTER.split(' ').map(Number);
const begin = intro ? '1.8s' : '0.25s';
const ball = `<circle class="lg-ball" r="10" opacity="0">
  <animateMotion dur="3.8s" begin="${begin}" repeatCount="indefinite" calcMode="spline" keyPoints="0;1" keyTimes="0;1" keySplines=".42 0 .58 1"><mpath href="#QFID-curve" xlink:href="#QFID-curve"/></animateMotion>
  <animate attributeName="opacity" dur="3.8s" begin="${begin}" repeatCount="indefinite" values="0;1;1;0" keyTimes="0;.1;.86;1"/></circle>`;
document.getElementById('mark').innerHTML = logoSVG({ extra: `<circle class="lg-ring" cx="${cx}" cy="${cy}" r="34.5"/>${ball}` });
const svg = document.querySelector('#mark svg');
svg.querySelector('.lg-curve')?.setAttribute('pathLength', '100');
// 能级、虚线、驻点依次出现
if (intro) {
  svg.querySelectorAll('.lg-lvl').forEach((e, i) => { e.style.animationDelay = `${0.55 + i * 0.08}s`; });
  svg.querySelectorAll('.lg-link').forEach((e, i) => { e.style.animationDelay = `${0.62 + i * 0.08}s`; });
  svg.querySelectorAll('.lg-dot').forEach((e, i) => { e.style.animationDelay = `${1.0 + i * 0.09}s`; });
}

const st = document.getElementById('status'), fill = document.getElementById('fill');
document.getElementById('ver').textContent = q.get('v') ? 'v' + q.get('v') : '';
let swapT = null;
window.qfSplash = {
  status(text, pct = null) {
    if (text && text !== st.textContent) {
      clearTimeout(swapT); st.classList.add('swap');
      swapT = setTimeout(() => { st.textContent = text; st.classList.remove('swap'); }, 160);
    }
    if (pct != null) fill.style.width = Math.max(6, Math.min(100, +pct)) + '%';
  },
  out() { document.getElementById('card').classList.add('out'); },
};
if (still) { st.textContent = q.get('status') || '正在解压程序文件…'; fill.style.width = '14%'; }
