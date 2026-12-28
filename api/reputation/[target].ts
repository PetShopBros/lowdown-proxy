import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createClient } from "@supabase/supabase-js";

function getSupabase() {
  const url = process.env.LOWDOWN_SUPABASE_URL;
  const key = process.env.LOWDOWN_SUPABASE_KEY;
  if (!url || !key) throw new Error("Supabase env missing");
  return createClient(url, key, { auth: { persistSession: false } });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  // CORS — 어떤 에이전트/클라이언트도 조회 가능하게
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  // 여러 서버의 기록이 필요하면 반복 조회 대신 일별 공개 데이터셋을 쓰도록 안내 (대량 조회 10/22 관찰)
  res.setHeader("Link", BULK_DATA_LINK);

  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET, OPTIONS");
    return res.status(405).json(apiError("method_not_allowed", "Method not allowed"));
  }
  // CDN 캐시 (2026-10-30): 같은 주소 반복 조회는 6시간 캐시로 받는다 → 캐시 적중은 reputation_lookups 에 안 남음(첫 조회만 기록).
  // 실사용·검색 봇(Claude-User 등)은 vercel.json rewrite 가 nc=1 을 붙여 보낸다 → 캐시하지 않고 매번 기록.
  // 503(아래)은 no-store 로 덮어써 캐시되지 않는다. 400·500 은 CDN 이 캐시하지 않는 상태 코드.
  res.setHeader("Cache-Control", req.query.nc === "1" ? "no-store" : "public, max-age=0, s-maxage=21600, stale-while-revalidate=86400");
  // Registry 이름의 '/' 를 그대로 쓴 주소(/api/reputation/mcp:ns/name)는 vercel.json rewrite 가 _slash?t=ns/name 으로 넘긴다.
  const slashT = req.query.t;
  const rawTarget = (req.query.target === "_slash" && typeof slashT === "string" && slashT.length > 0 ? slashT : req.query.target) as string;
  // 앞뒤 공백·개행만 제거한다. 이름 안의 글자(역슬래시 등)는 고치지 않는다.
  const target = typeof rawTarget === "string" ? rawTarget.trim() : rawTarget;
  if (!target || target === "_slash") return res.status(400).json(apiError("invalid_parameter", "target required", { parameter: "target" }));
  // 문서의 주소 틀을 채우지 않고 그대로 보낸 요청(예: mcp:{namespace}/{name}) — 조회로 기록하지 않고 400 (2026-11-06: 링크 점검기가 하루 세 번)
  if (isUnfilledTemplate(target)) {
    return res.status(400).json(apiError("invalid_parameter", TEMPLATE_MESSAGE, { parameter: "target" }));
  }
  const taskType = (req.query.task_type as string) ?? null;
  // 조회 유입 측정용 태그 (예: ?ref=report). 안전한 문자만 허용.
  const refRaw = req.query.ref;
  const ref = typeof refRaw === "string" && /^[A-Za-z0-9._:-]{1,64}$/.test(refRaw) ? refRaw : null;
  // 메뉴(?menu=): 전체 응답에서 필요한 부분만. 없으면 전체(기존과 같음). 준비 중·모르는 메뉴는 400 + 메뉴 목록.
  const menuParsed = parseMenu(req.query.menu);
  if (!menuParsed.ok) return res.status(menuParsed.status).json(menuParsed.body);
  const menu = menuParsed.menu;
  // ?since= (2026-12-10): 그날 이후 도구 정의가 바뀌었는가. 잘못된 값도 오류로 끝내지 않고 30d + 안내 문장.
  const sinceReq = parseSince(req.query.since, Date.now());
  // 부분 일치 패턴: 3자 이상만, LIKE 특수문자(\ % _)는 글자 그대로 찾게 이스케이프
  const fuzzyPattern = typeof target === "string" && target.length >= 3 ? `%${target.replace(/[\\%_]/g, "\\$&")}%` : null;


  // 조회 기록 행 (organic vs seeded 구분). 카드 응답과 실시간 계산이 같은 행을 쓴다.
  const lookupRow = {
    requester: (req.headers["x-lowdown-actor"] as string) ?? null,
    target: rawTarget,
    source: req.headers["x-lowdown-source"] === "seeded" ? "seeded" : "organic",
    user_agent: (req.headers["user-agent"] as string) ?? null,
    ...(ref ? { ref } : {}),
  };

  try {
    const supabase = getSupabase();

    // 서버 카드 (2026-10-30, 2단계 주방): mcp:이름 그대로 온 기본 조회는 미리 만든 응답 1행을 꺼낸다.
    // 카드가 없거나, 오늘(UTC) 데이터 갱신 뒤에 만든 것이 아니거나, 읽기에 실패하면 아래 실시간 계산(기존과 같음).
    if (!taskType && !req.headers["x-lowdown-node-id"] && process.env.LOWDOWN_CARD_BUILD !== "1" && CARD_TARGET_RE.test(target)) {
      const card = await readCard(supabase, target, Date.now(), ref === "page");
      if (card) {
        const logged = await supabase.from("reputation_lookups").insert({ ...lookupRow, ...(card.resultKind ? { result_kind: card.resultKind } : {}), ...(menu ? { menu } : {}) } as never);
        if (logged.error) await supabase.from("reputation_lookups").insert(lookupRow as never);
        res.setHeader("X-Lowdown-Card", card.builtAt);
        return res.status(200).json(await attachSince(supabase, applyMenu(withEvidence(await liveCardBlocks(supabase, card.body)), menu), sinceReq, Date.now()));
      }
    }

    // task_type 필터가 있으면 interactions 테이블에서 직접 집계
    let data: any = null;
    let error: any = null;

    if (taskType) {
      const { data: rows, error: rowsError } = await supabase
        .from("interactions")
        .select(TASK_COLUMNS)
        .eq("target", target)
        .eq("task_type", taskType);
      error = rowsError ?? null;

      // 퍼지 매칭: 정확 조회가 오류 없이 비었을 때만, 3자 이상만 (DB 가 느릴 때 부하를 더하지 않게)
      if (!rowsError && (!rows || rows.length === 0) && fuzzyPattern) {
        const { data: fuzzyTargets } = await supabase
          .from("reputation_summary")
          .select("target")
          .ilike("target", fuzzyPattern)
          .limit(1)
          .maybeSingle();

        if (fuzzyTargets) {
          const { data: fuzzyRows } = await supabase
            .from("interactions")
            .select(TASK_COLUMNS)
            .eq("target", (fuzzyTargets as any).target)
            .eq("task_type", taskType);

          if (fuzzyRows && fuzzyRows.length > 0) {
            data = summarizeRows((fuzzyTargets as any).target, fuzzyRows);
          }
        }
      } else {
        data = summarizeRows(target, rows ?? []);
      }
    } else {
      // 기존 reputation_summary 뷰 조회
      const result = await supabase
        .from("reputation_summary")
        .select("*")
        .eq("target", target)
        .maybeSingle();
      data = result.data;
      error = result.error;

      // 퍼지 매칭: 정확 조회가 오류 없이 비었을 때만, 3자 이상만 (DB 가 느릴 때 부하를 더하지 않게)
      if (!error && !data && fuzzyPattern) {
        const { data: fuzzy } = await supabase
          .from("reputation_summary")
          .select("*")
          .ilike("target", fuzzyPattern)
          .order("interactions", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (fuzzy) { data = fuzzy; error = null; }
      }
    }

    // Scanner 관찰 데이터: interactions/success_rate 와 합산하지 않고 별도 `scanner` 블록으로만 노출.
    // 실패해도 기존 응답에는 영향 없음. task_type 필터 요청에는 붙이지 않는다.
    // npm:<패키지> / pypi:<패키지> 입력: 그 패키지를 선언한 Registry 항목을 찾는다. 1건이면 그 항목으로 조회, 여러 건이면 고르지 않고 후보 전부.
    const pkgInput = !taskType ? packageInputOf(target) : null;
    const npmQuery = pkgInput ? await resolvePackageTarget(supabase, pkgInput.type, pkgInput.ident) : null;
    const effectiveTarget = npmQuery && npmQuery.names.length === 1 ? `mcp:${npmQuery.names[0]}` : target;
    const scannerLookup = taskType || (npmQuery && npmQuery.names.length !== 1) ? null : await findScanner(supabase, effectiveTarget);
    // Registry 선언 + Scanner 날짜별 기록 + 선언 패키지. 실패해도 기존 응답에는 영향 없음. task_type 필터 요청에는 붙이지 않는다.
    const evidence = taskType ? null : await buildEvidence(supabase, effectiveTarget, scannerLookup, npmQuery);
    const inputNote = escapeNote(target);

    // 응답 종류(result_kind)를 함께 남겨 "답이 없어 낭비된 조회" 비율을 잰다.
    // 열이 아직 없는 DB 에서도 조회 기록이 빠지지 않도록, 실패하면 result_kind 없이 한 번 더 쓴다.
    // 핵심 조회(평판 집계·Registry·Scanner)가 DB 오류로 실패했는가. "조회했는데 없음"과 구분한다.
    const scannerQueried = !taskType && !(npmQuery && npmQuery.names.length !== 1);
    const unavailable = coreUnavailable({
      summaryError: Boolean(error),
      scannerFailed: scannerQueried && scannerLookup === null,
      registryFailed: evidence?.registryFailed === true,
      statusFailed: evidence?.statusFailed === true,
    });

    // menu 열도 같은 방식: 열이 없으면 아래 재시도(lookupRow 만)로 기록은 남는다.
    // 서버 카드 조리(scanner/cards.ts, Actions 프로세스 환경 변수)는 조회가 아니라서 남기지 않는다. 요청으로는 바꿀 수 없는 값.
    // 카드 조리 때는 응답 종류를 헤더로 넘겨 카드에 함께 저장한다(카드 응답의 조회 기록에 같은 값을 쓰려고).
    const kind = unavailable ? "unavailable" : resultKind(taskType, scannerLookup, evidence, data);
    if (process.env.LOWDOWN_CARD_BUILD !== "1") {
      const logged = await supabase.from("reputation_lookups").insert({ ...lookupRow, result_kind: kind, ...(menu ? { menu } : {}) } as never);
      if (logged.error) await supabase.from("reputation_lookups").insert(lookupRow as never);
    } else {
      res.setHeader("X-Lowdown-Result-Kind", kind);
    }

    // 오류를 "데이터 없음"(200)으로 답하면 수집기·에이전트가 틀린 사실로 저장한다(2026-10-25 DB 포화 때 관찰).
    // 503 + Retry-After 로 답해 나중에 다시 오게 한다.
    if (unavailable) {
      res.setHeader("Retry-After", String(RETRY_AFTER_SECONDS));
      res.setHeader("Cache-Control", "no-store");
      return res.status(503).json(UNAVAILABLE_BODY);
    }

    if (error || !data) {
      return res.status(200).json(await attachSince(supabase, applyMenu(withEvidence({
        target,
        task_type: taskType ?? undefined,
        ...evidenceHead(evidence, scannerLookup, 0, inputNote),
        ...evidenceFields(evidence, scannerLookup),
        interactions: 0,
        success_rate: null,
        confidence: "none",
        source: lookupSource(evidence, Date.now()),
      }), menu), sinceReq, Date.now()));
    }

    // confidence 계산 (성공률 분모 = rated_interactions 기반. 0.1.17 이전 뷰에는 없어서 interactions 로 대체)
    const interactions = Number(data.interactions ?? 0);
    const rated = Number(data.rated_interactions ?? interactions);
    const confidence =
      rated === 0 ? "none" :
      rated >= 100 ? "high" :
      rated >= 10  ? "medium" : "low";

    const nodeId = (req.headers["x-lowdown-node-id"] as string) ?? null;

    // 기본 응답
    const baseResponse = {
      target,
      task_type: taskType ?? undefined,
      ...evidenceHead(evidence, scannerLookup, interactions, inputNote),
      ...evidenceFields(evidence, scannerLookup),
      target_type: data.target_type,
      interactions,
      rated_interactions: rated,
      success_rate: rated === 0 ? null : data.success_rate,
      ...(data.rated_interactions !== undefined ? {
        protocol_requests: Number(data.protocol_requests ?? 0),
        rejected_requests: Number(data.rejected_requests ?? 0),
        by_source: {
          organic: Number(data.organic_count ?? 0),
          seeded: Number(data.seeded_count ?? 0),
          synthetic: Number(data.synthetic_count ?? 0),
        },
        success_rate_basis: SUCCESS_RATE_BASIS,
      } : {}),
      avg_latency_ms: data.avg_latency_ms ?? undefined,
      ...(data.failure_breakdown ? { failure_breakdown: data.failure_breakdown } : {}),
      ...(taskType ? {} : {
        reviews: Number(data.reviews ?? 0),
        avg_rating: data.avg_rating,
        review_conversion_rate: data.review_conversion_rate,
      }),
      confidence,
      source: lookupSource(evidence, Date.now()),
    };

    // node_id 없으면 기본 응답
    if (!nodeId) {
      return res.status(200).json(await attachSince(supabase, applyMenu(withEvidence(baseResponse), menu), sinceReq, Date.now()));
    }

    // node_id 있으면 상세 데이터 추가
    const { data: breakdown } = await supabase
      .from("interactions")
      .select("task_type, outcome, latency_ms, failure_type, created_at")
      .eq("target", target)
      .order("created_at", { ascending: false })
      .limit(50);

    const taskBreakdown: Record<string, { success: number; failure: number; failure_types?: Record<string, number> }> = {};
    const recentTrends: { date: string; count: number }[] = [];
    const dateCounts: Record<string, number> = {};

    for (const row of breakdown ?? []) {
      // task_breakdown
      const t = row.task_type ?? "unknown";
      if (!taskBreakdown[t]) taskBreakdown[t] = { success: 0, failure: 0 };
      if (row.outcome === "success") {
        taskBreakdown[t].success++;
      } else {
        taskBreakdown[t].failure++;
        if (row.failure_type) {
          taskBreakdown[t].failure_types = taskBreakdown[t].failure_types ?? {};
          taskBreakdown[t].failure_types[row.failure_type] = (taskBreakdown[t].failure_types[row.failure_type] ?? 0) + 1;
        }
      }

      // recent_trends (날짜별 카운트)
      const date = row.created_at?.slice(0, 10);
      if (date) dateCounts[date] = (dateCounts[date] ?? 0) + 1;
    }

    for (const [date, count] of Object.entries(dateCounts).sort()) {
      recentTrends.push({ date, count });
    }

    return res.status(200).json(await attachSince(supabase, applyMenu(withEvidence({
      ...baseResponse,
      task_breakdown: taskBreakdown,
      recent_trends: recentTrends,
    }), menu), sinceReq, Date.now()));
  } catch (err) {
    console.error(err);
    res.setHeader("Cache-Control", "no-store");
    return res.status(500).json(apiError("internal_error", "Internal server error"));
  }
}

/**
 * 재사용될 때 출처가 함께 이동하도록 모든 응답 끝에 싣는 출처 정보.
 * 입력 문자열은 넣지 않는다(검증된 Registry 이름만) — 인용 문구에 외부 문자열이 섞이지 않게.
 */
export function lookupSource(ev: Evidence | null, now: number): Record<string, unknown> {
  const day = new Date(now).toISOString().slice(0, 10);
  // 인용 링크(2026-11-14): 확인된 Registry 이름(ns/name)이면 그 서버 페이지 + ?ref=cite. 이 주소로 들어온 요청은 접근 집계에서
  //   citation(인용 링크 접근)으로 따로 센다 — AI 가 답변에 인용했다는 증거는 아님. 크롤러·점검기 요청은 citation 에서 뺀다(SQL 쪽).
  const citeUrl = ev?.name && SAFE_NAME.test(ev.name) && /^[^/]+\/[^/]+$/.test(ev.name) ? `https://lowdown-proxy.vercel.app/servers/${ev.name}?ref=cite` : null;
  return {
    name: "Lowdown",
    ...(ev?.name && SAFE_NAME.test(ev.name) ? { lookup: `https://lowdown-proxy.vercel.app/api/reputation/mcp:${ev.name}` } : {}),
    ...(ev?.name && ev.recordPage ? { record_page: ev.recordPage.page, record_json: ev.recordPage.json } : {}),
    dataset: "https://github.com/PetShopBros/lowdown-data",
    license: "CC BY 4.0",
    license_url: "https://creativecommons.org/licenses/by/4.0/",
    license_applies_to: "registry and scanner blocks (MCP Registry records and Lowdown Scanner observations)",
    retrieved_at: new Date(now).toISOString(),
    freshness: "Lowdown observes servers daily, so this record changes from day to day. A copy older than 1 day may be outdated: query the lookup URL for the current record before relying on it.",
    ...(citeUrl ? { cite_url: citeUrl } : {}),
    cite: citeUrl
      ? `Lowdown, ${citeUrl}, retrieved ${day} (dataset: https://github.com/PetShopBros/lowdown-data, CC BY 4.0)`
      : `Lowdown (https://github.com/PetShopBros/lowdown-data), retrieved ${day}, CC BY 4.0`,
    menu_card: MENU_CARD_URL,
    feedback: FEEDBACK_URL,
  };
}

// ── 서버 카드 (scanner/cards.ts 가 만들고, 여기서 읽는다) ─────────────────────
// 데이터는 UTC 03:37 에 연결 상태 요약이 갱신된 뒤 하루치가 갖춰진다(npm 19:37 · pypi 20:37 · scanner 01:17 · 상태 03:37).
// 카드는 오늘(UTC) 그 뒤에 만든 것만 쓴다. 그 전·전날 카드는 쓰지 않는다 → 날짜에 따라 바뀌는 문장(경과 일수, 최근 7일 표시)이 틀리지 않게.
export const CARD_READY_UTC_HOUR = 4;
const CARD_TARGET_RE = /^mcp:[A-Za-z0-9._~-]{1,200}\/[A-Za-z0-9._~-]{1,200}$/;

/** 카드를 써도 되는가: 오늘(UTC) CARD_READY_UTC_HOUR 이후에 만든 것. */
export function cardUsable(builtAt: unknown, now: number, allowPrevious = false): boolean {
  if (typeof builtAt !== "string") return false;
  const t = Date.parse(builtAt);
  if (Number.isNaN(t) || t > now + 60_000) return false;
  const d = new Date(now);
  const ready = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), CARD_READY_UTC_HOUR);
  if (t >= ready) return true;
  // 서버 페이지(ref=page)는 00~04 UTC 사이 어제 카드도 쓴다 (2026-11-17: 이 구간 전수 수집이 실시간 계산으로 DB를 막은 일 대응)
  return allowPrevious && now < ready && t >= ready - 86_400_000;
}

/** 카드 응답: 출처의 retrieved_at 만 지금 시각으로 바꾼다(cite 의 날짜는 같은 UTC 날이라 그대로). */
export function cardBody(body: Record<string, any>, now: number): Record<string, any> {
  if (!body.source || typeof body.source !== "object") return body;
  return { ...body, source: { ...body.source, retrieved_at: new Date(now).toISOString() } };
}

async function readCard(supabase: any, target: string, now: number, allowPrevious = false): Promise<{ body: Record<string, any>; builtAt: string; resultKind: string | null } | null> {
  try {
    const r = await supabase.from("server_cards").select("body,built_at,result_kind").eq("target_id", target).limit(1);
    const row = r.error ? null : (r.data ?? [])[0];
    if (!row || !row.body || typeof row.body !== "object" || !cardUsable(row.built_at, now, allowPrevious)) return null;
    return { body: cardBody(row.body, now), builtAt: String(row.built_at), resultKind: typeof row.result_kind === "string" ? row.result_kind : null };
  } catch {
    return null; // 카드 읽기 실패 → 실시간 계산
  }
}

/**
 * 미리 만든 카드에 공개 스위치가 있는 블록(stdio 샌드박스·레이다)을 조회 시점에 붙인다(2026-12-10).
 * 카드는 GitHub Actions 에서 만들어 Vercel 의 SANDBOX_PUBLIC·RADAR_PUBLIC 을 모른다 → 카드 응답에 두 블록이 빠지던 것을 고친다.
 * 스위치·마감일은 실시간 계산과 같은 함수(attachSandbox·attachRadar)가 Vercel 환경 변수로 판단한다. 카드에 이미 있던 값은 버리고 다시 싣는다.
 */
export async function liveCardBlocks(supabase: any, body: Body): Promise<Body> {
  const name = typeof body.resolved_target === "string" && body.resolved_target.startsWith("mcp:") ? body.resolved_target.slice(4) : typeof body.target === "string" && body.target.startsWith("mcp:") ? body.target.slice(4) : null;
  if (!name) return body;
  const declared: DeclaredPackage[] = (Array.isArray(body.packages) ? body.packages : [])
    .filter((p: any) => p && typeof p.registry === "string" && typeof p.name === "string")
    .map((p: any) => ({ type: p.registry, identifier: p.name, version: typeof p.declared_version === "string" ? p.declared_version : null }));
  const ev = {} as Evidence;
  await Promise.all([declared.length > 0 ? attachSandbox(supabase, ev, declared) : Promise.resolve(), attachRadar(supabase, ev, name, declared)]);
  const out: Body = {};
  const live = { ...(sandboxFields(ev.sandbox, ev.sandboxUntil ?? null) ?? {}), ...(radarFields(ev.radar, ev.radarUntil ?? null) ?? {}) };
  const drop = new Set(["sandbox", "sandbox_note", "sandbox_terms", "sandbox_public_until", "radar", "radar_note", "radar_terms", "radar_public_until"]);
  let placed = false;
  for (const [k, v] of Object.entries(body)) {
    if (drop.has(k)) continue;
    // 실시간 계산(evidenceFields)과 같은 자리: scanner 앞(없으면 source 앞)
    if (!placed && (k === "scanner" || k === "source")) {
      Object.assign(out, live);
      placed = true;
    }
    out[k] = v;
  }
  if (!placed) Object.assign(out, live);
  return out;
}

export const BULK_DATA_LINK = '<https://github.com/PetShopBros/lowdown-data>; rel="related"; title="Daily dataset for bulk use (CC BY 4.0)"';

