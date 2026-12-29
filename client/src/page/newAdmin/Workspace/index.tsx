import { useCallback, useEffect, useState } from "react";
import { Button, Segmented } from "antd";
import { ReloadOutlined, BulbOutlined } from "@ant-design/icons";
import { Helmet } from "react-helmet";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { client } from "../../../app/runtime";
import { AntdAdminLayout } from "../../../components/ui/admin-layout";
import type { GoldAnalysisResponse, GoldMarketResponse, GoldQuote } from "@rin/api";
import { PriceChart } from "./price-chart";

// 工作台 · 黄金大盘监控：国内金价（上金所现货 + 沪金主力）与国际定价（COMEX 黄金）
const REFRESH_SECONDS = 60;
const UP_COLOR = "#f43f5e"; // A股习惯：涨红
const DOWN_COLOR = "#22c55e"; // 跌绿
const SHFE_COLOR = "#f5b544";
const COMEX_COLOR = "#38bdf8";

const RANGE_BARS = { "1M": 22, "3M": 66, "6M": 130, "1Y": 260 } as const;
type RangeKey = keyof typeof RANGE_BARS;

const RANGE_OPTIONS = [
  { label: "近1月", value: "1M" },
  { label: "近3月", value: "3M" },
  { label: "近6月", value: "6M" },
  { label: "近1年", value: "1Y" },
];

const DOT_GRID =
  "[background-image:radial-gradient(circle_at_1px_1px,rgba(148,163,184,0.22)_1px,transparent_0)] [background-size:18px_18px]";

function changeColor(pct: number): string {
  if (pct === 0) return "#94a3b8";
  return pct > 0 ? UP_COLOR : DOWN_COLOR;
}

function QuoteCard({ quote }: { quote: GoldQuote }) {
  const color = changeColor(quote.changePct);
  const up = quote.changePct >= 0;

  return (
    <div className={`relative overflow-hidden rounded-xl border border-slate-800/80 bg-[#0b1220] p-4 ${DOT_GRID}`}>
      <div className="relative">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />
            <span className="text-sm text-slate-300">{quote.name}</span>
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            {quote.date} {quote.time}
          </span>
        </div>

        <div className="mt-3 flex items-end justify-between gap-2">
          <div className="font-mono text-[26px] font-semibold leading-none tabular-nums text-slate-100">
            {quote.price.toFixed(2)}
          </div>
          <div className="font-mono text-sm font-medium" style={{ color }}>
            {up ? "▲" : "▼"} {up ? "+" : ""}
            {quote.changePct.toFixed(2)}%
          </div>
        </div>

        <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-slate-500">
          <span>{quote.unit}</span>
          <span className="tabular-nums">
            开 {quote.open.toFixed(2)} · 高 {quote.high.toFixed(2)} · 低 {quote.low.toFixed(2)}
          </span>
        </div>
      </div>
    </div>
  );
}

function PremiumCard({ data }: { data: GoldMarketResponse | null }) {
  const pct = data?.premiumPct ?? null;
  const color = pct === null ? "#94a3b8" : changeColor(pct);
  const up = pct !== null && pct >= 0;

  return (
    <div className={`relative overflow-hidden rounded-xl border border-slate-800/80 bg-[#0b1220] p-4 ${DOT_GRID}`}>
      <div className="relative">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: color }} />
            <span className="text-sm text-slate-300">沪金溢价</span>
          </div>
          <span className="rounded border border-slate-700 px-1.5 py-0.5 text-[10px] text-slate-500">参考值</span>
        </div>

        <div className="mt-3 flex items-end justify-between gap-2">
          <div className="font-mono text-[26px] font-semibold leading-none tabular-nums" style={{ color }}>
            {pct === null ? "--" : `${up ? "+" : ""}${pct.toFixed(2)}%`}
          </div>
          <div className="text-[11px] text-slate-500">vs COMEX</div>
        </div>

        <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-slate-500">
          <span>USDCNY {data?.fxUsdcny ? data.fxUsdcny.toFixed(4) : "--"}</span>
          <span>沪金现货折美元/盎司</span>
        </div>
      </div>
    </div>
  );
}

