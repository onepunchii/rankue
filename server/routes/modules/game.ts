import { Router } from "express";
import { storage } from "../../storage/index.js";
import { sendSuccess, sendError } from "../../utils/response.js";
import { hiqService } from "../../services/hiqService.js";
import { notificationService } from "../../services/notificationService.js";
import { requireAuth, AuthRequest } from "../../middleware/auth.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { msg } from "../../lib/i18n.js";
import { db } from "../../db.js";
import { hiqStores } from "../../../shared/schema.js";
import { eq } from "drizzle-orm";
import { venueFromBody } from "../../../shared/storeVenue.js";
import { isSystemStore } from "../../../shared/systemStores.js";
import { DRAW_RESULT, drawSlotsOf, isDrawNow } from "../../../shared/drawRule.js";

const router = Router();

// --- Store / Branding ---

router.get("/stores/search", asyncHandler(async (req: any, res: any) => {
    const query = req.query.q as string;
    if (!query) return sendSuccess(res, []);
    const stores = await storage.searchStores(query);
    return sendSuccess(res, stores);
}));

// 공개 매장 디렉토리 (매장찾기) — 인증 불필요, 표시용 필드만 반환.
// 시스템 매장(hiq·global)은 제외한다. 유저가 소속되는 그릇일 뿐 찾아갈 수 있는
// 당구장이 아닌데 '파트너 매장'으로 상단에 뜨고 있었다(오너 확인 2026-08-23).
router.get("/public-stores", asyncHandler(async (_req: any, res: any) => {
    const { isSystemStore } = await import("../../../shared/systemStores.js");
    const stores = await storage.getPublicStores();
    return sendSuccess(res, (stores as any[]).filter((s) => !isSystemStore(s.slug)));
}));

router.get("/public-stores/:slug", asyncHandler(async (req: any, res: any) => {
    const store = await storage.getPublicStoreBySlug(req.params.slug);
    if (!store) return sendError(res, 404, "err.game.storeNotFound");
    return sendSuccess(res, store);
}));

router.get("/branding/:slug", asyncHandler(async (req: any, res: any) => {
    const data = await hiqService.getBranding(req.params.slug);
    return sendSuccess(res, data);
}));

/** 경기 시작 요청의 venue → 인증 매장 id · 테이블. 시스템 매장(hiq · global) · 사장님 없는 매장 · 꼴이 틀린 것은 null */
async function resolveVenue(raw: unknown): Promise<{ storeId: string; table: number } | null> {
    const v = venueFromBody(raw);
    if (!v || isSystemStore(v.slug)) return null;
    try {
        const [st] = await db.select({ id: hiqStores.id, ownerId: hiqStores.ownerId }).from(hiqStores).where(eq(hiqStores.slug, v.slug)).limit(1);
        return st?.ownerId ? { storeId: st.id, table: v.table } : null;
    } catch (e) {
        console.warn("[game] venue 확인 실패:", (e as Error)?.message);
        return null;
    }
}

// --- Game Routes ---

// GET /game/:id
router.get("/game/:id", asyncHandler(async (req: any, res: any) => {
    const game = await storage.getHiqGameById(req.params.id);
    if (!game) return sendError(res, 404, "err.game.notFound", "GAME_NOT_FOUND");

    // Self-healing: If name is missing but ID exists, fetch and update it
    let needsUpdate = false;
    const updates: any = {};

    if (game.player2Id && !game.player2Name) {
        const p2 = await storage.getMemberById(game.player2Id);
        if (p2) {
            game.player2Name = p2.name;
            updates.player2Name = p2.name;
            needsUpdate = true;
        }
    }
    // Check P1 too just in case
    if (game.player1Id && !game.player1Name) {
        const p1 = await storage.getMemberById(game.player1Id);
        if (p1) {
            game.player1Name = p1.name;
            updates.player1Name = p1.name;
            needsUpdate = true;
        }
    }

    if (needsUpdate) {
        await storage.updateHiqGameScore(game.id, updates);
    }

    return sendSuccess(res, game);
}));

// GET /game/ongoing/mine — 내 진행 중 경기 (대시보드 "이어서 하기" 배너)
router.get("/game/ongoing/mine", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const game = await storage.games.getMyOngoingGame(req.userId!);
    return sendSuccess(res, game);
}));

