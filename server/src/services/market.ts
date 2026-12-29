import { Hono } from "hono";
import type { GoldBar, GoldQuote } from "@rin/api";
import type { AppContext } from "../core/hono-types";
import { adminOnly } from "../core/route-boundaries";
import { testAIModel } from "../utils/ai";
import { getAIConfig } from "../utils/db-config";

// 行情数据来自新浪财经公开接口：
// - hq.sinajs.cn        实时报价（需要 Referer，GBK 编码）
// - stock2.finance...   日K线历史（JSONP 包裹的 JSON）
const SINA_HQ_URL = "https://hq.sinajs.cn/list=gds_AU9999,gds_AUTD,hf_GC,fx_susdcny";
const SINA_REFERER = "https://finance.sina.com.cn/";
const SHFE_KLINE_URL =
  "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20t=/InnerFuturesNewService.getDailyKLine?symbol=AU0";
const COMEX_KLINE_URL =
  "https://stock2.finance.sina.com.cn/futures/api/jsonp.php/var%20t=/GlobalFuturesService.getGlobalFuturesDailyKLine?symbol=GC";

const GRAMS_PER_TROY_OUNCE = 31.1034768;
const QUOTES_TTL_MS = 30_000;
const KLINE_TTL_MS = 30 * 60_000;
const MAX_BARS = 400;
const FETCH_TIMEOUT_MS = 10_000;

interface QuotesResult {
  quotes: GoldQuote[];
  fxUsdcny: number | null;
}

interface SeriesResult {
  bars: GoldBar[];
  warning?: string;
}

interface CacheEntry<T> {
  at: number;
  value: T;
}

// Worker 同一 isolate 内的内存缓存：报价 30s，日K 30min，避免打爆上游
let quotesCache: CacheEntry<QuotesResult> | null = null;
let shfeCache: CacheEntry<SeriesResult> | null = null;
let comexCache: CacheEntry<SeriesResult> | null = null;