function AnalysisCard() {
  const [analysis, setAnalysis] = useState<GoldAnalysisResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleAnalyze = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await client.market.analyzeGold();
      if (res.error) {
        setError(res.error.value || `AI 分析请求失败 (${res.error.status})`);
      } else if (res.data) {
        setAnalysis(res.data);
      } else {
        setError("AI 返回内容为空");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const generatedLabel = analysis ? new Date(analysis.generatedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "";

  return (
    <div className={`relative overflow-hidden rounded-xl border border-slate-800/80 bg-[#0b1220] p-4 ${DOT_GRID}`}>
      <div className="mb-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="flex h-6 w-6 items-center justify-center rounded-md bg-amber-500/10 text-amber-400">
            <BulbOutlined />
          </span>
          <div>
            <h3 className="text-sm font-medium text-slate-200">AI 黄金大盘宏观解读</h3>
            <p className="text-[11px] text-slate-500">
              {analysis ? `模型：${analysis.provider} / ${analysis.model} · 生成于 ${generatedLabel}` : "基于实时报价与近期高低点一键生成专业解读"}
            </p>
          </div>
        </div>
        <Button size="small" type="primary" loading={loading} icon={<BulbOutlined />} onClick={() => void handleAnalyze()}>
          {analysis ? "重新生成解读" : "生成 AI 解读"}
        </Button>
      </div>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-900/60 bg-rose-950/30 p-3 text-xs text-rose-400">
          ⚠ {error}
        </div>
      )}

      {analysis && !error && (
        <div className="mt-3 rounded-lg border border-slate-800/60 bg-[#070b14] p-3 text-xs leading-relaxed text-slate-300">
          <div className="prose prose-invert prose-sm max-w-none">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{analysis.analysis}</ReactMarkdown>
          </div>
        </div>
      )}
    </div>
  );
}

function ChartBlock({
  title,
  color,
  series,
  range,
}: {
  title: string;
  color: string;
  series: GoldMarketResponse["series"]["shfe"];
  range: RangeKey;
}) {
  const bars = series ? series.bars.slice(-RANGE_BARS[range]) : [];

  return (
    <div className="rounded-lg border border-slate-800/60 bg-[#0a101c] p-3">
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-sm" style={{ background: color }} />
          <span className="text-sm text-slate-300">{title}</span>
        </div>
        <span className="font-mono text-[11px] text-slate-500">{series?.unit ?? ""}</span>
      </div>

      {bars.length >= 2 ? (
        <PriceChart bars={bars} color={color} unit={series?.unit ?? ""} />
      ) : (
        <div className="flex aspect-[800/300] w-full items-center justify-center rounded-md border border-slate-800/60 text-xs text-slate-600">
          {series ? "区间数据不足" : "走势数据暂不可用"}
        </div>
      )}
    </div>
  );
}

function SkeletonPanel() {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-[104px] animate-pulse rounded-xl border border-slate-800/80 bg-[#0b1220]" />
        ))}
      </div>
      <div className="h-[380px] animate-pulse rounded-xl border border-slate-800/80 bg-[#0b1220]" />
    </div>
  );
}