// POST /game/start
router.post("/game/start", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const member = await storage.getMemberById(req.userId!);
    if (!member) return sendError(res, 404, "err.game.memberNotFound");

    // The creator ALWAYS occupies player slot 1, forced from the session — never trust a
    // body-supplied player1Id (which would let an attacker fabricate ranked games "for"
    // another member and manipulate their rating/history).
    const player1Id = req.userId!;

    // Consent gate: bind a member to slots 2-4 ONLY if they accepted an invite from this
    // host (the real join flow, see joinInvite / getConsentedGuestIds). Any player{N}Id
    // that is not a consented guest is demoted to a name-only guest slot, so finishHiqGame
    // never applies RP / handicap / history rows to a non-consenting member.
    // 크루 토너먼트 대진에서 시작한 경기는 PIN 단계를 건너뛴다. 대진의 두 사람은 각자
    // 스스로 참가 신청해 그 자리에 앉은 것이므로 동의가 이미 증명돼 있고, 8명 대회면
    // 7경기마다 PIN 을 주고받아야 해서 현장에서 못 쓴다.
    // 상대는 body 가 아니라 **대진에서 서버가 직접** 꺼낸다 — 클라가 남의 id 를 끼워 넣지
    // 못하게. resolveSeat 이 대진 존재·호출자가 그 자리의 선수·크루 정식 멤버 셋을 본다.
    const seat = req.body?.tournamentMatchId
        ? await storage.tournaments.resolveSeat(String(req.body.tournamentMatchId), player1Id)
        : null;
    if (req.body?.tournamentMatchId && !seat) {
        return sendError(res, 403, "err.game.notSeatParticipant");
    }

    const consented = seat
        ? new Set([seat.opponentId])
        : await storage.games.getConsentedGuestIds(player1Id);

    // A member id the client supplied that has NOT consented is a hard error, not something to
    // silently drop: nulling it out produced a game with no opponent at all (empty slot, solo
    // unranked scoreboard) and the host had no idea why. Fail loudly so they can re-issue a PIN.
    for (const raw of [req.body.player2Id, req.body.player3Id, req.body.player4Id]) {
        if (raw && !consented.has(raw)) {
            return sendError(res, 400, "err.game.consentExpired", "CONSENT_EXPIRED");
        }
    }

    const gateId = (id: any): string | null => (id && consented.has(id)) ? id : null;
    // 대진 경기는 상대가 딱 한 명으로 정해져 있다. 슬롯 3·4 는 쓰지 않는다.
    const player2Id = seat ? seat.opponentId : gateId(req.body.player2Id);
    const player3Id = seat ? null : gateId(req.body.player3Id);
    const player4Id = seat ? null : gateId(req.body.player4Id);

    // Ranked only if at least one CONSENTED verified member is playing.
    const isRanked = !!(player2Id || player3Id || player4Id);

    // Resolve display names. For a bound member, prefer the DB name; for a demoted or
    // guest slot, keep the client-supplied name.
    const resolveName = async (id: string | null, provided: any): Promise<any> => {
        if (id) {
            if (provided) return provided;
            const m = await storage.getMemberById(id);
            return m?.name;
        }
        return provided;
    };

    const p1Name = req.body.player1Name || member.name;
    const p2Name = await resolveName(player2Id, req.body.player2Name);
    const p3Name = await resolveName(player3Id, req.body.player3Name);
    const p4Name = await resolveName(player4Id, req.body.player4Name);

    // Whitelist the start body. `status`, `isRanked`, `storeId` and every player{N}Id are
    // server-owned; spreading the raw body let a client declare its own isRanked/status and
    // inject arbitrary hiq_games columns.
    const START_EDITABLE = [
        "gameMode", "gameType", "sportCategory",
        "player1Target", "player2Target", "player3Target", "player4Target",
        "ruleFinishType", "finishTargetCount", "usePbaRule", "targetScore",
    ] as const;
    const startData: any = {};
    for (const key of START_EDITABLE) {
        if (req.body?.[key] !== undefined) startData[key] = req.body[key];
    }

    // Sanity-bound the handicap targets so a malformed/hostile body can't produce a game that
    // is instantly won (target 0 — see the client's `target > 0` win guard) or unwinnable.
    for (const k of ["player1Target", "player2Target", "player3Target", "player4Target", "targetScore"]) {
        if (startData[k] !== undefined) {
            const n = Number(startData[k]);
            startData[k] = Number.isFinite(n) ? Math.min(999, Math.max(0, Math.round(n))) : 0;
        }
    }
    // 호스트(P1) 목표는 최소 1. target=0 슬롯은 승리 조건이 없는데(클라 가드 target>0),
    // 게스트 슬롯은 그게 의도지만 호스트까지 0이면 경기를 끝낼 방법이 아예 없다 —
    // 실제로 외국 유저의 0/0 경기가 영구 미종료로 남았다.
    if (!startData.player1Target || startData.player1Target < 1) {
        startData.player1Target = Math.max(1, Number(startData.targetScore) || 15);
    }

    // 테이블 QR 로 연 경기(2026-11-06 — shared/storeVenue): 그 매장 · 테이블을 같이 적는다. 사장님이 있는 실제 매장만(시스템 매장 · 없는 매장은 비운다).
    // 소속(storeId = 가입 매장)은 그대로 — '어디서 쳤나'만 더한다. 장소가 틀려도 경기는 그대로 만든다
    const venue = await resolveVenue(req.body?.venue);

    const game = await storage.startHiqGame({
        ...startData,
        status: "playing_base",
        storeId: member.storeId,
        ...(venue ? { venueStoreId: venue.storeId, tableNo: venue.table } : {}),
        player1Id,
        player2Id,
        player3Id,
        player4Id,
        player1Name: p1Name,
        player2Name: p2Name,
        player3Name: p3Name,
        player4Name: p4Name,
        // 대진 경기도 gameMode 는 반드시 "match" 다. game.repo.ts 가 "match" 일 때만 RP 를
        // 반영하고 상대 슬롯의 전적 행을 남기므로, "tournament" 로 두면 대회에서 이겨도
        // RP·상대전적이 하나도 안 남는다(대회는 경기 종류가 아니라 경기에 붙는 꼬리표다).
        ...(seat ? { gameMode: "match" as const } : {}),
        isRanked
    });

    // 대진에 경기를 물린다. 실패하면 그 사이 상대가 먼저 시작한 것이므로, 방금 만든 경기를
    // 지우고 요청을 실패시킨다. 예전엔 실패를 삼켰는데 그러면 대진에 안 붙은 랭킹 경기가
    // 남아(승자가 영영 안 올라감) 같은 자리에서 경기가 계속 찍혀 나왔다.
    if (seat) {
        try {
            await storage.tournaments.attachGame(seat.matchId, game.id);
        } catch (e) {
            console.error("[Tournament] 대진에 경기 연결 실패 — 방금 만든 경기를 되돌린다:", e);
            try { await storage.tournaments.discardOrphanGame(game.id); } catch (e2) { console.error("[Tournament] 되돌리기 실패:", e2); }
            return sendError(res, 409, "err.game.seatTaken");
        }
    }

    // NOTE: the invite is deliberately NOT consumed here. Consuming it at start meant a retry
    // after a dropped response (or an app backgrounding) hit an already-expired invite, and the
    // opponent silently vanished from the retried game. Consumption happens at FINISH instead —
    // one PIN still yields at most one completed ranked game, but starts stay retry-safe.

    // 시작 알림(2026-09-23) — 지금까지 게스트에게는 아무 알림이 없었다. 핀을 넣고 "참가 완료" 토스트를 본 뒤
    // 방장이 시작했는지 알 길이 없어, 옆 사람 폰을 들여다보거나 다시 핀을 넣어 보곤 했다. 눌러서 점수판으로 바로 간다.
    // 서버리스는 응답을 보내는 순간 실행을 얼린다 → **응답 전에 await**(안 기다리면 푸시도 알림함 기록도 사라진다).
    // 실패는 로그만 — 알림 때문에 시작된 경기를 되돌릴 수는 없다.
    const startedGuests = [player2Id, player3Id, player4Id]
        .filter((id): id is string => !!id && id !== player1Id);
    if (startedGuests.length > 0) {
        try {
            await Promise.allSettled(startedGuests.map((gid) =>
                notificationService.sendAndSaveNotification({
                    memberId: gid,
                    title: msg("notif.game.started.title"),
                    body: msg("notif.game.started.body", { host: p1Name }),
                    // 알림함은 종목으로 갈린다 — 골프로 저장되는 판도 이 라우트를 지나므로 gameType 을 따른다(종료 알림과 같다).
                    category: game.gameType === "golf" ? "GOLF" : "BILLIARDS",
                    type: "MATCH",
                    params: { url: `/game/${game.id}` },
                }).catch((err: any) => console.error("[GameStartNotif]", err))
            ));
        } catch (e) { console.error("[Notify] 경기 시작:", e); }
    }

    return sendSuccess(res, game);
}));

