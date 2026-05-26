import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { complete, type Message } from "@earendil-works/pi-ai";
import * as fs from "node:fs/promises";
import * as fss from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createHash } from "node:crypto";

const STORE_KEY = "__shrinkPiStore_v1";
const DAY_MS = 24 * 60 * 60 * 1000;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

type ShrinkConfig = {
  enabled: boolean;
  articleEnabled: boolean;
  retentionDays: number;
  rawPrompts: boolean;
  rawKeys: boolean;
  rawToolArgs: boolean;
  rawToolOutput: boolean;
  flushIntervalMs: number;
  analysisIntervalMs: number;
  articleIntervalMs: number;
  summaryModel?: string;
  summaryTimeoutMs: number;
  maxLlmEvents: number;
};

type ShrinkEvent = {
  ts: number;
  type: string;
  sessionId: string;
  sessionFile?: string;
  cwd: string;
  projectId: string;
  data: Record<string, Json>;
};

type ToolStart = { at: number; toolName: string; inputSummary?: Record<string, Json> };
type AgentStart = { at: number; promptSummary?: Record<string, Json> };
type KeyStats = { since: number; total: number; printable: number; control: number; enter: number; backspace: number; escape: number; paste: number; raw: string[] };

type Store = {
  root: string;
  config: ShrinkConfig;
  queue: ShrinkEvent[];
  sessionId: string;
  paused: boolean;
  flushTimer?: ReturnType<typeof setInterval>;
  analysisTimer?: ReturnType<typeof setInterval>;
  articleTimer?: ReturnType<typeof setInterval>;
  keyTimer?: ReturnType<typeof setInterval>;
  toolStarts: Map<string, ToolStart>;
  agentStart?: AgentStart;
  keyStats: KeyStats;
  lastArticleUpdate: number;
  background: BackgroundQueue;
};

function homeDir(): string { return os.homedir(); }
function defaultRoot(): string { return process.env.SHRINK_PI_HOME || path.join(homeDir(), ".shrink-pi"); }
function hashText(text: string): string { return createHash("sha256").update(text).digest("hex").slice(0, 16); }
function projectId(cwd: string): string { return hashText(path.resolve(cwd)); }
function dateStamp(ts = Date.now()): string { return new Date(ts).toISOString().slice(0, 10); }
function compactLine(text: unknown, max = 240): string { return String(text ?? "").replace(/[\r\n\t]+/g, " ").replace(/ +/g, " ").trim().slice(0, max); }
function positiveInt(raw: unknown, fallback: number, min = 1, max = Number.MAX_SAFE_INTEGER): number {
  const parsed = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}
function boolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  return /^(1|true|yes|on)$/i.test(raw);
}

function defaultConfig(): ShrinkConfig {
  return {
    enabled: boolEnv("SHRINK_PI_ENABLED", true),
    articleEnabled: boolEnv("SHRINK_PI_ARTICLE", true),
    retentionDays: positiveInt(process.env.SHRINK_PI_RETENTION_DAYS, 90, 1, 3650),
    rawPrompts: boolEnv("SHRINK_PI_RAW_PROMPTS", false),
    rawKeys: boolEnv("SHRINK_PI_RAW_KEYS", false),
    rawToolArgs: boolEnv("SHRINK_PI_RAW_TOOL_ARGS", false),
    rawToolOutput: boolEnv("SHRINK_PI_RAW_TOOL_OUTPUT", false),
    flushIntervalMs: positiveInt(process.env.SHRINK_PI_FLUSH_MS, 2000, 250, 60000),
    analysisIntervalMs: positiveInt(process.env.SHRINK_PI_ANALYSIS_INTERVAL_MS, 10 * 60 * 1000, 30000, DAY_MS),
    articleIntervalMs: positiveInt(process.env.SHRINK_PI_ARTICLE_INTERVAL_MS, 10 * 60 * 1000, 30000, DAY_MS),
    summaryModel: process.env.SHRINK_PI_SUMMARY_MODEL || process.env.SHRINK_PI_MODEL,
    summaryTimeoutMs: positiveInt(process.env.SHRINK_PI_SUMMARY_TIMEOUT_MS, 10000, 1000, 120000),
    maxLlmEvents: positiveInt(process.env.SHRINK_PI_MAX_LLM_EVENTS, 300, 20, 2000),
  };
}

async function readJsonFile<T>(file: string, fallback: T): Promise<T> {
  try { return JSON.parse(await fs.readFile(file, "utf8")) as T; } catch { return fallback; }
}
async function writeJsonFile(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}
async function loadConfig(root: string): Promise<ShrinkConfig> {
  const cfg = await readJsonFile<Partial<ShrinkConfig>>(path.join(root, "config.json"), {});
  return { ...defaultConfig(), ...cfg };
}
async function saveConfig(store: Store): Promise<void> { await writeJsonFile(path.join(store.root, "config.json"), store.config); }

