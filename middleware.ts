import { next, waitUntil } from "@vercel/functions";

// 캐시 앞에서 모든 요청을 센다 (2026-10-30, supabase/2026-10-30_edge_hits.sql).
// 배경: api/* 응답을 CDN 캐시(6시간)로 받으면 캐시 적중은 함수가 돌지 않아 discovery_hits·reputation_lookups 에 안 남는다.
//   Routing Middleware 는 CDN 캐시 전에 매 요청 실행되므로 여기서 경로·User-Agent 를 1줄씩 edge_hits 에 남겨 수집기 건수 추이를 잇는다.
// 기록은 waitUntil 로 응답 뒤에 쓴다(응답을 늦추지 않음). 실패해도 요청은 그대로 통과한다. IP 는 저장하지 않는다.
// 서버 페이지(api/page.ts)·원격 MCP(api/mcp.ts)가 안에서 부르는 API 호출(ref=page, ref=mcp)은 세지 않는다 → 방문·호출 1건이 2건으로 잡히지 않게.
// 봇 분류(bot_kind·bot_name)는 DB 트리거가 classify_user_agent() 로 붙인다.

export const config = {
  matcher: [
    "/",
    "/connect", // 2026-12-29: 첫 화면에서 나눈 안내 페이지(api/face.ts)
    "/operators",
    "/data",
    "/status",
    "/servers",
    "/servers/:path*",
    "/search", // 2026-11-27: 사람용 검색(api/page.ts kind=search). 검색어는 경로의 ?q= 로 남는다(/api/find 와 같은 수준)
    "/check", // 2026-12-03: 여러 서버 한 번에 점검(api/page.ts kind=check). 이름 목록은 경로의 ?s= 로 남는다(이름만, 설정값 없음)
    "/sitemap.xml",
    "/sitemaps/:path*",
    "/llms.txt",
    "/openapi.json",
    "/menu.json",
    "/status.json",
    "/agents",
    "/agents/:path*",
    "/agents.json",
    "/robots.txt",
    "/api/reputation/:path*",
    "/api/find",
    "/mcp",
    "/mcp/server-card", // 2026-11-05: 서버 카드(SEP-2127). /.well-known/ai-catalog.json 은 아래 /.well-known/:path* 에 포함
    "/.well-known/:path*", // 2026-11-05: 에이전트 명함(agent-card.json·mcp/server-card.json 등) 요청. 파일이 없어 404 여도 요청은 남는다
    "/privacy",
    "/terms",
  ],
};

export default function middleware(request: Request) {
  const url = new URL(request.url);
  const ref = url.searchParams.get("ref");
  if (ref !== "page" && ref !== "mcp") {
    const base = process.env.LOWDOWN_SUPABASE_URL;
    const key = process.env.LOWDOWN_SUPABASE_KEY;
    if (base && key) {
      waitUntil(
        fetch(`${base}/rest/v1/edge_hits`, {
          method: "POST",
          headers: {
            apikey: key,
            Authorization: `Bearer ${key}`,
            "Content-Type": "application/json",
            Prefer: "return=minimal",
          },
          body: JSON.stringify({
            path: (url.pathname + url.search).slice(0, 500),
            method: request.method,
            user_agent: request.headers.get("user-agent")?.slice(0, 300) ?? null,
            referer: request.headers.get("referer")?.slice(0, 300) ?? null,
          }),
          signal: AbortSignal.timeout(3000),
        })
          .then((r) => {
            if (!r.ok) console.error("edge_hits insert failed", r.status);
          })
          .catch((err) => console.error("edge_hits insert failed", err)),
      );
    }
  }
  return next();
}