// Only a participant of the game may score/finish it.
const assertParticipant = async (gameId: string, userId: string, res: any) => {
    const g = await storage.getHiqGameById(gameId);
    if (!g) { sendError(res, 404, "err.game.notFound", "GAME_NOT_FOUND"); return null; }
    const players = [g.player1Id, g.player2Id, g.player3Id, g.player4Id].filter(Boolean);
    if (!players.includes(userId)) { sendError(res, 403, "err.game.notParticipant"); return null; }
    return g;
};

// 점수 저장·종료·버리기는 **호스트(경기를 만든 사람 = player1, /game/start 가 세션으로 고정)만**(2026-09-27 오너).
// 예전엔 참가자 누구나 됐다 — '경기 시작' 푸시로 점수판에 들어온 상대가 점수를 누르거나, 화면을 열기만 해도
// 처음 불러온 점수를 다시 저장해 호스트가 그사이 넣은 점수를 덮었고, '나가기'로 호스트의 경기를 지웠다.
// 참가자 화면은 관전(읽기 전용)이다 — client pages/hiq/game/[id].tsx.
const assertHost = async (gameId: string, userId: string, res: any) => {
    const g = await assertParticipant(gameId, userId, res);
    if (!g) return null;
    // 골프 라운드는 같은 라우트를 쓰지만 이번 결정의 대상이 아니다(당구 매칭 대결) — 기존대로 참가자면 된다.
    if (g.gameType !== "golf" && g.player1Id !== userId) { sendError(res, 403, "err.game.hostOnly", "HOST_ONLY"); return null; }
    return g;
};

