// 生成静态手绘海平线分隔线 docs/media/divider-horizon.svg
// 直接复用 src/draw/ink.ts 同款 Catmull-Rom 插值 + perfect-freehand 笔压参数，保证笔触与插件手绘界面一致。
// 配色兼顾浅色纸底（#FFFFFF / #F4F5F2）与深色夜航底（#0D1117 / #122029 / #1E1E1E）双端对比度（约 3.7:1 ~ 5.0:1），纯静态无动画。
// 用法：node docs/media/src/make-divider-horizon.mjs

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {getStroke} from 'perfect-freehand';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const outPath = path.join(root, 'docs', 'media', 'divider-horizon.svg');

function smooth(points) {
  const out = [];
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[Math.max(0, i - 1)];
    const b = points[i];
    const c = points[i + 1];
    const d = points[Math.min(points.length - 1, i + 2)];
    const steps = Math.max(4, Math.ceil(Math.hypot(c[0] - b[0], c[1] - b[1]) / 3));
    for (let j = 0; j < steps; j++) {
      const t = j / steps, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * b[0] + (-a[0] + c[0]) * t + (2 * a[0] - 5 * b[0] + 4 * c[0] - d[0]) * t2 + (-a[0] + 3 * b[0] - 3 * c[0] + d[0]) * t3),
        0.5 * (2 * b[1] + (-a[1] + c[1]) * t + (2 * a[1] - 5 * b[1] + 4 * c[1] - d[1]) * t2 + (-a[1] + 3 * b[1] - 3 * c[1] + d[1]) * t3),
      ]);
    }
  }
  out.push(points.at(-1));
  return out;
}

function strokeD(points, size) {
  const sampled = smooth(points);
  const poly = getStroke(
    sampled.map((q, i) => [...q, 0.05 + 0.92 * Math.sin((Math.PI * i) / (sampled.length - 1))]),
    {size, thinning: 0.5, smoothing: 0.75, streamline: 0, simulatePressure: false, last: true},
  );
  return `M${poly.map(q => q.map(n => n.toFixed(1)).join(',')).join('L')}Z`;
}

function inkPath(points, size, fill, opacity = 1) {
  const op = opacity < 1 ? ` fill-opacity="${opacity}"` : '';
  return `  <path d="${strokeD(points, size)}" fill="${fill}"${op}/>`;
}

// 双底平衡色：
// - 海平线与波纹：#768792（介于纸本 --secondary/#5B6871 与夜航 --secondary/#A3AEB4 之间，白底对比度 3.7:1，暗底对比度 4.5~5.1:1）
// - 玫红小帆船：  #DB3E7F（介于纸本 --now/#C8206A 与夜航 --now/#EC5C97 之间，白底对比度 4.3:1，暗底对比度 3.9~4.4:1）
const SEA = '#768792';
const ROSE = '#DB3E7F';

const elements = [
  // 左段海平线（轻起笔 -> 微起伏 -> 船首前收笔）
  inkPath([[36, 20.2], [118, 19.6], [196, 20.5], [272, 19.7], [336, 20.1]], 1.65, SEA, 0.88),
  // 右段海平线（船尾后起笔 -> 微起伏 -> 远端轻收笔）
  inkPath([[384, 20.1], [448, 19.5], [526, 20.4], [604, 19.7], [684, 20.2]], 1.65, SEA, 0.88),

  // 水下细波纹（克制两笔）
  inkPath([[236, 24.0], [292, 23.6], [344, 24.1]], 1.05, SEA, 0.52),
  inkPath([[376, 24.1], [430, 23.6], [486, 24.0]], 1.05, SEA, 0.52),

  // 远端两颗极小航迹潮点
  `  <circle cx="22" cy="20.2" r="1.2" fill="${SEA}" fill-opacity="0.62"/>`,
  `  <circle cx="698" cy="20.2" r="1.2" fill="${SEA}" fill-opacity="0.62"/>`,

  // 中央一叶手绘玫红小帆船（中心 x=360，吃水线 y=20）
  // 左主帆与右前帆半透明填充
  `  <path d="M359.2,6.2 L350.6,17.5 L359.2,17.5 Z" fill="${ROSE}" fill-opacity="0.72"/>`,
  `  <path d="M361.0,8.6 L368.4,17.5 L361.0,17.5 Z" fill="${ROSE}" fill-opacity="0.62"/>`,
  // 手绘桅杆与帆缘轮廓
  inkPath([[360.0, 5.0], [360.0, 18.2]], 1.25, ROSE, 0.96),
  inkPath([[359.6, 5.8], [350.3, 17.5], [359.4, 17.5]], 1.05, ROSE, 0.94),
  inkPath([[360.6, 8.3], [368.6, 17.5], [360.8, 17.5]], 1.0, ROSE, 0.92),
  // 手绘船身
  `  <path d="M348.2,18.2 Q360.0,18.5 371.6,18.2 L368.4,21.3 Q360.0,21.7 351.4,21.3 Z" fill="${ROSE}" fill-opacity="0.95"/>`,
  inkPath([[347.8, 18.2], [360.0, 18.4], [372.0, 18.2]], 1.2, ROSE, 0.98),
  // 船底两小笔玫红水影
  inkPath([[355.0, 23.6], [365.2, 23.5]], 0.95, ROSE, 0.52),
  inkPath([[357.4, 26.2], [362.8, 26.2]], 0.85, ROSE, 0.36),
];

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 30" width="720" height="30" role="img" aria-label="海平线分隔线">
${elements.join('\n')}
</svg>
`;

fs.writeFileSync(outPath, svg, 'utf8');
console.log(`Generated ${path.relative(root, outPath)} (${Buffer.byteLength(svg)} bytes)`);