export function WorkspacePage() {
  const [data, setData] = useState<GoldMarketResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [range, setRange] = useState<RangeKey>("3M");
  const [auto, setAuto] = useState(true);
  const [secondsLeft, setSecondsLeft] = useState(REFRESH_SECONDS);

  const fetchData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await client.market.gold();
      if (res.error) {
        setError(res.error.value || `请求失败 (${res.error.status})`);
      } else if (res.data) {
        setData(res.data);
        setError(null);
      } else {
        setError("行情接口返回为空");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
      setSecondsLeft(REFRESH_SECONDS);
    }
  }, []);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  // 定时自动刷新（轮询由服务端 30s 内存缓存兜底，不会打爆上游）
  useEffect(() => {
    if (!auto) return undefined;
    const id = window.setInterval(() => {
      // 标签页在后台/其他窗口时不轮询，避免部署后挂着页面无意义地打接口
      if (document.visibilityState === "hidden") return;
      void fetchData();
    }, REFRESH_SECONDS * 1000);
    return () => window.clearInterval(id);
  }, [auto, fetchData]);

  // 从后台切回前台：立即刷新一次，避免数据滞后
  useEffect(() => {
    if (!auto) return undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible") void fetchData();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [auto, fetchData]);

  useEffect(() => {
    if (!auto) return undefined;
    const id = window.setInterval(() => setSecondsLeft((s) => (s > 0 ? s - 1 : 0)), 1000);
    return () => window.clearInterval(id);
  }, [auto]);

  const updatedLabel = data ? new Date(data.updatedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "--";

  return (
    <>
      <Helmet>
        <title>工作台 - Rin Admin</title>
      </Helmet>
      <AntdAdminLayout>
        <div className="max-w-[1400px]">
          {/* 页头 */}
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-xl font-semibold text-slate-100">黄金大盘 · 实时监控</h1>
              <p className="mt-1 flex items-center gap-2 text-xs text-slate-500">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400 opacity-60" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-cyan-400" />
                </span>
                {auto ? `${secondsLeft}s 后自动刷新 · ` : "自动刷新已暂停 · "}最后更新 {updatedLabel}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button size="small" onClick={() => setAuto((v) => !v)}>
                {auto ? "暂停刷新" : "恢复刷新"}
              </Button>
              <Button size="small" type="primary" icon={<ReloadOutlined spin={loading && !!data} />} onClick={() => void fetchData()}>
                刷新
              </Button>
            </div>
          </div>

          {error && !data ? (
            <div className="rounded-xl border border-rose-900/60 bg-[#1a0d12] p-8 text-center">
              <div className="mb-2 font-mono text-sm text-rose-400">{error}</div>
              <Button size="small" onClick={() => void fetchData()}>
                重试
              </Button>
            </div>
          ) : !data ? (
            <SkeletonPanel />
          ) : (
            <div className="space-y-4">
              {/* 上游警告 */}
              {data.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-800/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-400/90">
                  {data.warnings.map((w) => (
                    <div key={w}>⚠ {w}</div>
                  ))}
                </div>
              )}

              {/* 实时报价卡片 */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
                {data.quotes.map((q) => (
                  <QuoteCard key={q.symbol} quote={q} />
                ))}
                <PremiumCard data={data} />
              </div>

              {/* 走势对比 */}
              <div className={`rounded-xl border border-slate-800/80 bg-[#0b1220] p-4 ${DOT_GRID}`}>
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-medium text-slate-200">黄金定价走势</h3>
                    <p className="mt-0.5 text-xs text-slate-500">国内沪金主力（SHFE AU0）× 国际定价基准（COMEX GC）</p>
                  </div>
                  <Segmented
                    size="small"
                    options={RANGE_OPTIONS}
                    value={range}
                    onChange={(value) => setRange(value as RangeKey)}
                  />
                </div>

                <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
                  <ChartBlock title="国内 · 沪金主力连续" color={SHFE_COLOR} series={data.series.shfe} range={range} />
                  <ChartBlock title="国际 · COMEX 黄金主力" color={COMEX_COLOR} series={data.series.comex} range={range} />
                </div>
              </div>

              {/* AI 大盘解读 */}
              <AnalysisCard />

              {/* 数据来源说明 */}
              <p className="text-[11px] leading-relaxed text-slate-600">
                数据来源：新浪财经（上海黄金交易所现货 Au99.99 / Au(T+D)、SHFE 沪金主力、COMEX 黄金主力、USDCNY 汇率）。
                溢价为沪金现货按汇率折算美元/盎司后与国际金价的参考差值，两地交易时段不完全重叠，仅供参考。
                行情数据存在延迟，不构成投资建议。
              </p>
            </div>
          )}
        </div>
      </AntdAdminLayout>
    </>
  );
}
