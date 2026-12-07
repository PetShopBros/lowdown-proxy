import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createClient } from "@supabase/supabase-js";

// POST /api/feedback — Lowdown 응답이 쓸모 있었는지 남기는 창구 (에이전트·사람 모두).
//   정해진 선택지(useful, missing) + 200자 이하 자유 입력(note). note 는 외부 문자열이라 저장만 하고 어디에도 다시 내보내지 않는다.
//   GET 은 받는 형식을 알려 준다. 하루 상한(FEEDBACK_DAILY_CAP)을 넘으면 429. IP 는 저장하지 않는다.
//   메뉴 이름·선택지는 api/reputation/[target].ts 의 메뉴와 같아야 한다(scanner/menu.test.ts 가 확인).
//   API 함수 파일끼리는 import 하지 않는다 → 목록을 이 파일에 둔다.

export const MENU_NAMES = [
  "status", "payment", "packages", "tools", "declared-vs-observed", "content-flags", "tool-list", "registry", "history", "agent-reports",
  "install-check", "change-watch", "full",
  "stdio", "radar", "watch", "bulk-history",
] as const;
export const FEEDBACK_DAILY_CAP = 1000;

// ── 피드백 (POST /api/feedback) — 정해진 선택지 + 짧은 자유 입력. 자유 입력은 저장만, 다시 내보내지 않는다 ──
export const FEEDBACK_USEFUL = ["yes", "no", "partly"] as const;
export const FEEDBACK_MISSING = ["stdio_results", "risk_facts", "longer_history", "more_servers", "alerts", "faster_response", "other"] as const;
export const FEEDBACK_NOTE_MAX = 200;

export type FeedbackParse =
  | { ok: true; row: { target: string | null; menu: string | null; useful: string; missing: string[]; note: string | null } }
  | { ok: false; error: string };

export function parseFeedback(body: unknown): FeedbackParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "body must be a JSON object" };
  const b = body as Record<string, unknown>;
  const useful = b.useful;
  if (typeof useful !== "string" || !(FEEDBACK_USEFUL as readonly string[]).includes(useful)) return { ok: false, error: `useful must be one of ${FEEDBACK_USEFUL.join(", ")}` };
  let target: string | null = null;
  if (b.target !== undefined && b.target !== null) {
    if (typeof b.target !== "string" || !/^[A-Za-z0-9@._~:\/+-]{1,300}$/.test(b.target)) return { ok: false, error: "target is not a valid identifier" };
    target = b.target;
  }
  let menu: string | null = null;
  if (b.menu !== undefined && b.menu !== null) {
    if (typeof b.menu !== "string" || !(MENU_NAMES as readonly string[]).includes(b.menu)) return { ok: false, error: "menu is not a menu name" };
    menu = b.menu;
  }
  let missing: string[] = [];
  if (b.missing !== undefined && b.missing !== null) {
    if (!Array.isArray(b.missing) || b.missing.length > FEEDBACK_MISSING.length) return { ok: false, error: "missing must be a list" };
    for (const m of b.missing) if (typeof m !== "string" || !(FEEDBACK_MISSING as readonly string[]).includes(m)) return { ok: false, error: `missing items must be from ${FEEDBACK_MISSING.join(", ")}` };
    missing = [...new Set(b.missing as string[])].sort();
  }
  let note: string | null = null;
  if (b.note !== undefined && b.note !== null) {
    if (typeof b.note !== "string") return { ok: false, error: "note must be text" };
    // 제어 문자 제거, 길이 제한. 저장만 하고 어디에도 다시 내보내지 않는다.
    const clean = b.note.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
    if (clean.length > FEEDBACK_NOTE_MAX) return { ok: false, error: `note is longer than ${FEEDBACK_NOTE_MAX} characters` };
    note = clean.length > 0 ? clean : null;
  }
  return { ok: true, row: { target, menu, useful, missing, note } };
}