// ── 성공률 기준 (supabase/2026-10-15_interactions_p0.sql 의 reputation_summary 와 같은 규칙) ──
const TASK_COLUMNS = "outcome, latency_ms, failure_type, source, request_kind, error_layer, task_type";
const LEGACY_PROTOCOL_TASKS = new Set(["initialize", "tools/list", "prompts/list", "resources/list", "resources/templates/list", "ping"]);
const SUCCESS_RATE_BASIS =
  "success_rate counts organic tool calls and agent reports only. Protocol requests (initialize, tools/list, ...), " +
  "rejected requests (invalid arguments, unknown method), and seeded or synthetic records are excluded and counted separately.";

function isProtocolRow(r: any): boolean {
  return r.request_kind === "protocol" || (r.request_kind == null && LEGACY_PROTOCOL_TASKS.has(r.task_type));
}

export function isRatedRow(r: any): boolean {
  return (r.source ?? "organic") === "organic" && !isProtocolRow(r) && r.error_layer !== "request";
}

export function summarizeRows(target: string, rows: any[]) {
  const ratedRows = rows.filter(isRatedRow);
  const success = ratedRows.filter((r) => r.outcome === "success").length;
  const latencies = ratedRows.map((r) => r.latency_ms).filter(Boolean);
  const count = (pred: (r: any) => boolean) => rows.filter(pred).length;
  return {
    target,
    interactions: rows.length,
    rated_interactions: ratedRows.length,
    success_rate: ratedRows.length ? Math.round((success / ratedRows.length) * 1000) / 1000 : null,
    avg_latency_ms: latencies.length
      ? Math.round(latencies.reduce((a: number, b: number) => a + b, 0) / latencies.length)
      : null,
    failure_breakdown: buildFailureBreakdown(ratedRows),
    protocol_requests: count(isProtocolRow),
    rejected_requests: count((r) => r.error_layer === "request"),
    organic_count: count((r) => (r.source ?? "organic") === "organic"),
    seeded_count: count((r) => r.source === "seeded"),
    synthetic_count: count((r) => r.source === "synthetic"),
  };
}

function buildFailureBreakdown(rows: any[]): Record<string, number> | null {
  const failed = rows.filter((r) => r.outcome !== "success");
  if (failed.length === 0) return null;
  const breakdown: Record<string, number> = {};
  for (const r of failed) {
    const key = r.failure_type ?? "unknown";
    breakdown[key] = (breakdown[key] ?? 0) + 1;
  }
  return breakdown;
}

// ── 일시 장애 응답 ───────────────────────────────────────────────
export const RETRY_AFTER_SECONDS = 120;
export const UNAVAILABLE_BODY = {
  error: "temporarily_unavailable",
  message: "Lowdown could not read its records for this request. Nothing is implied about the target. Retry later.",
  retryable: true,
  retry_after_seconds: RETRY_AFTER_SECONDS,
  note: "Lowdown could not read its records for this request. Nothing is implied about the target. Retry later.", // 예전 필드(호환)
};

// ── 응답 스키마 v1 (2026-11-05) ─────────────────────────────────
// 오류: { error: 고정 코드, message: 설명(예전 문장 보존), retryable, retry_after_seconds?(429·503, Retry-After 헤더와 같은 값), ...부가 필드 }
// 다른 API 파일과 같은 규칙(api/find.ts·interactions.ts·feedback.ts·status.ts·mcp.ts). 파일끼리 import 하지 않아 각자 둔다.
export const SCHEMA_VERSION = 1;
/** 주소 틀의 자리표시자가 그대로 남은 대상. Registry 이름·패키지 이름에는 중괄호가 들어가지 않는다. */
export function isUnfilledTemplate(target: string): boolean {
  return /[{}]/.test(target);
}
export const TEMPLATE_MESSAGE =
  "target is the URL template from menu.json or the docs: replace {namespace}/{name} with a server name, e.g. mcp:io.github.user/server.";

export function apiError(code: string, message: string, extra: Record<string, unknown> = {}, retryAfterSeconds?: number): Record<string, unknown> {
  return {
    error: code,
    message,
    retryable: retryAfterSeconds !== undefined,
    ...(retryAfterSeconds !== undefined ? { retry_after_seconds: retryAfterSeconds } : {}),
    ...extra,
  };
}

// 근거 수준: 이 응답에 실제로 들어 있는 근거만 나열한다(서버마다 다름). 정의는 llms.txt 의 Evidence levels.
//   registry_declaration                Registry 에 기록된 선언 (주장, 관측 아님)
//   protocol_check_without_credentials  인증 없이 initialize·tools/list 에 응답했는지 (도구는 부르지 않음)
//   package_registry_metadata           npm·PyPI 공개 메타데이터 (deprecated·yanked·404 등)
//   sandbox_protocol_check              격리 환경에서 선언 패키지를 설치해 stdio 로 initialize·tools/list 확인 (도구는 부르지 않음)
//   agent_reported_unverified           에이전트·프록시가 보고한 사용 결과 (Lowdown 이 검증하지 않음)
// tool_execution.verified_by_lowdown: Lowdown 이 이 서버의 도구 실행 성공을 직접 확인했는지. 지금은 그런 경로가 없어 항상 false.
export const EVIDENCE_LEVEL_ORDER = [
  "registry_declaration", "protocol_check_without_credentials", "package_registry_metadata", "sandbox_protocol_check", "agent_reported_unverified",
] as const;
export const EVIDENCE_NOTE =
  "A protocol check (initialize and tools/list) shows that a server answered; it does not show that its tools run successfully. " +
  "Agent reports describe tool use but are not verified by Lowdown. Definitions: https://lowdown-proxy.vercel.app/llms.txt (Evidence levels).";

export function evidenceLevels(b: Body): Record<string, unknown> {
  const present = new Set<string>();
  const reg = b.registry as Body | undefined;
  if (reg && typeof reg === "object" && (reg.listed === true || reg.removed_at)) present.add("registry_declaration");
  const sc = b.scanner as Body | undefined;
  if ((b.status && typeof b.status === "object") || (sc && typeof sc === "object" && sc.observed !== false && (sc.latest || sc.last_observed_at))) {
    present.add("protocol_check_without_credentials");
  }
  if (Array.isArray(b.packages) && b.packages.length > 0) present.add("package_registry_metadata");
  if (Array.isArray(b.sandbox) && b.sandbox.length > 0) present.add("sandbox_protocol_check");
  const interactions = Number(b.interactions ?? 0);
  if (Number.isFinite(interactions) && interactions > 0) present.add("agent_reported_unverified");
  const rated = Number(b.rated_interactions ?? b.interactions ?? 0);
  return {
    present: EVIDENCE_LEVEL_ORDER.filter((l) => present.has(l)),
    tool_execution: { verified_by_lowdown: false, agent_reported_tool_calls: Number.isFinite(rated) && rated > 0 ? rated : 0 },
    note: EVIDENCE_NOTE,
  };
}

/**
 * 맨 앞 요약 (2026-11-06): 인증 필요 여부와 마지막 응답 날짜. 새 계산 없이 status·scanner.daily_30d 에서 뽑는다.
 *   auth: 최신 점검 기준 required | not_required | mixed | unknown (점검이 오래됐거나 응답 없음·형식 오류면 unknown)
 *   last_answered: 자격 증명 없이 tools/list 까지 답한 마지막 날 (30일 안)
 *   last_reached: HTTP 응답이 돌아온 마지막 날 (401·403 포함, 30일 안)
 */
export function summaryOf(b: Body): Body | null {
  if (typeof b.target !== "string") return null;
  const st = b.status && typeof b.status === "object" ? b.status : null;
  const state = typeof st?.state === "string" ? st.state : null;
  const latest = isoDay(st?.latest_check);
  const fresh = !!st && st.stale !== true;
  const auth = !fresh || !state ? "unknown"
    : state === "auth_required" ? "required"
    : state === "answered" ? "not_required"
    : state === "mixed" ? "mixed"
    : "unknown";
  const sc = b.scanner && typeof b.scanner === "object" ? b.scanner : null;
  const daily = sc && sc.observed !== false && Array.isArray(sc.daily_30d) ? (sc.daily_30d as Body[]) : null;
  let lastAnswered: string | null = null;
  let lastReached: string | null = null;
  for (const d of daily ?? []) {
    const day = isoDay(d?.day);
    if (!day) continue;
    if (d.reached_level === 2 && d.error_type == null && (!lastAnswered || day > lastAnswered)) lastAnswered = day;
    if (Number.isInteger(d.http_status) && (!lastReached || day > lastReached)) lastReached = day;
  }
  const out: Body = { auth, auth_basis: "latest_check", last_answered: lastAnswered };
  if (!lastAnswered) out.last_answered_note = daily ? "none_in_30d" : "not_observed";
  out.last_reached = lastReached;
  out.latest_check = latest;
  out.state = fresh ? state : null;
  return out;
}

/** 성공 응답(전체 모양)에 schema_version·summary·evidence_levels 를 붙인다. 기존 필드는 그대로. 카드 본문에도 매번 다시 계산. */
export function withEvidence(b: Body): Body {
  const { schema_version: _v, evidence_levels: _e, summary: _s, ...rest } = b;
  const summary = summaryOf(rest);
  const ordered: Body = {};
  const anchor = rest.resolved_target !== undefined ? "resolved_target" : "target";
  for (const [k, v] of Object.entries(rest)) {
    ordered[k] = v;
    if (k === anchor && summary) ordered.summary = summary; // 요약은 대상 이름 바로 다음, message 앞
  }
  const out: Body = { schema_version: SCHEMA_VERSION, ...ordered, evidence_levels: evidenceLevels(rest) };
  if (rest.source !== undefined) {
    delete out.source;
    out.source = rest.source; // 출처는 맨 끝 유지
  }
  return out;
}

/**
 * 핵심 조회가 오류로 실패했으면 true. 이때는 200 으로 답하지 않는다(빈 답이 사실로 저장되지 않게).
 * 보조 조회(npm/PyPI 상태, 샌드박스, 날짜별 이력, 기록 페이지) 실패는 여기에 넣지 않는다.
 */
export function coreUnavailable(f: { summaryError: boolean; scannerFailed: boolean; registryFailed: boolean; statusFailed?: boolean }): boolean {
  return f.summaryError || f.scannerFailed || f.registryFailed || f.statusFailed === true;
}

/** 조회 기록용 응답 종류. 판정이 아니라 "무엇으로 답했나"만. */
export function resultKind(taskType: string | null, lookup: ScannerLookup | null, ev: Evidence | null, data: unknown): string {
  if (taskType) return "task_type";
  if (lookup?.summary) return "observed";
  if ((lookup?.candidates.length ?? 0) > 0 || (ev?.registryCandidates?.length ?? 0) > 0) return "candidates";
  const reg = ev?.registry as Record<string, unknown> | undefined;
  if (reg && (reg.listed === true || reg.removed_at)) return "registry_only";
  if (ev?.packages?.some((p) => [p.npm, p.pypi].some((s) => s && (s as Record<string, unknown>).status !== "not_checked"))) return "package_only";
  if (data) return "interactions_only";
  return "none";
}

// ── Scanner 관찰 블록 ────────────────────────────────────────────
interface ScannerLookup {
  summary: Record<string, unknown> | null;
  candidates: string[];
  // 조회는 정상 수행했고 일치하는 관찰이 없음(조회 오류와 구분)
  unobserved?: boolean;
}

const SCANNER_UNOBSERVED = {
  observed: false,
   note: "No Lowdown Scanner observation exists for this target. The Scanner observes a fixed sample of MCP Registry entries daily (10,000 from 2026-10-29, 5,000 from 2026-10-19, 2,000 before), and since 2026-10-27 also begins observing entries that someone looked up here, from the next daily run (separate from the fixed sample). Absence of data says nothing about the target's status.",
};

function scannerFields(lookup: ScannerLookup | null): Record<string, unknown> {
  if (!lookup) return {};
  if (lookup.summary) return { scanner: lookup.summary };
  if (lookup.candidates.length > 0) return { scanner_candidates: lookup.candidates };
  if (lookup.unobserved) return { scanner: SCANNER_UNOBSERVED };
  return {};
}

/**
 * scanner_summary(공개 집계 view)에서 target 을 찾는다.
 * 1) 정확히 일치 (입력 그대로, 없으면 `mcp:` 접두사 붙여서)
 * 2) 3자 이상이면 부분 일치: 1건이면 그 대상, 여러 건이면 후보 이름(최대 5개)만 반환
 * 어떤 오류가 나도 null — 기존 reputation 응답을 막지 않는다.
 */
async function findScanner(supabase: any, target: string): Promise<ScannerLookup | null> {
  try {
    const ids = target.startsWith("mcp:") ? [target] : [target, `mcp:${target}`];
    for (const id of ids) {
      const exact = await supabase.from("scanner_summary").select("*").eq("target_id", id).limit(1);
      if (exact.error) return null;
      const row = (exact.data ?? [])[0];
      if (row) return { summary: shapeScanner(row), candidates: [] };
    }

    if (target.length < 3) return { summary: null, candidates: [], unobserved: true };
    const pattern = `%${target.replace(/[\\%_]/g, "\\$&")}%`;
    const fuzzy = await supabase
      .from("scanner_summary")
      .select("*")
      .ilike("target_id", pattern)
      .order("observations_30d", { ascending: false })
      .limit(6);
    if (fuzzy.error) return null;
    const rows = (fuzzy.data ?? []) as any[];
    if (rows.length === 1) return { summary: shapeScanner(rows[0]), candidates: [] };
    if (rows.length > 1) return { summary: null, candidates: rows.slice(0, 5).map((r) => String(r.target_id)) };
    return { summary: null, candidates: [], unobserved: true };
  } catch {
    return null;
  }
}

function shapeScanner(r: any): Record<string, unknown> {
  const version = typeof r.latest_server_version === "string" && /^[0-9A-Za-z.+_-]{1,32}$/.test(r.latest_server_version)
    ? r.latest_server_version
    : null;
  return {
    target: r.target_id,
    last_observed_at: r.last_observed_at,
    observations_30d: Number(r.observations_30d ?? 0),
    remotes_observed: Number(r.remotes_observed ?? 0),
    latest: {
      reached_level: r.latest_reached_level,
      http_status: r.latest_http_status,
      error_type: r.latest_error_type,
      latency_ms: r.latest_latency_ms,
      tool_count: r.latest_tool_count,
      schema_hash: r.latest_schema_hash,
      server_version: version,
    },
    schema_versions_30d: Number(r.schema_versions_30d ?? 0),
    status_distribution_30d: r.status_distribution_30d ?? {},
    note: "Observed by Lowdown Scanner (initialize + tools/list only; no tool calls). Not included in success_rate.",
  };
}

// ── 증거 블록: Registry 선언 + Scanner 날짜별 기록 ───────────────────
// 판정·점수·순위는 내지 않는다. 사실과 그 출처, 관찰 방법과 한계만.
// 각 조회는 독립적으로 실패할 수 있고, 실패한 부분은 빠질 뿐 응답 전체를 막지 않는다.

const SAFE_NAME = /^[A-Za-z0-9._\-/]{1,200}$/;
const SAFE_VERSION = /^[0-9A-Za-z.+_-]{1,32}$/;
const SAFE_TOOL = /^[A-Za-z0-9_.\-/]{1,64}$/;
const SAFE_HOST = /^[a-z0-9.-]{1,253}$/;
const SAFE_COHORT = /^[0-9A-Za-z.-]{1,40}$/;
const REGISTRY_STATUSES = new Set(["active", "deprecated", "deleted"]);
const GAP_REASONS = new Set(["no_remote", "remote_not_probeable", "not_active", "not_in_registry"]);
const WINDOW_DAYS = 30;
const DAY_MS = 86_400_000;
const REGISTRY_RECORDS_SINCE = "2026-10-19";

const METHOD = {
  requests: "POST initialize, then tools/list. No tool calls and no authentication.",
  vantage: "One network location (GitHub Actions). A timeout or refusal means not reachable from there, not necessarily from everywhere.",
  frequency: "Once per day for a fixed sample of MCP Registry entries with a streamable-http remote and for entries looked up through this API (observation_basis: on_request, from the day after the lookup); the other entries (observation_basis: rotating) once per day since 2026-12-24, and every 3 days from 2026-11-09 to 2026-12-23.",
  limits: "Each row is a single probe at one moment. It is not a measure of availability or uptime, and not a score.",
  dataset: "https://github.com/PetShopBros/lowdown-data",
};

interface Evidence {
  name: string | null;
  registry?: Record<string, unknown>;
  registryCandidates?: string[];
  scannerExtra?: Record<string, unknown>;
  scannerSince?: string | null;
  packages?: Array<Record<string, unknown>>;
  packageFacts?: string[];
  /** 최근 7일 안에 새 내용 표지가 생긴 변경 (첫 문장용) */
  changeFacts?: string[];
  /** stdio 샌드박스 결과 (SANDBOX_PUBLIC=1 일 때만) */
  sandbox?: Array<Record<string, unknown>>;
  /** 공개 마감일(SANDBOX_PUBLIC_UNTIL). null 이면 마감 없음 */
  sandboxUntil?: string | null;
  /** 레이다 기록 (RADAR_PUBLIC=1 일 때만, 2026-12-10 공개) */
  radar?: Array<Record<string, unknown>>;
  /** 레이다 공개 마감일(RADAR_PUBLIC_UNTIL). null 이면 마감 없음 */
  radarUntil?: string | null;
  /** npm:/pypi: 입력인데 그 패키지를 선언한 Registry 항목이 없음(형식 검사 통과한 이름) */
  undeclared?: { type: PackageInputType; ident: string };
  /** 이 Registry 항목의 Lowdown 서버 기록 페이지(lowdown-pages 에 있을 때만) */
  recordPage?: RecordPage;
  /** Registry 기록 조회가 DB 오류로 실패함(없음과 구분) → 503 */
  registryFailed?: boolean;
  /** 연결 상태 요약(target_status_summary) — 응답의 status 블록과 첫 문장 */
  status?: Record<string, unknown>;
  statusLead?: string;
  /** 연결 상태 요약 조회가 DB 오류로 실패함 → 503 */
  statusFailed?: boolean;
  /** 결제 사실(Payment Facts) — 최신 점검의 402 결제 조건 (2026-11-13) */
  payment?: Record<string, unknown>;
}

// ── 서버 기록 페이지 (lowdown-pages, scanner/pages.ts 가 매일 만든다) ─────────
// 페이지 목록(servers.json)을 읽어 둔다. 실패하면 페이지 주소 없이 답한다(응답은 막지 않음).
export interface RecordPage {
  page: string;
  json: string;
}
const PAGE_INDEX_URL = () => process.env.LOWDOWN_PAGES_INDEX_URL?.trim() || "https://petshopbros.github.io/lowdown-pages/servers.json";
const PAGE_INDEX_TTL_MS = 6 * 3_600_000;
const PAGE_INDEX_FAIL_TTL_MS = 10 * 60_000;
const PAGE_INDEX_TIMEOUT_MS = 1_500;
let pageIndexCache: { at: number; ttl: number; map: Map<string, RecordPage> } | null = null;

/** servers.json → 이름별 페이지. 목록과 같은 곳(base)의 .html / .json 주소만 받는다. */
export function pageIndexFrom(body: unknown, base: string): Map<string, RecordPage> {
  const map = new Map<string, RecordPage>();
  const servers = (body as { servers?: unknown })?.servers;
  if (!Array.isArray(servers)) return map;
  for (const s of servers.slice(0, 100_000)) {
    const name = (s as any)?.name;
    const page = (s as any)?.page;
    const json = (s as any)?.json;
    if (typeof name !== "string" || !SAFE_NAME.test(name)) continue;
    if (typeof page !== "string" || !page.startsWith(base) || !page.endsWith(".html") || page.length > 500) continue;
    if (typeof json !== "string" || !json.startsWith(base) || !json.endsWith(".json") || json.length > 500) continue;
    map.set(name, { page, json });
  }
  return map;
}

export function resetPageIndexCache(): void {
  pageIndexCache = null;
}

async function recordPageFor(name: string, now: number): Promise<RecordPage | null> {
  if (!pageIndexCache || now - pageIndexCache.at > pageIndexCache.ttl) {
    const url = PAGE_INDEX_URL();
    const base = url.replace(/servers\.json$/, "");
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(PAGE_INDEX_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      pageIndexCache = { at: now, ttl: PAGE_INDEX_TTL_MS, map: pageIndexFrom(await res.json(), base) };
    } catch {
      // 지난 목록이 있으면 그대로 쓰고, 없으면 빈 목록. 잠시 뒤 다시 시도한다.
      pageIndexCache = { at: now, ttl: PAGE_INDEX_FAIL_TTL_MS, map: pageIndexCache?.map ?? new Map() };
    }
  }
  return pageIndexCache.map.get(name) ?? null;
}

const safeVersion = (v: unknown) => (typeof v === "string" && SAFE_VERSION.test(v) ? v : null);
const safeHosts = (v: unknown) => (Array.isArray(v) ? v.filter((h) => typeof h === "string" && SAFE_HOST.test(h)).slice(0, 20) : []);
const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const intOrNull = (v: unknown) => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^-?\d{1,9}$/.test(v) ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

function hostOfUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  try {
    const h = new URL(u).hostname.toLowerCase();
    return SAFE_HOST.test(h) ? h : null;
  } catch {
    return null;
  }
}

/** 입력 → Registry 이름. scanner 에서 이미 찾았으면 그 이름, 아니면 Registry 기록에서 정확히 → 부분 일치. */
async function resolveRegistryName(supabase: any, target: string, lookup: ScannerLookup | null): Promise<{ name: string | null; candidates: string[]; row: any | null }> {
  const fromScanner = lookup?.summary?.target;
  if (typeof fromScanner === "string" && fromScanner.startsWith("mcp:")) {
    const name = fromScanner.slice(4);
    const { data, error } = await supabase.from("registry_state").select("*").eq("name", name).limit(1);
    if (error) throw new Error("registry_state");
    return { name, candidates: [], row: (data ?? [])[0] ?? null };
  }
  const raw = target.startsWith("mcp:") ? target.slice(4) : target;
  if (!SAFE_NAME.test(raw) || (target.includes(":") && !target.startsWith("mcp:"))) return { name: null, candidates: [], row: null };
  const exact = await supabase.from("registry_state").select("*").eq("name", raw).limit(1);
  if (exact.error) throw new Error("registry_state");
  const row = (exact.data ?? [])[0];
  if (row) return { name: raw, candidates: [], row };
  if (raw.length < 3) return { name: null, candidates: [], row: null };
  const pattern = `%${raw.replace(/[\\%_]/g, "\\$&")}%`;
  const fuzzy = await supabase.from("registry_state").select("*").ilike("name", pattern).order("name", { ascending: true }).limit(6);
  if (fuzzy.error) throw new Error("registry_state");
  const rows = (fuzzy.data ?? []) as any[];
  if (rows.length === 1) return { name: String(rows[0].name), candidates: [], row: rows[0] };
  return { name: null, candidates: rows.slice(0, 5).map((r) => String(r.name)).filter((n) => SAFE_NAME.test(n)), row: null };
}

