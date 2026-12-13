/**
 * 토스 앱인토스 미니앱(한큐, appName 'onecue')의 '같이 치기' 손님 로그인(2026-12-14 오너: "토스랑 랭큐 연동").
 *
 * 화면이 토스 SDK 로 받은 **일회용 코드**(createAnonymousKeyAuthCode — 5분 · 한 번)를 서버가 토스와 바꿔 익명 키를 얻는다.
 *  - 교환에는 mTLS 인증서가 있어야 한다(콘솔 > 개발 > mTLS 인증서). 인증서가 미니앱을 증명한다.
 *  - 토스는 실패도 **HTTP 200** 으로 준다(resultType "FAIL") — 상태 코드만 보면 안 된다.
 *  - 익명 키에는 이름 · 전화번호가 없다. 키 원문은 저장하지 않고 요약만 회원 행에 둔다(shared/loginPhone TOSS_PHONE_PREFIX).
 *  - 환경변수: TOSS_MTLS_CERT · TOSS_MTLS_KEY (PEM 그대로 또는 base64). 없으면 not-configured — 이 기능만 꺼진다.
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { request } from "node:https";

const EXCHANGE_URL = "https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange";
export const TOSS_TIMEOUT_MS = 6000;
const CODE_MAX = 1024;
const BODY_MAX = 16_384;

export type TossFailReason = "not-configured" | "bad-code" | "rejected" | "busy" | "timeout" | "network" | "upstream";
export type TossExchange = { ok: true; anonKey: string } | { ok: false; reason: TossFailReason };

/** 여러 줄 PEM 을 환경변수에 넣기 어려워 base64 도 받는다. PEM 이 아니면 null */
export function readPem(raw: string | undefined): string | null {
    const v = (raw ?? "").trim();
    if (!v) return null;
    const pem = v.includes("-----BEGIN") ? v.replace(/\\n/g, "\n") : Buffer.from(v, "base64").toString("utf8");
    return pem.includes("-----BEGIN") ? pem : null;
}

/**
 * 미니앱마다 인증서가 다르다 — 어느 앱에서 온 코드인지는 부른 출처로 안다(화면이 보낸 글자를 믿지 않는다).
 * 한큐(onecue)는 TOSS_MTLS_CERT · KEY, 등산은 TOSS_HIKING_MTLS_CERT · KEY, 골프는 TOSS_GOLF_MTLS_CERT · KEY.
 */
export type TossApp = "cue" | "hiking" | "golf";
const KEY_ENV: Readonly<Record<TossApp, readonly [string, string]>> = {
    cue: ["TOSS_MTLS_CERT", "TOSS_MTLS_KEY"],
    hiking: ["TOSS_HIKING_MTLS_CERT", "TOSS_HIKING_MTLS_KEY"],
    golf: ["TOSS_GOLF_MTLS_CERT", "TOSS_GOLF_MTLS_KEY"],
};
function readKeys(app: TossApp): { cert: string; key: string } | null {
    const cert = readPem(process.env[KEY_ENV[app][0]]), key = readPem(process.env[KEY_ENV[app][1]]);
    return cert && key ? { cert, key } : null;
}

/** 내 컴퓨터에서 두 사람을 흉내 낼 때만. 세 가지가 다 맞아야 열린다 — 배포된 서버(Vercel · production)에서는 켤 수 없다. */
export function tossDevLogin(): boolean {
    return process.env.NODE_ENV === "development" && !process.env.VERCEL && process.env.TOSS_DEV_LOGIN === "1";
}

/** 토스 응답(상태 코드 + 본문) → 결과. 본문의 원문은 밖으로 내보내지 않는다. */
export function parseExchange(status: number, body: string): TossExchange {
    if (status >= 500) return { ok: false, reason: "upstream" };
    let j: any;
    try { j = JSON.parse(body); } catch { return { ok: false, reason: "upstream" }; }
    const anonKey = j?.success?.anonKey;
    if (status === 200 && j?.resultType === "SUCCESS" && typeof anonKey === "string" && anonKey.length >= 8 && anonKey.length <= 512) return { ok: true, anonKey };
    // 4095 = 앱 전체의 분당 한도. 보낸 사람 잘못이 아니다
    if (String(j?.error?.errorCode ?? "") === "4095" || status === 429) return { ok: false, reason: "busy" };
    return { ok: false, reason: status === 200 || status === 400 ? "rejected" : "upstream" };
}