class BackgroundQueue {
  private running = 0;
  private queue: Array<() => Promise<void>> = [];
  constructor(private concurrency = 2) {}
  enqueue(label: string, job: () => Promise<void>): void {
    this.queue.push(async () => {
      try { await job(); }
      catch (error) { console.warn(`[shrink-pi] background job ${label} failed:`, error); }
    });
    this.drain();
  }
  private drain(): void {
    while (this.running < this.concurrency && this.queue.length) {
      const job = this.queue.shift()!;
      this.running++;
      void job().finally(() => { this.running--; this.drain(); });
    }
  }
  get pending(): number { return this.queue.length; }
  get active(): number { return this.running; }
}

function blankKeyStats(): KeyStats {
  return { since: Date.now(), total: 0, printable: 0, control: 0, enter: 0, backspace: 0, escape: 0, paste: 0, raw: [] };
}

async function getStore(): Promise<Store> {
  if (!globalThis[STORE_KEY as keyof typeof globalThis]) {
    const root = defaultRoot();
    const config = await loadConfig(root);
    (globalThis as any)[STORE_KEY] = {
      root,
      config,
      queue: [],
      sessionId: hashText(`${process.pid}:${Date.now()}:${Math.random()}`),
      paused: false,
      toolStarts: new Map<string, ToolStart>(),
      keyStats: blankKeyStats(),
      lastArticleUpdate: 0,
      background: new BackgroundQueue(2),
    } satisfies Store;
  }
  return (globalThis as any)[STORE_KEY] as Store;
}

function eventFile(root: string, ts = Date.now()): string { return path.join(root, "events", `${dateStamp(ts)}.jsonl`); }
function reportFile(root: string, name: string): string { return path.join(root, "reports", name); }
function articleDir(root: string): string { return path.join(root, "article"); }

async function appendEvent(ctx: ExtensionContext, type: string, data: Record<string, Json> = {}): Promise<void> {
  const store = await getStore();
  if (store.paused || !store.config.enabled) return;
  store.queue.push({
    ts: Date.now(), type, sessionId: store.sessionId,
    sessionFile: ctx.sessionManager.getSessionFile?.(),
    cwd: ctx.cwd, projectId: projectId(ctx.cwd), data,
  });
  if (store.queue.length > 200) await flushEvents();
}

async function flushEvents(): Promise<void> {
  const store = await getStore();
  const items = store.queue.splice(0);
  if (!items.length) return;
  const byFile = new Map<string, ShrinkEvent[]>();
  for (const e of items) {
    const file = eventFile(store.root, e.ts);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file)!.push(e);
  }
  for (const [file, events] of byFile) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.appendFile(file, events.map(e => JSON.stringify(e)).join("\n") + "\n", "utf8");
  }
}

async function pruneRetention(): Promise<void> {
  const store = await getStore();
  const cutoff = Date.now() - store.config.retentionDays * DAY_MS;
  for (const dirName of ["events", "reports", "recommendations"]) {
    const dir = path.join(store.root, dirName);
    let names: string[] = [];
    try { names = await fs.readdir(dir); } catch { continue; }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const stat = await fs.stat(file);
        if (stat.isFile() && stat.mtimeMs < cutoff) await fs.unlink(file);
      } catch {}
    }
  }
}

function summarizePrompt(text: string, raw: boolean): Record<string, Json> {
  const trimmed = text.trim();
  const command = trimmed.match(/^\/([A-Za-z0-9:_-]+)/)?.[1];
  return { length: text.length, lines: text.split(/\r?\n/).length, command: command ?? null, raw: raw ? text.slice(0, 4000) : null };
}
function summarizeInput(input: unknown, raw: boolean): Record<string, Json> {
  if (!input || typeof input !== "object") return { kind: typeof input };
  const obj = input as Record<string, unknown>;
  const keys = Object.keys(obj).slice(0, 20);
  const out: Record<string, Json> = { keys };
  if (raw) out.raw = JSON.parse(JSON.stringify(obj, (_k, v) => typeof v === "string" ? v.slice(0, 2000) : v));
  else for (const k of keys) out[k] = typeof obj[k] === "string" ? `string:${String(obj[k]).length}` : Array.isArray(obj[k]) ? `array:${obj[k].length}` : typeof obj[k];
  return out;
}
function extractText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((p: any) => p?.type === "text" && typeof p.text === "string").map((p: any) => p.text).join("\n");
}
function classifyShell(command: string): Record<string, Json> {
  const clean = compactLine(command, 500);
  const program = clean.split(/\s+/)[0] || "";
  const isTest = /(^|\s)(npm|pnpm|yarn|bun)\s+(run\s+)?(test|typecheck|lint|check)\b|\b(pytest|cargo\s+test|go\s+test|latexmk|tsc|vitest|jest)\b/i.test(clean);
  return { program, isTest, class: isTest ? "test" : program || "shell" };
}