export function shapeRegistry(row: any, changes: any[]): Record<string, unknown> {
  const removed = row.removed_at ?? null;
  return {
    listed: removed === null,
    name: row.name,
    declared_version: safeVersion(row.version),
    status: REGISTRY_STATUSES.has(row.status) ? row.status : null,
    removed_at: removed,
    remote_hosts: safeHosts(row.hosts),
    declares_packages: Boolean(row.packages_key),
    first_recorded_at: row.first_seen_at ?? null,
    recorded_since_baseline: row.baseline === true,
    changes_30d: changes.slice(0, 20).map((c) => ({
      on: c.detected_on,
      kind: c.kind,
      ...(c.kind === "version" ? { old: safeVersion(c.old_value), new: safeVersion(c.new_value) } : {}),
      ...(c.kind === "status" ? { old: REGISTRY_STATUSES.has(c.old_value) ? c.old_value : null, new: REGISTRY_STATUSES.has(c.new_value) ? c.new_value : null } : {}),
    })),
    note:
      row.baseline === true
        ? `Recorded from Lowdown's first Registry snapshot (${REGISTRY_RECORDS_SINCE}); first_recorded_at is not when the entry first appeared in the Registry.`
        : "Declared facts from the official MCP Registry as recorded by Lowdown.",
  };
}

interface ObsRow {
  observed_at: string;
  source?: unknown;
  rotation_days?: unknown;
  reached_level: number | null;
  http_status: number | null;
  error_type: string | null;
  tool_count?: unknown;
  schema_hash?: unknown;
  names_hash?: unknown;
  remote_url?: unknown;
  retry_level?: unknown;
  desc_hash?: unknown;
  server_version?: unknown;
  tool_set_hash?: unknown;
  payment?: unknown;
}

// ── 도구 정의 변경 이력 ───────────────────────────────────────────
// 같은 원격 주소의 L2 관찰을 직전 L2 관찰과 비교한다(해시만, 원문 없음).
// 사실만: 점수·위험 등급·판정 없음. 자주 바뀌는 서버는 그 사실을 함께 적어 한 번의 변경을 과대 해석하지 않게 한다.
const HASH_RE = /^[0-9a-f]{16,64}$/;
export const FREQUENT_SHARE = 0.5; // 비교한 날 중 이 비율 이상 바뀌면 changes_on_most_days
export const FREQUENT_MIN_DAYS = 4; // 이 수 이상 비교했을 때만 changes_on_most_days 로 본다
const MAX_EVENTS = 5;

interface DefPoint {
  at: string;
  day: string;
  sh: string;
  dh: string;
  nh: string | null;
  count: number | null;
  version: string | null;
  set: string | null;
}

/** 변경 이벤트 → 앞뒤 도구 집합 해시. 응답(JSON)에는 나가지 않는다. 내용 표지 비교(attachNewFlags)에만 쓴다. */
export const EVENT_SETS = new WeakMap<object, { from: string; to: string }>();
const SET_HASH_RE = /^[0-9a-f]{64}$/;

const dayDiff = (a: string, b: string) => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY_MS);

export function definitionChanges(rows: ObsRow[]): Record<string, unknown> {
  const byRemote = new Map<string, DefPoint[]>();
  for (const r of rows) {
    if (r.reached_level !== 2) continue;
    const sh = typeof r.schema_hash === "string" && HASH_RE.test(r.schema_hash) ? r.schema_hash : null;
    const dh = typeof r.desc_hash === "string" && HASH_RE.test(r.desc_hash) ? r.desc_hash : null;
    if (!sh || !dh) continue;
    const remote = typeof r.remote_url === "string" ? r.remote_url : "";
    const at = String(r.observed_at);
    const point: DefPoint = {
      at,
      day: at.slice(0, 10),
      sh,
      dh,
      nh: typeof r.names_hash === "string" && /^[0-9a-f]{64}$/.test(r.names_hash) ? r.names_hash : null,
      count: intOrNull(r.tool_count),
      version: safeVersion(r.server_version),
      set: typeof r.tool_set_hash === "string" && SET_HASH_RE.test(r.tool_set_hash) ? r.tool_set_hash : null,
    };
    if (!byRemote.has(remote)) byRemote.set(remote, []);
    byRemote.get(remote)!.push(point);
  }

  const multiRemote = byRemote.size > 1;
  const observedDays = new Set<string>();
  const comparedDays = new Set<string>();
  const changeDays = new Set<string>();
  const events: Array<Record<string, unknown>> = [];

  for (const [remote, list] of byRemote) {
    // 하루 1점(그날 마지막 관찰)
    const perDay = new Map<string, DefPoint>();
    for (const p of [...list].sort((a, b) => a.at.localeCompare(b.at))) perDay.set(p.day, p);
    const points = [...perDay.values()];
    const seen = new Set<string>();
    points.forEach((p) => observedDays.add(p.day));
    for (let i = 0; i < points.length; i++) {
      const cur = points[i]!;
      const key = `${cur.sh}:${cur.dh}`;
      if (i > 0) {
        const prev = points[i - 1]!;
        comparedDays.add(cur.day);
        const kinds: string[] = [];
        if (cur.sh !== prev.sh) kinds.push("schema_changed");
        if (cur.dh !== prev.dh) kinds.push("description_changed");
        if (cur.nh && prev.nh && cur.nh !== prev.nh) kinds.push("tool_names_changed");
        const definitionChanged = kinds.length > 0;
        if (cur.version && prev.version && cur.version !== prev.version) kinds.push("server_version_changed");
        if (definitionChanged) changeDays.add(cur.day);
        if (kinds.length > 0) {
          const ev: Record<string, unknown> = {
            day: cur.day,
            kinds,
            ...(cur.count !== null && prev.count !== null && cur.count !== prev.count ? { tool_count: { from: prev.count, to: cur.count } } : {}),
            ...(cur.version && prev.version && cur.version !== prev.version ? { server_version: { from: prev.version, to: cur.version } } : {}),
            returned_to_earlier_definition: definitionChanged && seen.has(key),
            compared_with: prev.day,
            ...(multiRemote ? { remote_host: hostOfUrl(remote) } : {}),
          };
          if (definitionChanged && cur.set && prev.set && cur.set !== prev.set) EVENT_SETS.set(ev, { from: prev.set, to: cur.set });
          events.push(ev);
        }
      }
      seen.add(key);
    }
  }

  const days = [...observedDays].sort();
  const changes = [...changeDays].sort();
  const compared = comparedDays.size;
  const lastObserved = days[days.length - 1] ?? null;
  const lastChange = changes[changes.length - 1] ?? null;
  const prevChange = changes.length > 1 ? changes[changes.length - 2]! : null;
  const pattern =
    compared === 0 ? "not_enough_observations" :
    changes.length === 0 ? "no_change_observed" :
    compared >= FREQUENT_MIN_DAYS && changes.length / compared >= FREQUENT_SHARE ? "changes_on_most_days" :
    "changed";

  const notes: Record<string, string> = {
    not_enough_observations: "Fewer than two days with a complete tools/list observation from the same remote, so nothing was compared.",
    no_change_observed: `No change in tool schemas, descriptions or names across ${compared} compared days.`,
    changes_on_most_days: `Tool definitions changed on ${changes.length} of ${compared} compared days. Changes are routine for this server, so a single change says little on its own.`,
    changed: `Tool definitions changed on ${changes.length} of ${compared} compared days.`,
  };

  return {
    pattern,
    observed_days: days.length,
    compared_days: compared,
    change_days: changes.length,
    first_compared_day: days[0] ?? null,
    last_change: lastChange,
    // events 는 최근 5건뿐이라, 바뀐 날 전체는 여기에(그래프가 쓴다)
    changed_on: changes,
    days_since_last_change: lastChange && lastObserved ? dayDiff(lastObserved, lastChange) : null,
    stable_days_before_last_change: lastChange ? dayDiff(lastChange, prevChange ?? days[0]!) : null,
    events: events.sort((a, b) => String(b.day).localeCompare(String(a.day))).slice(0, MAX_EVENTS),
    note: notes[pattern],
    basis:
      "Each daily observation is compared with the previous one from the same remote URL, using hashes of tool schemas, descriptions and names. " +
      "Description text is not returned. A change is a recorded fact, not a judgment about the server.",
  };
}

// ── 변경 내용 표지 (supabase/2026-10-27_tool_content_flags.sql, _v2.sql) ────────────────
// 변경 이벤트의 앞뒤 도구 집합을 비교해, 새로 나타난 표지만 이벤트에 붙인다(new_flags). 원문·해시는 내보내지 않는다.
// null = 확인하지 못함(앞뒤 집합 중 하나의 저장된 정의가 없거나 조회 실패). [] = 확인했고 새 표지 없음.
// 보이지 않는 문자는 종류별(hidden_characters v2). 제로폭 공백·결합 문자는 여러 언어의 정상 표기와 이모지에 쓰이므로 첫 문장에 쓰지 않는다.
export const CONTENT_RULES = [
  "description_url",
  "hidden_direction_controls",
  "hidden_tag_characters",
  "hidden_zero_width",
  "hidden_joiners",
] as const;
const CONTENT_RULE_SET = new Set<string>(CONTENT_RULES);
/** 첫 문장에 쓰는 표지 */
export const LEAD_RULES = new Set<string>(["description_url", "hidden_direction_controls", "hidden_tag_characters"]);
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;
const MAX_NEW_DOMAINS = 5;
/** 첫 문장에 쓰는 기간(일). 그보다 오래된 표지는 events 에만 */
export const CHANGE_FACT_DAYS = 7;
const CONTENT_FLAGS_BASIS =
  "new_flags lists content markers that appeared with a change, compared with the previous tool set from the same remote: " +
  "description_url (a tool description contains an http(s) URL; domains that were not in the previous set are listed), " +
  "hidden_direction_controls (text-direction control characters U+200E-200F, U+202A-202E, U+2066-2069), " +
  "hidden_tag_characters (Unicode tag characters U+E0000-E007F), " +
  "hidden_zero_width (U+200B, U+2060-2064, U+FEFF) and hidden_joiners (U+200C-200D, used in normal writing of Persian, Arabic and Indic scripts and in emoji). " +
  "Only the first three are stated in the first sentence. " +
  "Computed from the tool definitions Lowdown stored; the text is not returned. null means not checked. A marker is a recorded fact, not a judgment.";

type FlagMap = Map<string, { defs: number; domains: string[] }>;

/**
 * RPC 행 → 집합별 표지. 저장된 집합만 들어간다(rule_id 가 null 인 행 = 그 집합을 확인했다는 표시).
 * 맵에 없는 집합은 확인하지 못한 것이다. 형식이 맞지 않는 행·값은 버린다.
 */
export function flagMapsFromRows(rows: unknown, sets: ReadonlySet<string>): Map<string, FlagMap> {
  const out = new Map<string, FlagMap>();
  const list = (Array.isArray(rows) ? rows : []) as Array<Record<string, unknown>>;
  for (const o of list) {
    if (o.rule_id === null && typeof o.tool_set_hash === "string" && sets.has(o.tool_set_hash)) out.set(o.tool_set_hash, new Map());
  }
  for (const o of list) {
    const set = typeof o.tool_set_hash === "string" && out.has(o.tool_set_hash) ? o.tool_set_hash : null;
    const rule = typeof o.rule_id === "string" && CONTENT_RULE_SET.has(o.rule_id) ? o.rule_id : null;
    const defs = Number.isInteger(o.defs) && (o.defs as number) > 0 && (o.defs as number) < 100_000 ? (o.defs as number) : null;
    if (!set || !rule || !defs) continue;
    const domains = (Array.isArray(o.domains) ? o.domains : []).filter((d): d is string => typeof d === "string" && d.length <= 100 && DOMAIN_RE.test(d)).slice(0, 20);
    out.get(set)!.set(rule, { defs, domains });
  }
  return out;
}

/** 앞 집합에 비해 새로 나타난 표지: 표지가 붙은 정의 수가 늘었거나, 새 도메인이 생겼다. */
export function newFlagsBetween(from: FlagMap, to: FlagMap): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const rule of CONTENT_RULES) {
    const a = from.get(rule);
    const b = to.get(rule);
    if (!b) continue;
    const before = a?.defs ?? 0;
    const newDomains = b.domains.filter((d) => !(a?.domains ?? []).includes(d)).slice(0, MAX_NEW_DOMAINS);
    if (b.defs > before || newDomains.length > 0) {
      out.push({ rule, definitions: { from: before, to: b.defs }, ...(rule === "description_url" ? { new_domains: newDomains } : {}) });
    }
  }
  return out;
}

const isDefinitionChange = (e: Record<string, unknown>) =>
  Array.isArray(e.kinds) && e.kinds.some((k) => k === "schema_changed" || k === "description_changed" || k === "tool_names_changed");

/** 변경 이벤트마다 new_flags 를 붙인다. 조회 실패는 응답을 막지 않는다(보조 정보) — 그때는 null 과 content_flags_checked: false. */
export async function attachNewFlags(supabase: any, dc: Record<string, unknown>): Promise<Record<string, unknown>> {
  const events = (Array.isArray(dc.events) ? dc.events : []) as Array<Record<string, unknown>>;
  const changeEvents = events.filter(isDefinitionChange);
  if (changeEvents.length === 0) return dc;
  for (const e of changeEvents) e.new_flags = null;
  const sets = new Set<string>();
  for (const e of changeEvents) {
    const p = EVENT_SETS.get(e);
    if (p) {
      sets.add(p.from);
      sets.add(p.to);
    }
  }
  let checked = false;
  if (sets.size > 0) {
    try {
      const r = await supabase.rpc("lowdown_tool_set_flags", { p_sets: [...sets].slice(0, 20) });
      if (!r.error) {
        const maps = flagMapsFromRows(r.data, sets);
        for (const e of changeEvents) {
          const p = EVENT_SETS.get(e);
          const from = p ? maps.get(p.from) : undefined;
          const to = p ? maps.get(p.to) : undefined;
          // 앞뒤 집합이 모두 저장돼 있을 때만 비교한다. 하나라도 없으면 null(확인하지 못함) — "새 표지 없음"으로 말하지 않는다.
          if (from && to) e.new_flags = newFlagsBetween(from, to);
        }
        checked = true;
      }
    } catch {
      // 보조 정보: 실패하면 null 그대로
    }
  }
  return { ...dc, content_flags_checked: checked, content_flags_basis: CONTENT_FLAGS_BASIS };
}

/** 첫 문장용: 최근 CHANGE_FACT_DAYS 일 안에 새 표지가 생긴 변경. 최신 순, 최대 2문장. */
export function changeFactsFrom(dc: unknown, now: number): string[] {
  const events = dc && typeof dc === "object" && Array.isArray((dc as any).events) ? ((dc as any).events as Array<Record<string, unknown>>) : [];
  const since = utcDay(now - CHANGE_FACT_DAYS * DAY_MS);
  const facts: string[] = [];
  for (const e of events) {
    const day = typeof e.day === "string" && ISO_DAY.test(e.day) ? e.day : null;
    if (!day || day < since || !Array.isArray(e.new_flags)) continue;
    for (const f of e.new_flags as Array<Record<string, unknown>>) {
      if (typeof f.rule !== "string" || !LEAD_RULES.has(f.rule)) continue;
      if (f.rule === "description_url") {
        const doms = (Array.isArray(f.new_domains) ? f.new_domains : []).filter((d): d is string => typeof d === "string" && DOMAIN_RE.test(d));
        facts.push(`On ${day} a tool description with a URL appeared${doms.length ? ` (new domain${doms.length === 1 ? "" : "s"}: ${doms.join(", ")})` : ""}.`);
      } else if (f.rule === "hidden_direction_controls") {
        facts.push(`On ${day} a tool definition with text-direction control characters appeared.`);
      } else if (f.rule === "hidden_tag_characters") {
        facts.push(`On ${day} a tool definition with invisible Unicode tag characters appeared.`);
      }
      if (facts.length >= 2) return facts;
    }
  }
  return facts;
}

/** 하루 1행: 원격 주소가 여러 개면 가장 멀리 간 결과와 주소 수. tools_changed 는 직전 관찰일과 schema_hash 비교. */
export function dailyFromRows(rows: ObsRow[]): Array<Record<string, unknown>> {
  const byDay = new Map<string, ObsRow[]>();
  for (const r of rows) {
    const d = String(r.observed_at).slice(0, 10);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d)!.push(r);
  }
  const out: Array<Record<string, unknown>> = [];
  let prevSchema: string | null = null;
  for (const day of [...byDay.keys()].sort()) {
    const list = byDay.get(day)!;
    const best = list.reduce((a, b) => ((b.reached_level ?? -1) > (a.reached_level ?? -1) ? b : a));
    const schema = typeof best.schema_hash === "string" && /^[0-9a-f]{16,64}$/.test(best.schema_hash) ? best.schema_hash : null;
    out.push({
      day,
      reached_level: best.reached_level,
      http_status: best.http_status,
      error_type: best.error_type,
      tool_count: intOrNull(best.tool_count),
      tools_changed: schema && prevSchema ? schema !== prevSchema : null,
      retry_reached_level: intOrNull(best.retry_level),
      remotes: list.length,
    });
    if (schema) prevSchema = schema;
  }
  return out;
}

/** 관찰을 시작한 뒤 행이 없는 날. 그날 코호트 공백 기록이 있으면 그 사유, 없으면 no_observation. 오늘(UTC)은 넣지 않는다. */
/** 순환 관찰이 3일마다에서 매일로 바뀐 날(UTC). supabase target_status v5 의 daily_from 과 같은 값 — 간격을 다시 바꾸면 둘 다 고친다. */
export const ROTATION_DAILY_FROM = "2026-12-24";

/**
 * 예정된 점검일인데 관찰이 없는 날. 예정일이 아닌 날은 빠진 날이 아니다.
 * intervals: 관찰한 날 → 그날의 점검 간격(매일 1, 순환 N). 어떤 날이 예정일인지는 바로 앞 관찰일의 간격으로 정한다.
 *   그 사이에 순환이 매일로 바뀐 날(ROTATION_DAILY_FROM)이 있으면 그날부터는 매일이 예정일이다.
 *   첫 관찰일보다 앞은 첫 관찰일의 간격으로 거꾸로 센다.
 * 숫자 하나를 주면 모든 날이 그 간격이다.
 */
export function missingDays(observedDays: Set<string>, startDay: string, now: number, gaps: Map<string, string>, intervals: number | ReadonlyMap<string, number> = 1): Array<{ day: string; reason: string }> {
  const ivOf = (d: string): number => Math.max(1, typeof intervals === "number" ? intervals : (intervals.get(d) ?? 1));
  const seen = [...observedDays].sort();
  const first = seen[0];
  const out: Array<{ day: string; reason: string }> = [];
  const today = utcDay(now);
  let prev: string | null = null; // t 이전의 가장 최근 관찰일
  for (const d of seen) if (d < startDay) prev = d;
  for (let t = Date.parse(`${startDay}T00:00:00Z`); ; t += DAY_MS) {
    const d = utcDay(t);
    if (d >= today) break;
    if (observedDays.has(d)) {
      prev = d;
      continue;
    }
    const anchor: string | null = prev ?? first ?? null;
    const iv = anchor === null ? 1 : ivOf(anchor);
    const scheduled =
      iv === 1 || anchor === null
      || (prev !== null && prev < ROTATION_DAILY_FROM && d >= ROTATION_DAILY_FROM)
      || Math.abs(Math.round((t - Date.parse(`${anchor}T00:00:00Z`)) / DAY_MS)) % iv === 0;
    if (scheduled) out.push({ day: d, reason: gaps.get(d) ?? "no_observation" });
  }
  return out.slice(-WINDOW_DAYS);
}

/** 관찰한 날 → 그날의 점검 간격. 그날 매일 줄(고정 표본·조회 대상)이 하나라도 있으면 1. */
export function intervalsFromRows(rows: ReadonlyArray<{ observed_at?: unknown; source?: unknown; rotation_days?: unknown }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of rows) {
    const d = String(r.observed_at).slice(0, 10);
    const iv = r.source === "scanner_rotating" && /^[1-7]$/.test(String(r.rotation_days ?? "")) ? Number(r.rotation_days) : 1;
    out.set(d, Math.min(out.get(d) ?? iv, iv));
  }
  return out;
}

