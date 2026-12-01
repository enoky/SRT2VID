import type { CutClipPlan } from '../types';

interface DriftChartProps {
  clips: CutClipPlan[];
}

export function DriftChart({ clips }: DriftChartProps) {
  if (clips.length === 0) {
    return (
      <div className="py-6 text-center text-sm text-[#78716C] dark:text-[#A69F93]">
        No clips yet to plot drift.
      </div>
    );
  }

  const width = 760;
  const height = 160;
  const padLeft = 56;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 26;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const maxAbs = Math.max(
    0.25,
    ...clips.map((c) => Math.abs(c.driftAfter))
  );
  // Add a small headroom margin
  const yLimit = Math.ceil(maxAbs * 10) / 10 + 0.05;

  const xFor = (idx: number) => {
    if (clips.length === 1) return padLeft + plotW / 2;
    return padLeft + (idx / (clips.length - 1)) * plotW;
  };
  const yFor = (val: number) => {
    const ratio = (yLimit - val) / (2 * yLimit);
    return padTop + ratio * plotH;
  };

  const zeroY = yFor(0);
  const points = clips.map((c, idx) => `${xFor(idx).toFixed(1)},${yFor(c.driftAfter).toFixed(1)}`).join(' ');
  const showWarnBand = yLimit >= 0.5;

  return (
    <div className="w-full overflow-hidden">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`Audio-video drift chart across ${clips.length} clips`}
        className="w-full h-40 select-none"
      >
        {/* +/- 0.5s reference lines when scale reaches 0.5s */}
        {showWarnBand && (
          <>
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={yFor(0.5)}
              y2={yFor(0.5)}
              stroke="#D97706"
              strokeDasharray="4 4"
              strokeOpacity="0.45"
              strokeWidth="1"
            />
            <line
              x1={padLeft}
              x2={width - padRight}
              y1={yFor(-0.5)}
              y2={yFor(-0.5)}
              stroke="#D97706"
              strokeDasharray="4 4"
              strokeOpacity="0.45"
              strokeWidth="1"
            />
          </>
        )}

        {/* Top, zero, bottom gridlines */}
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={padTop}
          y2={padTop}
          stroke="currentColor"
          strokeOpacity="0.12"
          strokeWidth="1"
        />
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={zeroY}
          y2={zeroY}
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <line
          x1={padLeft}
          x2={width - padRight}
          y1={padTop + plotH}
          y2={padTop + plotH}
          stroke="currentColor"
          strokeOpacity="0.12"
          strokeWidth="1"
        />

        {/* Y labels */}
        <text
          x={padLeft - 8}
          y={padTop + 4}
          textAnchor="end"
          fontSize="11"
          className="fill-[#78716C] dark:fill-[#A69F93] font-mono-tabular"
        >
          +{yLimit.toFixed(2)} s
        </text>
        <text
          x={padLeft - 8}
          y={zeroY + 4}
          textAnchor="end"
          fontSize="11"
          className="fill-[#78716C] dark:fill-[#A69F93] font-mono-tabular"
        >
          0.00 s
        </text>
        <text
          x={padLeft - 8}
          y={padTop + plotH + 4}
          textAnchor="end"
          fontSize="11"
          className="fill-[#78716C] dark:fill-[#A69F93] font-mono-tabular"
        >
          -{yLimit.toFixed(2)} s
        </text>

        {/* Drift polyline */}
        <polyline
          fill="none"
          stroke="#C5A059"
          strokeWidth="2.2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points}
        />

        {/* Data dots when clip count is modest */}
        {clips.length <= 60 &&
          clips.map((c, idx) => (
            <circle
              key={c.index}
              cx={xFor(idx)}
              cy={yFor(c.driftAfter)}
              r="3"
              className="fill-[#C5A059]"
            />
          ))}

        {/* X labels */}
        <text
          x={padLeft}
          y={height - 6}
          textAnchor="start"
          fontSize="11"
          className="fill-[#78716C] dark:fill-[#A69F93] font-mono-tabular"
        >
          Clip 1
        </text>
        <text
          x={width - padRight}
          y={height - 6}
          textAnchor="end"
          fontSize="11"
          className="fill-[#78716C] dark:fill-[#A69F93] font-mono-tabular"
        >
          Clip {clips.length}
        </text>
      </svg>
    </div>
  );
}