function num(value: string | undefined): number {
  const parsed = Number.parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function isFresh(cache: CacheEntry<unknown> | null, ttl: number): boolean {
  return cache !== null && Date.now() - cache.at < ttl;
}

/** 实时报价是 GBK 编码；数值部分是 ASCII，解码失败时退化到 utf-8 只丢中文名称 */
function decodeSinaBody(buffer: ArrayBuffer): string {
  try {
    return new TextDecoder("gbk").decode(buffer);
  } catch {
    return new TextDecoder("utf-8").decode(buffer);
  }
}

/** 从 `var hq_str_xxx="a,b,c"` 文本中提取指定代码的字段数组 */
function extractSinaFields(body: string, symbol: string): string[] | null {
  const marker = `hq_str_${symbol}=`;
  const start = body.indexOf(marker);
  if (start < 0) return null;
  const open = body.indexOf('"', start + marker.length);
  const close = body.indexOf('"', open + 1);
  if (open < 0 || close < 0) return null;
  return body.slice(open + 1, close).split(",");
}

/** 新浪 gds_（上金所现货）与 hf_（外盘期货）共用同一套字段下标 */
function parseQuote(symbol: string, name: string, unit: string, fields: string[] | null): GoldQuote | null {
  if (!fields) return null;
  const price = num(fields[0]);
  const prevSettle = num(fields[7]);
  if (!Number.isFinite(price) || price <= 0) return null;

  const open = num(fields[8]);
  const high = num(fields[4]);
  const low = num(fields[5]);
  const changePct = Number.isFinite(prevSettle) && prevSettle > 0 ? ((price - prevSettle) / prevSettle) * 100 : 0;

  return {
    symbol,
    name,
    price,
    open: Number.isFinite(open) ? open : price,
    high: Number.isFinite(high) ? high : price,
    low: Number.isFinite(low) ? low : price,
    prevSettle: Number.isFinite(prevSettle) ? prevSettle : price,
    changePct: Math.round(changePct * 100) / 100,
    unit,
    time: fields[6] ?? "",
    date: fields[12] ?? "",
  };
}

async function fetchQuotes(): Promise<QuotesResult> {
  const response = await fetch(SINA_HQ_URL, {
    headers: { Referer: SINA_REFERER },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`quote upstream ${response.status}`);
  }
  const body = decodeSinaBody(await response.arrayBuffer());
  const quotes = [
    parseQuote("AU9999", "沪金99", "元/克", extractSinaFields(body, "gds_AU9999")),
    parseQuote("AUTD", "黄金延期", "元/克", extractSinaFields(body, "gds_AUTD")),
    parseQuote("GC", "COMEX纽约黄金", "美元/盎司", extractSinaFields(body, "hf_GC")),
  ].filter((q): q is GoldQuote => q !== null);

  if (quotes.length === 0) {
    throw new Error("quote upstream returned no data");
  }

  let fxUsdcny: number | null = null;
  const fxFields = extractSinaFields(body, "fx_susdcny");
  const fxLast = num(fxFields?.[8]);
  if (Number.isFinite(fxLast) && fxLast > 0) {
    fxUsdcny = fxLast;
  }

  return { quotes, fxUsdcny };
}

/** 解析 `var t=([{...},{...}]);` 形式的 K 线 JSONP */
function parseKlineJsonp(body: string, map: (row: Record<string, string>) => GoldBar): GoldBar[] {
  const start = body.indexOf("[");
  const end = body.lastIndexOf("]");
  if (start < 0 || end <= start) {
    throw new Error("kline upstream returned unexpected payload");
  }
  const rows = JSON.parse(body.slice(start, end + 1)) as Record<string, string>[];
  return rows.map(map).filter((bar) => Number.isFinite(bar.close) && bar.close > 0);
}

async function fetchKline(url: string, map: (row: Record<string, string>) => GoldBar, label: string): Promise<SeriesResult> {
  try {
    const response = await fetch(url, {
      headers: { Referer: SINA_REFERER },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${label} kline upstream ${response.status}`);
    }
    const bars = parseKlineJsonp(await response.text(), map);
    if (bars.length === 0) {
      throw new Error(`${label} kline upstream returned no bars`);
    }
    return { bars: bars.slice(-MAX_BARS) };
  } catch (error) {
    return { bars: [], warning: `${label}日K获取失败: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function computePremium(quotes: GoldQuote[], fxUsdcny: number | null): number | null {
  const au9999 = quotes.find((q) => q.symbol === "AU9999");
  const gc = quotes.find((q) => q.symbol === "GC");
  if (!au9999 || !gc || !fxUsdcny || fxUsdcny <= 0) return null;
  // 沪金（元/克）换算成 美元/盎司 后与国际金价比较
  const shfeUsdPerOunce = (au9999.price * GRAMS_PER_TROY_OUNCE) / fxUsdcny;
  if (gc.price <= 0) return null;
  return Math.round(((shfeUsdPerOunce / gc.price - 1) * 100) * 100) / 100;
}

function buildGoldPrompt(payload: {
  quotes: GoldQuote[];
  fxUsdcny: number | null;
  premiumPct: number | null;
  shfe: GoldBar[];
  comex: GoldBar[];
}): string {
  const quotes = payload.quotes.map((q) => [
    q.name,
    q.price.toFixed(2),
    q.unit,
    `${q.changePct >= 0 ? "+" : ""}${q.changePct.toFixed(2)}%`,
  ]);
  const shfeRecent = payload.shfe.slice(-25);
  const comexRecent = payload.comex.slice(-25);

  const fmtRange = (bars: GoldBar[]): string =>
    bars.length > 0
      ? `最高 ${Math.max(...bars.map((b) => b.high)).toFixed(2)} / 最低 ${Math.min(
          ...bars.map((b) => b.low),
        ).toFixed(2)} / 最新收盘 ${bars[bars.length - 1].close.toFixed(2)}（${bars[bars.length - 1].date}）`
      : "无数据";

  return [
    `你是一位专业的贵金属分析师。请始终使用中文回答。请基于以下实时黄金行情数据撰写一段简明、客观的市场解读（300 字以内，分 3-5 个要点，使用 Markdown 无序列表，不要输出标题）。直接输出最终解读正文，不要输出思考过程、推理步骤或"让我分析"之类的过程性描述。`,
    `分析角度应包括：国内与国际金价走势、沪金溢价（正溢价通常反映国内需求偏强或进口套利空间）、汇率与关税因素对国内金价的传导、支撑/阻力位观察、以及短期操作提示。所有数字必须来自下方数据，禁止编造。`,
    "",
    `## 当前时段是否值得购买黄金基金`,
    `请结合上方行情，专门给出一个要点：当前时段是否适合买入黄金基金（如黄金 ETF / 联接基金）。需给出明确倾向（适合 / 谨慎 / 不适合）及理由，例如近期涨幅是否已透支、溢价水平、汇率影响与短期回调风险，并提示分批建仓或定投更适合普通投资者。此内容仅供参考，不构成投资建议。`,
    "",
    `## 实时行情`,
    ...quotes.map((q) => `- ${q.join(" / ")}`),
    payload.fxUsdcny ? `- USDCNY ${payload.fxUsdcny.toFixed(4)}` : "- USDCNY 无数据",
    payload.premiumPct !== null ? `- 沪金相对 COMEX 参考溢价 ${payload.premiumPct.toFixed(2)}%` : "- 溢价无数据",
    "",
    `## 沪金主力（近 ${shfeRecent.length} 个交易日）`,
    fmtRange(shfeRecent),
    "",
    `## COMEX 黄金主力（近 ${comexRecent.length} 个交易日）`,
    fmtRange(comexRecent),
  ].join("\n");
}

export function MarketService() {
  const app = new Hono();

  // GET /market/gold - Admin only（工作台黄金大盘监控）
  app.get("/gold", adminOnly(async (c: AppContext) => {
    const warnings: string[] = [];

    let quotesResult = quotesCache?.value ?? null;
    if (quotesResult === null || !isFresh(quotesCache, QUOTES_TTL_MS)) {
      try {
        quotesResult = await fetchQuotes();
        quotesCache = { at: Date.now(), value: quotesResult };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!quotesResult) {
          return c.json({ error: `行情数据获取失败: ${message}` }, 502);
        }
        warnings.push(`实时行情刷新失败: ${message}`);
      }
    }

    let shfeSeries = shfeCache?.value ?? null;
    if (shfeSeries === null || !isFresh(shfeCache, KLINE_TTL_MS)) {
      shfeSeries = await fetchKline(
        SHFE_KLINE_URL,
        (row) => ({
          date: row.d ?? "",
          open: num(row.o),
          high: num(row.h),
          low: num(row.l),
          close: num(row.c),
        }),
        "沪金主力",
      );
      shfeCache = { at: Date.now(), value: shfeSeries };
    }
    if (shfeSeries.warning) warnings.push(shfeSeries.warning);

    let comexSeries = comexCache?.value ?? null;
    if (comexSeries === null || !isFresh(comexCache, KLINE_TTL_MS)) {
      comexSeries = await fetchKline(
        COMEX_KLINE_URL,
        (row) => ({
          date: row.date ?? "",
          open: num(row.open),
          high: num(row.high),
          low: num(row.low),
          close: num(row.close),
        }),
        "COMEX黄金",
      );
      comexCache = { at: Date.now(), value: comexSeries };
    }
    if (comexSeries.warning) warnings.push(comexSeries.warning);

    const { quotes, fxUsdcny } = quotesResult;

    return c.json(
      {
        updatedAt: new Date().toISOString(),
        quotes,
        fxUsdcny,
        premiumPct: computePremium(quotes, fxUsdcny),
        series: {
          shfe: shfeSeries.bars.length > 0 ? { name: "沪金主力连续", unit: "元/克", bars: shfeSeries.bars } : null,
          comex:
            comexSeries.bars.length > 0 ? { name: "COMEX黄金主力", unit: "美元/盎司", bars: comexSeries.bars } : null,
        },
        warnings,
      },
      200,
      { "Cache-Control": "private, max-age=15" },
    );
  }));

  // POST /market/gold/analysis - Admin only（AI 解读黄金行情）
  app.post("/gold/analysis", adminOnly(async (c: AppContext) => {
    const serverConfig = c.get("serverConfig");
    const env = c.get("env");
    const aiConfig = await getAIConfig(serverConfig);
    if (!aiConfig.enabled || (aiConfig.provider !== "worker-ai" && !aiConfig.api_key)) {
      return c.json({ error: "AI 未配置或未启用：请先到 系统设置 → AI 配置 中开启并填写 API Key" }, 409);
    }

    // 复用 /market/gold 的上游拉取结果（报价 30s / 日K 30min 内存缓存），避免重复打新浪
    let quotesResult = quotesCache?.value ?? null;
    if (quotesResult === null || !isFresh(quotesCache, QUOTES_TTL_MS)) {
      quotesResult = await fetchQuotes();
      quotesCache = { at: Date.now(), value: quotesResult };
    }
    let shfeSeries = shfeCache?.value ?? null;
    if (shfeSeries === null || !isFresh(shfeCache, KLINE_TTL_MS)) {
      shfeSeries = await fetchKline(
        SHFE_KLINE_URL,
        (row) => ({
          date: row.d ?? "",
          open: num(row.o),
          high: num(row.h),
          low: num(row.l),
          close: num(row.c),
        }),
        "沪金主力",
      );
      shfeCache = { at: Date.now(), value: shfeSeries };
    }
    let comexSeries = comexCache?.value ?? null;
    if (comexSeries === null || !isFresh(comexCache, KLINE_TTL_MS)) {
      comexSeries = await fetchKline(
        COMEX_KLINE_URL,
        (row) => ({
          date: row.date ?? "",
          open: num(row.open),
          high: num(row.high),
          low: num(row.low),
          close: num(row.close),
        }),
        "COMEX黄金",
      );
      comexCache = { at: Date.now(), value: comexSeries };
    }

    const prompt = buildGoldPrompt({
      quotes: quotesResult.quotes,
      fxUsdcny: quotesResult.fxUsdcny,
      premiumPct: computePremium(quotesResult.quotes, quotesResult.fxUsdcny),
      shfe: shfeSeries.bars,
      comex: comexSeries.bars,
    });

    const result = await testAIModel(
      env,
      {
        provider: aiConfig.provider,
        model: aiConfig.model,
        api_key: aiConfig.api_key,
        api_url: aiConfig.api_url,
      },
      prompt,
      { maxTokens: 1500, temperature: 0.4 },
    );

    if (!result.success || !result.response) {
      return c.json(
        {
          error:
            result.details ||
            `AI 分析失败（${result.error ?? "未知原因"}）。请确认 系统设置 → AI 配置 的 Provider / 模型 / API Key 可用。`,
          provider: aiConfig.provider,
          model: aiConfig.model,
        },
        502,
      );
    }

    return c.json(
      {
        analysis: result.response,
        provider: aiConfig.provider,
        model: aiConfig.model,
        generatedAt: new Date().toISOString(),
        basedOn: {
          quotes: quotesResult.quotes.map((q) => ({ symbol: q.symbol, name: q.name, price: q.price })),
          fxUsdcny: quotesResult.fxUsdcny,
        },
      },
      200,
      { "Cache-Control": "private, max-age=60" },
    );
  }));

  return app;
}