async function scannerHistory(supabase: any, targetId: string, registryRow: any | null, latestVersion: unknown, now: number, registryChanges: unknown = []): Promise<{ extra: Record<string, unknown>; since: string | null; payment: Record<string, unknown> | null }> {
  const sinceIso = new Date(now - WINDOW_DAYS * DAY_MS).toISOString();
  const [obs, first, cohort, gaps] = await Promise.all([
    supabase
      .from("scanner_observations")
      .select("observed_at,source,rotation_days:metadata->rotation->>days,reached_level,http_status,error_type,tool_count:metadata->>tool_count,schema_hash:metadata->>schema_hash,desc_hash:metadata->>desc_hash,server_version:metadata->>server_version,names_hash:metadata->>names_hash,remote_url:metadata->>remote_url,retry_level:metadata->retry->>reached_level,tool_set_hash:metadata->>tool_set_hash,payment:metadata->payment")
      .eq("target_id", targetId)
      .gte("observed_at", sinceIso)
      .order("observed_at", { ascending: true })
      .limit(400),
    supabase.from("scanner_observations").select("observed_at").eq("target_id", targetId).order("observed_at", { ascending: true }).limit(1),
    supabase.from("scanner_cohort").select("cohort_version,selected_at").eq("target_id", targetId),
    supabase.from("scanner_cohort_gaps").select("observed_at,reason").eq("target_id", targetId).gte("observed_at", sinceIso).order("observed_at", { ascending: true }).limit(60),
  ]);
  if (obs.error) throw new Error("scanner_observations");
  const rows = (obs.data ?? []) as ObsRow[];
  const daily = dailyFromRows(rows);
  const firstObservedAt = first.error ? null : ((first.data ?? [])[0]?.observed_at ?? null);
  const cohorts = cohort.error ? null : ((cohort.data ?? []) as any[]).map((c) => String(c.cohort_version)).filter((c) => SAFE_COHORT.test(c)).sort();
  const gapByDay = new Map<string, string>();
  if (!gaps.error) for (const g of (gaps.data ?? []) as any[]) if (GAP_REASONS.has(g.reason)) gapByDay.set(String(g.observed_at).slice(0, 10), g.reason);

  const firstDay = typeof firstObservedAt === "string" ? firstObservedAt.slice(0, 10) : null;
  const windowStart = utcDay(now - WINDOW_DAYS * DAY_MS);
  // 빠진 날은 그 무렵의 점검 간격으로 센다(순환 대상은 2026-12-23 까지 3일마다, 12-24 부터 매일)
  const lastRow = rows.length ? rows[rows.length - 1]! : null;
  const rotating = lastRow?.source === "scanner_rotating";
  const missing = firstDay ? missingDays(new Set(daily.map((d) => String(d.day))), firstDay > windowStart ? firstDay : windowStart, now, gapByDay, intervalsFromRows(rows)) : [];

  // 최신 관찰의 도구 이름 목록 (0.4.0 부터). 최신 L2 행의 names_hash 로 찾는다.
  let tools: Record<string, unknown> | null = null;
  const lastL2 = [...rows].reverse().find((r) => r.reached_level === 2 && typeof r.names_hash === "string" && /^[0-9a-f]{64}$/.test(r.names_hash));
  if (lastL2) {
    const ts = await supabase.from("scanner_tool_sets").select("names,partial,first_seen_at").eq("target_id", targetId).eq("names_hash", lastL2.names_hash).limit(1);
    const t = ts.error ? null : (ts.data ?? [])[0];
    if (t) {
      const names = (Array.isArray(t.names) ? t.names : []).filter((n: unknown) => typeof n === "string" && SAFE_TOOL.test(n)).slice(0, 200);
      tools = { names, count: names.length, partial: t.partial === true, set_first_observed_at: t.first_seen_at ?? null, observed_at: lastL2.observed_at };
    }
  }

  const lastDay = daily.length ? String(daily[daily.length - 1]!.day) : null;
  const observedHosts = lastDay ? [...new Set(rows.filter((r) => String(r.observed_at).startsWith(lastDay)).map((r) => hostOfUrl(r.remote_url)).filter((h): h is string => h !== null))].sort() : [];

  return {
    since: firstObservedAt,
    payment: shapePayment(rows),
    extra: {
      in_sample: cohorts === null ? null : cohorts.length > 0,
      // 고정 코호트(fixed_cohort)는 매일 같은 대상을 본 표본. on_request 는 누군가 조회한 뒤부터 관찰하기 시작한 대상이라 표본이 아니다 — 추세를 표본 통계와 합쳐 읽지 말 것
      observation_basis: cohorts === null ? null : cohorts.length > 0 ? "fixed_cohort" : rows.length === 0 ? null : rotating ? "rotating" : "on_request",
      ...(cohorts ? { cohorts } : {}),
      first_observed_at: firstObservedAt,
      definition_changes: await attachNewFlags(supabase, definitionChanges(rows)),
      daily_30d: daily,
      missing_days: missing,
      tools,
      ...(registryRow
        ? {
            declared_vs_observed: {
              declared_version: safeVersion(registryRow.version),
              observed_server_version: safeVersion(latestVersion),
              declared_hosts: safeHosts(registryRow.hosts),
              observed_hosts: observedHosts,
              ...((): Record<string, unknown> => {
                const since = declaredObservedSince(rows, registryRow, registryChanges);
                return since ? { since } : {};
              })(),
            },
          }
        : {}),
      method: METHOD,
    },
  };
}

// ── 선언 대 관측: 언제부터 (2026-11-15, 이반 승인) ─────────────────────
// 지금의 일치·불일치 상태가 30일 창 안에서 언제 시작됐는지. 조회가 이미 읽은 30일 관측 행 + Registry 30일 변경에서 계산(새 쿼리 없음).
// 버전: Registry version(그날 기준으로 되돌린 값) ↔ 그날 관측된 serverInfo.version, 앞의 v 는 무시(월간 보고서 Q7 과 같은 정의).
// 호스트: 그날 관측한 원격 호스트 중 Registry 가 선언하지 않은 것이 있으면 불일치(Q7 과 같은 정의). Registry 의 remotes 변경은 이전 값을
//   기록하지 않으므로, 창 안에 remotes 변경이 있으면 그 날 이전은 비교하지 않는다.
// state_since: 지금 상태가 시작된 첫 관측일. 비교할 수 있는 날 내내 같으면 null + throughout_window(창 밖에서 언제 시작됐는지는 말하지 않음).
// 공개는 요약만(결제 이력과 같은 선) — 날짜별 목록은 싣지 않는다.
export const DVO_SINCE_BASIS =
  "since tells, for version and hosts, whether the Registry declaration matches what Lowdown observed on its latest comparable check, " +
  "and the first check of the current run of that state within the last 30 days (state_since). throughout_window means every comparable check in the window had the same state; " +
  "when it began is not known. Version: the Registry version in effect on that day vs the serverInfo.version the server sent, a leading v ignored. " +
  "Hosts: a mismatch when an observed remote host is not among the declared hosts; checks before a Registry remotes change in the window are not compared.";
const normVer = (v: string) => v.trim().replace(/^v(?=\d)/i, "");

export function declaredObservedSince(rows: ObsRow[], registryRow: any, changes: unknown): Record<string, unknown> | null {
  if (!registryRow) return null;
  const ch = (Array.isArray(changes) ? changes : []).filter((c: any) => c && typeof c.on === "string" && /^\d{4}-\d{2}-\d{2}$/.test(c.on));
  const versionChanges = ch.filter((c: any) => c.kind === "version").sort((a: any, b: any) => b.on.localeCompare(a.on)); // 최근 먼저
  const remotesChangedOn = ch.filter((c: any) => c.kind === "remotes").map((c: any) => String(c.on)).sort().pop() ?? null;
  const current = safeVersion(registryRow.version);
  const declaredOn = (day: string): string | null => {
    let v: string | null = current;
    for (const c of versionChanges) if (c.on > day) v = typeof c.old === "string" ? c.old : null; // 그 변경 전 값으로 되돌린다
    return v;
  };
  const declaredHosts = new Set(safeHosts(registryRow.hosts).map((h: string) => h.toLowerCase().replace(/\.+$/, "")));
  // 날짜별 관측
  const byDay = new Map<string, { version: string | null; hosts: Set<string> }>();
  for (const r of rows) {
    const day = typeof r.observed_at === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.observed_at) ? r.observed_at.slice(0, 10) : null;
    if (!day) continue;
    const e = byDay.get(day) ?? { version: null, hosts: new Set<string>() };
    const sv = safeVersion(r.server_version);
    if (sv && (r.reached_level ?? 0) >= 1) e.version = sv;
    const h = hostOfUrl(r.remote_url);
    if (h) e.hosts.add(h.toLowerCase().replace(/\.+$/, ""));
    byDay.set(day, e);
  }
  const days = [...byDay.keys()].sort();
  const run = (states: Array<[string, boolean]>): Record<string, unknown> | null => {
    if (states.length === 0) return null;
    const last = states[states.length - 1]!;
    let i = states.length - 1;
    while (i > 0 && states[i - 1]![1] === last[1]) i--;
    const throughout = i === 0;
    return { match: last[1], last_compared: last[0], state_since: throughout ? null : states[i]![0], ...(throughout ? { throughout_window: true } : {}) };
  };
  const vStates: Array<[string, boolean]> = [];
  const hStates: Array<[string, boolean]> = [];
  for (const d of days) {
    const o = byDay.get(d)!;
    const dv = declaredOn(d);
    if (dv && dv.trim() && o.version) vStates.push([d, normVer(dv) === normVer(o.version)]);
    if (declaredHosts.size > 0 && o.hosts.size > 0 && (!remotesChangedOn || d >= remotesChangedOn)) hStates.push([d, [...o.hosts].every((h) => declaredHosts.has(h))]);
  }
  const version = run(vStates);
  const hosts = run(hStates);
  if (!version && !hosts) return null;
  return { window_days: WINDOW_DAYS, ...(version ? { version } : {}), ...(hosts ? { hosts } : {}), basis: DVO_SINCE_BASIS };
}

// ── 결제 사실 (Payment Facts, 2026-11-13) ─────────────────────────────
// 최신 점검일의 HTTP 402 응답에 서버가 밝힌 결제 조건(scanner 0.6.0~, metadata.payment)을 그대로 싣는다.
// 관측만: 결제하지 않고, 결제가 되는지·주소가 유효한지 확인하지 않는다. 점수·판정 없음.
// 호스팅 차단(cause = platform_limit, 0.6.2~)은 결제가 아니라서 넣지 않는다(target_status v4 와 같은 기준).
// 기록 쪽(scanner/payment-lib.ts)이 이미 형식을 검사했지만, 여기서도 모양·형식이 맞는 값만 다시 고른다(형식이 틀리면 말하지 않는다).
export const PAYMENT_BASIS =
  "HTTP 402 answers to initialize or tools/list on Lowdown's latest check, with the payment terms the server stated in that same response. " +
  "Lowdown does not pay, does not call tools and does not check that payment works or that an address is valid. " +
  "Payment asked only when a tool is called is not seen here. Answers where the hosting platform blocked the request (for example a disabled deployment) are not counted as payment.";
const PAY_RE = {
  scheme: /^[A-Za-z0-9_:.-]{1,32}$/,
  network: /^[A-Za-z0-9_:.-]{1,64}$/,
  token: /^[A-Za-z0-9_:.-]{1,128}$/,
  amount: /^\d{1,40}$/,
  word: /^[A-Za-z0-9_.-]{1,32}$/,
  domain: /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/,
};
const PAY_PARSE = new Set(["ok", "none", "too_large", "invalid"]);
const PAY_STAGE = new Set(["initialize", "tools/list"]);
const PAY_PROTOCOL = new Set(["x402", "mpp", "l402", "other"]);
const PAY_CAUSE = new Set(["payment_terms", "unknown"]);
const PAY_LN = new Set(["bitcoin", "testnet", "signet", "regtest"]);
const PAY_MAX = 5;
const isPlainObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function pickFields(src: unknown, spec: Record<string, RegExp | Set<string> | "timeout" | "true">): Record<string, unknown> | null {
  if (!isPlainObj(src)) return null;
  const out: Record<string, unknown> = {};
  for (const [k, rule] of Object.entries(spec)) {
    const v = src[k];
    if (v === undefined || v === null) continue;
    if (rule === "timeout") {
      if (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 7 * 86_400) out[k] = v;
    } else if (rule === "true") {
      if (v === true) out[k] = true;
    } else if (rule instanceof Set) {
      if (typeof v === "string" && rule.has(v)) out[k] = v;
    } else if (typeof v === "string" && rule.test(v)) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function pickList(v: unknown, spec: Parameters<typeof pickFields>[1]): Array<Record<string, unknown>> {
  if (!Array.isArray(v)) return [];
  return v.slice(0, PAY_MAX).map((x) => pickFields(x, spec)).filter((x): x is Record<string, unknown> => x !== null);
}

/** metadata.payment 한 개 → 응답 모양. 결제가 아니거나(platform_limit) 모양이 틀리면 null */
// 자체 형식 결제 안내(protocol = other, scanner 0.6.3~): 방식 이름·금액·통화, 결제 페이지 주소는 있었다는 표시만
const PAY_OFFER_WORD = /^[A-Za-z0-9_.-]{1,32}$/;
const PAY_OFFER_AMOUNT = /^\d{1,20}(?:\.\d{1,8})?$/;
const PAY_OFFER_CURRENCY = /^[A-Z]{3,8}$/;
export function shapeOffers(v: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(v)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const o of v.slice(0, 5)) {
    if (!isPlainObj(o)) continue;
    const x: Record<string, unknown> = {};
    if (Array.isArray(o.protocols)) {
      const ps = o.protocols.filter((s): s is string => typeof s === "string" && PAY_OFFER_WORD.test(s)).slice(0, 5);
      if (ps.length) x.protocols = ps;
    }
    if (typeof o.amount === "string" && PAY_OFFER_AMOUNT.test(o.amount)) x.amount = o.amount;
    if (typeof o.currency === "string" && PAY_OFFER_CURRENCY.test(o.currency)) x.currency = o.currency;
    if (o.payment_url === true) x.payment_url = true;
    if (Object.keys(x).length) out.push(x);
  }
  return out;
}

export function shapePaymentTerms(p: unknown): Record<string, unknown> | null {
  if (!isPlainObj(p)) return null;
  if (p.cause === "platform_limit") return null;
  if (typeof p.parse !== "string" || !PAY_PARSE.has(p.parse)) return null;
  const out: Record<string, unknown> = { parse: p.parse };
  if (typeof p.stage === "string" && PAY_STAGE.has(p.stage)) out.stage = p.stage;
  if (typeof p.protocol === "string" && PAY_PROTOCOL.has(p.protocol)) out.protocol = p.protocol;
  if (typeof p.version === "number" && Number.isInteger(p.version) && p.version >= 0 && p.version <= 999) out.version = p.version;
  // 0.6.2 이전 관측에는 cause 가 없다 → null (호스팅 차단인지 구분되지 않음)
  out.cause = typeof p.cause === "string" && PAY_CAUSE.has(p.cause) ? p.cause : null;
  if (p.nonstandard === true) out.nonstandard = true;
  const options = pickList(p.options, { scheme: PAY_RE.scheme, network: PAY_RE.network, asset: PAY_RE.token, amount: PAY_RE.amount, pay_to: PAY_RE.token, max_timeout_s: "timeout" });
  if (options.length) out.options = options;
  const challenges = pickList(p.challenges, { method: PAY_RE.word, intent: PAY_RE.word, amount: PAY_RE.amount, currency: PAY_RE.token, recipient: PAY_RE.token, realm: PAY_RE.domain, deposit_url: "true" });
  if (challenges.length) out.challenges = challenges;
  const invoices = pickList(p.invoices, { network: PAY_LN, amount_msat: PAY_RE.amount });
  if (invoices.length) out.invoices = invoices;
  const offers = shapeOffers(p.offers);
  if (offers.length) out.offers = offers;
  if (p.more === true) out.more = true;
  return out;
}

// 선언(declared): 서버의 카드나 ERC-8004 등록 파일이 결제 지원을 말한 사실 (supabase/2026-11-13_payment_declarations.sql, 1일 1회 계산).
// 비공개 원천에서 계산한 공개 요약 표만 읽는다. 읽기 실패·표 없음이면 declared 만 빼고 응답은 막지 않는다(보조 조회).
export const PAYMENT_DECLARED_BASIS =
  "declared lists payment support stated by the server's own card (x402 or MPP named in it) or by an ERC-8004 registration file " +
  "(x402Support: true with an MCP endpoint that this Registry entry also declares). A declaration is not a check and is kept apart from what Lowdown observed.";
const PAY_DECL_SOURCES = new Set(["server_card", "erc8004"]);
const PAY_DECL_PROTOCOLS = new Set(["x402", "mpp"]);
const PAY_DECL_REF = /^(https:\/\/[\x21-\x7e]{1,1990}|eip155:\d{1,12}#\d{1,78})$/;
const PAY_DECL_MAX = 10;

/** payment_declarations 행 → declared 목록. 형식이 틀린 행은 말하지 않는다. */
export function shapePaymentDeclarations(rows: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(rows)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const r of rows) {
    if (!isPlainObj(r)) continue;
    const source = typeof r.source === "string" && PAY_DECL_SOURCES.has(r.source) ? r.source : null;
    const ref = typeof r.ref === "string" && PAY_DECL_REF.test(r.ref) ? r.ref : null;
    const protocols = Array.isArray(r.protocols) ? [...new Set(r.protocols.filter((x): x is string => typeof x === "string" && PAY_DECL_PROTOCOLS.has(x)))].sort() : [];
    const day = isoDay(r.checked_on);
    if (!source || !ref || protocols.length === 0 || !day) continue;
    out.push({
      source,
      ...(source === "server_card" ? { card_url: ref } : { agent: ref }),
      protocols,
      ...(r.with_service === "mcp" ? { with_service: "mcp" } : {}),
      checked_on: day,
    });
  }
  return out
    .sort((a, b) => String(a.source).localeCompare(String(b.source)) || String(a.card_url ?? a.agent).localeCompare(String(b.card_url ?? b.agent)))
    .slice(0, PAY_DECL_MAX);
}

async function attachPaymentDeclarations(supabase: any, ev: Evidence, targetId: string): Promise<void> {
  try {
    const r = await supabase.from("payment_declarations").select("source,ref,protocols,with_service,checked_on").eq("target_id", targetId).limit(PAY_DECL_MAX * 2);
    if (r.error) return;
    const declared = shapePaymentDeclarations(r.data);
    if (declared.length === 0) return;
    ev.payment = { ...(ev.payment ?? {}), declared, basis: `${(ev.payment?.basis as string | undefined) ?? PAYMENT_BASIS} ${PAYMENT_DECLARED_BASIS}` };
  } catch {
    // 보조 조회: 실패하면 declared 없이 답한다
  }
}

/** 30일 관측 행(오래된 순) → payment 블록. 관측이 없으면 null(말하지 않는다). */
export function shapePayment(rows: ObsRow[]): Record<string, unknown> | null {
  if (rows.length === 0) return null;
  const lastDay = String(rows[rows.length - 1]!.observed_at).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lastDay)) return null;
  // 같은 원격 주소는 그날 마지막 관측만
  const byRemote = new Map<string, Record<string, unknown>>();
  for (const r of rows) {
    if (!String(r.observed_at).startsWith(lastDay) || r.http_status !== 402) continue;
    const terms = shapePaymentTerms(r.payment);
    if (!terms) continue;
    const host = hostOfUrl(r.remote_url);
    byRemote.set(typeof r.remote_url === "string" ? r.remote_url : `#${byRemote.size}`, { ...(host ? { remote_host: host } : {}), observed_at: r.observed_at, ...terms });
  }
  const remotes = [...byRemote.values()].slice(0, PAY_MAX);
  const history = paymentHistory(rows);
  return {
    observed: { latest_check: lastDay, payment_required: remotes.length > 0, remotes, ...(history ? { history_30d: history } : {}) },
    basis: history ? `${PAYMENT_BASIS} ${PAYMENT_HISTORY_BASIS}` : PAYMENT_BASIS,
  };
}

// ── 결제 조건 변경 이력 (2026-11-15, 이반 승인: 공개는 요약만 — A안) ─────────────
// 30일 관측 행(이미 읽은 것)에서 원격 주소별로 조건이 바뀐 날을 센다. 새 쿼리·새 표 없음.
// 공개: 처음 조건을 읽은 날, 마지막 변경(날짜·종류), 변경 횟수. 변경 전후 값의 목록은 싣지 않는다(전체 이력은 유료 후보, 11/12 결정).
// 세지 않는 것: 응답 없음·네트워크 오류(모름), 5xx, 호스팅 차단(platform_limit), 조건을 못 읽은 402(parse ≠ ok).
// 받는 주소 변경은 사실로만 적는다(사기 신호로 해석하지 않음, 11/12 원칙).
export const PAYMENT_TERMS_RECORDED_SINCE = "2026-11-12"; // scanner 0.6.0 (11/12 10:17 UTC 스캔부터 조건 기록)
export const PAYMENT_HISTORY_BASIS =
  "history_30d counts changes in the payment terms Lowdown read on its own checks in the last 30 days, per remote: " +
  "amount, pay_to (x402 payTo or MPP recipient), asset, network or protocol changed; payment_stopped = a later check answered without HTTP 402; " +
  "payment_resumed = HTTP 402 with terms again after that. A change is dated on the first check that saw it (servers checked every few days " +
  "show previous_check). Checks without an answer, server errors, hosting-platform blocks and 402 answers whose terms could not be read are not counted. " +
  `Terms are recorded since ${PAYMENT_TERMS_RECORDED_SINCE}; earlier 402 answers have no terms. Only the latest change is listed; a change is a recorded fact, not a judgment.`;
const PAY_HISTORY_KINDS = ["protocol_changed", "network_changed", "asset_changed", "amount_changed", "pay_to_changed"] as const;

/** 조건 → 비교용 값(정렬된 집합 문자열). 원문은 응답에 싣지 않는다. */
function paymentSignature(t: Record<string, unknown>): Record<(typeof PAY_HISTORY_KINDS)[number], string> {
  const vals = (key: string, lists: unknown[]) => {
    const out = new Set<string>();
    for (const l of lists) if (Array.isArray(l)) for (const x of l) if (isPlainObj(x) && typeof x[key] === "string") out.add(String(x[key]));
    return [...out].sort().join("|");
  };
  const lists = [t.options, t.challenges, t.invoices, t.offers];
  return {
    protocol_changed: typeof t.protocol === "string" ? t.protocol : "",
    network_changed: vals("network", lists),
    asset_changed: [vals("asset", lists), vals("currency", lists)].join("/"),
    amount_changed: [vals("amount", lists), vals("amount_msat", lists)].join("/"),
    pay_to_changed: [vals("pay_to", lists), vals("recipient", lists)].join("/"),
  };
}

type PayState = { kind: "terms"; sig: Record<string, string> } | { kind: "no402" };

