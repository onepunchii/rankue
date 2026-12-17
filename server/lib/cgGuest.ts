/**
 * 크레이지게임즈판 한큐(ONE CUE)의 '같이 치기' 손님 로그인(2026-12-17 오너: "크레이지에 우리 랭큐 당구 올리자 … 동일한 시스템으로").
 * 토스 손님(lib/tossGuest)과 같은 길을 쓴다 — 로그인만 다르고, 받은 토큰 · 방 · 대전 · 대화는 /api/toss 의 것 그대로다.
 *
 *  - 크레이지게임즈에 로그인한 사람: 그들의 사용자 토큰(JWT, RS256)을 그들의 공개 키로 확인해 userId 를 얻는다.
 *    공개 키: https://sdk.crazygames.com/publicKey.json (docs.crazygames.com/sdk/user — "Get user token")
 *  - 손님(로그인 안 함): 게임이 그 브라우저에 한 번 만들어 둔 무작위 열쇠(16진 40~128자). 열쇠를 아는 사람이 곧 그 손님이다.
 *  - 둘 다 원문은 저장하지 않고 요약(sha256)만 회원 행 phone 에 둔다(shared/loginPhone CG_PHONE_PREFIX).
 *  - 환경변수 CRAZYGAMES_GAME_ID 를 넣으면 다른 게임이 받은 토큰은 받지 않는다(없으면 게임은 보지 않는다).
 */
import { createHash, createPublicKey, type KeyObject } from "node:crypto";
import { jwtVerify } from "jose";

type PublicKey = KeyObject;
import { tossDevLogin } from "./tossGuest.js";

const KEY_URL = "https://sdk.crazygames.com/publicKey.json";
const KEY_TTL_MS = 60 * 60_000;
export const CG_TIMEOUT_MS = 5000;
const TOKEN_MAX = 4096;

/** 크레이지게임즈가 게임을 내놓는 주소 — 그들의 CDN(games.crazygames.com)과 미리 보기 주소들. 모든 게임이 같은 주소를 쓴다 */
const CG_ORIGIN = /^https:\/\/([a-z0-9-]+\.)*crazygames\.com$/;
export const cgOriginAllowed = (origin: unknown): origin is string => typeof origin === "string" && CG_ORIGIN.test(origin);

/** 손님 열쇠 — 게임이 만든 16진 글자. 내 컴퓨터 시험(TOSS_DEV_LOGIN)에서만 dev:이름 도 받는다 */
export function cgGuestKeyOk(key: unknown): key is string {
    if (typeof key !== "string") return false;
    return /^[0-9a-f]{40,128}$/.test(key) || (tossDevLogin() && /^dev:[a-z0-9]{1,20}$/.test(key));
}

/**
 * 회원 행에 적는 요약 — 로그인한 사람과 손님 열쇠가 서로 겹치지 않게 종류를 섞는다.
 * 앞 글자 u(크레이지게임즈 로그인) · k(손님 열쇠)는 어드민 표시용(shared/loginPhone cgLoginKind, 2026-12-17) — 요약만으로는 종류를 되읽을 수 없다
 */
export const cgDigest = (kind: "user" | "key", value: string): string => (kind === "user" ? "u" : "k") + createHash("sha256").update(`rankue:cg-guest:v1:${kind}:${value}`).digest("hex");

// ── 공개 키 ── 한 시간 동안 들고 있다가, 확인에 실패하면 한 번 새로 받아 본다(그들이 키를 바꿨을 수 있다)
let cached: { key: PublicKey; at: number } | null = null;
async function publicKey(fresh: boolean): Promise<PublicKey | null> {
    if (!fresh && cached && Date.now() - cached.at < KEY_TTL_MS) return cached.key;
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), CG_TIMEOUT_MS);
    try {
        const r = await fetch(KEY_URL, { signal: ctrl.signal });
        if (!r.ok) return cached?.key ?? null;
        // 그들의 키는 'RSA PUBLIC KEY'(PKCS#1) 형식이다 — SPKI('PUBLIC KEY')만 받던 탓에 로그인한 사람이 모두 '연결 안 됨'이었다(2026-12-17 미리 보기에서 발견)
        const pem = (await r.json() as { publicKey?: unknown })?.publicKey;
        if (typeof pem !== "string" || !/-----BEGIN (RSA )?PUBLIC KEY-----/.test(pem)) return cached?.key ?? null;
        cached = { key: createPublicKey(pem), at: Date.now() };
        return cached.key;
    } catch {
        return cached?.key ?? null;
    } finally { clearTimeout(timer); }
}
/** 시험에서 공개 키 기억을 비운다 */
export const forgetCgKey = () => { cached = null; };

export type CgUser = { userId: string; username: string | null };
export type CgVerify = { ok: true; user: CgUser } | { ok: false; reason: "bad-token" | "rejected" | "unreachable" };

export async function verifyCgToken(token: unknown): Promise<CgVerify> {
    if (typeof token !== "string" || !token || token.length > TOKEN_MAX) return { ok: false, reason: "bad-token" };
    const game = process.env.CRAZYGAMES_GAME_ID?.trim();
    for (const fresh of [false, true]) {
        const key = await publicKey(fresh);
        if (!key) return { ok: false, reason: "unreachable" };
        try {
            const { payload } = await jwtVerify(token, key, { algorithms: ["RS256"] });
            const userId = payload.userId;
            if (typeof userId !== "string" || !userId || userId.length > 200) return { ok: false, reason: "rejected" };
            if (game && String(payload.gameId ?? "") !== game) return { ok: false, reason: "rejected" };
            const username = typeof payload.username === "string" ? payload.username : null;
            return { ok: true, user: { userId, username } };
        } catch (e) {
            // 서명이 안 맞으면 키가 바뀌었을 수 있어 한 번만 새로 받아 본다. 만료 · 형식 오류는 바로 끝
            const code = (e as { code?: string })?.code;
            if (fresh || code !== "ERR_JWS_SIGNATURE_VERIFICATION_FAILED") return { ok: false, reason: "rejected" };
        }
    }
    return { ok: false, reason: "rejected" };
}

/**
 * 크레이지게임즈 이름 — 그들 규칙이 '크레이지게임즈 사용자 이름을 게임에 보일 것'이라 우리 이름 길이(2~10자)보다 길어도 받는다.
 * 그들이 지어 주는 이름이 'CuckooDemon.MpEq'(16자)처럼 길다. 쓸 수 없는 이름이면 null
 */
export const CG_NAME_MAX = 20;
export function cgUsername(username: string | null | undefined): string | null {
    const u = (username ?? "").normalize("NFC").replace(/\s+/g, " ").trim(), len = [...u].length;
    return len >= 2 && len <= CG_NAME_MAX && !/[\p{C}]/u.test(u) ? u : null;
}
/** 처음 들어온 사람의 이름 — 크레이지게임즈 이름(2~20자)이 있으면 그대로, 아니면 "Guest 1234" */
export function cgGuestName(username: string | null, n: number): string {
    return cgUsername(username) ?? `Guest ${n}`;
}