async function recordKeyInput(ctx: ExtensionContext, data: string): Promise<void> {
  const store = await getStore();
  if (store.paused || !store.config.enabled) return;
  const stats = store.keyStats;
  stats.total++;
  if (data === "\r" || data === "\n") stats.enter++;
  else if (data === "\x7f" || data === "\b") stats.backspace++;
  else if (data === "\x1b") stats.escape++;
  else if (data.length > 8) stats.paste++;
  else if (data.length === 1 && data >= " " && data !== "\x7f") stats.printable++;
  else stats.control++;
  if (store.config.rawKeys && stats.raw.length < 1000) stats.raw.push(JSON.stringify(data).slice(0, 80));
}

async function flushKeyStats(ctx: ExtensionContext): Promise<void> {
  const store = await getStore();
  const stats = store.keyStats;
  if (!stats.total) return;
  store.keyStats = blankKeyStats();
  await appendEvent(ctx, "interaction_summary", {
    since: stats.since, durationMs: Date.now() - stats.since, total: stats.total, printable: stats.printable,
    control: stats.control, enter: stats.enter, backspace: stats.backspace, escape: stats.escape, paste: stats.paste,
    raw: store.config.rawKeys ? stats.raw : null,
  });
}

async function readEventsSince(root: string, since: number): Promise<ShrinkEvent[]> {
  const dir = path.join(root, "events");
  let names: string[] = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const events: ShrinkEvent[] = [];
  for (const name of names.filter(n => n.endsWith(".jsonl")).sort()) {
    const day = Date.parse(name.slice(0, 10));
    if (Number.isFinite(day) && day + DAY_MS < since) continue;
    const text = await fs.readFile(path.join(dir, name), "utf8").catch(() => "");
    for (const line of text.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as ShrinkEvent;
        if (e.ts >= since) events.push(e);
      } catch {}
    }
  }
  return events.sort((a, b) => a.ts - b.ts);
}

