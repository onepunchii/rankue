/**
 * /api/toss — 토스 앱인토스 미니앱(한큐)의 '같이 치기'(2026-12-14). 토스 손님이 랭큐 회원과 **같은 방 · 같은 대전**을 쓴다.
 *
 *  POST /login { code }      토스 일회용 코드 → 손님 회원(없으면 만든다) + 토큰
 *  POST /cg/login { token } | { key }  크레이지게임즈판(ONE CUE) — 그들의 사용자 토큰 또는 그 브라우저의 손님 열쇠 → 같은 꼴의 토큰(2026-12-17)
 *  PATCH /name { name }      대전에서 보일 이름
 *  PATCH /profile { name?, mask? }  ONE CUE 내 프로필 — 이름과 탈(shared/onecueMasks) 한 번에(2026-12-17)
 *  /sim/…                    허용한 길(lib/tossGuest tossPathAllowed)만 기존 simMatch 라우터로 넘긴다 — 규칙 · 판정은 한 벌이다
 *  /hk/…                     등산 미니앱 — 허용한 길(tossHikingPath)만 기존 등산 · 둘레길 · 축제 라우터로 넘긴다
 *  /gf/…                     골프 미니앱 — 허용한 길(tossGolfPath)만 기존 골프 · 골프장 · 선수 랭킹 · 축제 라우터로 넘긴다
 *
 * 쿠키는 읽지도 쓰지도 않는다. 신원은 Authorization 토큰뿐이라, 남의 사이트가 방문자의 랭큐 쿠키로 이 길을 부를 수 없다.
 */
import { Router, type NextFunction, type Response } from "express";
import { storage } from "../../storage/index.js";
import { sendError, sendSuccess } from "../../utils/response.js";
import { asyncHandler } from "../../utils/asyncHandler.js";
import { screenMemberProfile } from "../../utils/crewModeration.js";
import { SUSPENDED_TEXT, isMemberSuspended } from "../../middleware/terms.js";
import { ACCOUNT_SUSPENDED_CODE } from "../../../shared/terms.js";
import { exchangeTossCode, packTossSession, readTossSession, tossAppOf, tossGolfPath, tossHikingPath, tossKeyDigest, tossOriginAllowed, tossPathAllowed, TOSS_SESSION_MS } from "../../lib/tossGuest.js";
import { findOrCreateCgGuest, findOrCreateTossGuest, guestFace, setGuestFace } from "../../storage/tossGuests.js";
import { isOnecueMask, onecueMaskOf, onecueMaskUrl } from "../../../shared/onecueMasks.js";
import { cgDigest, cgGuestKeyOk, cgGuestName, cgOriginAllowed, cgUsername, verifyCgToken } from "../../lib/cgGuest.js";
import { HIKING_PHOTO_CATEGORY, HIKING_THUMB_CATEGORY } from "../../../shared/hikingPhotos.js";
import { GOLF_PHOTO_CATEGORIES } from "../../../shared/golfPhoto.js";
import { requireGolfAccess } from "../../middleware/golfAccess.js";
import communityRouter from "./community.js";
import festivalsRouter from "./festivals.js";
import gameRouter from "./game.js";
import golfRouter from "./golf.js";
import golfCoursesRouter from "./golfCourses.js";
import golfRankRouter from "./golfRank.js";
import hikingRouter from "./hiking.js";
import hikingGoalsRouter from "./hikingGoals.js";
import hikingMarksRouter from "./hikingMarks.js";
import hikingWishesRouter from "./hikingWishes.js";
import memberRouter from "./member.js";
import trailsRouter from "./trails.js";
import simMatchRouter, { countHit, overLimit } from "./simMatch.js";

const router = Router();
const LOGIN = { max: 30, windowMs: 60_000 };      // 주소마다 — 통신사 공용 주소를 여럿이 나눠 쓰므로 넉넉히
const RENAME = { max: 10, windowMs: 60 * 60_000 };
// 크레이지게임즈 손님은 열쇠만 있으면 만들어지므로 새 회원 수를 주소마다 따로 묶는다(이미 있는 손님의 로그인은 LOGIN 만)
const CG_NEW = { max: 20, windowMs: 60 * 60_000 };
export const TOSS_NAME_MAX = 10;