// ── 운영자 메시지 (2026-12-05) — 서버 페이지의 양식(application/x-www-form-urlencoded, kind=operator_message) ──
//   저장: lowdown_feedback(kind='operator_message', useful=null). 메시지·연락처는 저장만, 공개·응답에 다시 내보내지 않는다. IP 없음.
//   양식 제출은 303 으로 그 서버 페이지(?sent=1 / ?sent=0)에 돌려보낸다. website 칸(사람에게 안 보임)이 채워지면 저장하지 않고 성공처럼 돌려보낸다.
//   하루 상한 OPERATOR_DAILY_CAP. 서버 이름 규칙은 api/page.ts 의 NAME_RE 와 같다(API 파일끼리 import 하지 않음).
export const OPERATOR_DAILY_CAP = 50;
export const OPERATOR_NOTE_MAX = 1000;
export const OPERATOR_CONTACT_MAX = 200;
// 연락처 (2026-12-07, 이반 승인): 필수. 이메일 또는 GitHub 계정(@handle, github.com/handle) — 리포트가 닿을 곳이 있어야 한다
//   (12/6 bookpounce 요청이 연락처 없이 와서 공개 주소로 따로 보냄). 형식이 틀리거나 비면 저장하지 않고 ?sent=c 로 돌려보낸다.
const EMAIL_RE = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,185}\.[A-Za-z]{2,24}$/;
const GITHUB_RE = /^(?:@|(?:https?:\/\/)?(?:www\.)?github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/?$/;
/** 이메일이면 그대로, GitHub 계정이면 "github:handle", 아니면 null */
export function normalizeContact(v: string): string | null {
  const s = v.trim();
  if (!s || s.length > OPERATOR_CONTACT_MAX) return null;
  if (EMAIL_RE.test(s)) return s;
  const g = GITHUB_RE.exec(s);
  return g ? `github:${g[1]}` : null;
}
const SERVER_NAME_RE = /^[A-Za-z0-9._~-]{1,200}\/[A-Za-z0-9._~-]{1,200}$/;

export type OperatorParse =
  | { ok: true; name: string; spam: boolean; row: { kind: "operator_message"; target: string; note: string; contact: string | null; is_operator: boolean } }
  | { ok: false; name: string | null; error: string; contact?: true };

const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
const keepLines = (v: string) => v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").trim();

export function parseOperatorMessage(body: unknown): OperatorParse {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, name: null, error: "body must be a form or JSON object" };
  const b = body as Record<string, unknown>;
  const str = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[])[0] : b[k]);
  const target = str("target");
  const name = typeof target === "string" && SERVER_NAME_RE.test(target) ? target : null;
  if (!name) return { ok: false, name: null, error: "target must be a server name like com.example/server" };
  const rawNote = str("note");
  const note = typeof rawNote === "string" ? keepLines(rawNote) : "";
  if (note.length === 0) return { ok: false, name, error: "note is empty" };
  if (note.length > OPERATOR_NOTE_MAX) return { ok: false, name, error: `note is longer than ${OPERATOR_NOTE_MAX} characters` };
  const website = str("website");
  const spam = typeof website === "string" && website.trim().length > 0;
  const rawContact = str("contact");
  const contact = normalizeContact(typeof rawContact === "string" ? oneLine(rawContact) : "");
  // 거름 칸이 채워진 자동 제출은 연락처 검사 전에 성공처럼 돌려보낸다(저장 안 함)
  if (!contact && !spam) return { ok: false, name, error: "contact must be an email address or a GitHub handle", contact: true };
  return { ok: true, name, spam, row: { kind: "operator_message", target: `mcp:${name}`, note, contact, is_operator: str("operator") === "yes" } };
}

/** 돌아갈 주소: 받음 ?sent=1, 실패 ?sent=0, 연락처 빠짐·형식 틀림 ?sent=c */
export const sentPath = (name: string, ok: boolean | "contact") => `/servers/${name}?sent=${ok === "contact" ? "c" : ok ? "1" : "0"}#operator`;

export const FEEDBACK_FORMAT = {
  method: "POST",
  content_type: "application/json",
  body: {
    useful: `required: ${FEEDBACK_USEFUL.join(" | ")}`,
    target: "optional: the target you looked up, e.g. mcp:{namespace}/{name}",
    menu: "optional: the menu you used",
    missing: `optional list: ${FEEDBACK_MISSING.join(", ")}`,
    note: `optional text, up to ${FEEDBACK_NOTE_MAX} characters (stored, never shown back)`,
  },
};

function getSupabase() {
  const url = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SUPABASE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function header(req: VercelRequest, name: string, max: number): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === "string" && s.length > 0 ? s.slice(0, max) : null;
}