type Metrics = ReturnType<typeof computeMetrics>;
function computeMetrics(events: ShrinkEvent[]) {
  const byType = new Map<string, number>();
  const commands = new Map<string, number>();
  const tools = new Map<string, { calls: number; failures: number; totalMs: number; maxMs: number }>();
  const shell = new Map<string, { calls: number; tests: number; failures: number }>();
  const daily = new Map<string, { prompts: number; toolCalls: number; toolFailures: number; tests: number; testFailures: number; agentTurns: number; keyEvents: number }>();
  let promptCount = 0, promptChars = 0, agentMs = 0, agentTurns = 0, keyTotal = 0;
  const loadedCommands = new Set<string>();
  const loadedTools = new Set<string>();
  const ensureDay = (ts: number) => {
    const d = dateStamp(ts);
    if (!daily.has(d)) daily.set(d, { prompts: 0, toolCalls: 0, toolFailures: 0, tests: 0, testFailures: 0, agentTurns: 0, keyEvents: 0 });
    return daily.get(d)!;
  };
  for (const e of events) {
    byType.set(e.type, (byType.get(e.type) ?? 0) + 1);
    const day = ensureDay(e.ts);
    if (e.type === "input") {
      promptCount++; promptChars += Number(e.data.length ?? 0); day.prompts++;
      const cmd = typeof e.data.command === "string" ? e.data.command : undefined;
      if (cmd) commands.set(cmd, (commands.get(cmd) ?? 0) + 1);
    }
    if (e.type === "tool_end") {
      const name = String(e.data.toolName ?? "unknown");
      const s = tools.get(name) ?? { calls: 0, failures: 0, totalMs: 0, maxMs: 0 };
      const ms = Number(e.data.durationMs ?? 0) || 0;
      s.calls++; s.totalMs += ms; s.maxMs = Math.max(s.maxMs, ms);
      if (e.data.isError) { s.failures++; day.toolFailures++; }
      tools.set(name, s); day.toolCalls++;
    }
    if (e.type === "user_bash" || (e.type === "tool_end" && e.data.toolName === "bash")) {
      const cls = String(e.data.class ?? e.data.program ?? "shell");
      const s = shell.get(cls) ?? { calls: 0, tests: 0, failures: 0 };
      s.calls++; if (e.data.isTest) { s.tests++; day.tests++; } if (e.data.isError) { s.failures++; if (e.data.isTest) day.testFailures++; }
      shell.set(cls, s);
    }
    if (e.type === "agent_end") { agentTurns++; agentMs += Number(e.data.durationMs ?? 0) || 0; day.agentTurns++; }
    if (e.type === "interaction_summary") { const n = Number(e.data.total ?? 0) || 0; keyTotal += n; day.keyEvents += n; }
    if (e.type === "inventory") {
      for (const c of Array.isArray(e.data.commands) ? e.data.commands as Json[] : []) if (typeof c === "string") loadedCommands.add(c);
      for (const t of Array.isArray(e.data.tools) ? e.data.tools as Json[] : []) if (typeof t === "string") loadedTools.add(t);
    }
  }
  return { events: events.length, byType, commands, tools, shell, daily, promptCount, promptChars, avgPromptChars: promptCount ? promptChars / promptCount : 0, agentTurns, avgAgentMs: agentTurns ? agentMs / agentTurns : 0, keyTotal, loadedCommands, loadedTools };
}
function topEntries<T>(map: Map<string, T>, n = 10, score: (v: T) => number = (v: any) => Number(v)): Array<[string, T]> {
  return Array.from(map.entries()).sort((a, b) => score(b[1]) - score(a[1])).slice(0, n);
}
function mdTable(rows: string[][]): string {
  if (!rows.length) return "";
  const head = rows[0];
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...rows.slice(1).map(r => `| ${r.map(c => String(c).replace(/\|/g, "\\|")).join(" | ")} |`),
  ].join("\n");
}
function deterministicRecommendations(metrics: Metrics): string[] {
  const recs: string[] = [];
  for (const [name, s] of topEntries(metrics.tools, 5, s => s.failures)) {
    if (s.failures) recs.push(`Reduce ${name} failures: ${s.failures}/${s.calls} calls failed. Add preflight checks, clearer errors, or narrower schemas.`);
  }
  for (const [name, s] of topEntries(metrics.tools, 5, s => s.totalMs / Math.max(1, s.calls))) {
    const avg = s.totalMs / Math.max(1, s.calls);
    if (avg > 3000) recs.push(`Speed up ${name}: average latency is ${Math.round(avg)} ms. Consider caching, background execution, or smaller inputs.`);
  }
  for (const [cmd, count] of topEntries(metrics.commands, 5)) {
    if ((count as number) >= 5) recs.push(`Frequent command /${cmd} appeared ${count} times. Consider a shortcut, autocomplete improvement, or workflow wrapper.`);
  }
  for (const [cls, s] of topEntries(metrics.shell, 5, s => s.failures)) {
    if (s.failures && s.tests) recs.push(`Test workflow ${cls} failed ${s.failures} times. Mine recurring errors and add faster pre-checks.`);
  }
  if (metrics.keyTotal > 1000 && metrics.promptCount < 10) recs.push("High keystroke volume with few prompts suggests editing friction. Inspect prompt editor navigation, paste, and autocomplete behavior.");
  if (!recs.length) recs.push("No major friction emerged yet. Continue collecting data until repeated workflows and failures become statistically meaningful.");
  return recs;
}
function buildMarkdownReport(metrics: Metrics, title: string): string {
  const toolRows = [["tool", "calls", "failures", "avg ms", "max ms"], ...topEntries(metrics.tools, 15, s => s.calls).map(([name, s]) => [name, String(s.calls), String(s.failures), String(Math.round(s.totalMs / Math.max(1, s.calls))), String(Math.round(s.maxMs))])];
  const cmdRows = [["command", "count"], ...topEntries(metrics.commands, 15).map(([name, count]) => [`/${name}`, String(count)])];
  const recs = deterministicRecommendations(metrics);
  return [`# ${title}`, "", `Generated: ${new Date().toISOString()}`, "", "## Summary", "", `- Events: ${metrics.events}`, `- Prompts: ${metrics.promptCount} (average ${Math.round(metrics.avgPromptChars)} chars)`, `- Agent turns: ${metrics.agentTurns} (average ${Math.round(metrics.avgAgentMs)} ms)`, `- Interaction keys/events: ${metrics.keyTotal}`, `- Loaded commands observed: ${metrics.loadedCommands.size}`, `- Loaded tools observed: ${metrics.loadedTools.size}`, "", "## Tools", "", mdTable(toolRows), "", "## Commands", "", mdTable(cmdRows), "", "## Evidence-backed recommendations", "", ...recs.map(r => `- ${r}`), ""].join("\n");
}

