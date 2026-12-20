import React, { useMemo } from 'react';

type Matrix = number[][];

function invert3x3(m: Matrix): Matrix | null {
  if (
    m.length !== 3 ||
    m.some(row => row.length !== 3 || row.some(v => !Number.isFinite(v)))
  )
    return null;
  const [[a, b, c], [d, e, f], [g, h, i]] = m;
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    [(e * i - f * h) / det, (c * h - b * i) / det, (b * f - c * e) / det],
    [(f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det],
    [(d * h - e * g) / det, (b * g - a * h) / det, (a * e - b * d) / det],
  ];
}

function project(x: number, y: number, h: Matrix): [number, number] | null {
  const z = h[2][0] * x + h[2][1] * y + h[2][2];
  if (!Number.isFinite(z) || Math.abs(z) < 1e-10) return null;
  const px = (h[0][0] * x + h[0][1] * y + h[0][2]) / z;
  const py = (h[1][0] * x + h[1][1] * y + h[1][2]) / z;
  return Number.isFinite(px) && Number.isFinite(py) ? [px, py] : null;
}

export default function CourtOverlay({
  width,
  height,
  homography,
}: {
  width: number;
  height: number;
  homography: Matrix | null;
}) {
  const lines = useMemo(() => {
    if (!homography) return [];
    const inverse = invert3x3(homography);
    if (!inverse) return [];
    const segments: Array<[number, number, number, number]> = [];
    for (const x of [3, 6, 9, 12, 15]) {
      const a = project(x, 0, inverse),
        b = project(x, 9, inverse);
      if (a && b) segments.push([a[0], a[1], b[0], b[1]]);
    }
    for (const y of [3, 6]) {
      const a = project(0, y, inverse),
        b = project(18, y, inverse);
      if (a && b) segments.push([a[0], a[1], b[0], b[1]]);
    }
    return segments;
  }, [homography]);
  if (!homography || !lines.length) return null;
  return (
    <svg
      className="court-overlay"
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
    >
      {lines.map(([x1, y1, x2, y2], index) => (
        <line key={index} x1={x1} y1={y1} x2={x2} y2={y2} />
      ))}
    </svg>
  );
}
