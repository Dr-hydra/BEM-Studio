import { memo, useId } from "react"

// A pair of nested, folded isometric faces. The same chamfer appears in the wordmark and main action.
export function Mark({ size = 33 }: { size?: number }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M20 1.8 37.5 11.4 20 21.1 2.5 11.4ZM2.5 14.9l15.9 8.8v14.5L2.5 29.3Zm19.1 8.8 15.9-8.8v6.2l-15.9 8.8zm0 9.3 15.9-8.8v5.1l-15.9 8.9z"
      />
      <path fill="var(--mark-cut, var(--ink))" d="m19.9 8 6.2 3.4-6.2 3.4-6.2-3.4z" />
    </svg>
  )
}

type Vec = [number, number, number]
type XY = [number, number]
function iso([x, y, z]: Vec): XY {
  return [+(0.94 * (x - y)).toFixed(2), +(0.445 * (x + y) - z).toFixed(2)]
}
function points(nodes: Vec[]) {
  return nodes.map((n) => iso(n).join(",")).join(" ")
}
const cutBounds = (size: number, z: number, c = 12): Vec[] => [
  [-size + c, -size, z],
  [size - c, -size, z],
  [size, -size + c, z],
  [size, size - c, z],
  [size - c, size, z],
  [-size + c, size, z],
  [-size, size - c, z],
  [-size, -size + c, z],
]
function Plate({
  width,
  base,
  h,
  top,
  front,
  side,
}: {
  width: number
  base: number
  h: number
  top: string
  front: string
  side: string
}) {
  const a = cutBounds(width, base),
    b = cutBounds(width, base + h)
  return (
    <g stroke="var(--ink)" strokeWidth="1.25">
      {[1, 2, 3, 4, 5].map((i) => (
        <polygon
          key={i}
          fill={i === 2 ? side : i === 4 ? front : "var(--chip)"}
          points={points([a[i], b[i], b[i + 1], a[i + 1]])}
        />
      ))}
      <polygon fill={top} points={points(b)} />
    </g>
  )
}

// Project a triangular, editable surface over the exploded material layers.
function elevation(x: number, y: number) {
  return 187 + 14 * Math.sin((x - y) / 34 - 0.3) + 13 * Math.cos((x + y) / 45 + 0.4)
}
function Surface() {
  const cells = 7,
    step = 24
  const p = (i: number, j: number): Vec => {
    const x = (i - cells / 2) * step,
      y = (j - cells / 2) * step
    return [x, y, elevation(x, y)]
  }
  const faces = [],
    nodes = []
  for (let i = 0; i <= cells; i++) {
    for (let j = 0; j <= cells; j++) {
      const [cx, cy] = iso(p(i, j))
      const corner = (i === 0 || i === cells) && (j === 0 || j === cells)
      nodes.push(
        <circle
          key={i * 10 + j}
          cx={cx}
          cy={cy}
          r={corner ? 3.8 : 1.35}
          fill={corner ? "var(--panel)" : "var(--ink)"}
          strokeWidth={corner ? 1.7 : 0}
        />,
      )
      if (i === cells || j === cells) continue
      const top = p(i, j),
        r = p(i + 1, j),
        b = p(i + 1, j + 1),
        l = p(i, j + 1)
      const tris =
        (i + j) % 2 === 0
          ? [
              [top, r, b],
              [top, b, l],
            ]
          : [
              [top, r, l],
              [l, r, b],
            ]
      for (const [k, t] of tris.entries()) {
        const slope = t[0][2] - t[2][2]
        const color =
          (i === 4 && j === 3) || (i === 3 && j === 4) || (i === 4 && j === 4 && k === 0)
            ? "var(--accent)"
            : slope > 6
              ? "var(--surface-shade)"
              : slope > 0
                ? "var(--chip)"
                : "var(--panel)"
        faces.push(
          <polygon
            key={`${i}-${j}-${k}`}
            fill={color}
            points={points(t)}
            stroke="currentColor"
            strokeOpacity={0.73}
            strokeWidth=".88"
          />,
        )
      }
    }
  }
  const edge: Vec[] = []
  for (let n = 0; n < cells; n++) edge.push(p(n, 0))
  for (let n = 0; n < cells; n++) edge.push(p(cells, n))
  for (let n = cells; n > 0; n--) edge.push(p(n, cells))
  for (let n = cells; n > 0; n--) edge.push(p(0, n))
  return (
    <g stroke="currentColor" strokeLinejoin="round">
      {faces}
      <polygon points={points(edge)} fill="none" strokeWidth="1.65" />
      {nodes}
    </g>
  )
}