// DELETE /game/:id — 진행 중인 경기를 버린다(기록·RP 없음).
// 유저 건의(2026-09-03): 잘못 시작한 경기가 "진행 중"으로 영원히 남아 배너가 계속 떴고,
// 없애려면 억지로 점수를 채워 FINISH 를 누르는 수밖에 없어 그게 랭킹 기록으로 남았다.
// 점수판의 나가기가 이 라우트를 부른다(오너 결정: 나가기 = 그 경기 없애기).
router.delete("/game/:id", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const game = await assertHost(req.params.id, req.userId!, res);
    if (!game) return;
    if (game.status === "finished") return sendError(res, 409, "err.game.finishedNoDelete");
    // 대진 경기였다면 그 칸을 다시 연다 — 승수는 유지, 이번 판만 없던 일로.
    try { await storage.tournaments.detachGame(game.id); } catch (e) { console.error("[Discard] 대진 분리 실패:", e); }
    const removed = await storage.games.discardGame(game.id);
    return sendSuccess(res, { discarded: removed });
}));

// PATCH /game/:id/score
router.patch("/game/:id/score", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const game = await assertHost(req.params.id, req.userId!, res);
    if (!game) return;

    // 종료된 경기는 되돌릴 수 없다. 이 라우트가 finished 경기에 status:'playing_base'를 써넣을 수
    // 있었기 때문에, 되돌린 뒤 /finish를 다시 호출하면 history 4건과 RP가 그대로 한 번 더 쌓였다.
    if (game.status === "finished") return sendError(res, 409, "err.game.finishedNoEdit");

    // Whitelist only score/inning/high-run columns. Never let a participant set winnerId,
    // isRanked, playerNId (slot reassignment), playerNTarget, storeId, or status:'finished'
    // through this direct-write path — finishHiqGame owns the history/rating flow.
    const ALLOWED_KEYS = [
        "player1Score", "player2Score", "player3Score", "player4Score",
        "player1Innings", "player2Innings", "player3Innings", "player4Innings",
        "player1HighRun", "player2HighRun", "player3HighRun", "player4HighRun",
        "totalInnings", "finishProgress",
    ];
    const updateData: any = {};
    for (const key of ALLOWED_KEYS) {
        if (req.body[key] !== undefined) updateData[key] = req.body[key];
    }
    // 초구 자리(2026-10-23) — 1~4 정수만. 그 밖의 값은 무시한다(칸을 건드리지 않는다).
    const bp = req.body.breakPlayer;
    if (Number.isInteger(bp) && bp >= 1 && bp <= 4) updateData.breakPlayer = bp;
    // status may only move within the in-progress states; 'finished' must go via /finish.
    if (req.body.status === "playing_base" || req.body.status === "playing_finish") {
        updateData.status = req.body.status;
    }

    await storage.updateHiqGameScore(req.params.id, updateData);
    return sendSuccess(res, { success: true });
}));