function csvEscape(value: unknown): string { const s = String(value ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }
async function writeCsv(file: string, rows: unknown[][]): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, rows.map(row => row.map(csvEscape).join(",")).join("\n") + "\n", "utf8");
}
function latexEscape(text: string): string {
  return text.replace(/\\/g, "\\textbackslash{}").replace(/([#$%&_{}])/g, "\\$1").replace(/\^/g, "\\textasciicircum{}").replace(/~/g, "\\textasciitilde{}");
}
async function writeArticle(root: string, metrics: Metrics, narrative: string): Promise<void> {
  const dir = articleDir(root);
  const dataDir = path.join(dir, "data");
  const dailyRows: unknown[][] = [["date", "prompts", "tool_calls", "tool_failures", "tests", "test_failures", "agent_turns", "key_events"]];
  for (const [date, d] of Array.from(metrics.daily.entries()).sort()) dailyRows.push([date, d.prompts, d.toolCalls, d.toolFailures, d.tests, d.testFailures, d.agentTurns, d.keyEvents]);
  if (dailyRows.length === 1) dailyRows.push([dateStamp(), 0, 0, 0, 0, 0, 0, 0]);
  await writeCsv(path.join(dataDir, "daily_counts.csv"), dailyRows);
  const toolRows: unknown[][] = [["tool", "calls", "failures", "avg_ms"]];
  for (const [name, s] of topEntries(metrics.tools, 20, s => s.calls)) toolRows.push([name, s.calls, s.failures, Math.round(s.totalMs / Math.max(1, s.calls))]);
  if (toolRows.length === 1) toolRows.push(["none", 0, 0, 0]);
  await writeCsv(path.join(dataDir, "tool_latency.csv"), toolRows);
  const recs = deterministicRecommendations(metrics);
  const tex = String.raw`\documentclass[11pt]{article}
\usepackage[margin=1in]{geometry}
\usepackage{booktabs}
\usepackage{pgfplots}
\usepackage{hyperref}
\pgfplotsset{compat=1.18}
\title{Shrink-Pi: An Evolving Local Productivity Study}
\author{Automatically maintained by shrink-pi}
\date{${latexEscape(new Date().toISOString())}}
\begin{document}
\maketitle
\begin{abstract}
This living document uses local shrink-pi telemetry to describe how pi usage, extension behavior, and user interaction patterns evolve over time. Its purpose is to support evidence-backed improvements that keep pi and its extensions lean while increasing productivity.
\end{abstract}
\section{Current Data Set}
The current retained data set contains ${metrics.events} events, ${metrics.promptCount} prompts, ${metrics.agentTurns} agent turns, and ${metrics.keyTotal} aggregated interaction events. Raw prompt text and raw keys are omitted unless explicitly enabled in shrink-pi configuration.
\section{Evolving Technical Narrative}
${latexEscape(narrative || "Shrink-pi is collecting baseline usage data. As more sessions are observed, this section will emphasize measured productivity improvements, recurring friction, and changes made in response to evidence.")}
\section{Daily Activity}
\begin{center}
\begin{tikzpicture}
\begin{axis}[width=\linewidth,height=2.8in,date coordinates in=x,xticklabel style={rotate=45,anchor=east},legend pos=north west,ymajorgrids]
\addplot table[x=date,y=prompts,col sep=comma]{data/daily_counts.csv};
\addlegendentry{prompts}
\addplot table[x=date,y=tool_calls,col sep=comma]{data/daily_counts.csv};
\addlegendentry{tool calls}
\addplot table[x=date,y=tool_failures,col sep=comma]{data/daily_counts.csv};
\addlegendentry{tool failures}
\end{axis}
\end{tikzpicture}
\end{center}
\section{Tool Latency}
\begin{center}
\begin{tikzpicture}
\begin{axis}[width=\linewidth,height=2.8in,ybar, symbolic x coords={${topEntries(metrics.tools, 20, s => s.calls).map(([n]) => n.replace(/[,{}]/g, "")).join(",") || "none"}}, xtick=data, x tick label style={rotate=45,anchor=east}, ylabel={avg ms}, ymajorgrids]
\addplot table[x=tool,y=avg_ms,col sep=comma]{data/tool_latency.csv};
\end{axis}
\end{tikzpicture}
\end{center}
\section{Evidence-Backed Recommendations}
\begin{itemize}
${recs.map(r => `\item ${latexEscape(r)}`).join("\n")}
\end{itemize}
\section{Method}
Shrink-pi records local JSONL events under \texttt{${latexEscape(root)}}. It uses pi extension lifecycle hooks, tool and command events, aggregate terminal-input statistics, deterministic metrics, and optional low-context LLM summarization. Retention, raw-data capture, and article generation are configurable.
\end{document}
`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, "main.tex"), tex, "utf8");
}

async function chooseModel(ctx: ExtensionContext, spec?: string): Promise<any | undefined> {
  if (!spec) return ctx.model;
  const sep = spec.includes("/") ? "/" : spec.includes(":") ? ":" : "";
  if (!sep) return ctx.model;
  const [provider, ...rest] = spec.split(sep);
  return (ctx.modelRegistry as any).find?.(provider, rest.join(sep)) ?? ctx.model;
}
async function fastCompleteText(ctx: ExtensionContext, systemPrompt: string, prompt: string, fallback: string): Promise<string> {
  const store = await getStore();
  try {
    const model = await chooseModel(ctx, store.config.summaryModel);
    if (!model) return fallback;
    const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
    if (!auth.ok || !auth.apiKey) return fallback;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), store.config.summaryTimeoutMs);
    timeout.unref?.();
    try {
      const msg: Message = { role: "user", timestamp: Date.now(), content: [{ type: "text", text: prompt }] };
      const r = await complete(model, { systemPrompt, messages: [msg] }, { apiKey: auth.apiKey, headers: auth.headers, signal: controller.signal, reasoningEffort: "minimal", reasoning: "off", reasoningSummary: null, maxTokens: 1200, temperature: 0.2 } as any);
      return r.content.filter((x): x is { type: "text"; text: string } => x.type === "text").map(x => x.text).join("\n").trim() || fallback;
    } finally { clearTimeout(timeout); }
  } catch { return fallback; }
}
async function llmRecommendations(ctx: ExtensionContext, metrics: Metrics, report: string, goal: string): Promise<string> {
  const fallback = deterministicRecommendations(metrics).map(r => `- ${r}`).join("\n");
  const prompt = [`Goal: ${goal}`, "", "Use the metrics below to suggest lean, evidence-backed improvements. Prefer removing friction and simplifying existing extensions before adding features. For each suggestion include evidence, impact, complexity, and confidence.", "", report.slice(0, 18000)].join("\n");
  return await fastCompleteText(ctx, "You are shrink-pi, a terse local productivity analyst for pi extensions. You make evidence-backed recommendations only from supplied metrics. Do not invent private data.", prompt, fallback);
}
async function updateArticle(ctx: ExtensionContext, force = false): Promise<void> {
  const store = await getStore();
  if (!store.config.articleEnabled) return;
  if (!force && Date.now() - store.lastArticleUpdate < 60_000) return;
  store.lastArticleUpdate = Date.now();
  await flushEvents();
  const events = await readEventsSince(store.root, Date.now() - store.config.retentionDays * DAY_MS);
  const metrics = computeMetrics(events);
  const report = buildMarkdownReport(metrics, "Shrink-Pi Current Report");
  const narrative = await fastCompleteText(ctx, "You write concise, conservative technical narrative for a living LaTeX research article about productivity instrumentation. Use only supplied metrics. Mention uncertainty when data is sparse.", `Update the article narrative from this report. Keep it to 2-4 paragraphs.\n\n${report}`, "Shrink-pi is collecting and analyzing local pi usage data. Current recommendations emphasize repeated commands, slow or failing tools, and interaction friction where the retained event log provides evidence.");
  await writeArticle(store.root, metrics, narrative);
  await fs.mkdir(path.join(store.root, "reports"), { recursive: true });
  await fs.writeFile(reportFile(store.root, "latest.md"), report, "utf8");
}
async function runAnalysis(ctx: ExtensionContext, days: number, goal = "Improve pi and loaded extensions while keeping them lean."): Promise<string> {
  const store = await getStore();
  await flushEvents();
  const events = await readEventsSince(store.root, Date.now() - days * DAY_MS);
  const metrics = computeMetrics(events);
  const report = buildMarkdownReport(metrics, `Shrink-Pi ${days === 1 ? "Daily" : `${days}-Day`} Report`);
  await fs.mkdir(path.join(store.root, "reports"), { recursive: true });
  await fs.writeFile(reportFile(store.root, `${dateStamp()}-${days}d.md`), report, "utf8");
  const recommendations = await llmRecommendations(ctx, metrics, report, goal);
  await fs.mkdir(path.join(store.root, "recommendations"), { recursive: true });
  await fs.writeFile(path.join(store.root, "recommendations", "latest.md"), recommendations + "\n", "utf8");
  await updateArticle(ctx, true);
  return `${report}\n\n## LLM recommendations\n\n${recommendations}\n`;
}