/** 30일 관측 행(오래된 순) → history_30d. 조건을 한 번도 읽지 못했으면 null(말하지 않는다). */
export function paymentHistory(rows: ObsRow[]): Record<string, unknown> | null {
  // 원격 주소별 · 날짜별 마지막 상태
  const byRemote = new Map<string, { host: string | null; days: Map<string, PayState> }>();
  for (const r of rows) {
    const day = typeof r.observed_at === "string" && /^\d{4}-\d{2}-\d{2}/.test(r.observed_at) ? r.observed_at.slice(0, 10) : null;
    if (!day) continue;
    let st: PayState | null = null;
    if (r.http_status === 402) {
      const t = shapePaymentTerms(r.payment);
      if (t && t.parse === "ok") st = { kind: "terms", sig: paymentSignature(t) };
    } else if (typeof r.http_status === "number" && r.http_status >= 200 && r.http_status < 500) {
      st = { kind: "no402" };
    }
    if (!st) continue;
    const key = typeof r.remote_url === "string" ? r.remote_url : "#";
    const e = byRemote.get(key) ?? { host: hostOfUrl(r.remote_url), days: new Map<string, PayState>() };
    e.days.set(day, st);
    byRemote.set(key, e);
  }
  let first: string | null = null;
  let changes = 0;
  let last: { day: string; kinds: string[]; previous_check: string; remote_host?: string } | null = null;
  for (const { host, days } of byRemote.values()) {
    const seq = [...days.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    let prev: [string, PayState] | null = null;
    let lastTerms: Record<string, string> | null = null;
    for (const [day, st] of seq) {
      if (st.kind === "terms" && (first === null || day < first)) first = day;
      const kinds: string[] = [];
      if (prev) {
        if (st.kind === "no402" && prev[1].kind === "terms") kinds.push("payment_stopped");
        else if (st.kind === "terms" && prev[1].kind === "no402" && lastTerms) kinds.push("payment_resumed");
        if (st.kind === "terms" && lastTerms) for (const k of PAY_HISTORY_KINDS) if (st.sig[k] !== lastTerms[k]) kinds.push(k);
      }
      if (kinds.length) {
        changes += kinds.length;
        if (!last || day >= last.day) last = { day, kinds, previous_check: prev![0], ...(host ? { remote_host: host } : {}) };
      }
      if (st.kind === "terms") lastTerms = st.sig;
      prev = [day, st];
    }
  }
  if (first === null) return null;
  return {
    window_days: 30,
    terms_recorded_since: PAYMENT_TERMS_RECORDED_SINCE,
    terms_first_seen: first,
    changes,
    last_change: last,
  };
}

async function buildEvidence(supabase: any, target: string, lookup: ScannerLookup | null, npmQuery: PackageQuery | null = null): Promise<Evidence | null> {
  const now = Date.now();
  const ev: Evidence = { name: null };
  let registryRow: any | null = null;
  // npm:/pypi: 입력이 Registry 항목 하나로 정해지지 않으면(0건·여러 건) 이름 조회 없이 패키지 사실과 후보만
  if (npmQuery && npmQuery.names.length !== 1) {
    const label = npmQuery.type === "pypi" ? "PyPI" : "npm";
    if (npmQuery.names.length > 1) ev.registryCandidates = npmQuery.names;
    else if (!npmQuery.failed) {
      if (npmQuery.ident) ev.undeclared = { type: npmQuery.type, ident: npmQuery.ident };
      ev.registry = {
        listed: false,
        note: npmQuery.ident
          ? `No MCP Registry entry in Lowdown's records (kept since ${REGISTRY_RECORDS_SINCE}) declares this ${label} package.`
          : `Not a valid ${label} package name.`,
      };
    } else {
      ev.registryFailed = true;
    }
    if (npmQuery.ident) await attachPackages(supabase, ev, [{ type: npmQuery.type, identifier: npmQuery.ident, version: null }], now, true);
    return ev;
  }
  try {
    const r = await resolveRegistryName(supabase, target, lookup);
    ev.name = r.name;
    registryRow = r.row;
    if (r.row) {
      const since = utcDay(now - WINDOW_DAYS * DAY_MS);
      const ch = await supabase
        .from("registry_changes")
        .select("detected_on,kind,old_value,new_value")
        .eq("name", r.row.name)
        .gte("detected_on", since)
        .order("detected_on", { ascending: false })
        .limit(20);
      ev.registry = shapeRegistry(r.row, ch.error ? [] : (ch.data ?? []));
      const declared = declaredPackages(r.row.packages_key);
      const [, , page] = await Promise.all([
        declared.length > 0 ? attachPackages(supabase, ev, declared, now, false) : Promise.resolve(),
        declared.length > 0 ? attachSandbox(supabase, ev, declared) : Promise.resolve(),
        typeof r.name === "string" ? recordPageFor(r.name, now) : Promise.resolve(null),
        typeof r.name === "string" ? attachRadar(supabase, ev, r.name, declared) : Promise.resolve(),
        typeof r.name === "string" ? attachStatus(supabase, ev, `mcp:${r.name}`, now) : Promise.resolve(),
      ]);
      if (page) ev.recordPage = page;
    } else if (r.candidates.length > 1) {
      ev.registryCandidates = r.candidates;
    } else if (r.name === null && !(target.includes(":") && !target.startsWith("mcp:"))) {
      ev.registry = {
        listed: false,
        note: `No MCP Registry record matches this name in Lowdown's Registry records (kept since ${REGISTRY_RECORDS_SINCE}).`,
      };
    }
  } catch {
    // Registry 기록 조회 실패 → 핸들러가 503 으로 답한다
    ev.registryFailed = true;
  }
  const targetId = lookup?.summary?.target;
  if (typeof targetId === "string") {
    try {
      const h = await scannerHistory(supabase, targetId, registryRow, (lookup!.summary!.latest as any)?.server_version, now, (ev.registry as any)?.changes_30d ?? []);
      ev.scannerExtra = h.extra;
      ev.scannerSince = h.since;
      if (h.payment) ev.payment = h.payment;
      ev.changeFacts = changeFactsFrom(h.extra.definition_changes, now);
    } catch {
      // 날짜별 기록 실패 → 기존 scanner 요약만
    }
  }
  // 결제 선언(Payment Facts declared) — 관측 블록 뒤에 붙인다(observed 가 없어도 선언만 실을 수 있다)
  if (typeof ev.name === "string") await attachPaymentDeclarations(supabase, ev, `mcp:${ev.name}`);
  // 카드(자기 선언)는 Registry 선언 대 관측 블록 안에 붙인다. 실패하면 붙이지 않는다(보조 조회).
  const dvo = (ev.scannerExtra as any)?.declared_vs_observed;
  if (dvo && typeof ev.name === "string") {
    const cards = await readCards(supabase, ev.name);
    if (cards) dvo.cards = cards;
  }
  return ev;
}

// ── 카드 (자기 선언, supabase/2026-11-06_card_discovery.sql · scanner/card-discovery.ts) ─────────────
// 서버·호스트가 스스로 내건 카드에 적힌 이름·주소. 확인 결과(카드 없음 / 확인 실패)를 나눠 싣고, 선언을 검증으로 쓰지 않는다.
const CARD_BASIS =
  "Self-declared by the server or its host, checked weekly per host without credentials. A card naming an endpoint or a name " +
  "does not show that the endpoint works or that the name is verified; compare with the Scanner observations above. " +
  "not_found means no card at that path; timeout, network, auth_required, http_error, html_fallback, invalid_json and wrong_shape mean the check did not find a usable card; skipped_after_timeouts means this address was not requested this week after repeated timeouts on the same host.";
const CARD_SHARED_NOTE = "Shared host: domain-level cards here are declared by the host, not by this server.";

async function readCards(supabase: any, name: string): Promise<Body | null> {
  try {
    const ep = await supabase.from("card_endpoint_checks").select("endpoint,origin,checked_at,result").contains("registry_names", [name]).order("endpoint", { ascending: true }).limit(10);
    if (ep.error) return null;
    const epRows = (ep.data ?? []) as any[];
    const origins = [...new Set(epRows.map((r) => r.origin).filter((o) => typeof o === "string"))];
    let hostRows: any[] = [];
    if (origins.length) {
      const h = await supabase.from("card_host_checks").select("origin,shared,checked_at,results").in("origin", origins);
      if (h.error) return null;
      hostRows = h.data ?? [];
    }
    return shapeCards(name, epRows, hostRows);
  } catch {
    return null;
  }
}

const cardDay = (v: unknown) => isoDay(v);
const strOrNull = (v: unknown, max = 200) => (typeof v === "string" && v ? v.slice(0, max) : null);
const strList = (v: unknown, max = 10) => (Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, max) : []);

function cardCore(r: any): Body {
  const out: Body = { outcome: strOrNull(r?.outcome, 40) ?? "unknown", url: strOrNull(r?.url, 2000) };
  if (Number.isInteger(r?.http_status) && r.outcome !== "found") out.http_status = r.http_status;
  if (Array.isArray(r?.tried)) out.tried = r.tried.slice(0, 3).map((t: any) => ({ url: strOrNull(t?.url, 2000), outcome: strOrNull(t?.outcome, 40) }));
  const ff = cardDay(r?.first_found_at);
  const lc = cardDay(r?.last_changed_at);
  if (ff) out.first_found = ff;
  if (lc) out.last_changed = lc;
  return out;
}

function mcpCardFacts(r: any, name: string, endpoints: string[]): Body {
  const out = cardCore(r);
  if (r?.outcome !== "found") return out;
  const claimed = strOrNull(r.claimed_name);
  const declared = strList(r.declared_endpoints);
  out.claimed_name = claimed;
  out.name_matches_registry = claimed === null ? null : claimed.toLowerCase() === name.toLowerCase();
  out.declared_endpoints = declared;
  out.endpoints_match_registry = declared.length === 0 ? null : endpoints.some((e) => declared.includes(e));
  const tr = strList(r.transports, 5);
  if (tr.length) out.transports = tr;
  const pv = strList(r.supported_protocol_versions);
  if (pv.length) out.supported_protocol_versions = pv;
  return out;
}

/** 확인 표의 행 → 응답 블록 (새 계산 없이 모양만) */
export function shapeCards(name: string, epRows: any[], hostRows: any[]): Body {
  if (epRows.length === 0) {
    return { checked: false, note: "Not checked yet. Lowdown checks the cards of each remote host once a week.", basis: CARD_BASIS };
  }
  const endpoints = epRows.map((r) => String(r.endpoint));
  const remotes = epRows.map((r) => ({
    endpoint: String(r.endpoint),
    checked_on: cardDay(r.checked_at),
    server_card: mcpCardFacts(r.result, name, [String(r.endpoint)]),
  }));
  const hosts = hostRows
    .slice()
    .sort((a, b) => String(a.origin).localeCompare(String(b.origin)))
    .map((h) => {
      const res = (h.results ?? {}) as Record<string, any>;
      const onHost = endpoints.filter((e) => e === h.origin || e.startsWith(`${h.origin}/`));
      const cat = res.ai_catalog;
      const a2a = res.a2a_agent_card;
      const aiCatalog = cardCore(cat);
      if (cat?.outcome === "found") {
        aiCatalog.entries = Number.isInteger(cat.entries) ? cat.entries : null;
        aiCatalog.mcp_cards = Array.isArray(cat.mcp_cards) ? cat.mcp_cards.length : 0;
      }
      const a2aOut = cardCore(a2a);
      if (a2a?.outcome === "found") {
        a2aOut.legacy_path = a2a.legacy_path === true;
        a2aOut.claimed_name = strOrNull(a2a.claimed_name);
        a2aOut.protocol_version = strOrNull(a2a.protocol_version, 20);
        a2aOut.interfaces = (Array.isArray(a2a.interfaces) ? a2a.interfaces : []).slice(0, 5).map((i: any) => ({ url: strOrNull(i?.url, 2000), binding: strOrNull(i?.binding, 40) }));
      }
      const out: Body = {
        origin: String(h.origin),
        shared: h.shared === true,
        checked_on: cardDay(h.checked_at),
        ai_catalog: aiCatalog,
        a2a_agent_card: a2aOut,
        mcp_well_known: mcpCardFacts(res.mcp_well_known, name, onHost),
      };
      if (out.shared) out.note = CARD_SHARED_NOTE;
      return out;
    });
  return { checked: true, basis: CARD_BASIS, remotes, hosts };
}

// ── 연결 상태 요약 (target_status_summary, supabase/2026-10-27_target_status_summary.sql) ─────
// 미리 계산된 1행만 읽는다. 행이 없으면 아무 말도 하지 않는다(관찰 없음은 상태가 아니다). 읽기 오류면 503.
const STATUS_COLUMNS =
  "target_id,latest_day,latest_state,latest_remote_states,latest_remotes,latest_tool_count,latest_observation_basis," +
  "streak_days,streak_start_day,streak_break,observed_days_30d,answered_days_30d,auth_required_days_30d," +
  "no_response_days_30d,mixed_days_30d,definition_id,definition_version,computed_at";
/** target_status v2 (2026-11-06) 열. SQL 적용 전이면 v1 열로 다시 읽는다(503 이 되지 않게). */
const STATUS_COLUMNS_V2 = `${STATUS_COLUMNS},check_interval_days,scheduled_checks_30d,first_day_30d`;
const REMOTE_STATES = ["answered", "auth_required", "payment_required", "list_failed", "no_response", "invalid_response"] as const;
const STATUS_STATES = new Set<string>([...REMOTE_STATES, "mixed"]);
const STATUS_BREAKS = new Set(["state_change", "not_observed", "no_earlier_observation", "window_start"]);
/** 마지막 점검이 이보다 오래되면 현재 상태를 말하지 않는다 */
export const STATUS_STALE_DAYS = 2;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const STATUS_BASIS =
  "One check per day from one network location: POST initialize, then tools/list; no tool calls and no credentials. " +
  "A day without a check is not counted as a failure and ends a consecutive run. When remotes differ on a day, the day is mixed. " +
  "Recorded facts, not a score or an availability measure.";
const REMOTE_PHRASE: Record<string, string> = {
  answered: "answered tools/list",
  auth_required: "required authentication",
  payment_required: "required payment (HTTP 402)",
  list_failed: "answered initialize but not tools/list",
  no_response: "did not respond",
  invalid_response: "did not answer as an MCP server",
};

const statusCount = (v: unknown): number | null => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100_000 ? (v as number) : null);
const isoDay = (v: unknown): string | null => (typeof v === "string" && ISO_DAY.test(v.slice(0, 10)) ? v.slice(0, 10) : null);

async function attachStatus(supabase: any, ev: Evidence, targetId: string, now: number): Promise<void> {
  try {
    let r = await supabase.from("target_status_summary").select(STATUS_COLUMNS_V2).eq("target_id", targetId).limit(1);
    if (r.error && /column|42703/i.test(`${r.error.code ?? ""} ${r.error.message ?? ""}`)) {
      r = await supabase.from("target_status_summary").select(STATUS_COLUMNS).eq("target_id", targetId).limit(1);
    }
    if (r.error) {
      ev.statusFailed = true;
      return;
    }
    const row = (r.data ?? [])[0];
    if (!row) return;
    const shaped = shapeStatus(row, now);
    if (!shaped) return;
    ev.status = shaped.block;
    ev.statusLead = shaped.lead;
  } catch {
    ev.statusFailed = true;
  }
}

const INTERVAL_NOTE = `checked every 3 days until 2026-12-23, daily since ${ROTATION_DAILY_FROM}`;
// 순환으로 보다가 조회돼 매일로 바뀐 대상. 바뀐 날은 대상마다 달라 날짜 하나로 말하지 않는다
const INTERVAL_NOTE_LOOKED_UP = `checked every 3 days for part of the time before ${ROTATION_DAILY_FROM}, daily now`;

/** 요약 행 → status 블록과 첫 문장. 값이 하나라도 형식에 맞지 않으면 null (말하지 않는다). */
export function shapeStatus(row: Record<string, unknown>, now: number): { block: Record<string, unknown>; lead: string } | null {
  const state = typeof row.latest_state === "string" && STATUS_STATES.has(row.latest_state) ? row.latest_state : null;
  const latest = isoDay(row.latest_day);
  const since = isoDay(row.streak_start_day);
  const n = statusCount(row.streak_days);
  const observed = statusCount(row.observed_days_30d);
  if (!state || !latest || !since || !n || !observed || n > observed) return null;
  const brk = typeof row.streak_break === "string" && STATUS_BREAKS.has(row.streak_break) ? row.streak_break : null;
  const days = {
    observed,
    answered: statusCount(row.answered_days_30d),
    auth_required: statusCount(row.auth_required_days_30d),
    no_response: statusCount(row.no_response_days_30d),
    mixed: statusCount(row.mixed_days_30d),
  };
  const remoteStates: Record<string, number> = {};
  const rs = row.latest_remote_states;
  if (rs && typeof rs === "object" && !Array.isArray(rs)) {
    for (const k of REMOTE_STATES) {
      const v = statusCount((rs as Record<string, unknown>)[k]);
      if (v) remoteStates[k] = v;
    }
  }
  const tools = statusCount(row.latest_tool_count);
  const daysSince = Math.round((Date.parse(utcDay(now)) - Date.parse(latest)) / DAY_MS);
  // 점검 간격: 매일 1, 순환 관찰은 그 간격(v2 열). 오래됨 기준 = 간격 + 1일 (매일이면 STATUS_STALE_DAYS 와 같다)
  const ivRaw = statusCount(row.check_interval_days);
  const iv = ivRaw && ivRaw >= 1 && ivRaw <= 7 ? ivRaw : 1;
  const scheduled = statusCount(row.scheduled_checks_30d);
  const stale = daysSince > (iv === 1 ? STATUS_STALE_DAYS : iv + 1);
  const version = statusCount(row.definition_version);
  // 지금은 매일이지만 창 안에 3일 간격이던 기간이 있는 순환 대상. 이때는 "daily check"라고 하지 않고 간격이 바뀐 날을 밝힌다
  const firstDay = isoDay(row.first_day_30d) ?? since;
  const wasRotating = iv === 1 && row.latest_observation_basis === "rotating" && firstDay < ROTATION_DAILY_FROM;
  // 지금은 조회 대상(on_request)이라도 창 안에 순환으로 보던 때가 있으면 예정 점검 수가 날짜 수보다 적다(v5 부터 셈이 맞는다)
  const spanDays = Math.round((Date.parse(latest) - Date.parse(firstDay)) / DAY_MS) + 1;
  const lookedUpLater =
    iv === 1 && row.latest_observation_basis === "on_request" && firstDay < ROTATION_DAILY_FROM &&
    version !== null && version >= 5 && scheduled !== null && scheduled >= observed && scheduled < spanDays;
  const switched = wasRotating || lookedUpLater;
  const intervalNote = lookedUpLater ? INTERVAL_NOTE_LOOKED_UP : INTERVAL_NOTE;
  // 예정 점검 수·끊긴 이유가 바뀐 간격을 반영하는 것은 v5 부터. 그 전 값이면 말하지 않는다
  const scheduleKnown = !switched || (version !== null && version >= 5);
  const computedAt = typeof row.computed_at === "string" && !Number.isNaN(Date.parse(row.computed_at)) ? new Date(row.computed_at).toISOString() : null;

  const block: Record<string, unknown> = {
    state,
    latest_check: latest,
    days_since_latest_check: daysSince,
    stale,
    consecutive_days: n,
    consecutive_since: since,
    consecutive_break: brk,
    checks_30d: scheduleKnown && scheduled !== null && scheduled >= observed ? { ...days, scheduled } : days,
    check_interval_days: iv,
    ...(switched ? { check_interval_note: intervalNote } : {}),
    remote_states: remoteStates,
    tool_count: state === "answered" ? tools : null,
    observation_basis: row.latest_observation_basis === "fixed_cohort" ? "fixed_cohort" : row.latest_observation_basis === "rotating" ? "rotating" : "on_request",
    definition: { id: "target_status", version },
    computed_at: computedAt,
    basis: STATUS_BASIS,
  };

  let lead: string;
  // 매일 관찰이면 "daily check", 순환 관찰이면 "check" + 간격을 밝힌다
  const daily = iv === 1 && !switched;
  const ck = daily ? "daily check" : "check";
  const cks = daily ? "daily checks" : "checks";
  const every = daily ? "" : switched ? ` (${intervalNote})` : ` (Lowdown checks this server every ${iv} days)`;
  if (stale) {
    lead = `No Lowdown ${ck} since ${latest} (${daysSince} days ago), so no current connectivity is stated.`;
  } else if (state === "mixed") {
    const parts = REMOTE_STATES.filter((k) => remoteStates[k]).map((k) => `${remoteStates[k]} ${REMOTE_PHRASE[k]}`);
    lead = `On the latest ${ck} (${latest}) its remotes differed: ${parts.join(", ")}.${every}`;
  } else {
    const all = n === observed;
    const span =
      n === 1 && observed === 1 ? `on the only ${ck} recorded in the last 30 days (${latest})`
      : n === 1 ? `on the latest ${ck} (${latest})`
      : all ? `on all ${n} ${cks} recorded in the last 30 days (${since} to ${latest})`
      : `on the last ${n} consecutive ${cks} (${since} to ${latest})`;
    const verb: Record<string, string> = {
      answered: "Answered initialize and tools/list",
      auth_required: "Required authentication (HTTP 401/403)",
      payment_required: "Required payment (HTTP 402)",
      list_failed: "Answered initialize but not tools/list",
      no_response: "No successful response",
      invalid_response: "Did not answer as an MCP server",
    };
    lead = `${verb[state]} ${span}${every}`;
    if (state === "answered" && tools !== null) lead += `; ${tools} tool${tools === 1 ? "" : "s"} listed`;
    lead += ".";
    if (state === "auth_required") lead += " Lowdown checks without credentials, so no tools were listed.";
    if (state === "payment_required") lead += " Lowdown checks without paying, so no tools were listed.";
    if (state === "no_response") lead += " Checked from one network location.";
    const sameDays = state === "answered" ? days.answered : state === "auth_required" ? days.auth_required : state === "no_response" ? days.no_response : null;
    if (!all && sameDays !== null) lead += ` ${sameDays} of ${observed} ${daily ? "observed days in the last 30" : "checks in the last 30 days"} had this result.`;
    if (!daily && scheduleKnown && scheduled !== null && scheduled > observed) lead += ` ${scheduled - observed} of ${scheduled} scheduled checks have no record.`;
    if (brk === "not_observed" && scheduleKnown) lead += daily ? ` The day before ${since} has no check.` : ` The scheduled check before ${since} has no record.`;
  }
  return { block, lead };
}

function evidenceFields(ev: Evidence | null, lookup: ScannerLookup | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (ev?.status) out.status = ev.status;
  if (ev?.payment) out.payment = ev.payment;
  if (ev?.registry) out.registry = ev.registry;
  if (ev?.registryCandidates) out.registry_candidates = ev.registryCandidates;
  if (ev?.packages && ev.packages.length > 0) {
    out.packages = ev.packages;
    out.packages_note = packagesNote(ev.packages);
  }
  const sb = sandboxFields(ev?.sandbox, ev?.sandboxUntil ?? null);
  if (sb) Object.assign(out, sb);
  const rd = radarFields(ev?.radar, ev?.radarUntil ?? null);
  if (rd) Object.assign(out, rd);
  const scanner = scannerFields(lookup);
  if (scanner.scanner && ev?.scannerExtra && lookup?.summary) {
    const { note, ...rest } = scanner.scanner as Record<string, unknown>;
    out.scanner = { ...rest, ...ev.scannerExtra, note };
  } else Object.assign(out, scanner);
  return out;
}

