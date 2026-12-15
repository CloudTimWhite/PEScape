# 由 build/brand（Logo 设计稿：势能面 + 过渡态 ‡ + 能级图）生成软件里用到的品牌资源：
#   build/icon.ico        exe 图标（多尺寸，直接取设计稿的 app_icon.ico）
#   build/icon.png        256 px 应用图标
#   src/assets/icon.png   窗口 / 任务栏图标（512 px）
#   src/renderer/js/logo.js  界面内嵌的 Logo（SVG，按部件加 class，颜色随深浅主题，启动页按部件做动画）
# 用法：python scripts/make-brand.py（需要 Pillow）。启动图 build/splash.bmp 由 scripts/make-splash.mjs 生成。
import math, re, shutil
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
BRAND = ROOT / 'build' / 'brand'

# ---------- 位图图标 ----------
ico = Image.open(BRAND / 'png' / 'app_icon.ico')
assert (256, 256) in ico.info.get('sizes', set()), 'app_icon.ico 需要包含 256×256'
shutil.copyfile(BRAND / 'png' / 'app_icon.ico', ROOT / 'build' / 'icon.ico')
src = Image.open(BRAND / 'png' / 'app_icon.png').convert('RGBA')
src.resize((256, 256), Image.LANCZOS).save(ROOT / 'build' / 'icon.png')
src.resize((512, 512), Image.LANCZOS).save(ROOT / 'src' / 'assets' / 'icon.png')

# ---------- 内嵌 SVG ----------
svg = (BRAND / 'svg' / 'mark_transparent.svg').read_text(encoding='utf-8')
num = lambda v: ('%.1f' % float(v)).rstrip('0').rstrip('.')

def rdp(pts, eps):
    """Douglas–Peucker 折线精简（设计稿的曲线每 0.5 个单位一个点，精简到肉眼无差别）"""
    if len(pts) < 3: return pts
    (x1, y1), (x2, y2) = pts[0], pts[-1]
    dx, dy = x2 - x1, y2 - y1; n = math.hypot(dx, dy) or 1e-9
    i, dmax = 0, -1
    for k in range(1, len(pts) - 1):
        d = abs(dy * pts[k][0] - dx * pts[k][1] + x2 * y1 - y2 * x1) / n
        if d > dmax: i, dmax = k, d
    if dmax <= eps: return [pts[0], pts[-1]]
    return rdp(pts[:i + 1], eps)[:-1] + rdp(pts[i:], eps)

def poly(d, eps=0.25):
    closed = d.strip().endswith('Z')
    pts = [(float(a), float(b)) for a, b in re.findall(r'(-?[\d.]+),(-?[\d.]+)', d)]
    out = rdp(pts, eps)
    s = 'M' + ' L'.join(f'{num(x)},{num(y)}' for x, y in out)
    return s + (' Z' if closed else ''), len(pts), len(out)

attrs = lambda tag: [dict(re.findall(r'([\w-]+)="([^"]*)"', m)) for m in re.findall(rf'<{tag}\s([^>]*?)/?>', svg)]
paths, circles, rects, lines = attrs('path'), attrs('circle'), attrs('rect'), attrs('line')
bowl = paths[0]['d']
pes, n0, n1 = poly(paths[1]['d'])
curve, _, n2 = poly(paths[2]['d'])
badge = circles[0]
dots = circles[1:]
links = [l for l in lines if 'stroke-dasharray' in l]
levels = [l for l in lines if 'stroke-dasharray' not in l]

