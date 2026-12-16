// SPDX-License-Identifier: LGPL-2.1-or-later
//
// 表面基矢构造：给定晶格与 Miller 指数 (h k l)，求一组整数基矢 c1、c2（在表面内）与 c3（行列式 ±1）。
// 本文件是 ASE（Atomic Simulation Environment）中 ase/build/general_surface.py 的
// surface() 与 ext_gcd() 的 JavaScript 改写，因此沿用 ASE 的许可证：
//
//   Copyright (C) ASE developers (https://gitlab.com/ase/ase)
//   This file is free software; you can redistribute it and/or modify it under the terms of the
//   GNU Lesser General Public License as published by the Free Software Foundation; either
//   version 2.1 of the License, or (at your option) any later version. See LICENSES/LGPL-2.1.txt.
//
// 本项目其余代码以 GPL-3.0-or-later 发布（见根目录 LICENSE）；本文件单独保持 LGPL-2.1-or-later（与 GPL-3.0 兼容）。
import { add, scale, sub, dot } from './structure.js';

export const pyMod = (a, b) => a - b * Math.floor(a / b);
export const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a; };
export function extGcd(a, b) {
  if (b === 0) return [1, 0];
  if (pyMod(a, b) === 0) return [0, 1];
  const [x, y] = extGcd(b, pyMod(a, b));
  return [y, x - y * Math.floor(a / b)];
}
export function surfaceBasis(lat, [h, k, l]) {
  const z = [h === 0, k === 0, l === 0];
  if ((z[0] && z[1]) || (z[0] && z[2]) || (z[1] && z[2])) {
    if (!z[0]) return [[0, 1, 0], [0, 0, 1], [1, 0, 0]];
    if (!z[1]) return [[0, 0, 1], [1, 0, 0], [0, 1, 0]];
    return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  }
  let [p, q] = extGcd(k, l);
  const [a1, a2, a3] = lat;
  const v1 = add(scale(sub(scale(a1, k), scale(a2, h)), p), scale(sub(scale(a1, l), scale(a3, h)), q));
  const v2 = sub(scale(a2, l), scale(a3, k));
  const k1 = dot(v1, v2);
  const k2 = dot(sub(scale(sub(scale(a1, k), scale(a2, h)), l), scale(sub(scale(a1, l), scale(a3, h)), k)), v2);
  if (Math.abs(k2) > 1e-10) { const i = -Math.round(k1 / k2); p += i * l; q -= i * k; }
  const [aa, bb] = extGcd(p * k + q * l, h);
  const g = gcd(l, k);
  return [[p * k + q * l, -p * h, -q * h], [0, l / g, -k / g], [bb, aa * p, aa * q]];
}