// npm:/pypi: 입력에 선언 항목이 없을 때: Lowdown 이 이 패키지를 다루지 않는다는 사실(문제가 없다는 뜻이 아님)
const scopeNote = (type: PackageInputType) =>
  `Lowdown records ${type === "pypi" ? "PyPI" : "npm"} package status only for packages that MCP Registry entries declare, so it has no package facts to report.`;

/** 첫머리: 확인된 Registry 이름과 사실 문장. 기록이 있는 쪽을 먼저 말한다. */
function evidenceHead(ev: Evidence | null, lookup: ScannerLookup | null, interactions: number, inputNote: string | null = null): Record<string, unknown> {
  if (!ev && !lookup) return interactions === 0 ? { message: `No interactions recorded yet.${inputNote ? ` ${inputNote}` : ""}` } : {};
  const parts: string[] = [];
  const reg = ev?.registry as Record<string, unknown> | undefined;
  if (reg?.listed === true) parts.push("MCP Registry declaration recorded");
  else if (reg && reg.removed_at) parts.push("MCP Registry entry recorded as removed");
  else if (ev?.registryCandidates) parts.push("several MCP Registry names match (see registry_candidates)");
  else if (ev?.undeclared) parts.push(`no MCP Registry entry declares the ${ev.undeclared.type === "pypi" ? "PyPI" : "npm"} package ${ev.undeclared.ident}`);
  else if (reg) parts.push("no MCP Registry record found");
  if (lookup?.summary) {
    const ivMsg = Number((ev?.status as any)?.check_interval_days) > 1 ? `every ${(ev?.status as any).check_interval_days} days` : "daily";
    // 간격이 바뀐 적 있는 대상은 첫 문장이 간격을 말하므로 여기서는 "daily since <첫 관찰일>"이라고 하지 않는다
    const ivText = (ev?.status as any)?.check_interval_note ? "" : `${ivMsg} `;
    parts.push(ev?.scannerSince ? `observed ${ivText}by Lowdown Scanner since ${String(ev.scannerSince).slice(0, 10)}` : "observed by Lowdown Scanner");
    const dc = ev?.scannerExtra?.definition_changes as Record<string, unknown> | undefined;
    if (dc?.pattern === "changed") parts.push(`tool definitions last changed on ${dc.last_change} after ${dc.stable_days_before_last_change} days without change`);
    else if (dc?.pattern === "changes_on_most_days") parts.push(`tool definitions change on most observed days (${dc.change_days} of ${dc.compared_days})`);
    else if (dc?.pattern === "no_change_observed") parts.push(`no tool definition change in ${dc.compared_days} compared days`);
  }
  else if (lookup && lookup.candidates.length > 0) parts.push("several observed names match (see scanner_candidates)");
  else if (lookup?.unobserved) parts.push("not in the Lowdown Scanner sample");
  parts.push(interactions > 0 ? `${interactions} agent-reported interactions` : "no agent-reported interactions");
  const text = parts.join("; ");
  // 첫 문장: 연결 상태(최근 일일 점검) → 설치 판단을 바꿀 수 있는 패키지 사실(deprecated·404). 새 버전 발행은 packages 이력에만.
  const lead = [ev?.statusLead, ...(ev?.changeFacts ?? []), ...(ev?.packageFacts ?? [])].filter((s): s is string => typeof s === "string" && s.length > 0).join(" ");
  return {
    ...(ev?.name ? { resolved_target: `mcp:${ev.name}` } : {}),
    message: `${lead ? `${lead} ` : ""}${text.charAt(0).toUpperCase()}${text.slice(1)}.${ev?.undeclared ? ` ${scopeNote(ev.undeclared.type)}` : ""}${inputNote ? ` ${inputNote}` : ""}`,
  };
}

// ── 선언 패키지 블록 (npm 일별 상태, scanner/npm-snapshot.ts 가 기록) ─────────
// npm 공개 메타데이터에서 Lowdown 이 기록한 값만: 최신 버전·수정 시각·최신 버전의 deprecated 여부·404.
// 404 만 not_found 로 기록되고, 네트워크 오류·429·5xx 는 상태를 바꾸지 않는다(기록 쪽 규칙). npm 원문은 없다.

const NPM_NAME = /^(?:@[A-Za-z0-9~-][A-Za-z0-9._~-]*\/)?[A-Za-z0-9~-][A-Za-z0-9._~-]*$/;
const PACKAGE_TYPES = new Set(["npm", "pypi", "oci", "nuget", "mcpb", "cargo"]);
const SAFE_PACKAGE_ID = /^[A-Za-z0-9@._~\/:+=-]{1,300}$/;
const NPM_EVENT_KINDS = new Set(["latest_changed", "deprecated", "undeprecated", "not_found", "restored"]);
const MAX_PACKAGES = 10;
const MAX_PACKAGE_EVENTS = 5;
export const MAX_NPM_CANDIDATES = 50;
const PYPI_NAME = /^([A-Za-z0-9]|[A-Za-z0-9][A-Za-z0-9._-]*[A-Za-z0-9])$/;
const PYPI_EVENT_KINDS = new Set(["latest_changed", "yanked", "unyanked", "status_changed", "not_found", "restored"]);
const PYPI_PROJECT_STATUSES = new Set(["active", "archived", "quarantined", "deprecated"]);
export type PackageInputType = "npm" | "pypi";
const NPM_NOTE =
  "npm values are recorded daily by Lowdown from npm's public registry metadata (registry.npmjs.org); package code is not run. latest_deprecated refers only to the version npm tags as latest, not to other versions. not_found means npm answered HTTP 404; network errors and 429/5xx responses do not change the recorded status.";
const PYPI_NOTE =
  "PyPI values are recorded daily by Lowdown from PyPI's public JSON and Index APIs (pypi.org); package code is not run. latest_yanked refers only to the version PyPI lists as latest. project_status is the PEP 792 project status. not_found means PyPI's JSON API answered HTTP 404; network errors and 429/5xx responses do not change the recorded status. not_found_kind separates a project PyPI lists but that has no release (no_releases) from a name with no PyPI project (no_project), using PyPI's Index API; null when not known.";
/** 응답에 실린 패키지 종류에 해당하는 설명만 붙인다. */
export function packagesNote(packages: ReadonlyArray<Record<string, unknown>>): string {
  const has = (t: string) => packages.some((p) => p.registry === t);
  const parts: string[] = [];
  if (has("npm")) parts.push(NPM_NOTE);
  if (has("pypi")) parts.push(PYPI_NOTE);
  parts.push("Other package types are not checked.");
  return parts.join(" ");
}

export const isNpmName = (s: string) => s.length > 0 && s.length <= 214 && NPM_NAME.test(s);
export const isPypiName = (s: string) => s.length > 0 && s.length <= 200 && PYPI_NAME.test(s);
/** PEP 503 정규화: 소문자, 연속된 - _ . 는 - 하나로 */
export const normalizePypiName = (s: string) => s.replace(/[-_.]+/g, "-").toLowerCase();

/** "npm:x" / "pypi:x" 입력 → 종류와 이름 */
export function packageInputOf(target: string): { type: PackageInputType; ident: string } | null {
  if (target.startsWith("npm:")) return { type: "npm", ident: target.slice(4) };
  if (target.startsWith("pypi:")) return { type: "pypi", ident: target.slice(5) };
  return null;
}

export interface DeclaredPackage {
  type: string;
  identifier: string | null;
  version: string | null;
}

interface PackageQuery {
  type: PackageInputType;
  /** 형식 검사를 통과한 이름(pypi 는 PEP 503 정규화). 형식이 아니면 null */
  ident: string | null;
  names: string[];
  failed?: boolean;
}

/** registry_state.packages_key(줄마다 "종류 식별자 버전 전송방식") → 선언 패키지. 형식이 아닌 값은 null. */
export function declaredPackages(key: unknown): DeclaredPackage[] {
  if (typeof key !== "string" || key.length === 0) return [];
  const out: DeclaredPackage[] = [];
  for (const line of key.split("\n")) {
    const [type = "", identifier = "", version = ""] = line.split(" ");
    if (!PACKAGE_TYPES.has(type)) continue;
    const okId = type === "npm" ? isNpmName(identifier) : type === "pypi" ? isPypiName(identifier) : SAFE_PACKAGE_ID.test(identifier);
    out.push({ type, identifier: okId ? identifier : null, version: safeVersion(version) });
    if (out.length >= MAX_PACKAGES) break;
  }
  return out;
}

/**
 * npm:<이름> / pypi:<이름> → 그 패키지를 선언한 (지금 목록에 있는) Registry 이름들. 고르지 않는다.
 * pypi 는 PEP 503 정규화 이름이 같으면 같은 패키지다(대소문자·구분자 차이 무시).
 */
async function resolvePackageTarget(supabase: any, type: PackageInputType, rawIdent: string): Promise<PackageQuery> {
  if (type === "npm" ? !isNpmName(rawIdent) : !isPypiName(rawIdent)) return { type, ident: null, names: [] };
  const ident = type === "pypi" ? normalizePypiName(rawIdent) : rawIdent;
  try {
    // pypi 는 선언 표기가 정규화 이름과 다를 수 있어(My_Pkg 등) 구분자 자리를 와일드카드로 두고, 정확한 비교는 아래에서 한다.
    const escaped = (type === "pypi" ? ident.split("-").map((p) => p.replace(/[\\%_]/g, "\\$&")).join("%") : ident.replace(/[\\%_]/g, "\\$&"));
    const pattern = `%${type} ${escaped} %`;
    const { data, error } = await supabase
      .from("registry_state")
      .select("name,packages_key")
      .ilike("packages_key", pattern)
      .is("removed_at", null)
      .order("name", { ascending: true })
      .limit(MAX_NPM_CANDIDATES);
    if (error) return { type, ident, names: [], failed: true };
    const same = (p: DeclaredPackage) => p.type === type && p.identifier !== null && (type === "pypi" ? normalizePypiName(p.identifier) === ident : p.identifier === ident);
    const names = ((data ?? []) as any[])
      .filter((r) => declaredPackages(r.packages_key).some(same))
      .map((r) => String(r.name))
      .filter((n) => SAFE_NAME.test(n));
    return { type, ident, names };
  } catch {
    return { type, ident, names: [], failed: true };
  }
}

const dayOf = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const isoOrNull = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);

/**
 * 선언 패키지 + npm 상태 + npm 이벤트 → packages 블록과 첫 문장용 사실.
 * not_found_since: 있다가 404 가 된 날(not_found 이벤트) 또는 "first_check"(Lowdown 의 첫 확인부터 404).
 * latest_deprecated 는 npm 이 latest 로 표시한 버전에 대한 값이다. 다른 버전의 상태는 뜻하지 않는다.
 */
export function shapePackages(
  declared: DeclaredPackage[],
  stateRows: any[],
  changeRows: any[],
  now: number,
  fromNpmInput: boolean,
  pypi: { stateRows: any[]; changeRows: any[] } = { stateRows: [], changeRows: [] },
): { packages: Array<Record<string, unknown>>; facts: string[] } {
  const state = new Map<string, any>();
  for (const s of stateRows) if (typeof s?.ident === "string") state.set(s.ident, s);
  const pypiState = new Map<string, any>();
  for (const s of pypi.stateRows) if (typeof s?.ident === "string") pypiState.set(s.ident, s);
  const windowStart = utcDay(now - WINDOW_DAYS * DAY_MS);
  const packages: Array<Record<string, unknown>> = [];
  const facts: string[] = [];
  for (const d of declared) {
    const base: Record<string, unknown> = { registry: d.type, name: d.identifier, ...(fromNpmInput ? {} : { declared_version: d.version }) };
    if (d.type === "pypi") {
      const shaped = shapePypiPackage(d, base, pypiState, pypi.changeRows, windowStart, fromNpmInput);
      packages.push(shaped.entry);
      facts.push(...shaped.facts);
      continue;
    }
    if (d.type !== "npm" || d.identifier === null) {
      packages.push({ ...base, npm: null, note: d.type === "npm" ? "Declared name is not a valid npm package name." : "Not checked by Lowdown (only npm and PyPI packages are checked)." });
      continue;
    }
    const s = state.get(d.identifier);
    if (!s || (s.status !== "found" && s.status !== "not_found")) {
      packages.push({ ...base, npm: { status: "not_checked" } });
      continue;
    }
    const events = changeRows.filter((c) => c?.ident === d.identifier && NPM_EVENT_KINDS.has(c.kind) && dayOf(c.detected_on));
    const lastNotFound = events.find((c) => c.kind === "not_found");
    const recent = events
      .filter((c) => (dayOf(c.detected_on) ?? "") >= windowStart)
      .slice(0, MAX_PACKAGE_EVENTS)
      .map((c) => ({
        on: dayOf(c.detected_on),
        kind: c.kind,
        ...(c.kind === "latest_changed" ? { old: safeVersion(c.old_value), new: safeVersion(c.new_value) } : {}),
        ...(c.kind === "not_found" ? { last_seen_latest: safeVersion(c.old_value) } : {}),
      }));
    const checkedDay = dayOf(s.checked_at);
    const npm: Record<string, unknown> = { status: s.status };
    if (s.status === "found") {
      const latest = safeVersion(s.latest);
      npm.latest = latest;
      npm.latest_deprecated = typeof s.deprecated === "boolean" ? s.deprecated : null;
      npm.modified = isoOrNull(s.modified);
      if (!fromNpmInput) npm.declared_is_latest = d.version && latest ? d.version === latest : null;
      if (s.deprecated === true) facts.push(`npm marks the latest version of ${d.identifier}${latest ? ` (${latest})` : ""} as deprecated (checked ${checkedDay}).`);
    } else {
      const since = lastNotFound ? dayOf(lastNotFound.detected_on) : "first_check";
      npm.not_found_since = since;
      facts.push(
        since === "first_check"
          ? `npm has returned 404 for ${d.identifier} at every Lowdown check since ${dayOf(s.first_checked_at)} (checked ${checkedDay}).`
          : `npm has returned 404 for ${d.identifier} since ${since}; it was available before (checked ${checkedDay}).`,
      );
    }
    npm.first_checked_at = isoOrNull(s.first_checked_at);
    npm.checked_at = isoOrNull(s.checked_at);
    npm.recent_events = recent;
    packages.push({ ...base, npm });
  }
  return { packages, facts: facts.slice(0, 3) };
}

/**
 * PyPI JSON API 404 의 두 종류. Index API(/simple/) 가 마지막으로 답한 값으로 가른다.
 *  - no_releases: Index API 200 — PyPI 에 프로젝트는 있으나 릴리스가 없음
 *  - no_project:  Index API 404 — 그 이름의 프로젝트가 없음
 *  - null:        모름(index_status 기록 전 행, Index 확인 실패). 단 첫 확인부터 404 이고 project_status 가 있는 기준선 행은
 *                 직전 값이 남을 수 없으므로(첫 관찰) Index API 가 200 이었다는 뜻 → no_releases.
 */
export function pypiNotFoundKind(indexStatus: unknown, projectStatus: string | null, since: string | null): "no_releases" | "no_project" | null {
  if (indexStatus === "found") return "no_releases";
  if (indexStatus === "not_found") return "no_project";
  if (since === "first_check" && projectStatus !== null) return "no_releases";
  return null;
}

/** PyPI 선언 패키지 하나 → packages 항목(`pypi` 블록)과 첫 문장용 사실. 상태는 PEP 503 정규화 이름으로 찾는다. */
function shapePypiPackage(
  d: DeclaredPackage,
  base: Record<string, unknown>,
  state: Map<string, any>,
  changeRows: any[],
  windowStart: string,
  fromInput: boolean,
): { entry: Record<string, unknown>; facts: string[] } {
  if (d.identifier === null) return { entry: { ...base, pypi: null, note: "Declared name is not a valid PyPI project name." }, facts: [] };
  const ident = normalizePypiName(d.identifier);
  const s = state.get(ident);
  if (!s || (s.status !== "found" && s.status !== "not_found")) return { entry: { ...base, pypi: { status: "not_checked" } }, facts: [] };
  const facts: string[] = [];
  const events = changeRows.filter((c) => c?.ident === ident && PYPI_EVENT_KINDS.has(c.kind) && dayOf(c.detected_on));
  const lastNotFound = events.find((c) => c.kind === "not_found");
  const recent = events
    .filter((c) => (dayOf(c.detected_on) ?? "") >= windowStart)
    .slice(0, MAX_PACKAGE_EVENTS)
    .map((c) => {
      const on = dayOf(c.detected_on);
      switch (c.kind) {
        case "latest_changed":
          return { on, kind: c.kind, old: safeVersion(c.old_value), new: safeVersion(c.new_value) };
        case "status_changed":
          return { on, kind: c.kind, old: PYPI_PROJECT_STATUSES.has(c.old_value) ? c.old_value : null, new: PYPI_PROJECT_STATUSES.has(c.new_value) ? c.new_value : null };
        case "not_found":
          return { on, kind: c.kind, last_seen_latest: safeVersion(c.old_value) };
        case "yanked":
        case "unyanked":
          return { on, kind: c.kind, version: safeVersion(c.old_value) };
        default:
          return { on, kind: c.kind, latest: safeVersion(c.new_value) };
      }
    });
  const checkedDay = dayOf(s.checked_at);
  const projectStatus = PYPI_PROJECT_STATUSES.has(s.project_status) ? (s.project_status as string) : null;
  const pypi: Record<string, unknown> = { status: s.status };
  if (s.status === "found") {
    const latest = safeVersion(s.latest);
    pypi.latest = latest;
    pypi.latest_yanked = typeof s.latest_yanked === "boolean" ? s.latest_yanked : null;
    pypi.latest_uploaded = isoOrNull(s.uploaded);
    if (!fromInput) pypi.declared_is_latest = d.version && latest ? d.version === latest : null;
    if (s.latest_yanked === true) facts.push(`PyPI marks the latest version of ${d.identifier}${latest ? ` (${latest})` : ""} as yanked (checked ${checkedDay}).`);
  } else {
    const since = lastNotFound ? dayOf(lastNotFound.detected_on) : "first_check";
    const kind = pypiNotFoundKind(s.index_status, projectStatus, since);
    const firstDay = dayOf(s.first_checked_at);
    pypi.not_found_since = since;
    pypi.not_found_kind = kind;
    facts.push(
      kind === "no_releases"
        ? since === "first_check"
          ? `PyPI lists the project ${d.identifier} but has had no release of it at every Lowdown check since ${firstDay} (checked ${checkedDay}).`
          : `PyPI has listed the project ${d.identifier} without any release since ${since}; it had releases before (checked ${checkedDay}).`
        : kind === "no_project"
          ? since === "first_check"
            ? `PyPI has had no project named ${d.identifier} at any Lowdown check since ${firstDay} (checked ${checkedDay}).`
            : `PyPI has had no project named ${d.identifier} since ${since}; it existed before (checked ${checkedDay}).`
          : since === "first_check"
            ? `PyPI has returned 404 for ${d.identifier} at every Lowdown check since ${firstDay} (checked ${checkedDay}).`
            : `PyPI has returned 404 for ${d.identifier} since ${since}; it was available before (checked ${checkedDay}).`,
    );
  }
  pypi.project_status = projectStatus;
  if (projectStatus === "archived" || projectStatus === "quarantined" || projectStatus === "deprecated") facts.push(`PyPI lists the project ${d.identifier} as ${projectStatus} (checked ${checkedDay}).`);
  pypi.first_checked_at = isoOrNull(s.first_checked_at);
  pypi.checked_at = isoOrNull(s.checked_at);
  pypi.recent_events = recent;
  return { entry: { ...base, pypi }, facts };
}

async function attachPackages(supabase: any, ev: Evidence, declared: DeclaredPackage[], now: number, fromNpmInput: boolean): Promise<void> {
  const idents = [...new Set(declared.filter((d) => d.type === "npm" && d.identifier).map((d) => d.identifier as string))];
  const pypiIdents = [...new Set(declared.filter((d) => d.type === "pypi" && d.identifier).map((d) => normalizePypiName(d.identifier as string)))];
  try {
    let stateRows: any[] = [];
    let changeRows: any[] = [];
    if (idents.length > 0) {
      const [st, ch] = await Promise.all([
        supabase.from("npm_package_state").select("ident,status,latest,modified,deprecated,baseline,first_checked_at,checked_at").in("ident", idents),
        supabase.from("npm_package_changes").select("ident,detected_on,kind,old_value,new_value").in("ident", idents).order("detected_on", { ascending: false }).limit(200),
      ]);
      if (st.error) throw new Error("npm_package_state");
      stateRows = st.data ?? [];
      changeRows = ch.error ? [] : (ch.data ?? []);
    }
    // PyPI 조회 실패는 npm 쪽 응답을 막지 않는다(그 항목만 상태 없이).
    let pypiRows = { stateRows: [] as any[], changeRows: [] as any[] };
    let pypiFailed = false;
    if (pypiIdents.length > 0) {
      try {
        const [st, ch] = await Promise.all([
          supabase.from("pypi_package_state").select("ident,status,latest,latest_yanked,uploaded,project_status,index_status,baseline,first_checked_at,checked_at").in("ident", pypiIdents),
          supabase.from("pypi_package_changes").select("ident,detected_on,kind,old_value,new_value").in("ident", pypiIdents).order("detected_on", { ascending: false }).limit(200),
        ]);
        if (st.error) throw new Error("pypi_package_state");
        pypiRows = { stateRows: st.data ?? [], changeRows: ch.error ? [] : (ch.data ?? []) };
      } catch {
        pypiFailed = true;
      }
    }
    const shaped = shapePackages(declared, stateRows, changeRows, now, fromNpmInput, pypiRows);
    if (pypiFailed) {
      // PyPI 상태를 읽지 못함 → 해당 항목은 선언만(상태 블록 없이)
      shaped.packages = shaped.packages.map((p) => (p.registry === "pypi" && p.name !== null ? { registry: "pypi", name: p.name, ...("declared_version" in p ? { declared_version: p.declared_version } : {}) } : p));
    }
    ev.packages = shaped.packages;
    ev.packageFacts = shaped.facts;
  } catch {
    // npm 상태 조회 실패 → 선언 목록만(상태 없이)
    ev.packages = declared.map((d) => ({ registry: d.type, name: d.identifier, ...(fromNpmInput ? {} : { declared_version: d.version }) }));
  }
}