router.use((req: any, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    res.setHeader("Vary", "Origin");
    res.setHeader("Cache-Control", "private, no-store");
    if (tossOriginAllowed(origin) || cgOriginAllowed(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE");
        // X-Locale — 오류 문구를 그 사람의 언어로(크레이지게임즈판은 5개 언어)
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Locale");
        res.setHeader("Access-Control-Max-Age", "600");
    }
    if (req.method === "OPTIONS") return res.status(204).end();
    next();
});

const clientIp = (req: any): string => (String(req.headers["x-forwarded-for"] ?? "").split(",")[0].trim() || req.ip || "?").slice(0, 64);

router.post("/login", asyncHandler(async (req: any, res: any) => {
    const key = `toss-login:${clientIp(req)}`;
    if (overLimit(key, LOGIN.max, LOGIN.windowMs)) return sendError(res, 429, "err.common.retryLater", "TOO_MANY");
    countHit(key, LOGIN.windowMs);
    const got = await exchangeTossCode(req.body?.code, tossAppOf(req.headers.origin));
    if (!got.ok) {
        if (got.reason === "bad-code" || got.reason === "rejected") return sendError(res, 401, "err.common.loginRequired", "TOSS_REJECTED");
        return sendError(res, 503, "err.common.retryLater", got.reason === "not-configured" ? "TOSS_NOT_CONFIGURED" : "TOSS_UNREACHABLE");
    }
    const { member, isNew } = await findOrCreateTossGuest(tossKeyDigest(got.anonKey));
    if (await isMemberSuspended(member.id)) return sendError(res, 403, SUSPENDED_TEXT, ACCOUNT_SUSPENDED_CODE);
    const token = packTossSession(member.id, Date.now());
    if (!token) return sendError(res, 503, "err.common.retryLater", "TOSS_NOT_CONFIGURED");
    await storage.incrementVisitCount(member.id);
    return sendSuccess(res, { token, expiresIn: TOSS_SESSION_MS, name: member.name, isNew });
}));

/** 접속 국가(Vercel 이 붙이는 IP 헤더) — 크레이지게임즈 손님의 국기. 없으면 비운다 */
const ipCountry = (req: any): string | null => {
    const cc = String(req.headers["x-vercel-ip-country"] ?? "").toUpperCase().slice(0, 2);
    return /^[A-Z]{2}$/.test(cc) ? cc : null;
};

router.post("/cg/login", asyncHandler(async (req: any, res: any) => {
    const ip = clientIp(req), key = `cg-login:${ip}`;
    if (overLimit(key, LOGIN.max, LOGIN.windowMs)) return sendError(res, 429, "err.common.retryLater", "TOO_MANY");
    countHit(key, LOGIN.windowMs);
    let digest: string, username: string | null = null;
    if (req.body?.token !== undefined) {
        const got = await verifyCgToken(req.body.token);
        if (!got.ok) return got.reason === "unreachable" ? sendError(res, 503, "err.common.retryLater", "CG_UNREACHABLE") : sendError(res, 401, "err.common.loginRequired", "CG_REJECTED");
        digest = cgDigest("user", got.user.userId); username = got.user.username;
    } else if (cgGuestKeyOk(req.body?.key)) {
        digest = cgDigest("key", req.body.key);
    } else return sendError(res, 400, "err.sim.badInput", "BAD_INPUT");
    const fresh = `cg-new:${ip}`;
    const got = await findOrCreateCgGuest(digest, (n) => cgGuestName(username, n), ipCountry(req), () => {
        if (overLimit(fresh, CG_NEW.max, CG_NEW.windowMs)) return false;
        countHit(fresh, CG_NEW.windowMs); return true;
    });
    if (!got) return sendError(res, 429, "err.common.retryLater", "TOO_MANY");
    const { member, isNew } = got;
    if (await isMemberSuspended(member.id)) return sendError(res, 403, SUSPENDED_TEXT, ACCOUNT_SUSPENDED_CODE);
    const token = packTossSession(member.id, Date.now());
    if (!token) return sendError(res, 503, "err.common.retryLater", "TOSS_NOT_CONFIGURED");
    await storage.incrementVisitCount(member.id);
    // 크레이지게임즈에 로그인한 사람은 늘 그들 이름으로(그들 규칙) — 그 계정에서 이름을 바꿨거나, 예전 10자 규칙으로 Guest 번호를 받은 사람도 맞춘다
    let name = member.name;
    const theirs = cgUsername(username);
    if (theirs && theirs !== name) { await storage.updateMember(member.id, { name: theirs }); name = theirs; }
    // mask: 고른 탈(없으면 null — 게임이 이름으로 정한다)
    const mask = onecueMaskOf(await guestFace(member.profileId).catch(() => null));
    return sendSuccess(res, { token, expiresIn: TOSS_SESSION_MS, name, isNew, mask });
}));

// 정지는 늦어도 1분 안에 먹는다. 대전 화면이 1~2초마다 묻는 길이라 매번 DB 를 읽지 않는다
const okUntil = new Map<string, number>();
const guest = asyncHandler(async (req: any, res: any, next: any) => {
    const token = /^Bearer (\S+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
    const id = readTossSession(token, Date.now());
    if (!id) return sendError(res, 401, "err.common.loginRequired", "TOSS_SESSION");
    if ((okUntil.get(id) ?? 0) < Date.now()) {
        if (await isMemberSuspended(id)) return sendError(res, 403, SUSPENDED_TEXT, ACCOUNT_SUSPENDED_CODE);
        if (okUntil.size > 5000) okUntil.clear();
        okUntil.set(id, Date.now() + 60_000);
    }
    // 브라우저가 실어 온 쿠키는 버리고 토큰의 사람으로만 — 기존 라우트의 requireAuth 가 이 값을 읽는다
    req.cookies = {};
    req.signedCookies = { hiq_user_id: id };
    req.userId = id;
    next();
});

/** 이름 바꾸기 — 2~10자 · 제어 문자 없음 · 시간당 10번 · 욕설 거르기. 고쳤으면 null, 아니면 보낼 오류 */
async function rename(req: any, res: any, raw: unknown): Promise<string | null> {
    const name = typeof raw === "string" ? raw.normalize("NFC").replace(/\s+/g, " ").trim() : "";
    const len = [...name].length;
    if (len < 2 || len > TOSS_NAME_MAX || /[\p{C}]/u.test(name)) { sendError(res, 400, "err.sim.badInput", "BAD_NAME"); return null; }
    const key = `toss-name:${req.userId}`;
    if (overLimit(key, RENAME.max, RENAME.windowMs)) { sendError(res, 429, "err.sim.tooManyTries", "TOO_MANY"); return null; }
    countHit(key, RENAME.windowMs);
    const screened = screenMemberProfile({ name });
    if (!screened.ok) { sendError(res, 400, screened.reason, "NAME_FILTERED"); return null; }
    await storage.updateMember(req.userId, { name });
    return name;
}

router.patch("/name", guest, asyncHandler(async (req: any, res: any) => {
    const name = await rename(req, res, req.body?.name);
    if (name !== null) return sendSuccess(res, { name });
}));

// ONE CUE 내 프로필(2026-12-17). 탈은 정해 둔 9개 이름만 받는다 — 아무 그림 주소나 프로필 사진 칸에 넣지 못하게.
// 이름은 /name 과 같은 규칙이고, 바뀌지 않았으면 횟수를 세지 않는다(탈만 바꿔도 이름 한도를 깎지 않게).
router.patch("/profile", guest, asyncHandler(async (req: any, res: any) => {
    const body = req.body ?? {};
    const wantName = body.name !== undefined, wantMask = body.mask !== undefined;
    if ((!wantName && !wantMask) || (wantMask && !isOnecueMask(body.mask))) return sendError(res, 400, "err.sim.badInput", "BAD_INPUT");
    const me = await storage.getMemberById(req.userId);
    if (!me) return sendError(res, 401, "err.common.loginRequired", "TOSS_SESSION");
    let mask = onecueMaskOf(await guestFace(me.profileId));
    // 탈을 먼저 — 이름이 걸려 실패해도 탈은 바뀐다(따로 고른 것이라)
    if (wantMask && body.mask !== mask) {
        if (!me.profileId || !(await setGuestFace(me.profileId, onecueMaskUrl(body.mask), (cur) => onecueMaskOf(cur) !== null))) return sendError(res, 409, "err.sim.badInput", "FACE_LOCKED");
        mask = body.mask;
    }
    let name = me.name;
    const asked = typeof body.name === "string" ? body.name.normalize("NFC").replace(/\s+/g, " ").trim() : body.name;
    if (wantName && asked !== me.name) {
        const got = await rename(req, res, body.name);
        if (got === null) return;
        name = got;
    }
    return sendSuccess(res, { name, mask });
}));

router.use("/sim", (req: any, res: any, next: any) => {
    if (!tossPathAllowed(req.method, req.path)) return sendError(res, 404, "err.sim.matchNotFound");
    next();
}, guest, (req: any, res: any, next: any) => {
    // simMatch 의 길은 /sim/… 로 시작한다 — 여기서 떼인 앞부분을 되돌려 넘긴다
    const url = req.url;
    req.url = `/sim${url}`;
    simMatchRouter(req, res, (e?: unknown) => { req.url = url; if (e) return next(e); return sendError(res, 404, "err.sim.matchNotFound"); });
});

// ── 등산 미니앱 ── 규칙 · 저장은 랭큐 등산과 한 벌이다. 사진은 늘 '나만 보기'로 적는다(그 앱에는 공개 · 신고 화면이 없다)
const UPLOAD = { max: 60, windowMs: 60 * 60_000 };
const hk = Router();
hk.use("/hiking", hikingRouter, hikingWishesRouter, hikingGoalsRouter, hikingMarksRouter);
hk.use("/trails", trailsRouter);
hk.use("/festivals", festivalsRouter);
const photoOnly = (ok: (category: unknown) => boolean) => (req: any, res: any, next: any) => {
    if (!ok(req.body?.category)) return sendError(res, 400, "err.member.imageRequired");
    const key = `toss-upload:${req.userId}`;
    if (overLimit(key, UPLOAD.max, UPLOAD.windowMs)) return sendError(res, 429, "err.common.retryLater", "TOO_MANY");
    countHit(key, UPLOAD.windowMs);
    next();
};
hk.post("/upload", photoOnly((c) => c === HIKING_PHOTO_CATEGORY || c === HIKING_THUMB_CATEGORY), memberRouter);
router.use("/hk", (req: any, res: any, next: any) => {
    const kind = tossHikingPath(req.method, req.path);
    if (!kind) return sendError(res, 404, "없는 길이에요");
    if (kind === "mine") return guest(req, res, next);
    req.cookies = {}; req.signedCookies = {};
    next();
}, (req: any, _res: any, next: any) => {
    if (req.method === "POST" && req.path === "/hiking/photos") req.body = { ...req.body, isPublic: false };
    next();
}, hk, (_req: any, res: any) => sendError(res, 404, "없는 길이에요"));

// ── 골프 미니앱 ── 라운드 · 도장 · 여권은 랭큐 골프와 한 벌이다(랭큐 회원과 같은 라운드에 들 수 있다).
// 타당(포인트) 게임은 만들지 못하고, 사진은 늘 '나와 동반자만'이다 — 약관 동의 · 신고 · 차단은 랭큐와 같은 길을 쓴다.
const SCAN = { max: 10, windowMs: 60 * 60_000 };     // 스코어카드 읽기는 한 장마다 돈이 든다
const gf = Router();
gf.post("/golf/match/create", (req: any, _res: any, next: any) => {
    const { stake: _s, useDouble: _u, doublingMode: _d, birdieAmount: _b, eagleAmount: _e, ...rest } = req.body ?? {};
    req.body = { ...rest, gameMode: "stroke" };
    next();
});
gf.post(["/golf/scan/card", "/golf/match/:id/scan"], (req: any, res: any, next: any) => {
    const key = `toss-scan:${req.userId}`;
    if (overLimit(key, SCAN.max, SCAN.windowMs)) return sendError(res, 429, "스코어카드를 잠깐 많이 올렸어요. 한 시간 뒤에 다시 해 주세요", "TOO_MANY");
    countHit(key, SCAN.windowMs);
    next();
});
gf.post("/golf/match/:id/photos", (req: any, _res: any, next: any) => { req.body = { ...req.body, isPublic: false }; next(); });
gf.use("/golf", ...requireGolfAccess, golfRouter);
gf.use("/golf-courses", golfCoursesRouter);
gf.use("/golf-rank", golfRankRouter);
gf.use("/festivals", festivalsRouter);
gf.use("/community", (req: any, res: any, next: any) => {
    if (req.path === "/reports" && req.body?.targetType !== "golf_photo") return sendError(res, 400, "err.community.badReportTarget");
    next();
}, communityRouter);
gf.post("/upload", photoOnly((c) => typeof c === "string" && GOLF_PHOTO_CATEGORIES.has(c)), memberRouter);
gf.use(gameRouter, memberRouter);      // /history · /me · /me/terms — 위 허용 목록이 그 밖의 길을 이미 막았다
router.use("/gf", (req: any, res: any, next: any) => {
    const kind = tossGolfPath(req.method, req.path);
    if (!kind) return sendError(res, 404, "없는 길이에요");
    if (kind === "mine") return guest(req, res, next);
    req.cookies = {}; req.signedCookies = {};
    next();
}, gf, (_req: any, res: any) => sendError(res, 404, "없는 길이에요"));

export default router;
