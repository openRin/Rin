import { useId, useMemo, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";
import type { GoldBar } from "@rin/api";

// 手写的 SVG 走势图：面积渐变 + 网格 + 悬停十字线，不依赖任何图表库
const W = 800;
const H = 300;
const PAD = { top: 16, right: 70, bottom: 26, left: 10 };

interface PriceChartProps {
  bars: GoldBar[];
  color: string;
  unit: string;
}

function fmtPrice(v: number): string {
  return v >= 1000 ? v.toFixed(0) : v.toFixed(1);
}

export function PriceChart({ bars, color, unit }: PriceChartProps) {
  const gradientId = useId();
  const [hover, setHover] = useState<number | null>(null);

  const model = useMemo(() => {
    const closes = bars.map((b) => b.close);
    let min = Math.min(...closes);
    let max = Math.max(...closes);
    const span = max - min || max * 0.01 || 1;
    min -= span * 0.06;
    max += span * 0.06;

    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const x = (i: number) => PAD.left + (bars.length === 1 ? innerW / 2 : (i / (bars.length - 1)) * innerW);
    const y = (v: number) => PAD.top + innerH - ((v - min) / (max - min)) * innerH;

    const linePoints = bars.map((b, i) => `${x(i).toFixed(2)},${y(b.close).toFixed(2)}`);
    const areaPath = `M ${x(0).toFixed(2)},${(H - PAD.bottom).toFixed(2)} L ${linePoints.join(" L ")} L ${x(bars.length - 1).toFixed(2)},${(H - PAD.bottom).toFixed(2)} Z`;
    const gridValues = [0, 1 / 3, 2 / 3, 1].map((f) => min + (max - min) * f);

    const maxIndex = closes.indexOf(Math.max(...closes));
    const minIndex = closes.indexOf(Math.min(...closes));

    return { x, y, linePoints, areaPath, gridValues, innerW, innerH, maxIndex, minIndex };
  }, [bars]);

  const hoverBar = hover !== null ? bars[hover] : null;

  const handleMove = (e: ReactMouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const idx = Math.round(((px - PAD.left) / model.innerW) * (bars.length - 1));
    setHover(Math.max(0, Math.min(bars.length - 1, idx)));
  };

  const last = bars[bars.length - 1];
  const lastY = model.y(last.close);
  const showExtremes = bars.length > 20;

  return (
    <div className="relative aspect-[800/300] w-full select-none">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-full w-full"
        onMouseMove={handleMove}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.28" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* 网格与右侧价格刻度 */}
        {model.gridValues.map((v) => (
          <g key={v}>
            <line
              x1={PAD.left}
              y1={model.y(v)}
              x2={W - PAD.right + 4}
              y2={model.y(v)}
              stroke="rgba(148,163,184,0.14)"
              strokeWidth="1"
            />
            <text x={W - 36} y={model.y(v) + 4} textAnchor="middle" fontSize="11" fill="#64748b" fontFamily="ui-monospace, monospace">
              {fmtPrice(v)}
            </text>
          </g>
        ))}

        {/* 面积 + 收盘价折线 */}
        <path d={model.areaPath} fill={`url(#${gradientId})`} />
        <polyline
          points={model.linePoints.join(" ")}
          fill="none"
          stroke={color}
          strokeWidth="1.8"
          strokeLinejoin="round"
          strokeLinecap="round"
        />

        {/* 区间最高/最低标注 */}
        {showExtremes && (
          <>
            <text
              x={model.x(model.maxIndex)}
              y={model.y(bars[model.maxIndex].close) - 8}
              textAnchor="middle"
              fontSize="10"
              fill="#94a3b8"
              fontFamily="ui-monospace, monospace"
            >
              高 {fmtPrice(bars[model.maxIndex].close)}
            </text>
            <text
              x={model.x(model.minIndex)}
              y={model.y(bars[model.minIndex].close) + 16}
              textAnchor="middle"
              fontSize="10"
              fill="#94a3b8"
              fontFamily="ui-monospace, monospace"
            >
              低 {fmtPrice(bars[model.minIndex].close)}
            </text>
          </>
        )}

        {/* 最新价标签 */}
        <rect x={W - 66} y={lastY - 9} width={60} height={18} rx={4} fill={color} opacity="0.92" />
        <text
          x={W - 36}
          y={lastY + 4}
          textAnchor="middle"
          fontSize="11"
          fontWeight="600"
          fill="#0b1220"
          fontFamily="ui-monospace, monospace"
        >
          {fmtPrice(last.close)}
        </text>

        {/* 悬停十字线 */}
        {hoverBar && hover !== null && (
          <g>
            <line
              x1={model.x(hover)}
              y1={PAD.top}
              x2={model.x(hover)}
              y2={H - PAD.bottom}
              stroke="rgba(148,163,184,0.4)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <circle cx={model.x(hover)} cy={model.y(hoverBar.close)} r="3.5" fill={color} stroke="#0b1220" strokeWidth="1.5" />
          </g>
        )}

        {/* X 轴日期 */}
        <text x={PAD.left} y={H - 8} fontSize="10" fill="#64748b" fontFamily="ui-monospace, monospace">
          {bars[0].date}
        </text>
        <text x={PAD.left + model.innerW / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="#64748b" fontFamily="ui-monospace, monospace">
          {bars[Math.floor(bars.length / 2)].date}
        </text>
        <text x={W - PAD.right} y={H - 8} textAnchor="end" fontSize="10" fill="#64748b" fontFamily="ui-monospace, monospace">
          {last.date}
        </text>
      </svg>

      {/* 悬停数据框 */}
      {hoverBar && hover !== null && (
        <div
          className="pointer-events-none absolute z-10 min-w-[132px] rounded-lg border border-slate-700/80 bg-[#0d1526]/95 px-3 py-2 shadow-xl backdrop-blur"
          style={{
            left: `${Math.min(88, Math.max(12, (model.x(hover) / W) * 100))}%`,
            top: `${(model.y(hoverBar.close) / H) * 100}%`,
            transform: "translate(-50%, -115%)",
          }}
        >
          <div className="mb-1 font-mono text-[11px] text-slate-400">{hoverBar.date}</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-300">
            <span className="text-slate-500">开</span>
            <span className="text-right">{hoverBar.open.toFixed(2)}</span>
            <span className="text-slate-500">高</span>
            <span className="text-right text-rose-400">{hoverBar.high.toFixed(2)}</span>
            <span className="text-slate-500">低</span>
            <span className="text-right text-emerald-400">{hoverBar.low.toFixed(2)}</span>
            <span className="text-slate-500">收</span>
            <span className="text-right" style={{ color }}>
              {hoverBar.close.toFixed(2)}
            </span>
          </div>
          <div className="mt-1 border-t border-slate-700/60 pt-1 text-center text-[10px] text-slate-500">{unit}</div>
        </div>
      )}
    </div>
  );
}