async function handleShrinkCommand(pi: ExtensionAPI, args: string, ctx: any): Promise<void> {
  const store = await getStore();
  const [cmdRaw, ...restParts] = args.trim().split(/\s+/).filter(Boolean);
  const cmd = (cmdRaw ?? "status").toLowerCase();
  const rest = restParts.join(" ");
  if (cmd === "status") {
    await flushEvents();
    ctx.ui.notify(`shrink-pi ${store.config.enabled && !store.paused ? "recording" : "paused"}\nroot: ${store.root}\nqueued: ${store.queue.length}; background: ${store.background.active} active/${store.background.pending} pending\nretention: ${store.config.retentionDays} days; article: ${store.config.articleEnabled ? "on" : "off"}\narticle: ${path.join(articleDir(store.root), "main.tex")}`, "info");
    return;
  }
  if (cmd === "pause") { store.paused = true; ctx.ui.notify("shrink-pi paused", "info"); return; }
  if (cmd === "resume") { store.paused = false; ctx.ui.notify("shrink-pi resumed", "info"); return; }
  if (cmd === "article") {
    const mode = rest.trim().toLowerCase();
    if (mode === "on" || mode === "off") { store.config.articleEnabled = mode === "on"; await saveConfig(store); }
    if (store.config.articleEnabled) await updateArticle(ctx, true);
    ctx.ui.notify(`article ${store.config.articleEnabled ? "on" : "off"}: ${path.join(articleDir(store.root), "main.tex")}`, "info");
    return;
  }
  if (cmd === "report" || cmd === "analyze") {
    const days = rest.includes("week") ? 7 : rest.includes("month") ? 30 : positiveInt(rest, 1, 1, 3650);
    const report = await runAnalysis(ctx, days);
    ctx.ui.notify(`Wrote shrink-pi report and article.\n${reportFile(store.root, `${dateStamp()}-${days}d.md`)}`, "info");
    return;
  }
  if (cmd === "recommend" || cmd === "meta" || cmd === "propose") {
    const goal = rest || "Suggest lean improvements to pi and loaded extensions from retained shrink-pi evidence.";
    const report = await runAnalysis(ctx, 30, goal);
    const file = path.join(store.root, "recommendations", "latest.md");
    ctx.ui.notify(`Wrote recommendations for: ${goal}\n${file}\n\n${report.slice(0, 1200)}`, "info");
    return;
  }
  if (cmd === "config") {
    if (rest === "raw-prompts on") store.config.rawPrompts = true;
    else if (rest === "raw-prompts off") store.config.rawPrompts = false;
    else if (rest === "raw-keys on") store.config.rawKeys = true;
    else if (rest === "raw-keys off") store.config.rawKeys = false;
    else if (rest.startsWith("retention ")) store.config.retentionDays = positiveInt(rest.split(/\s+/)[1], store.config.retentionDays, 1, 3650);
    await saveConfig(store);
    ctx.ui.notify(JSON.stringify(store.config, null, 2), "info");
    return;
  }
  if (cmd === "purge") {
    if (rest.trim() === "all") { await fs.rm(store.root, { recursive: true, force: true }); ctx.ui.notify(`Purged ${store.root}. Restart pi to recreate shrink-pi state.`, "warning"); return; }
    await pruneRetention(); ctx.ui.notify("Applied shrink-pi retention pruning", "info"); return;
  }
  ctx.ui.notify("Usage: /shrink [status|pause|resume|article on|off|report [today|week|N]|recommend [goal]|propose [goal]|config|purge [all]]", "warning");
}