export async function exchangeTossCode(code: unknown, app: TossApp = "cue"): Promise<TossExchange> {
    if (typeof code !== "string" || !code || code.length > CODE_MAX) return { ok: false, reason: "bad-code" };
    if (tossDevLogin() && /^dev:[a-z0-9]{1,20}$/.test(code)) return { ok: true, anonKey: `local-only-${code}` };
    const keys = readKeys(app);
    if (!keys) return { ok: false, reason: "not-configured" };
    const payload = JSON.stringify({ code });
    return new Promise<TossExchange>((resolve) => {
        let settled = false;
        const done = (r: TossExchange) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r); } };
        let req: ReturnType<typeof request> | null = null;
        const timer = setTimeout(() => { done({ ok: false, reason: "timeout" }); req?.destroy(); }, TOSS_TIMEOUT_MS);
        try {
            req = request(EXCHANGE_URL, {
                method: "POST", cert: keys.cert, key: keys.key,
                headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) },
            }, (res) => {
                let body = "";
                res.setEncoding("utf8");
                res.on("data", (d: string) => { body += d; if (body.length > BODY_MAX) { done({ ok: false, reason: "upstream" }); req?.destroy(); } });
                res.on("end", () => {
                    const r = parseExchange(res.statusCode ?? 0, body);
                    if (!r.ok) console.warn(`[Toss] 익명 키 교환 실패: ${r.reason} (HTTP ${res.statusCode})`);
                    done(r);
                });
                res.on("error", () => done({ ok: false, reason: "network" }));
            });
            // 오류 객체에는 인증서 경로 등이 섞일 수 있어 코드만 남긴다
            req.on("error", (e: NodeJS.ErrnoException) => { if (!settled) console.warn(`[Toss] 익명 키 교환 연결 실패: ${e.code ?? "unknown"}`); done({ ok: false, reason: "network" }); });
            req.end(payload);
        } catch (e) {
            // PEM 이 깨졌으면 여기서 던진다
            console.error(`[Toss] 인증서를 읽지 못했습니다: ${(e as NodeJS.ErrnoException)?.code ?? "unknown"}`);
            done({ ok: false, reason: "not-configured" });
        }
    });
}

/** 회원 행에 적는 요약 — 키 원문을 남기지 않는다 */
export const tossKeyDigest = (anonKey: string): string => createHash("sha256").update(`rankue:toss-guest:v1:${anonKey}`).digest("hex");

// ── 토큰 ── 토스 웹뷰는 다른 출처라 쿠키가 막힐 수 있다 → Authorization 머리글로 들고 다닌다. 화면은 메모리에만 둔다.
export const TOSS_SESSION_MS = 12 * 60 * 60 * 1000;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const TOKEN_RE = new RegExp(`^t1\\.(${UUID})\\.(\\d{13})\\.([A-Za-z0-9_-]{43})$`);

function sign(memberId: string, exp: string): string | null {
    const secret = process.env.COOKIE_SECRET;
    // 용도 글자를 섞는다 — 같은 비밀로 만드는 쿠키 서명과 바꿔 쓸 수 없게
    return secret ? createHmac("sha256", secret).update(`toss-guest-session:v1:${memberId}.${exp}`).digest("base64url") : null;
}
export function packTossSession(memberId: string, nowMs: number): string | null {
    const exp = String(nowMs + TOSS_SESSION_MS), sig = sign(memberId, exp);
    return sig ? `t1.${memberId}.${exp}.${sig}` : null;
}
/** 유효한 토큰이면 회원 id, 아니면 null */
export function readTossSession(token: unknown, nowMs: number): string | null {
    const hit = typeof token === "string" ? TOKEN_RE.exec(token) : null;
    if (!hit || Number(hit[2]) <= nowMs) return null;
    const want = sign(hit[1], hit[2]);
    if (!want) return null;
    const a = Buffer.from(hit[3]), b = Buffer.from(want);
    return a.length === b.length && timingSafeEqual(a, b) ? hit[1] : null;
}

/** 부를 수 있는 출처 — 미니앱의 운영 · QR 시험 주소만. 개발 서버에서만 localhost 를 더한다 */
const APP_NAMES: Readonly<Record<string, TossApp>> = { onecue: "cue", "rankue-hiking": "hiking", "rankue-golf": "golf" };
const ORIGINS = new Map<string, TossApp>(Object.entries(APP_NAMES).flatMap(([name, app]) => [[`https://${name}.apps.tossmini.com`, app], [`https://${name}.private-apps.tossmini.com`, app]] as [string, TossApp][]));
export const tossAppOf = (origin: unknown): TossApp => (typeof origin === "string" && ORIGINS.get(origin)) || "cue";
export function tossOriginAllowed(origin: unknown): origin is string {
    if (typeof origin !== "string") return false;
    return ORIGINS.has(origin) || (tossDevLogin() && /^http:\/\/localhost:\d{2,5}$/.test(origin));
}