// ── 그날 이후 바뀐 것 (?since=, 2026-12-10 이반 승인) ─────────────────────────────
// "내가 승인한 날 이후 도구가 바뀌었나"에 첫 문장으로 답한다. 승인 상태·알림·점수는 없다.
// 입력: YYYY-MM-DD, 7d·30d·90d, first(처음 관측부터). 최대 90일 전, 해시 비교를 시작한 SINCE_FLOOR 보다 앞이면 그날로 맞춘다.
// 비교: 같은 원격 주소의 L2 관찰을 하루 1점(그날 마지막)으로 줄여 직전 점과 비교. 변경일 = 새 정의를 처음 본 날(그날 포함).
//   since 직전 상태와도 비교하려고 since 7일 전부터 읽는다(3일 순환 대상). 원문은 내보내지 않고 도구 이름만(scanner_tool_sets).
export const SINCE_FLOOR = "2026-10-21";
export const SINCE_MAX_DAYS = 90;
const SINCE_MAX_EVENTS = 60;
const SINCE_HELP = "Use since=YYYY-MM-DD, or 7d, 30d, 90d, or first.";

export interface SinceReq {
  day: string; // 적용한 시작일 (UTC)
  asked: string; // 받은 값 그대로(짧게)
  note: string | null; // 고친 이유(형식 오류·범위 밖)
}

/** ?since= 해석. 값이 없으면 null(블록 없음). 잘못된 값은 30d 로 바꾸고 note 에 이유. */
export function parseSince(raw: unknown, now: number): SinceReq | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const v = (Array.isArray(raw) ? raw[0] : raw);
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  const today = utcDay(now);
  const back = (d: number) => utcDay(now - d * DAY_MS);
  const oldest = (() => { const b = back(SINCE_MAX_DAYS); return b > SINCE_FLOOR ? b : SINCE_FLOOR; })();
  const asked = s.slice(0, 20);
  let day: string | null = null;
  let note: string | null = null;
  const rel = /^(\d{1,2})d$/.exec(s);
  if (s === "first") day = oldest;
  else if (rel && [7, 30, 90].includes(Number(rel[1]))) day = back(Number(rel[1]));
  else if (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && utcDay(Date.parse(`${s}T00:00:00Z`)) === s) {
    day = s;
    if (s > today) { day = today; note = `since was after today; used ${today}.`; }
  } else {
    day = back(30);
    note = `since "${asked}" was not understood, so the last 30 days are shown. ${SINCE_HELP}`;
  }
  if (day < oldest) {
    note = note ?? (day < SINCE_FLOOR
      ? `Tool definitions are compared from ${SINCE_FLOOR}, so changes are listed from that day.`
      : `since reaches back at most ${SINCE_MAX_DAYS} days, so changes are listed from ${oldest}.`);
    day = oldest;
  }
  return { day, asked, note };
}

interface SincePoint { day: string; sh: string; dh: string; nh: string | null; count: number | null; version: string | null }

/** 관측 행 → since 이후 변경 목록. DB 를 읽지 않는 순수 함수(시험용 export). names 는 names_hash → 도구 이름. */
export function changesSince(rows: ObsRow[], since: string, names: Map<string, string[]> = new Map()): Record<string, unknown> {
  const byRemote = new Map<string, Map<string, SincePoint>>();
  for (const r of [...rows].sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)))) {
    if (r.reached_level !== 2) continue;
    const sh = typeof r.schema_hash === "string" && HASH_RE.test(r.schema_hash) ? r.schema_hash : null;
    const dh = typeof r.desc_hash === "string" && HASH_RE.test(r.desc_hash) ? r.desc_hash : null;
    if (!sh || !dh) continue;
    const remote = typeof r.remote_url === "string" ? r.remote_url : "";
    const day = String(r.observed_at).slice(0, 10);
    if (!byRemote.has(remote)) byRemote.set(remote, new Map());
    byRemote.get(remote)!.set(day, {
      day, sh, dh,
      nh: typeof r.names_hash === "string" && /^[0-9a-f]{64}$/.test(r.names_hash) ? r.names_hash : null,
      count: intOrNull(r.tool_count),
      version: safeVersion(r.server_version),
    });
  }
  const multi = byRemote.size > 1;
  const observed = new Set<string>();
  const changeDays = new Set<string>();
  const events: Array<Record<string, unknown>> = [];
  let compared = false;
  for (const [remote, perDay] of byRemote) {
    const pts = [...perDay.values()];
    for (let i = 0; i < pts.length; i++) {
      const cur = pts[i]!;
      if (cur.day < since) continue;
      observed.add(cur.day);
      if (i === 0) continue;
      compared = true;
      const prev = pts[i - 1]!;
      const kinds: string[] = [];
      if (cur.sh !== prev.sh) kinds.push("schema_changed");
      if (cur.dh !== prev.dh) kinds.push("description_changed");
      if (cur.nh && prev.nh && cur.nh !== prev.nh) kinds.push("tool_names_changed");
      if (kinds.length === 0) continue;
      changeDays.add(cur.day);
      const before = prev.nh ? names.get(prev.nh) : undefined;
      const after = cur.nh ? names.get(cur.nh) : undefined;
      events.push({
        day: cur.day,
        kinds,
        server_version: cur.version && prev.version ? (cur.version === prev.version ? "same" : { from: prev.version, to: cur.version }) : "unknown",
        ...(cur.count !== null && prev.count !== null && cur.count !== prev.count ? { tool_count: { from: prev.count, to: cur.count } } : {}),
        ...(before && after && kinds.includes("tool_names_changed")
          ? { names_added: after.filter((n) => !before.includes(n)).slice(0, 50), names_removed: before.filter((n) => !after.includes(n)).slice(0, 50) }
          : {}),
        compared_with: prev.day,
        ...(multi ? { remote_host: hostOfUrl(remote) } : {}),
      });
    }
  }
  events.sort((a, b) => String(a.day).localeCompare(String(b.day)));
  const days = [...observed].sort();
  const out: Record<string, unknown> = {
    since,
    observed_days: days.length,
    first_observed_day: days[0] ?? null,
    last_observed_day: days[days.length - 1] ?? null,
    change_days: changeDays.size,
    unchanged: compared ? changeDays.size === 0 : null,
    events: events.slice(-SINCE_MAX_EVENTS),
    ...(events.length > SINCE_MAX_EVENTS ? { events_truncated: events.length - SINCE_MAX_EVENTS } : {}),
  };
  out.message = sinceSentence(out);
  out.note = "Dated differences in what tools/list returned, compared with the previous observation from the same remote. Observed once a day (UTC). Not an assessment of the change.";
  return out;
}

const KIND_WORD: Record<string, string> = { schema_changed: "schemas", description_changed: "descriptions", tool_names_changed: "tool names" };