// Columns a participant may submit when finishing a game. Everything else — most importantly
// player{N}Id, isRanked, gameMode, status, targets — is server-owned. Spreading the raw body
// here previously let a participant rewrite player2Id/winnerId at finish time and bypass the
// start-time consent gate entirely.
const FINISH_EDITABLE = [
    "player1Score", "player2Score", "player3Score", "player4Score",
    "player1HighRun", "player2HighRun", "player3HighRun", "player4HighRun",
    "player1Innings", "player2Innings", "player3Innings", "player4Innings",
    "totalInnings", "winnerId",
] as const;

// POST /game/:id/finish
router.post("/game/:id/finish", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const before = await assertHost(req.params.id, req.userId!, res);
    if (!before) return;

    // finishHiqGame은 이미 종료된 경기에 대해 fast-path로 기존 행을 그대로 돌려준다(멱등).
    // 반환값만으로는 이번 호출이 실제로 종료시킨 건지 알 수 없어서, 재시도·중복 탭 때마다
    // 상대에게 "경기 종료" 알림이 한 번 더 나갔다. 종료 전 상태를 여기서 기억해 둔다.
    const wasAlreadyFinished = before.status === "finished";

    const finalData: any = {};
    for (const key of FINISH_EDITABLE) {
        if (req.body?.[key] !== undefined) finalData[key] = req.body[key];
    }

    // 종료 페이로드 범위 검증. 여기서 들어온 점수/이닝이 그대로 hiq_game_history의 average가
    // 되고, 그 average가 다시 핸디(다마수)와 랭킹의 입력값이 된다 — 999점 한 방이면 한 회원의
    // 다마수와 랭킹이 통째로 오염된다. /game/start의 target 상한(999)과 같은 스케일로 막는다.
    // 하한을 0이 아니라 -999로 둔 건 당구 파울 감점으로 점수가 음수가 되는 게 정상이기 때문이다.
    for (const k of ["player1Score", "player2Score", "player3Score", "player4Score"]) {
        if (finalData[k] === undefined) continue;
        const n = Number(finalData[k]);
        if (!Number.isFinite(n) || n < -999 || n > 999) {
            return sendError(res, 400, "err.game.invalidScore");
        }
        finalData[k] = Math.round(n);
    }
    if (finalData.totalInnings !== undefined) {
        const n = Number(finalData.totalInnings);
        // 이닝 0은 평균 계산의 분모라 성립하지 않는다(경기가 끝났다면 최소 1이닝은 쳤다).
        if (!Number.isFinite(n) || n < 1 || n > 999) {
            return sendError(res, 400, "err.game.invalidInnings");
        }
        finalData.totalInnings = Math.round(n);
    }

    // 무승부(2026-12-06) — 둘 이상이 저마다의 목표에 닿은 채 끝낸다(후구로 따라잡은 판). 화면이 보낸 표시를 그대로 믿지 않고
    // 점수로 다시 본다: 아니면 표시를 버리고 예전처럼 끝낸다. 대진 경기는 승자가 올라가야 해서 무승부로 끝낼 수 없다.
    if (req.body?.draw === true && !wasAlreadyFinished) {
        const scores = { 1: finalData.player1Score, 2: finalData.player2Score, 3: finalData.player3Score, 4: finalData.player4Score };
        if (isDrawNow(drawSlotsOf(before as any, scores))) {
            const inBracket = !!(before as any).tournamentId || !!(await storage.tournaments.findMatchByGameId(before.id).catch(() => null));
            if (inBracket) return sendError(res, 400, "err.game.drawInBracket");
            finalData.winnerId = null;
            finalData.result = DRAW_RESULT;
        }
    }

    const game = await storage.finishHiqGame(req.params.id, finalData);

    // 이 경기가 크루 토너먼트 대진 경기인지 한 번만 조회한다(gameId 인덱스). 아래 두 곳이 쓴다.
    const bracketMatch = await storage.tournaments.findMatchByGameId(game.id)
        .catch((e: any) => { console.error("[Tournament] 대진 조회 실패:", e); return null; });

    // Anti-farm: a COMPLETED ranked game consumes the invites it was built from, so one PIN
    // yields at most one ranked result. (Doing this at start instead made retries lose the
    // opponent.) finishHiqGame is idempotent, so a repeat finish won't double-consume anything.
    //
    // 대진 경기는 예외다 — PIN 없이 시작했으므로 소비할 초대가 없는데, 그대로 두면 같은 두
    // 사람이 다른 용도로 발급해 살려둔 PIN 을 엉뚱하게 만료시킨다(consumeInvites 는
    // host+guest 로만 조건을 건다).
    if (game.isRanked && !bracketMatch) {
        const boundGuests = [game.player2Id, game.player3Id, game.player4Id]
            .filter((x): x is string => !!x);
        await storage.games.consumeInvites(game.player1Id, boundGuests);
    }

    // 대진에 결과를 반영하고 승자를 윗칸으로 올린다. wasAlreadyFinished 로 정확히 1회만 —
    // 재시도·중복 탭에 두 번 올라가면 대진이 어긋난다. 클라이언트가 아니라 서버에서 하는
    // 이유는, 앱이 죽거나 오프라인이면 대진이 영영 멈추기 때문이다.
    if (!wasAlreadyFinished && bracketMatch) {
        try {
            await storage.tournaments.reportResult(game.id, game.winnerId ?? null);
        } catch (e) { console.error("[Tournament] 승자 진출 처리 실패:", e); }
    }

    // Recheck handicaps for EVERY bound member slot — slots 3 and 4 were previously skipped,
    // so members in those slots never had their handicap updated after a match.
    const boundIds = [game.player1Id, game.player2Id, game.player3Id, game.player4Id]
        .filter((pid): pid is string => !!pid);

    const handicapUpdates = await Promise.all(boundIds.map(pid =>
        game.gameType === "golf"
            ? storage.updateGolfStats(pid)
            : storage.checkAndUpdateHandicap(pid, game.gameType as any)
    ));

    // 큐 케이스(2026-10-16) — 끝내는 순간에만 아는 다마로 두 자루를 바로 적는다(열 때는 그때의 다마를 모른다).
    //  다마 오름: 공식 경기 뒤 다마가 올랐다 · 다마 넘김: 이 경기 전의 내 다마보다 높은 목표로 이겼다. 실패해도 종료는 그대로.
    if (!wasAlreadyFinished && game.isRanked && game.gameMode === "match" && (game.gameType === "3c" || game.gameType === "4c")) {
        try {
            const at = new Date();
            await Promise.all(boundIds.map(async (pid, i) => {
                const u = handicapUpdates[i] as { oldHandi?: number; newHandi?: number } | null | undefined;
                const oldHandi = Number(u?.oldHandi ?? 0), newHandi = Number(u?.newHandi ?? 0);
                if (oldHandi > 0 && newHandi > oldHandi) await storage.cueCase.awardNow(pid, "cue-dama-up", at);
                const slot = [game.player1Id, game.player2Id, game.player3Id, game.player4Id].indexOf(pid) + 1;
                const target = Number((game as any)[`player${slot}Target`] ?? 0);
                // 4구 목표가 다마 표의 끝(50)을 넘으면 예전 큰 눈금으로 적은 판이다 — 다마 산정처럼 뺀다(늘 '넘김'이 된다)
                const onScale = game.gameType !== "4c" || target <= 50;
                if (game.winnerId === pid && oldHandi > 0 && onScale && target > oldHandi) await storage.cueCase.awardNow(pid, "cue-over-target", at);
            }));
        } catch (e) { console.error("[CueCase] 경기 끝 기록:", e); }
    }

    // Keep the existing response shape (the client reads handicapUpdate1 / handicapUpdate2).
    // P0: 경기 종료 → 상대 플레이어들에게 결과 알림 (이번 호출이 실제로 종료시켰을 때만)
    try {
        if (!wasAlreadyFinished) {
            const opponentIds = boundIds.filter((id: string) => id !== req.userId);
            // 한 번에 보내고 함께 기다린다 — 한 명씩 기다리면 상대 3명(4인 라운드)일 때 푸시 상한(8초)이 세 번 쌓인다.
            await Promise.allSettled(opponentIds.map((oid: string) =>
                // 기다린다 — 서버리스는 응답 뒤 실행을 얼려, 안 기다린 알림은 푸시도 알림함 기록도 사라진다(2026-09-22 리뷰).
                notificationService.sendAndSaveNotification({
                    memberId: oid,
                    title: "notif.game.finished.title",
                    body: "notif.game.finished.body",
                    category: game?.gameType === "golf" ? "GOLF" : "BILLIARDS",
                    type: "MATCH",
                    // /history/:id 라우트는 존재하지 않는다(상세는 /history 안의 다이얼로그) —
                    // 그대로 두면 알림을 탭한 사람이 404 페이지로 떨어진다.
                    params: { url: `/history` },
                }).catch((err: any) => console.error("[GameFinishNotif]", err))
            ));
        }
    } catch(e) { console.error("[Notify] 경기 종료:", e); }
    return sendSuccess(res, {
        game,
        handicapUpdate1: handicapUpdates[0] ?? null,
        handicapUpdate2: handicapUpdates[1] ?? null,
        handicapUpdates,
    });
}));