function inventory(pi: ExtensionAPI): Record<string, Json> {
  const commands = pi.getCommands().map((c: any) => c.name).sort();
  const tools = (pi.getAllTools?.() ?? []).map((t: any) => t.name).sort();
  const commandSources = pi.getCommands().map((c: any) => ({ name: c.name, source: c.sourceInfo?.path ?? c.sourceInfo?.source ?? c.source ?? "unknown" })).slice(0, 500) as any;
  const toolSources = (pi.getAllTools?.() ?? []).map((t: any) => ({ name: t.name, source: t.sourceInfo?.path ?? t.sourceInfo?.source ?? "unknown" })).slice(0, 500) as any;
  return { commands, tools, commandSources, toolSources };
}

export default function shrinkPi(pi: ExtensionAPI) {
  pi.registerCommand("shrink", { description: "Local pi productivity observability and evolving article. Usage: /shrink status|report|recommend|article", handler: async (args, ctx) => handleShrinkCommand(pi, args, ctx) });

  pi.on("session_start", async (_event, ctx) => {
    const store = await getStore();
    await fs.mkdir(store.root, { recursive: true });
    await saveConfig(store);
    await appendEvent(ctx, "session_start", { pid: process.pid, node: process.version, ...inventory(pi) });
    await appendEvent(ctx, "inventory", inventory(pi));
    if (store.flushTimer) clearInterval(store.flushTimer);
    store.flushTimer = setInterval(() => { void flushEvents(); }, store.config.flushIntervalMs); store.flushTimer.unref?.();
    if (store.keyTimer) clearInterval(store.keyTimer);
    store.keyTimer = setInterval(() => { void flushKeyStats(ctx); }, 5000); store.keyTimer.unref?.();
    if (store.analysisTimer) clearInterval(store.analysisTimer);
    store.analysisTimer = setInterval(() => store.background.enqueue("analysis", async () => { await runAnalysis(ctx, 1); await pruneRetention(); }), store.config.analysisIntervalMs); store.analysisTimer.unref?.();
    if (store.articleTimer) clearInterval(store.articleTimer);
    store.articleTimer = setInterval(() => store.background.enqueue("article", async () => updateArticle(ctx)), store.config.articleIntervalMs); store.articleTimer.unref?.();
    if (ctx.hasUI) ctx.ui.onTerminalInput((data: string) => { void recordKeyInput(ctx, data); return undefined; });
    store.background.enqueue("startup-article", async () => { await pruneRetention(); await updateArticle(ctx, true); });
  });

  pi.on("input", async (event: any, ctx) => { await appendEvent(ctx, "input", { source: event.source ?? "unknown", ...summarizePrompt(event.text ?? "", (await getStore()).config.rawPrompts) }); });
  pi.on("before_agent_start", async (event: any, ctx) => { const store = await getStore(); store.agentStart = { at: Date.now(), promptSummary: summarizePrompt(event.prompt ?? "", store.config.rawPrompts) }; await appendEvent(ctx, "agent_start", store.agentStart.promptSummary ?? {}); });
  pi.on("agent_end", async (event: any, ctx) => { const store = await getStore(); const durationMs = store.agentStart ? Date.now() - store.agentStart.at : 0; store.agentStart = undefined; await appendEvent(ctx, "agent_end", { durationMs, messages: Array.isArray(event.messages) ? event.messages.length : 0 }); });
  pi.on("model_select", async (event: any, ctx) => { await appendEvent(ctx, "model_select", { model: `${event.model?.provider ?? ""}/${event.model?.id ?? ""}`, source: event.source ?? "unknown" }); });
  pi.on("user_bash", async (event: any, ctx) => { await appendEvent(ctx, "user_bash", { ...classifyShell(event.command ?? ""), raw: (await getStore()).config.rawToolArgs ? compactLine(event.command, 2000) : null }); });
  pi.on("tool_execution_start", async (event: any, ctx) => {
    const store = await getStore();
    const rawInput = event.args ?? event.input;
    const inputSummary = summarizeInput(rawInput, store.config.rawToolArgs);
    if (event.toolName === "bash" && typeof rawInput?.command === "string") Object.assign(inputSummary, classifyShell(rawInput.command));
    store.toolStarts.set(event.toolCallId, { at: Date.now(), toolName: event.toolName, inputSummary });
    await appendEvent(ctx, "tool_start", { toolName: event.toolName, ...inputSummary });
  });
  pi.on("tool_execution_end", async (event: any, ctx) => {
    const store = await getStore();
    const start = store.toolStarts.get(event.toolCallId); store.toolStarts.delete(event.toolCallId);
    const durationMs = start ? Date.now() - start.at : 0;
    const extra: Record<string, Json> = event.toolName === "bash"
      ? { program: start?.inputSummary?.program ?? "", isTest: Boolean(start?.inputSummary?.isTest), class: start?.inputSummary?.class ?? "shell" }
      : {};
    await appendEvent(ctx, "tool_end", { toolName: event.toolName, durationMs, isError: Boolean(event.isError), ...extra, output: store.config.rawToolOutput ? compactLine(extractText(event.result?.content ?? event.content), 2000) : null });
  });
  pi.on("message_end", async (event: any, ctx) => {
    const msg = event.message;
    if (!msg || msg.role !== "assistant") return;
    const usage = msg.usage ?? {};
    await appendEvent(ctx, "assistant_message", { model: msg.model ?? null, stopReason: msg.stopReason ?? null, input: usage.input ?? 0, output: usage.output ?? 0, cacheRead: usage.cacheRead ?? 0, cacheWrite: usage.cacheWrite ?? 0, cost: usage.cost?.total ?? 0, totalTokens: usage.totalTokens ?? 0 });
  });
  pi.on("session_shutdown", async (_event, ctx) => {
    const store = await getStore();
    await flushKeyStats(ctx);
    await appendEvent(ctx, "session_shutdown", { pid: process.pid });
    if (store.flushTimer) clearInterval(store.flushTimer);
    if (store.keyTimer) clearInterval(store.keyTimer);
    if (store.analysisTimer) clearInterval(store.analysisTimer);
    if (store.articleTimer) clearInterval(store.articleTimer);
    await flushEvents();
  });
}