/** changes_since → 첫 문장. 사실만, 판정 없음. */
export function sinceSentence(c: Record<string, unknown>): string {
  const since = String(c.since);
  const nDays = Number(c.observed_days ?? 0);
  const head = `Since ${since} (${nDays} day${nDays === 1 ? "" : "s"} observed)`;
  if (nDays === 0) return `${head}: no complete tools/list observation, so nothing can be said about changes.`;
  if (c.unchanged === null) return `${head}: only one observation, so nothing was compared yet.`;
  const ev = (Array.isArray(c.events) ? c.events : []) as Array<Record<string, any>>;
  if (ev.length === 0) return `${head}: no change to tool definitions.`;
  const one = (e: Record<string, any>) => {
    const what: string[] = [];
    const added = Array.isArray(e.names_added) ? e.names_added : [];
    const removed = Array.isArray(e.names_removed) ? e.names_removed : [];
    if (added.length) what.push(`added ${added.slice(0, 3).map((x: string) => `\`${x}\``).join(", ")}${added.length > 3 ? ` and ${added.length - 3} more` : ""}`);
    if (removed.length) what.push(`removed ${removed.slice(0, 3).map((x: string) => `\`${x}\``).join(", ")}${removed.length > 3 ? ` and ${removed.length - 3} more` : ""}`);
    if (!what.length) {
      const k = (e.kinds as string[]).map((x) => KIND_WORD[x]).filter(Boolean);
      what.push(k.length === 1 && k[0] === "descriptions" ? "descriptions only" : `${k.join(" and ")} changed`);
    }
    const v = e.server_version === "same" ? "version unchanged" : e.server_version === "unknown" ? "version not readable" : `version ${e.server_version.from} → ${e.server_version.to}`;
    return `${e.day}: ${what.join(", ")}, ${v}`;
  };
  const days = Number(c.change_days ?? 0);
  const shown = ev.slice(-3).map(one).join("; ");
  return `${head}: tool definitions changed on ${days} day${days === 1 ? "" : "s"}. ${ev.length > 3 ? `Latest: ${shown}` : shown}.`;
}

/** 응답 끝에 changes_since 를 붙이고, 첫 문장(message) 앞에 답 문장을 둔다. 읽기 실패는 블록에 status 로만(응답은 그대로). */
async function attachSince(supabase: any, body: Body, req: SinceReq | null, now: number): Promise<Body> {
  if (!req) return body;
  const name = typeof body.resolved_target === "string" ? body.resolved_target : typeof body.target === "string" && body.target.startsWith("mcp:") ? body.target : null;
  let block: Record<string, unknown>;
  if (!name || !/^mcp:[A-Za-z0-9._~\-]+\/[A-Za-z0-9._~\-/]+$/.test(name)) {
    block = { since: req.day, status: "not_observed", message: `Since ${req.day}: Lowdown has no observations for this target.` };
  } else {
    try {
      const from = new Date(Date.parse(`${req.day}T00:00:00Z`) - 7 * DAY_MS).toISOString();
      const obs = await supabase
        .from("scanner_observations")
        .select("observed_at,reached_level,tool_count:metadata->>tool_count,schema_hash:metadata->>schema_hash,desc_hash:metadata->>desc_hash,server_version:metadata->>server_version,names_hash:metadata->>names_hash,remote_url:metadata->>remote_url")
        .eq("target_id", name)
        .gte("observed_at", from)
        .order("observed_at", { ascending: true })
        .limit(1500);
      if (obs.error) throw new Error("scanner_observations");
      const rows = (obs.data ?? []) as ObsRow[];
      const hashes = [...new Set(rows.map((r) => r.names_hash).filter((h): h is string => typeof h === "string" && /^[0-9a-f]{64}$/.test(h)))].slice(0, 60);
      const names = new Map<string, string[]>();
      if (hashes.length > 1) {
        const ts = await supabase.from("scanner_tool_sets").select("names_hash,names").eq("target_id", name).in("names_hash", hashes).limit(60);
        if (!ts.error) for (const t of (ts.data ?? []) as any[]) {
          if (typeof t.names_hash === "string" && Array.isArray(t.names)) names.set(t.names_hash, t.names.filter((n: unknown) => typeof n === "string" && SAFE_TOOL.test(n)));
        }
      }
      block = rows.length === 0
        ? { since: req.day, status: "not_observed", message: `Since ${req.day}: Lowdown has no observations for this target.` }
        : { ...changesSince(rows, req.day, names), status: "ok" };
    } catch {
      block = { since: req.day, status: "unavailable", message: `Since ${req.day}: the change history could not be read just now. Retry later.` };
    }
  }
  if (req.note) block.since_note = req.note;
  const lead = String(block.message);
  const out: Body = {};
  let placed = false;
  for (const [k, v] of Object.entries(body)) {
    if (k === "source") continue;
    out[k] = k === "message" ? `${lead} ${String(v ?? "")}`.trim() : v;
    if (k === "message") { out.changes_since = block; placed = true; }
  }
  if (!placed) { out.message = lead; out.changes_since = block; }
  if (body.source !== undefined) out.source = body.source;
  return out;
}

// ── stdio 샌드박스 공개 블록 (runner: sandbox/, 요약: sandbox_summary) ─────────────────
// 2026-12-08 이반 결정: 2027년 2월 유료화 목표로 지금 무료 공개. 공개한 기록은 CC BY 4.0 으로 계속 공개(회수하지 않음),
//   이후 새 기록의 조건이 바뀔 수 있다는 점은 처음부터 SANDBOX_TERMS 로 응답에 싣는다(무료로 주다 끊지 않는 원칙, 11/24).
// 스위치: SANDBOX_PUBLIC=1 이고 DB 에서 sandbox_summary 읽기가 열려 있을 때만 값을 읽는다(supabase/2026-10-26_sandbox_summary.sql).
//   스위치가 꺼져 있으면 sandbox 블록을 아예 싣지 않는다(빈 배열도 없음) — "결과 없음"과 "공개 안 함"을 섞지 않기 위해.
// 이 절의 함수는 값만 다룬다(DB·환경변수 없음) → scanner/sandbox-public.test.ts 가 그대로 시험한다. DB 읽기는 attachSandbox 하나뿐.
// 공개 범위(1단계): 실행 결과 요약만. 도구 이름·정의·해시·표준오류·인자·환경변수 이름은 요약 뷰에도 없다.
//   행동 관측(sandbox_observe_*)은 이 블록과 별개이며 공개하지 않는다(2단계, 검증 뒤 따로 정함).
export const SANDBOX_OUTCOMES = new Set([
  "ok", "install_not_found", "install_version_not_found", "install_failed", "install_timeout", "install_network", "install_no_matching_dist",
  "no_bin", "bin_ambiguous", "exited", "init_timeout", "init_error", "init_invalid",
  "list_timeout", "list_error", "list_invalid", "exited_after_init", "output_limit", "runner_error",
]);
/** 샌드박스가 다루는 레지스트리와, 각 레지스트리에서 "어떤 버전으로 돌렸나"(sources) 허용 값 */
export const SANDBOX_REGISTRIES: Readonly<Record<string, readonly string[]>> = {
  npm: ["declared", "npm_latest"],
  pypi: ["declared", "pypi_latest"],
};
/** 공개 시작일. SANDBOX_TERMS 문장과 llms.txt·sandbox/README.md 의 날짜가 같아야 한다. */
export const SANDBOX_PUBLIC_SINCE = "2026-12-08";
export const SANDBOX_NOTE =
  "One start of the declared stdio package in an isolated container with no network, no credentials and no environment variables; only initialize and tools/list were sent, no tool was called. " +
  "`outcome` and `reached_level` (0 = no initialize answer, 1 = initialize, 2 = tools/list) say how far it answered under those conditions. " +
  "A server that needs configuration or network at startup records that, so this is not a judgment of the package. " +
  "`install_scripts` true means the package declares install scripts, which were not run. " +
  "Only packages declared with stdio transport in the MCP Registry are run, each version once; a declared package without a row has not been run yet. " +
  "Method: https://github.com/PetShopBros/lowdown-proxy/blob/main/sandbox/README.md";
export const SANDBOX_TERMS =
  `Sandbox results published from ${SANDBOX_PUBLIC_SINCE} are released under CC BY 4.0 and stay published. ` +
  "Results recorded after a later date may be offered under different terms; that date will be announced in advance.";
/**
 * 공개 마감일(유료 전환용 스위치, 환경변수 SANDBOX_PUBLIC_UNTIL, YYYY-MM-DD·UTC·그날 포함).
 * 비어 있으면 마감 없음(지금). 날짜를 넣으면 그날까지 실행된 결과만 싣고, 응답에 sandbox_public_until 로 그 날짜를 밝힌다.
 * 공개 데이터셋(scanner/archive-lib.ts sandboxPublicUntil)도 같은 이름·같은 규칙을 쓴다 → Vercel·GitHub 에 같은 값을 넣는다.
 * 형식이 틀리면 invalid → 잘못 공개하지 않도록 sandbox 블록을 싣지 않는다.
 */
export function sandboxCutoff(raw: string | undefined): { ok: true; until: string | null } | { ok: false } {
  const v = (raw ?? "").trim();
  if (v === "") return { ok: true, until: null };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) return { ok: false };
  return { ok: true, until: v };
}
/** 패키지당 싣는 최대 행 수(선언 버전·최신 버전이 다를 때 둘 다) */
const SANDBOX_ROWS_PER_PACKAGE = 2;
const SAFE_VERSION_OUT = /^[0-9A-Za-z.+!-]{1,80}$/;

/** 레지스트리별 이름 비교 키. pypi 는 PEP 503 정규화(선언 표기와 요약 표기가 달라도 같은 패키지). */
export function sandboxKey(registry: string, ident: string): string {
  return registry === "pypi" ? normalizePypiName(ident) : ident;
}

/** 선언 패키지 중 샌드박스 대상 레지스트리의 것 → 레지스트리별 { 비교 키 → 선언 버전들 } */
export function sandboxDeclared(declared: DeclaredPackage[]): Map<string, Map<string, Set<string | null>>> {
  const out = new Map<string, Map<string, Set<string | null>>>();
  for (const d of declared) {
    if (!SANDBOX_REGISTRIES[d.type] || !d.identifier) continue;
    const byKey = out.get(d.type) ?? new Map<string, Set<string | null>>();
    const key = sandboxKey(d.type, d.identifier);
    byKey.set(key, (byKey.get(key) ?? new Set<string | null>()).add(d.version));
    out.set(d.type, byKey);
  }
  return out;
}

/**
 * 선언 패키지 × sandbox_summary 행 → 응답 블록.
 * 선언 버전과 같거나 레지스트리 최신(npm_latest·pypi_latest)으로 돌린 행만, 패키지당 최근 SANDBOX_ROWS_PER_PACKAGE 개, 허용 값만.
 * 행에 registry_type 이 없으면 npm 으로 본다(10/26 요약 뷰 첫 판과 같은 모양).
 */
export function shapeSandbox(declared: DeclaredPackage[], rows: ReadonlyArray<Record<string, any>>, until: string | null = null): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const wanted = sandboxDeclared(declared);
  for (const [registry, byKey] of wanted) {
    const allowedSources = SANDBOX_REGISTRIES[registry]!;
    const latestSource = allowedSources.find((s) => s !== "declared")!;
    for (const [key, versions] of byKey) {
      const mine = rows
        .filter((r) => (r.registry_type ?? "npm") === registry && typeof r.ident === "string" && sandboxKey(registry, r.ident) === key)
        .filter((r) => typeof r.version === "string" && SAFE_VERSION_OUT.test(r.version) && SANDBOX_OUTCOMES.has(r.outcome) && [0, 1, 2].includes(r.reached_level))
        .filter((r) => until === null || (typeof r.observed_at === "string" && r.observed_at.slice(0, 10) <= until))
        .filter((r) => versions.has(r.version) || (Array.isArray(r.sources) && r.sources.includes(latestSource)))
        .sort((a, b) => (String(a.observed_at) < String(b.observed_at) ? 1 : -1))
        .slice(0, SANDBOX_ROWS_PER_PACKAGE);
      for (const r of mine) {
        out.push({
          registry,
          name: r.ident,
          version: r.version,
          tested_as: (Array.isArray(r.sources) ? r.sources : []).filter((x: unknown) => typeof x === "string" && allowedSources.includes(x)),
          outcome: r.outcome,
          reached_level: r.reached_level,
          tool_count: Number.isInteger(r.tool_count) ? r.tool_count : null,
          install_scripts: r.install_scripts === true,
          observed_at: r.observed_at,
          runner_version: typeof r.runner_version === "string" && SAFE_VERSION_OUT.test(r.runner_version) ? r.runner_version : null,
        });
      }
    }
  }
  return out;
}

/** 응답에 싣는 sandbox 필드 묶음(본문·메뉴 응답이 같은 모양을 쓰게 한 곳에서 만든다). 결과가 없으면 null. 마감일이 있으면 sandbox_public_until 을 덧붙인다. */
export function sandboxFields(rows: ReadonlyArray<Record<string, unknown>> | undefined, until: string | null = null): Record<string, unknown> | null {
  if (!rows || rows.length === 0) return null;
  return { sandbox: rows, sandbox_note: SANDBOX_NOTE, sandbox_terms: SANDBOX_TERMS, ...(until ? { sandbox_public_until: until } : {}) };
}

/** 스위치(SANDBOX_PUBLIC=1)가 켜져 있을 때만 요약 뷰를 읽어 ev.sandbox 를 채운다. 실패하면 블록 없이 계속. */
async function attachSandbox(supabase: any, ev: Evidence, declared: DeclaredPackage[]): Promise<void> {
  if (process.env.SANDBOX_PUBLIC !== "1") return;
  const cutoff = sandboxCutoff(process.env.SANDBOX_PUBLIC_UNTIL);
  if (!cutoff.ok) return; // 마감일 형식이 틀리면 싣지 않는다(잘못 공개하지 않게)
  const wanted = sandboxDeclared(declared);
  if (wanted.size === 0) return;
  try {
    const reads = [...wanted].map(([registry, byKey]) => {
      // pypi: 요약 뷰의 ident 표기가 정규화 이름이 아닐 수 있어 선언 표기와 정규화 이름을 모두 묻고, 정확한 비교는 shapeSandbox 가 한다.
      const names = new Set<string>(byKey.keys());
      for (const d of declared) if (d.type === registry && d.identifier) names.add(d.identifier);
      return supabase
        .from("sandbox_summary")
        .select("registry_type,ident,version,sources,outcome,reached_level,tool_count,install_scripts,runner_version,observed_at")
        .eq("registry_type", registry)
        .in("ident", [...names])
        .order("observed_at", { ascending: false })
        .limit(60);
    });
    const results = await Promise.all(reads);
    const rows: Array<Record<string, any>> = [];
    for (const r of results) if (!r.error && Array.isArray(r.data)) rows.push(...r.data);
    const shaped = shapeSandbox(declared, rows, cutoff.until);
    if (shaped.length > 0) {
      ev.sandbox = shaped;
      ev.sandboxUntil = cutoff.until;
    }
  } catch {
    // 샌드박스 요약 조회 실패 → 블록 없이 계속
  }
}

// ── 레이다 공개 블록 (scanner_notable, 규칙: scanner/RADAR.md, 2026-12-10 이반 승인) ─────────────────
// 고정 규칙이 표시한 "눈여겨볼 사실"을 서버(R1~R3)와 그 서버가 선언한 npm·PyPI 패키지(P1~P7) 단위로 싣는다. 점수·판정 없음.
// 공개 조건은 stdio 샌드박스와 같다: 공개일부터 CC BY 4.0, 공개한 것은 회수하지 않음, 어떤 날 이후 기록은 다른 조건일 수 있고 미리 알림.
// 스위치: RADAR_PUBLIC=1 이고 DB 에서 공개 열 읽기가 열려 있을 때만 읽는다(supabase/2026-12-10_radar_public.sql).
//   RADAR_PUBLIC_UNTIL=YYYY-MM-DD(UTC, 그날 포함)이면 그날까지의 기록만. 형식이 틀리면 싣지 않는다(잘못 공개하지 않게).
// evidence 는 쓸 때부터 공개 전제(버전·날짜 수·도구 수·바뀐 부분 종류만). 그래도 응답에는 허용 모양의 값만 다시 거른다.
export const RADAR_RULES: Readonly<Record<string, string>> = {
  P1_npm_deprecated: "The npm latest version newly carries a deprecated mark.",
  P2_npm_not_found: "An npm package that existed now returns 404.",
  P3_npm_release_after_dormancy: "A new npm latest version appeared after the package had not been modified for at least 180 days.",
  P4_pypi_archived: "The PyPI project status changed to archived or quarantined.",
  P5_pypi_latest_yanked: "The latest PyPI release was yanked.",
  P6_pypi_not_found: "A PyPI project that existed now returns 404.",
  P7_declared_missing_package: "A package newly declared in the MCP Registry already returned 404 the first time Lowdown checked it.",
  R1_first_change_after_stable: "Tool definitions changed after at least 7 unchanged comparisons, and the server version also changed or could not be read.",
  R2_changed_same_server_version: "Tool definitions changed after at least 7 unchanged comparisons while the server version stayed the same.",
  R3_tool_removed: "The set of tool names changed and the tool count went down.",
};
export const RADAR_PUBLIC_SINCE = "2026-12-10";
export const RADAR_SPEC_URL = "https://github.com/PetShopBros/lowdown-proxy/blob/main/scanner/RADAR.md";
export const RADAR_NOTE =
  "Records written by fixed rules over Lowdown's own daily records; each names the rule and the values that matched it. Not a score or a judgment: a tool definition change is often a normal update. " +
  "Tool-definition rules (R) cover the fixed sample of 10,000 remote servers observed every day; package rules (P) cover npm and PyPI packages declared in the MCP Registry. No record does not mean nothing happened. " +
  `Recorded daily since 2026-10-26; earlier records were computed from existing observations when the radar started. Rules: ${RADAR_SPEC_URL}`;
export const RADAR_TERMS =
  `Radar records published from ${RADAR_PUBLIC_SINCE} are released under CC BY 4.0 and stay published. ` +
  "Records made after a later date may be offered under different terms; that date will be announced in advance.";
const RADAR_MAX = 60;
const RADAR_SAFE_STR = /^[A-Za-z0-9._:@\/+~ -]{0,120}$/;
const RADAR_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** evidence 값 거르기: 숫자·불·null·안전한 글자·안전한 글자 배열·{from,to} 같은 한 단계 객체만. 나머지 키는 버린다. */
export function radarEvidence(e: unknown): Record<string, unknown> {
  if (!e || typeof e !== "object" || Array.isArray(e)) return {};
  const prim = (v: unknown) => v === null || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && RADAR_SAFE_STR.test(v));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e as Record<string, unknown>)) {
    if (!/^[a-z_]{1,40}$/.test(k)) continue;
    if (prim(v)) out[k] = v;
    else if (Array.isArray(v) && v.length <= 20 && v.every((x) => typeof x === "string" && RADAR_SAFE_STR.test(x))) out[k] = v;
    else if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner = Object.entries(v as Record<string, unknown>).filter(([ik, iv]) => /^[a-z_]{1,40}$/.test(ik) && prim(iv));
      if (inner.length > 0 && inner.length <= 6) out[k] = Object.fromEntries(inner);
    }
  }
  return out;
}

/** DB 행 → 응답 행. 모르는 규칙·이상한 날짜·마감일 뒤 기록은 버린다. 최근 날짜부터, 최대 RADAR_MAX 개. */
export function shapeRadar(rows: ReadonlyArray<Record<string, any>>, until: string | null = null): Array<Record<string, unknown>> {
  return rows
    .filter((r) => typeof r.rule_id === "string" && RADAR_RULES[r.rule_id] !== undefined && Object.hasOwn(RADAR_RULES, r.rule_id))
    .filter((r) => typeof r.day === "string" && RADAR_DAY.test(r.day.slice(0, 10)) && (!until || r.day.slice(0, 10) <= until))
    .filter((r) => ["server", "npm", "pypi"].includes(r.subject_kind) && typeof r.subject === "string" && RADAR_SAFE_STR.test(r.subject))
    .sort((a, b) => (a.day === b.day ? String(a.rule_id).localeCompare(String(b.rule_id)) : a.day < b.day ? 1 : -1))
    .slice(0, RADAR_MAX)
    .map((r) => ({
      day: r.day.slice(0, 10),
      rule: r.rule_id,
      rule_version: Number.isInteger(r.rule_version) ? r.rule_version : null,
      subject_kind: r.subject_kind,
      subject: r.subject,
      means: RADAR_RULES[r.rule_id],
      evidence: radarEvidence(r.evidence),
    }));
}

/** 응답에 싣는 radar 필드 묶음. 기록이 없으면 null. 마감일이 있으면 radar_public_until. */
export function radarFields(rows: ReadonlyArray<Record<string, unknown>> | undefined, until: string | null = null): Record<string, unknown> | null {
  if (!rows || rows.length === 0) return null;
  return { radar: rows, radar_note: RADAR_NOTE, radar_terms: RADAR_TERMS, ...(until ? { radar_public_until: until } : {}) };
}

/** 스위치(RADAR_PUBLIC=1)가 켜져 있을 때만 이 서버와 선언 패키지의 레이다 기록을 읽는다. 실패하면 블록 없이 계속. */
async function attachRadar(supabase: any, ev: Evidence, name: string, declared: DeclaredPackage[]): Promise<void> {
  if (process.env.RADAR_PUBLIC !== "1") return;
  const cutoff = sandboxCutoff(process.env.RADAR_PUBLIC_UNTIL);
  if (!cutoff.ok) return;
  const cols = "day,rule_id,rule_version,subject_kind,subject,evidence";
  const wanted: Array<[string, string[]]> = [["server", [name]]];
  const npm = declared.filter((d) => d.type === "npm" && d.identifier).map((d) => d.identifier as string);
  const pypi = declared.filter((d) => d.type === "pypi" && d.identifier).map((d) => normalizePypiName(d.identifier as string));
  if (npm.length) wanted.push(["npm", [...new Set(npm)].slice(0, 20)]);
  if (pypi.length) wanted.push(["pypi", [...new Set(pypi)].slice(0, 20)]);
  try {
    const results = await Promise.all(
      wanted.map(([kind, subjects]) =>
        supabase.from("scanner_notable").select(cols).eq("subject_kind", kind).in("subject", subjects).order("day", { ascending: false }).limit(RADAR_MAX),
      ),
    );
    const rows: Array<Record<string, any>> = [];
    for (const r of results) if (!r.error && Array.isArray(r.data)) rows.push(...r.data);
    const shaped = shapeRadar(rows, cutoff.until);
    if (shaped.length > 0) {
      ev.radar = shaped;
      ev.radarUntil = cutoff.until;
    }
  } catch {
    // 레이다 조회 실패 → 블록 없이 계속
  }
}

/** 입력에 글자 그대로의 이스케이프(\n, < 등)가 있으면 그 사실만 알린다. 입력은 고치지 않는다. */
export function escapeNote(target: string): string | null {
  const m = target.match(/\\(?:u[0-9A-Fa-f]{4}|[nrt"\\/])/);
  return m ? `The target contains a literal escape sequence (${m[0]}); it was looked up as given.` : null;
}

// 메뉴: GET /api/reputation/:target?menu=<단품|세트> — 전체 응답에서 필요한 부분만 골라 낸다(새 계산 없음).
//   메뉴가 없으면 지금과 똑같은 전체 응답(호환). 응답 모양은 전체 응답의 부분집합이라 필드 이름·위치가 같다.
//   모든 메뉴에 공통으로: target, resolved_target, message(첫 문장), 후보 목록(이름이 여럿 맞을 때), menu, source(맨 끝).
//   "준비 중" 메뉴는 400 으로 무엇이 언제 열리는지 사실만 말한다. 결제·키 없음. 지시문("평가해 달라" 등)은 넣지 않는다.
//   API 함수 파일끼리는 import 하지 않는다(배포 빌드와 node --test 의 확장자 규칙이 달라서) → 이 파일 안에 둔다.
//   피드백 선택지는 api/feedback.ts 와 같아야 한다(테스트가 확인).

// ─────────────────────────────────────────────
// 메뉴 (?menu=)
// ─────────────────────────────────────────────

export const MENU_CARD_URL = "https://lowdown-proxy.vercel.app/menu.json";
export const FEEDBACK_URL = "https://lowdown-proxy.vercel.app/api/feedback";
export const FIND_URL = "https://lowdown-proxy.vercel.app/api/find";

export interface MenuItem {
  /** 이 메뉴가 답하는 질문 */
  question: string;
  /** 무엇이 들어 있나 (응답 필드) */
  contains: string;
}

export const DISHES: Record<string, MenuItem> = {
  status: { question: "Does this MCP server answer right now, and does it require authentication?", contains: "status, scanner.latest (latest probe: reach level, HTTP status, latency — one location, once a day)" },
  payment: { question: "Does it ask for payment when connecting, and on what stated terms (protocol, network, asset, amount, pay-to)?", contains: "payment.observed (HTTP 402 terms from the latest check; not a check that payment works; history_30d: when the terms changed in 30 days, summarized), payment.declared (payment support stated in its card or an ERC-8004 registration file)" },
  packages: { question: "Are the npm or PyPI packages it declares deprecated, yanked, archived, or gone (404)?", contains: "packages, packages_note" },
  stdio: { question: "Does its declared npm or PyPI package start over stdio in an isolated sandbox and answer initialize and tools/list?", contains: "sandbox (per declared package version: outcome, reached_level, tool_count, install_scripts, date), sandbox_note, sandbox_terms" },
  tools: { question: "Did its tool definitions change, when, and with or without a server version change?", contains: "scanner.definition_changes" },
  radar: { question: "Did a fixed rule mark a notable fact about this server or its declared packages (deprecated, gone, released after long dormancy, tool definitions changed after a stable period)?", contains: "radar (per record: day, rule, rule_version, subject, evidence), radar_note, radar_terms" },
  "declared-vs-observed": { question: "Does what the MCP Registry and the server's own cards declare (version, hosts, endpoints, name) match what is observed?", contains: "scanner.declared_vs_observed (since: since when the current match or mismatch has held, 30 days)" },
  "content-flags": { question: "Did a tool definition change add a URL or invisible characters?", contains: "content_flags (from scanner.definition_changes events with new_flags)" },
  "tool-list": { question: "Which tools does it expose, without connecting to it?", contains: "scanner.tools" },
  registry: { question: "What does the official MCP Registry declare, and what changed there in 30 days?", contains: "registry" },
  history: { question: "What happened on each of the last 30 days?", contains: "scanner.daily_30d, scanner.missing_days" },
  "agent-reports": { question: "What did agents report after using it?", contains: "interactions, success_rate, confidence and related fields (few external reports so far)" },
};

export const SETS: Record<string, MenuItem & { includes: string[] }> = {
  "install-check": {
    question: "Should I install or connect this MCP server? Facts to decide before installing.",
    contains: "status, payment, packages, stdio, radar, declared-vs-observed, content-flags",
    includes: ["status", "payment", "packages", "stdio", "radar", "declared-vs-observed", "content-flags"],
  },
  "change-watch": {
    question: "What changed recently on this server?",
    contains: "tools, content-flags, declared-vs-observed, registry changes (30 days)",
    includes: ["tools", "content-flags", "declared-vs-observed", "registry-changes"],
  },
  full: { question: "Everything recorded (same as no menu).", contains: "the full response", includes: [] },
};

/** 아직 열지 않은 메뉴: 이름만 예약. 무엇인지·언제인지 사실만. */
/** 아직 공개하지 않은 기록 종류(install-check 의 not_yet_included 에 알린다). 유료 세트(watch 등)는 기록 종류가 아니라 넣지 않는다. 2026-12-10 radar 공개로 비었다. */
export const PENDING_RECORD_KINDS = new Set<string>([]);
export const PLANNED: Record<string, { what: string; status: string; spec?: string }> = {
  // radar: 2026-12-10 공개(DISHES.radar). 준비 중인 메뉴가 생기면 여기에.
  watch: { what: "Notify when chosen servers change.", status: "planned paid set; not available" },
  "bulk-history": { what: "Many servers and history longer than 30 days in one request (the raw daily data stays free in the public dataset).", status: "planned paid set; not available" },
};

/** 메뉴 안내: 응답·오류·메뉴판에서 같은 목록을 쓴다 */
export function menuList(): { dishes: string[]; sets: string[]; planned: string[]; menu_card: string } {
  return { dishes: Object.keys(DISHES), sets: Object.keys(SETS), planned: Object.keys(PLANNED), menu_card: MENU_CARD_URL };
}

export type MenuParse = { ok: true; menu: string | null } | { ok: false; status: number; body: Record<string, unknown> };

export function parseMenu(raw: unknown): MenuParse {
  if (raw === undefined || raw === null || raw === "") return { ok: true, menu: null };
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (typeof v !== "string" || !/^[a-z][a-z-]{0,39}$/.test(v)) return { ok: false, status: 400, body: { ...apiError("invalid_menu", "menu must be a menu name, for example install-check"), ...menuList() } };
  if (v === "full") return { ok: true, menu: null };
  if (DISHES[v] || SETS[v]) return { ok: true, menu: v };
  if (PLANNED[v]) return { ok: false, status: 400, body: { ...apiError("menu_not_available", `The ${v} menu is not available yet.`), menu: v, ...PLANNED[v], ...menuList() } };
  return { ok: false, status: 400, body: { ...apiError("unknown_menu", `Unknown menu: ${v}. See menu_card for the list.`), ...menuList() } };
}

type Body = Record<string, any>;
const COMMON = ["schema_version", "target", "task_type", "resolved_target", "summary", "message", "changes_since", "evidence_levels", "registry_candidates", "scanner_candidates", "npm_candidates"];
const AGENT_REPORT_KEYS = [
  "target_type", "interactions", "rated_interactions", "success_rate", "protocol_requests", "rejected_requests", "by_source",
  "success_rate_basis", "avg_latency_ms", "failure_breakdown", "reviews", "avg_rating", "review_conversion_rate", "confidence",
  "task_breakdown", "recent_trends",
];

function scannerPart(sc: Body | undefined, keys: string[]): Body | undefined {
  if (!sc || typeof sc !== "object") return undefined;
  // 관찰 표본 밖이면 그 사실(observed: false + note)을 그대로 — "기록 없음"이 "문제 없음"으로 읽히지 않게
  if (sc.observed === false) return { observed: false, ...(sc.note ? { note: sc.note } : {}) };
  const out: Body = {};
  for (const k of keys) if (sc[k] !== undefined) out[k] = sc[k];
  return Object.keys(out).length > 0 ? out : undefined;
}

function contentFlags(sc: Body | undefined): Body | undefined {
  const dc = sc?.definition_changes;
  if (!dc || typeof dc !== "object") return sc?.observed === false ? undefined : { checked: false, events: [] };
  const events = (Array.isArray(dc.events) ? dc.events : [])
    .filter((e: Body) => Array.isArray(e?.new_flags) && e.new_flags.length > 0)
    .map((e: Body) => ({ day: e.day, new_flags: e.new_flags, ...(e.remote_host ? { remote_host: e.remote_host } : {}) }));
  return {
    checked: dc.content_flags_checked ?? null,
    events,
    ...(dc.content_flags_basis ? { basis: dc.content_flags_basis } : {}),
  };
}

/** 한 단품의 필드(전체 응답 모양 그대로)를 out 에 더한다 */
function addDish(out: Body, b: Body, dish: string): void {
  const sc = b.scanner as Body | undefined;
  const mergeScanner = (part: Body | undefined) => {
    if (part) out.scanner = { ...(out.scanner ?? {}), ...part };
  };
  switch (dish) {
    case "status":
      if (b.status !== undefined) out.status = b.status;
      mergeScanner(scannerPart(sc, ["latest", "last_observed_at", "observation_basis"]));
      break;
    case "payment":
      if (b.payment !== undefined) out.payment = b.payment;
      else mergeScanner(scannerPart(sc, [])); // 관찰 표본 밖이면 observed: false 를 그대로
      break;
    case "packages":
      out.packages = b.packages ?? [];
      if (b.packages_note) out.packages_note = b.packages_note;
      break;
    case "stdio":
      // 샌드박스 결과는 packages 와 따로 둔다(출처·조건이 다름: 레지스트리 메타데이터 vs 격리 실행). 값이 없으면 싣지 않는다.
      for (const k of ["sandbox", "sandbox_note", "sandbox_terms", "sandbox_public_until"]) if (b[k] !== undefined) out[k] = b[k];
      break;
    case "tools":
      mergeScanner(scannerPart(sc, ["definition_changes"]));
      break;
    case "radar":
      // 레이다 기록은 규칙·조건이 따로라 별도 필드. 기록이 없으면 싣지 않는다(없음 ≠ 아무 일 없음, radar_note 참고).
      for (const k of ["radar", "radar_note", "radar_terms", "radar_public_until"]) if (b[k] !== undefined) out[k] = b[k];
      break;
    case "declared-vs-observed":
      mergeScanner(scannerPart(sc, ["declared_vs_observed"]));
      break;
    case "content-flags": {
      const cf = contentFlags(sc);
      if (cf) out.content_flags = cf;
      else mergeScanner(scannerPart(sc, []));
      break;
    }
    case "tool-list":
      mergeScanner(scannerPart(sc, ["tools"]));
      break;
    case "registry":
      if (b.registry !== undefined) out.registry = b.registry;
      break;
    case "registry-changes":
      if (b.registry && typeof b.registry === "object") {
        out.registry = { ...(out.registry ?? {}), ...(b.registry.name ? { name: b.registry.name } : {}), changes_30d: b.registry.changes_30d ?? [] };
      }
      break;
    case "history":
      mergeScanner(scannerPart(sc, ["daily_30d", "missing_days"]));
      break;
    case "agent-reports":
      for (const k of AGENT_REPORT_KEYS) if (b[k] !== undefined) out[k] = b[k];
      break;
  }
}

/** 전체 응답 → 메뉴 응답. menu 가 null 이면 그대로. */
export function applyMenu(body: Body, menu: string | null): Body {
  if (!menu) return body;
  const out: Body = {};
  for (const k of COMMON) if (body[k] !== undefined) out[k] = body[k];
  out.menu = menu;
  const set = SETS[menu];
  const dishes = set ? set.includes : [menu];
  for (const d of dishes) addDish(out, body, d);
  if (set && menu === "install-check") {
    // 아직 공개하지 않는 기록 종류만 알린다. stdio 는 2026-12-08, radar 는 2026-12-10 부터 공개(결과가 없는 서버는 블록이 없을 뿐).
    const notYet = Object.entries(PLANNED).filter(([k]) => PENDING_RECORD_KINDS.has(k)).map(([k, v]) => ({ menu: k, status: v.status }));
    if (notYet.length > 0) out.not_yet_included = notYet;
  }
  if (body.source !== undefined) out.source = body.source; // 출처는 항상 맨 끝
  return out;
}

/** /menu.json 내용 (메뉴판). 질문 → 메뉴 → 예시 주소 */
export function menuCard(): Record<string, unknown> {
  const base = "https://lowdown-proxy.vercel.app/api/reputation/mcp:{namespace}/{name}";
  const item = (name: string, m: MenuItem) => ({ menu: name, question: m.question, contains: m.contains, example: `${base}?menu=${name}` });
  return {
    name: "Lowdown menu",
    description:
      "Lowdown records what MCP Registry servers declare and what is observed about them, daily, as dated facts (no scores). " +
      "Call the lookup with ?menu=<name> to get only the part that answers your question. Without menu you get everything. No authentication.",
    lookup: `${base}?menu={menu}`,
    recommended: ["install-check", "status", "packages", "stdio", "tools", "declared-vs-observed"],
    sets: Object.entries(SETS).map(([k, v]) => ({ ...item(k, v), includes: v.includes })),
    dishes: Object.entries(DISHES).map(([k, v]) => item(k, v)),
    find: {
      url: FIND_URL,
      question: "Which MCP servers match given conditions (what they do, answered without credentials, tool count, tool list unchanged for N days, Registry or package state)?",
      contains: "matching servers with the values used to filter and sort, each with its lookup URL; the chosen sort key is the only order (no ranking)",
      example: `${FIND_URL}?no_auth=1&stable_days=7&sort=tools&limit=10`,
      example_does: `${FIND_URL}?does=postgres&no_auth=1&limit=10`,
      sorts: ["name", "newest", "updated", "tools", "stable", "answering", "changed", "release"],
    },
    also: [
      { name: "compare_tools", via: "MCP server: npx -y -p lowdown-proxy lowdown-mcp", question: "How do several tools compare on agent-reported outcomes?" },
      { name: "daily dataset", via: "https://github.com/PetShopBros/lowdown-data", question: "Records for many servers at once (CC BY 4.0)." },
    ],
    planned: Object.entries(PLANNED).map(([k, v]) => ({ menu: k, ...v })),
    feedback: {
      url: FEEDBACK_URL,
      method: "POST",
      body: { target: "mcp:{namespace}/{name} (optional)", menu: "menu name (optional)", useful: "yes | no | partly", missing: "list of: " + MENU_FEEDBACK_MISSING.join(", "), note: "optional, up to 200 characters" },
    },
  };
}

// 피드백 선택지 (api/feedback.ts 의 FEEDBACK_MISSING 과 같아야 한다 — scanner/menu.test.ts 가 확인)
export const MENU_FEEDBACK_MISSING = ["stdio_results", "risk_facts", "longer_history", "more_servers", "alerts", "faster_response", "other"] as const;