// POST /game/:id/claim
router.post("/game/:id/claim", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const { targetSlot } = req.body;
    const success = await storage.claimGameRecord(req.params.id, req.userId!, targetSlot);
    if (!success) return sendError(res, 400, "err.game.claimFailed");
    return sendSuccess(res, { success: true });
}));

// GET /games/vs/:opponentId
router.get("/games/vs/:opponentId", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const sport = req.query.sport as string || "BILLIARDS";
    const games = await storage.getHeadToHeadGames(req.userId!, req.params.opponentId, sport);
    return sendSuccess(res, games);
}));


// --- History & Stats ---

router.get("/history", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const sport = req.query.sport as string;
    const history = await storage.getMemberGameHistory(req.userId!, sport);
    return sendSuccess(res, history);
}));

router.get("/history/:id/detail", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const historyId = req.params.id;
    const history = await storage.getGameHistoryById(historyId);

    if (!history) return sendError(res, 404, "err.game.historyNotFound");

    // Ownership: hiqGameHistory has one row per participant (memberId). Only the owner of
    // the history row may read its detail. Return 404 to avoid an id-existence oracle.
    if (history.memberId !== req.userId) return sendError(res, 404, "err.game.historyNotFound");

    let gameData: any = null;

    if (history.gameId) {
        gameData = await storage.getHiqGameById(history.gameId);
    } else if (history.sportCategory === 'GOLF') {
        gameData = await storage.findGolfSessionForHistory(history);
    }

    if (gameData) return sendSuccess(res, gameData);

    return sendError(res, 404, "err.game.detailNotFound");
}));