# 设计稿配色（浅色背景版 / 深色背景版），由 CSS 变量 --logo-o/t/c 覆盖
O, T, C = '#D3852A', '#25877B', '#F6EBD6'
ln = lambda l, extra='': f'<line x1="{num(l["x1"])}" y1="{num(l["y1"])}" x2="{num(l["x2"])}" y2="{num(l["y2"])}"{extra}/>'
parts = {
    'bowl': f'<path class="lg-bowl" d="{bowl}" fill="{O}"/>',
    'levels': f'<g class="lg-lvls" stroke="{C}" stroke-linecap="round">' + ''.join(ln(l, f' class="lg-lvl" stroke-width="{l["stroke-width"]}"') for l in levels) + '</g>',
    'links': f'<g class="lg-links" stroke="{C}" stroke-width="4" stroke-dasharray="9 8" stroke-linecap="round" opacity=".9">' + ''.join(ln(l, ' class="lg-link"') for l in links) + '</g>',
    'pes': f'<path class="lg-pes" d="{pes}" fill="{T}"/>',
    'curve': f'<path class="lg-curve" id="QFID-curve" d="{curve}" fill="none" stroke="{C}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>',
    'dots': ''.join(
        f'<circle class="lg-dot {"lg-ts" if d.get("stroke") else "lg-min"}" cx="{num(d["cx"])}" cy="{num(d["cy"])}" r="{d["r"]}" fill="{T if d.get("stroke") else C}"' + (f' stroke="{C}" stroke-width="5"' if d.get('stroke') else '') + '/>'
        for d in dots),
    'badge': f'<g class="lg-badge"><circle class="lg-badge-bg" cx="{num(badge["cx"])}" cy="{num(badge["cy"])}" r="{badge["r"]}" fill="{O}"/><g class="lg-dag" fill="{C}">'
             + ''.join(f'<rect x="{num(r["x"])}" y="{num(r["y"])}" width="{num(r["width"])}" height="{num(r["height"])}" rx="{num(r["rx"])}"/>' for r in rects) + '</g></g>',
}
# 紧凑视窗：只包住图形本身（设计稿的 672×672 画布四周留白很多，小尺寸时浪费空间）
x0, x1 = 236 - 4, 788 + 4
y0 = float(badge['cy']) - float(badge['r']) - 3
y1 = 516.5 + 193.2 + 3
vb = f'{num(x0)} {num(y0)} {num(x1 - x0)} {num(y1 - y0)}'
badge_c = f'{num(badge["cx"])} {num(badge["cy"])}'

js = f'''// 由 scripts/make-brand.py 根据 build/brand/svg/mark_transparent.svg 生成，请勿手工修改。
// 化境 PEScape 标志：势能面（青）+ 过渡态 ‡（橙色圆标）+ 能级图（碗内虚线连接的能级）。
// 颜色由 CSS 变量 --logo-o（橙）/ --logo-t（青）/ --logo-c（米白）控制，深浅主题见 styles.css。
export const LOGO_VIEWBOX = '{vb}';
export const LOGO_BADGE_CENTER = '{badge_c}';
const PARTS = {{
{chr(10).join(f"  {k}: '{v}'," for k, v in parts.items())}
}};
// compact：工具栏等小尺寸（≤ 32 px）去掉 1 px 以下看不清的虚线与驻点；extra：插在最上层的额外 SVG（启动页的动画粒子）
export function logoSVG({{ compact = false, cls = '', title = '化境 PEScape', extra = '' }} = {{}}) {{
  const id = 'qfl' + Math.random().toString(36).slice(2, 8);
  const body = compact ? [PARTS.bowl, PARTS.levels, PARTS.pes, PARTS.curve, PARTS.badge] : [PARTS.bowl, PARTS.links, PARTS.levels, PARTS.pes, PARTS.curve, PARTS.dots, PARTS.badge];
  return `<svg class="qf-logo${{cls ? ' ' + cls : ''}}" viewBox="${{LOGO_VIEWBOX}}" role="img" aria-label="${{title}}" xmlns="http://www.w3.org/2000/svg">${{body.join('').replace(/QFID/g, id)}}${{extra.replace(/QFID/g, id)}}</svg>`;
}}
'''
(ROOT / 'src' / 'renderer' / 'js' / 'logo.js').write_text(js, encoding='utf-8')
print(f'ok：曲线 {n0} → {n1} / {n2} 个点；logo.js {len(js)} 字节；viewBox {vb}')
