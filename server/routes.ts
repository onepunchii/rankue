import type { Express } from "express";
import { createServer, type Server } from "http";
import hiqRouter from "./routes/index.js";
import superRouter from "./routes/modules/super.js";
import errorsRouter from "./routes/modules/errors.js";
import visitsRouter from "./routes/modules/visits.js";
import uiEventsRouter from "./routes/modules/uiEvents.js";
import tossRouter from "./routes/modules/toss.js";
import cronRouter from "./routes/modules/cron.js";
import { registerSitemap } from "./sitemap.js";
import { registerRss } from "./rss.js";
import { registerPrerender } from "./prerender.js";
import { registerOgImages } from "./ogImage.js";
import { registerSiteSplit } from "./siteSplit.js";

export async function registerRoutes(app: Express): Promise<Server> {
  console.log("=== HiQ Billiards API Starting ===");

  // 도메인 나누기(2026-11-26) — www.rankue.kr 은 골프만. **반드시 맨 앞**: 뒤의 사이트맵 · 프리렌더가 내보내는 글을 여기서 감싸 고친다.
  registerSiteSplit(app);

  // 동적 sitemap.xml (정적 페이지 + 크루 + 매장) — SPA/정적 폴백보다 먼저 등록
  registerSitemap(app);
  registerRss(app);
  // 선수 카드 PNG(/og/player/…) — 검색 썸네일·링크 미리보기용 공개 이미지
  registerOgImages(app);

  // 크롤러 전용 프리렌더 — 봇이 아니면 next() 로 흘려보내므로 사용자 경로에 영향 없다.
  // ⚠️ vercel.json 의 routes 에 has(User-Agent) 조건으로 해당 경로가 등록돼 있어야
  //    봇 요청이 여기까지 도달한다. 새 경로를 추가하면 vercel.json 도 함께 고칠 것.
  registerPrerender(app);

  // HiQ Router 연결
  // (프론트 변경에 맞춰 경로를 /api/hiq -> /api 로 줄일 수도 있지만,
  //  일단 기존 코드 호환성을 위해 /api/hiq 유지를 추천합니다)
  app.use("/api/hiq", hiqRouter);

  // 토스 앱인토스 미니앱(한큐)의 '같이 치기' (/api/toss) — 다른 출처에서 오고 쿠키 대신 토큰을 쓴다
  app.use("/api/toss", tossRouter);

  // 슈퍼관리자 요약 (/api/super-summary) — 외부 모니터링용이라 /api/hiq 밖에 마운트
  app.use("/api", superRouter);

  // 클라이언트 에러 수집기 (/api/errors) — 익명 허용이라 /api/hiq 밖에 마운트
  app.use("/api", errorsRouter);

  // 일별 유니크 접속자 비콘 (/api/visit) — 익명 허용(가입 안 한 방문자를 세는 것이 목적)
  app.use("/api", visitsRouter);

  // 방문자 발자국 수집 (/api/ui-event/batch) — 익명 허용. 화면 이동·누른 단추·스크롤 깊이를 묶어서 받는다(shared/uiTrail)
  app.use("/api", uiEventsRouter);

  // Vercel Cron (/api/cron/reminders) — CRON_SECRET 헤더로 자체 인증
  app.use("/api/cron", cronRouter);

  const httpServer = createServer(app);
  return httpServer;
}