router.get("/stats/analysis", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const memberId = (req.query.memberId as string) || req.userId!;
    const type = (req.query.type as "3c" | "4c") || "4c";
    const stats = await storage.getMemberStatsAnalysis(memberId, type);
    return sendSuccess(res, stats);
}));

router.get("/stats/h2h/:id", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const stats = await storage.getHeadToHeadStats(req.userId!, req.params.id);
    return sendSuccess(res, stats);
}));


// --- Tournaments ---

router.get("/tournaments/active", asyncHandler(async (req: any, res: any) => {
    const storeId = req.query.storeId as string;
    const tournaments = await storage.getActiveTournaments(storeId);
    return sendSuccess(res, tournaments);
}));

router.get("/tournaments/:id", asyncHandler(async (req: any, res: any) => {
    const tournament = await storage.getTournamentById(req.params.id);
    if (!tournament) return sendError(res, 404, "err.game.tournamentNotFound");
    return sendSuccess(res, tournament);
}));


// --- Misc / Settlements ---
router.get("/settlements/:id", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const settlement = await storage.getSettlement(req.params.id);
    if (!settlement) return sendError(res, 404, "err.game.settlementNotFound");
    // Only members of the settlement's crew may view it (it leaks bank account + member
    // phone numbers). Mirror the hardened crew-membership gate.
    const membership = await storage.getCrewMembership(settlement.crewId, req.userId!);
    if (!membership || membership.role === "pending") {
        return sendError(res, 403, "err.game.crewMembersOnly");
    }
    // 계좌 주인 = 정산을 만든 사람(총무). 화면은 송금 받는 사람이 총무일 때만 이 계좌를 붙인다 —
    // 다른 차수를 계산한 사람에게 보낼 돈을 총무 계좌로 보내게 하던 혼동을 막는다(2026-09-26 검토 P1).
    // 이름만 싣는다(전화·기본 계좌 같은 다른 열은 내보내지 않는다).
    const creator = settlement.creatorId ? await storage.getMemberById(settlement.creatorId) : null;
    return sendSuccess(res, { ...settlement, creator: creator ? { id: creator.id, name: creator.name } : null });
}));