// 응답 스키마 v1 (2026-11-05): 오류는 { error: 고정 코드, message, retryable, retry_after_seconds?(Retry-After 헤더와 같은 값), ...부가 }.
// api/reputation/[target].ts 의 apiError 와 같은 내용(API 파일끼리 import 하지 않는 규칙).
function apiError(code: string, message: string, extra: Record<string, unknown> = {}, retryAfterSeconds?: number): Record<string, unknown> {
  return { error: code, message, retryable: retryAfterSeconds !== undefined, ...(retryAfterSeconds !== undefined ? { retry_after_seconds: retryAfterSeconds } : {}), ...extra };
}
export const UNAVAILABLE_RETRY_SECONDS = 120;
/** 하루 한도는 UTC 자정에 풀린다 → 다음 UTC 자정까지 남은 초 */
export function secondsUntilUtcMidnight(now = Date.now()): number {
  const d = new Date(now);
  return Math.max(1, Math.ceil((Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) - now) / 1000));
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method === "GET") return res.status(200).json(FEEDBACK_FORMAT);
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST, OPTIONS");
    return res.status(405).json(apiError("method_not_allowed", "Method not allowed"));
  }

  let body: unknown = req.body;
  if (typeof body === "string" && (header(req, "content-type", 200) ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    body = Object.fromEntries(new URLSearchParams(body)); // 양식 본문이 문자열로 올 때(보통은 Vercel 이 객체로 풀어 줌)
  } else if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return res.status(400).json(apiError("invalid_body", "body must be JSON", { format: FEEDBACK_FORMAT }));
    }
  }
  // 운영자 메시지(서버 페이지 양식). 양식이면 303 으로 페이지에 돌려보내고, JSON 이면 JSON 으로 답한다.
  if (body && typeof body === "object" && !Array.isArray(body) && (body as Record<string, unknown>).kind === "operator_message") {
    const isForm = (header(req, "content-type", 200) ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded");
    const op = parseOperatorMessage(body);
    const done = (ok: boolean | "contact", status: number, code: string, message: string) => {
      if (isForm && op.name) {
        res.setHeader("Location", sentPath(op.name, ok));
        return res.status(303).end();
      }
      return ok === true ? res.status(201).json({ ok: true }) : res.status(status).json(apiError(code, message));
    };
    if (!op.ok) return done(op.contact ? "contact" : false, 400, "invalid_body", op.error);
    if (op.spam) return done(true, 201, "", "");
    const db = getSupabase();
    if (!db) return done(false, 503, "temporarily_unavailable", "unavailable");
    try {
      const since = new Date();
      since.setUTCHours(0, 0, 0, 0);
      const { count, error: countError } = await db.from("lowdown_feedback").select("id", { count: "exact", head: true }).eq("kind", "operator_message").gte("created_at", since.toISOString());
      if (countError) return done(false, 503, "temporarily_unavailable", "unavailable");
      if ((count ?? 0) >= OPERATOR_DAILY_CAP) return done(false, 429, "rate_limited", "daily limit reached");
      const { error } = await db.from("lowdown_feedback").insert({ ...op.row, user_agent: header(req, "user-agent", 300) } as never);
      if (error) return done(false, 503, "temporarily_unavailable", "unavailable");
      return done(true, 201, "", "");
    } catch (err) {
      console.error(err);
      return done(false, 503, "temporarily_unavailable", "unavailable");
    }
  }

  const parsed = parseFeedback(body);
  if (!parsed.ok) return res.status(400).json(apiError("invalid_body", parsed.error, { format: FEEDBACK_FORMAT }));

  const unavailable = () => {
    res.setHeader("Retry-After", String(UNAVAILABLE_RETRY_SECONDS));
    return res.status(503).json(apiError("temporarily_unavailable", "unavailable", {}, UNAVAILABLE_RETRY_SECONDS));
  };
  const supabase = getSupabase();
  if (!supabase) return unavailable();
  try {
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    const { count, error: countError } = await supabase.from("lowdown_feedback").select("id", { count: "exact", head: true }).gte("created_at", since.toISOString());
    if (countError) return unavailable();
    if ((count ?? 0) >= FEEDBACK_DAILY_CAP) {
      const wait = secondsUntilUtcMidnight();
      res.setHeader("Retry-After", String(wait));
      return res.status(429).json(apiError("rate_limited", "daily limit reached", {}, wait));
    }
    const { error } = await supabase.from("lowdown_feedback").insert({ ...parsed.row, user_agent: header(req, "user-agent", 300) } as never);
    if (error) return unavailable();
    return res.status(201).json({ ok: true });
  } catch (err) {
    console.error(err);
    return unavailable();
  }
}
