import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPublicKey } from "node:crypto";
import { SignJWT, exportSPKI, generateKeyPair } from "jose";

type Pair = Awaited<ReturnType<typeof generateKeyPair>>;
import { cgDigest, cgGuestKeyOk, cgGuestName, cgOriginAllowed, cgUsername, forgetCgKey, verifyCgToken } from "./cgGuest.js";
import { CG_PHONE_PREFIX, isAppGuestPhone, isCgGuestPhone, isLoginPhone, isTossGuestPhone, TOSS_PHONE_PREFIX } from "../../shared/loginPhone.js";

/**
 * 크레이지게임즈판 손님 로그인(2026-12-17). 크레이지게임즈에 실제 요청을 보내지 않는다 — 공개 키는 여기서 만든 시험용 키를
 * 가짜 fetch 로 돌려준다. 아래 토큰 · 열쇠는 전부 시험용으로 지어낸 것이다.
 */
let theirs: Pair, other: Pair, pem = "";
const sign = (claims: Record<string, unknown>, key: Pair["privateKey"] = theirs.privateKey, exp = "1h") => new SignJWT(claims).setProtectedHeader({ alg: "RS256" }).setIssuedAt().setExpirationTime(exp).sign(key);
const served = vi.fn();

beforeAll(async () => {
    theirs = await generateKeyPair("RS256"); other = await generateKeyPair("RS256");
    pem = await exportSPKI(theirs.publicKey);
});
beforeEach(() => {
    forgetCgKey(); served.mockReset();
    served.mockImplementation(async () => new Response(JSON.stringify({ publicKey: pem }), { status: 200 }));
    vi.stubGlobal("fetch", served);
    vi.stubEnv("CRAZYGAMES_GAME_ID", ""); vi.stubEnv("NODE_ENV", "test"); vi.stubEnv("TOSS_DEV_LOGIN", ""); vi.stubEnv("VERCEL", "");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("크레이지게임즈 사용자 토큰", () => {
    it("그들의 키로 서명한 토큰이면 그 사람", async () => {
        const r = await verifyCgToken(await sign({ userId: "u-123", username: "Kim", gameId: "g1" }));
        expect(r).toEqual({ ok: true, user: { userId: "u-123", username: "Kim" } });
    });
    it("다른 키로 서명했거나 만료됐으면 버린다", async () => {
        expect((await verifyCgToken(await sign({ userId: "u-1" }, other.privateKey))).ok).toBe(false);
        expect((await verifyCgToken(await sign({ userId: "u-1" }, theirs.privateKey, "-1m"))).ok).toBe(false);
        for (const bad of [undefined, null, "", 3, "a.b.c", "x".repeat(5000)]) expect((await verifyCgToken(bad)).ok).toBe(false);
    });
    it("userId 가 없으면 버린다", async () => {
        expect(await verifyCgToken(await sign({ username: "Kim" }))).toEqual({ ok: false, reason: "rejected" });
    });
    it("게임 번호를 정해 두면 다른 게임의 토큰은 받지 않는다", async () => {
        vi.stubEnv("CRAZYGAMES_GAME_ID", "onecue");
        expect((await verifyCgToken(await sign({ userId: "u-1", gameId: "other" }))).ok).toBe(false);
        expect((await verifyCgToken(await sign({ userId: "u-1", gameId: "onecue" }))).ok).toBe(true);
    });
    it("공개 키는 한 시간 기억한다 — 토큰마다 받으러 가지 않는다", async () => {
        await verifyCgToken(await sign({ userId: "a" })); await verifyCgToken(await sign({ userId: "b" }));
        expect(served).toHaveBeenCalledTimes(1);
    });
    it("서명이 안 맞으면 키를 한 번만 새로 받아 본다(그들이 키를 바꿨을 때)", async () => {
        await verifyCgToken(await sign({ userId: "a" }));
        expect((await verifyCgToken(await sign({ userId: "a" }, other.privateKey))).ok).toBe(false);
        expect(served).toHaveBeenCalledTimes(2);
    });
    it("그들이 실제로 주는 RSA PUBLIC KEY(PKCS#1) 형식도 받는다", async () => {
        const pkcs1 = createPublicKey(pem).export({ type: "pkcs1", format: "pem" }) as string;
        expect(pkcs1).toContain("-----BEGIN RSA PUBLIC KEY-----");
        served.mockImplementation(async () => new Response(JSON.stringify({ publicKey: pkcs1 }), { status: 200 }));
        expect(await verifyCgToken(await sign({ userId: "u-9", username: "CuckooDemon.MpEq" }))).toEqual({ ok: true, user: { userId: "u-9", username: "CuckooDemon.MpEq" } });
        expect((await verifyCgToken(await sign({ userId: "u-9" }, other.privateKey))).ok).toBe(false);
    });
    it("공개 키 글이 깨졌으면 받을 수 없음으로", async () => {
        served.mockImplementation(async () => new Response(JSON.stringify({ publicKey: "-----BEGIN RSA PUBLIC KEY-----\nxx\n-----END RSA PUBLIC KEY-----" }), { status: 200 }));
        expect(await verifyCgToken(await sign({ userId: "a" }))).toEqual({ ok: false, reason: "unreachable" });
    });
    it("키를 받을 수 없으면 다시 해 달라고(로그인 실패와 구분)", async () => {
        served.mockImplementation(async () => { throw new Error("offline"); });
        expect(await verifyCgToken(await sign({ userId: "a" }))).toEqual({ ok: false, reason: "unreachable" });
    });
});

describe("손님 열쇠 · 요약 · 이름", () => {
    it("게임이 만든 16진 열쇠만 받는다", () => {
        expect(cgGuestKeyOk("a".repeat(48))).toBe(true);
        for (const bad of ["a".repeat(39), "A".repeat(48), "g".repeat(48), "a".repeat(129), "dev:a", 5, null]) expect(cgGuestKeyOk(bad)).toBe(false);
    });
    it("dev:이름 은 내 컴퓨터 시험에서만", () => {
        vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("TOSS_DEV_LOGIN", "1");
        expect(cgGuestKeyOk("dev:a")).toBe(true);
        vi.stubEnv("VERCEL", "1");
        expect(cgGuestKeyOk("dev:a")).toBe(false);
    });
    it("로그인한 사람과 손님 열쇠는 같은 글자여도 다른 회원", () => {
        expect(cgDigest("user", "abc")).not.toBe(cgDigest("key", "abc"));
        expect(cgDigest("key", "abc")).toBe(cgDigest("key", "abc"));
        expect(cgDigest("key", "abc")).toMatch(/^k[0-9a-f]{64}$/);
        expect(cgDigest("user", "abc")).toMatch(/^u[0-9a-f]{64}$/);
    });
    it("이름은 2~20자면 그들의 이름(그들 규칙: 크레이지게임즈 이름을 보일 것), 아니면 Guest 번호", () => {
        expect(cgGuestName("Kim", 1234)).toBe("Kim");
        expect(cgGuestName("CuckooDemon.MpEq", 1234)).toBe("CuckooDemon.MpEq");
        expect(cgGuestName("x".repeat(20), 1234)).toBe("x".repeat(20));
        expect(cgGuestName("x".repeat(21), 1234)).toBe("Guest 1234");
        expect(cgUsername("  Cuckoo   Demon ")).toBe("Cuckoo Demon");
        expect(cgUsername(undefined)).toBeNull();
        expect(cgGuestName(null, 42)).toBe("Guest 42");
        expect(cgGuestName("a", 42)).toBe("Guest 42");
        expect(cgGuestName("a\u0000b", 42)).toBe("Guest 42");
    });
});

describe("부를 수 있는 출처", () => {
    it("크레이지게임즈 주소(하위 주소 포함, https)만", () => {
        for (const ok of ["https://games.crazygames.com", "https://onecue.game-files.crazygames.com", "https://crazygames.com"]) expect(cgOriginAllowed(ok)).toBe(true);
        for (const bad of ["http://games.crazygames.com", "https://crazygames.com.evil.io", "https://evilcrazygames.com", "https://games.crazygames.com:8443", undefined, null]) expect(cgOriginAllowed(bad)).toBe(false);
    });
});

describe("회원 표시(phone 접두)", () => {
    it("크레이지게임즈 손님은 토스와 따로 보이고, 둘 다 앱 손님", () => {
        const cg = `${CG_PHONE_PREFIX}${"a".repeat(64)}`, toss = `${TOSS_PHONE_PREFIX}${"b".repeat(64)}`;
        expect(isCgGuestPhone(cg)).toBe(true); expect(isTossGuestPhone(cg)).toBe(false);
        expect(isAppGuestPhone(cg)).toBe(true); expect(isAppGuestPhone(toss)).toBe(true); expect(isAppGuestPhone("010-1234-5678")).toBe(false);
        // 전화번호 로그인은 이 꼴을 받지 않는다
        expect(isLoginPhone(cg)).toBe(false);
    });
});