// --- Invites ---
router.post("/invite", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const code = await storage.createInvite(req.userId!);
    return sendSuccess(res, { code });
}));

/** 핀은 6자리 숫자다(createInvite). 형식이 틀리면 DB 를 보지 않고 자른다. */
const INVITE_CODE_RE = /^\d{6}$/;

// GET /invite/:code/status — 채팅의 '매칭 대결' 카드가 3초마다 묻는 대기실 상태.
// 만료·소비·이미 시작된 핀도 404 가 아니라 alive:false 로 200 이다 — 카드는 사라지지 않고 "끝난 대결"로 그려진다.
// 방 사람 누구나 부를 수 있다(이름은 채팅에서 이미 보인다). 아래 GET /invite/:code 는 방장 로비용이라 그대로 둔다.
router.get("/invite/:code/status", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const code = String(req.params.code ?? "");
    if (!INVITE_CODE_RE.test(code)) return sendError(res, 400, "err.game.inviteInvalid", "INVITE_INVALID");
    return sendSuccess(res, await storage.getMatchInviteCardStatus(code, req.userId!));
}));

router.get("/invite/:code", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    const invite = await storage.getInviteStatus(req.params.code);
    if (!invite) return sendError(res, 404, "err.game.inviteNotFound", "INVITE_NOT_FOUND");
    return sendSuccess(res, invite);
}));

router.post("/invite/:code/join", requireAuth, asyncHandler(async (req: AuthRequest, res: any) => {
    // 참가 '전'의 상태를 먼저 읽는다. joinInvite는 이미 수락한 게스트가 다시 눌러도 true를
    // 돌려주므로(멱등), 반환값만 보면 로비 화면 재진입·재시도마다 호스트에게 "초대 참가 수락"
    // 푸시가 반복해서 나갔다. hostId도 여기서 같이 얻어 쓰므로 쿼리 수는 그대로다.
    const inviteBefore = await storage.getInviteStatus(req.params.code).catch(() => null);
    const alreadyAccepted = Array.isArray(inviteBefore?.guests)
        && inviteBefore.guests.some((g: any) => g?.id === req.userId);

    const success = await storage.joinInvite(req.params.code, req.userId!);
    if (!success) return sendError(res, 400, "err.game.inviteInvalid", "INVITE_INVALID");
    // P0: 게스트 참가 수락 → 호스트에게 알림 (최초 수락 1회만)
    try {
        if (!alreadyAccepted && inviteBefore?.hostId) {
            const guest = await storage.getMemberById(req.userId!);
            await notificationService.sendAndSaveNotification({
                memberId: inviteBefore.hostId,
                title: "notif.game.inviteAccepted.title",
                body: guest?.name ? msg("notif.game.inviteAccepted.body", { name: guest.name }) : "notif.game.inviteAccepted.bodyAnon",
                category: "BILLIARDS",
                type: "MATCH",
                params: { url: `/history` },
            }).catch(err => console.error("[InviteAcceptNotif]", err));
        }
    } catch(e) { console.error("[Notify] 초대 참가 수락:", e); }
    return sendSuccess(res, { success: true });
}));

export default router;