/**
 * 토스 손님에게 여는 대전 길 — 방 · 대전 · 대화 · 신고뿐이다. 초대(회원에게 푸시) · 회원 목록 · 관전 목록은 열지 않는다.
 * 새 길을 simMatch 에 더해도 여기 적기 전에는 토스에 열리지 않는다.
 */
const ID = `matches/${UUID}`;
const OPEN: Record<string, RegExp> = {
    GET: new RegExp(`^/(rooms|handicap|matches|matches/code/[^/]+|${ID}|${ID}/(shots|chats))$`, "i"),
    POST: new RegExp(`^/(matches|matches/code/[^/]+/join|${ID}/(join|report|rps|timeout|shots|chat|resign|claim|aim|rematch)|${ID}/chats/\\d{1,6}/(report|block))$`, "i"),
};
export const tossPathAllowed = (method: string, path: string): boolean => !!OPEN[method]?.test(path);

/**
 * 등산 미니앱에 여는 길(/api/toss/hk/… → /api/hiq/…). 크루 · 응원 · 사진 공개 · 카카오 지도는 열지 않는다.
 * open = 누구나 보는 것(토큰 없이), mine = 그 손님의 것(토큰이 있어야 한다). 새 길은 여기 적기 전에는 열리지 않는다.
 */
const HK_OPEN = /^\/(hiking\/(hub|mountains|points|summits-now|featured-photos|mountains\/[^/]+(\/(weather|nearby))?)|trails(\/[^/]+\/[^/]+(\/weather)?)?|festivals(\/(picks|layer|[^/]+(\/weather)?))?)$/;
const HK_MINE: Readonly<Record<string, RegExp>> = {
    GET: /^\/(hiking\/me\/(stamps|trips|goal|wishes|marks|photos|album)|trails\/me|trails\/[^/]+\/[^/]+\/share)$/,
    POST: /^\/(hiking\/(summits|summits\/record|summits\/record-many|trips|photos|me\/marks)|trails\/[^/]+\/[^/]+\/check|upload)$/,
    PUT: /^\/hiking\/(me\/goal|mountains\/[^/]+\/wish)$/,
    DELETE: /^\/hiking\/(me\/marks\/[^/]+|summits\/[^/]+|photos\/[^/]+|mountains\/[^/]+\/wish)$/,
};
export function tossHikingPath(method: string, path: string): "open" | "mine" | null {
    if (HK_MINE[method]?.test(path)) return "mine";
    return method === "GET" && HK_OPEN.test(path) ? "open" : null;
}

/**
 * 골프 미니앱에 여는 길(/api/toss/gf/… → /api/hiq/…). 조인 · 부킹 · 회원권 · 관심 · 알림 · 크루 · 응원 글 · 사진 공개는 열지 않는다.
 * 코스 이름 알려 주기(POST /golf/clubs/:id/courses)도 닫는다 — 모두가 보는 명부라 이름 모를 손님의 글을 받지 않는다.
 */
const GF_OPEN = /^\/(golf-courses(\/(regions|by-id\/[^/]+|(?!(?:regions|by-id|watches|alerts|listings|open-tees)(?:\/|$))[^/]+(\/(nearby|weather))?))?|golf-rank\/(rankings|movers|nations|stats|summary|players\/[a-z]+\/\d+)|festivals(\/(picks|layer|[^/]+(\/weather)?))?)$/;
const MATCH = `golf/match/${UUID}`;
const GF_MINE: Readonly<Record<string, RegExp>> = {
    GET: new RegExp(`^/(me|history|history/[^/]+/detail|golf/(match/active|hole-stats/mine|stamp-awards|stamp-depth|stamp-share|passport-stats|passport/footprints(/share)?|scan/status|photos/mine|clubs(/[^/]+/courses)?)|${MATCH}(/(hole-stats|checkin|photos))?)$`, "i"),
    POST: new RegExp(`^/(me/terms|upload|community/(reports|blocks)|golf/match/(create|join)|golf/scan/(card|record)|golf/photos/${UUID}/appeal|${MATCH}/(start|score|finish|abandon|course|hole-stats|checkin|scan|photos))$`, "i"),
    DELETE: new RegExp(`^/golf/photos/${UUID}$`, "i"),
};
export function tossGolfPath(method: string, path: string): "open" | "mine" | null {
    if (GF_MINE[method]?.test(path)) return "mine";
    return method === "GET" && GF_OPEN.test(path) ? "open" : null;
}