export const Assembly = memo(function Assembly() {
  const hatch = useId()
  return (
    <svg
      className="bs-assembly"
      viewBox="-235 -292 470 449"
      aria-hidden
      focusable="false"
      strokeLinejoin="round"
    >
      <defs>
        <pattern id={hatch} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
          <path d="M0 0 V5" stroke="currentColor" strokeWidth="1.25" opacity=".45" />
        </pattern>
      </defs>
      <g fill="none" stroke="currentColor" strokeWidth=".85" opacity=".22">
        {[-102, 102].map((n) => (
          <g key={n}>
            <polyline
              points={points([
                [n, -160, -33],
                [n, 160, -33],
              ])}
            />
            <polyline
              points={points([
                [-160, n, -33],
                [160, n, -33],
              ])}
            />
          </g>
        ))}
        <polygon points={points(cutBounds(94, -33))} fill={`url(#${hatch})`} />
      </g>
      <Plate width={100} base={-10} h={9} top="var(--panel)" front="var(--ink)" side="var(--ink)" />
      <Plate width={100} base={0} h={19} top="var(--panel)" front="var(--chip)" side="var(--surface-shade)" />
      <g fill="none" stroke="currentColor" strokeWidth="1">
        <polygon points={points(cutBounds(90, 19))} />
        <polygon points={points(cutBounds(84, 19))} fill={`url(#${hatch})`} />
        {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
          <polyline
            key={i}
            strokeWidth={2.1}
            points={points([
              [100, -75 + i * 6, 4],
              [100, -75 + i * 6, 15],
            ])}
          />
        ))}
        <polygon
          points={points([
            [-74, 100, 14],
            [-45, 100, 14],
            [-45, 100, 6],
            [-74, 100, 6],
          ])}
          fill="var(--ink)"
        />
        <polygon
          points={points([
            [36, 100, 14],
            [77, 100, 14],
            [77, 100, 6],
            [36, 100, 6],
          ])}
          fill="var(--panel)"
        />
      </g>
      <g stroke="currentColor" fill="none" opacity=".55" strokeDasharray="4 4">
        {[-84, 84].flatMap((x) =>
          [-84, 84].map((y) => (
            <polyline
              key={x * 1000 + y}
              points={points([
                [x, y, 19],
                [x, y, elevation(x, y)],
              ])}
            />
          )),
        )}
      </g>
      <Plate width={91} base={72} h={8} top="var(--accent)" front="var(--panel)" side="var(--ink)" />
      <g fill="none" stroke="var(--dark)" strokeWidth="1">
        <polygon points={points(cutBounds(81, 80, 7))} />
        {[-51, -34, -17, 0, 17, 34, 51].map((n) => (
          <g key={n} strokeOpacity=".22">
            <polyline
              points={points([
                [n, -81, 80],
                [n, 81, 80],
              ])}
            />
            <polyline
              points={points([
                [-81, n, 80],
                [81, n, 80],
              ])}
            />
          </g>
        ))}
        <polygon points={points(cutBounds(49, 80, 9))} fill="var(--panel)" />
        <polygon points={points(cutBounds(41, 80, 6))} fill={`url(#${hatch})`} />
      </g>
      <g stroke="currentColor" fill="none" opacity=".78" strokeDasharray="3 5">
        {[-84, 84].flatMap((x) =>
          [-84, 84].map((y) => (
            <polyline
              key={x * 1000 + y}
              points={points([
                [x, y, 80],
                [x, y, elevation(x, y)],
              ])}
            />
          )),
        )}
      </g>
      <Surface />
    </svg>
  )
})

export const Contours = memo(function Contours() {
  return (
    <svg
      className="bs-contours"
      viewBox="0 0 600 410"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
    >
      {Array.from({ length: 28 }, (_, i) => (
        <path
          key={i}
          d={`M ${86 - 9 * i} 440 C ${90 - i * 5} ${272 - i * 11} ${310 - i * 6} ${367 - i * 7} ${348 - i * 9} ${203 - i * 6} S ${493 - i * 2} ${41 - i * 8} 622 ${59 - 9 * i}`}
        />
      ))}
    </svg>
  )
})
