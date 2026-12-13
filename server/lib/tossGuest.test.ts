import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exchangeTossCode, packTossSession, parseExchange, readPem, readTossSession, tossAppOf, tossDevLogin, tossGolfPath, tossHikingPath, tossKeyDigest, tossOriginAllowed, tossPathAllowed, TOSS_SESSION_MS } from "./tossGuest.js";
import { isLoginPhone, isTossGuestPhone, TOSS_PHONE_PREFIX } from "../../shared/loginPhone.js";

const ID = "11111111-2222-4333-8444-555555555555", NOW = 1_800_000_000_000;
beforeEach(() => { vi.stubEnv("COOKIE_SECRET", "test-only"); vi.stubEnv("TOSS_MTLS_CERT", ""); vi.stubEnv("TOSS_MTLS_KEY", ""); vi.stubEnv("VERCEL", ""); });
afterEach(() => vi.unstubAllEnvs());

describe("토스 토큰", () => {
    it("만든 토큰은 12시간 동안만 그 회원이다", () => {
        const t = packTossSession(ID, NOW)!;
        expect(readTossSession(t, NOW + 1000)).toBe(ID);
        expect(readTossSession(t, NOW + TOSS_SESSION_MS)).toBeNull();
    });
    it("회원 id · 만료 · 서명을 바꾸면 버린다", () => {
        const [v, id, exp, sig] = packTossSession(ID, NOW)!.split(".");
        expect(readTossSession([v, id.replace("1111", "2111"), exp, sig].join("."), NOW)).toBeNull();
        expect(readTossSession([v, id, String(Number(exp) + 1), sig].join("."), NOW)).toBeNull();
        expect(readTossSession([v, id, exp, `A${sig.slice(1)}`].join(".") === [v, id, exp, sig].join(".") ? "x" : [v, id, exp, `${sig[0] === "A" ? "B" : "A"}${sig.slice(1)}`].join("."), NOW)).toBeNull();
        for (const bad of [undefined, null, "", ID, {}, "t1..."]) expect(readTossSession(bad, NOW)).toBeNull();
    });
    it("비밀이 없으면 만들지도 읽지도 않는다", () => {
        const t = packTossSession(ID, NOW);
        vi.stubEnv("COOKIE_SECRET", "");
        expect(packTossSession(ID, NOW)).toBeNull();
        expect(readTossSession(t, NOW)).toBeNull();
    });
});

describe("토스 코드 교환", () => {
    it("토스는 실패도 HTTP 200 으로 준다", () => {
        expect(parseExchange(200, JSON.stringify({ resultType: "SUCCESS", success: { anonKey: "abcdefgh1234" } }))).toEqual({ ok: true, anonKey: "abcdefgh1234" });
        expect(parseExchange(200, JSON.stringify({ resultType: "FAIL", error: { errorCode: "4011" }, success: null }))).toEqual({ ok: false, reason: "rejected" });
        expect(parseExchange(200, JSON.stringify({ resultType: "FAIL", error: { errorCode: "4095" }, success: null }))).toEqual({ ok: false, reason: "busy" });
        expect(parseExchange(500, "")).toEqual({ ok: false, reason: "upstream" });
        expect(parseExchange(200, "<html>")).toEqual({ ok: false, reason: "upstream" });
    });
    it("인증서가 없으면 꺼져 있다", async () => {
        expect(await exchangeTossCode("abc")).toEqual({ ok: false, reason: "not-configured" });
        expect(await exchangeTossCode("")).toEqual({ ok: false, reason: "bad-code" });
        expect(await exchangeTossCode({})).toEqual({ ok: false, reason: "bad-code" });
    });
    it("시험용 로그인은 배포된 서버에서 절대 열리지 않는다", async () => {
        vi.stubEnv("TOSS_DEV_LOGIN", "1");
        for (const [env, vercel] of [["production", ""], ["development", "1"], ["production", "1"], ["test", ""]]) {
            vi.stubEnv("NODE_ENV", env); vi.stubEnv("VERCEL", vercel);
            expect(tossDevLogin()).toBe(false);
            expect(tossOriginAllowed("http://localhost:5183")).toBe(false);
            expect(await exchangeTossCode("dev:a")).toEqual({ ok: false, reason: "not-configured" });
        }
        vi.stubEnv("NODE_ENV", "development"); vi.stubEnv("VERCEL", "");
        expect((await exchangeTossCode("dev:a")).ok).toBe(true);
    });
    it("PEM 은 그대로 · 줄바꿈 글자 · base64 를 다 읽는다", () => {
        const pem = "-----BEGIN X-----\nAAAA\n-----END X-----";
        expect(readPem(pem)).toBe(pem);
        expect(readPem(pem.replace(/\n/g, "\\n"))).toBe(pem);
        expect(readPem(Buffer.from(pem).toString("base64"))).toBe(pem);
        expect(readPem("hello")).toBeNull();
    });
});

describe("열어 둔 곳", () => {
    it("미니앱 주소만", () => {
        expect(tossOriginAllowed("https://onecue.apps.tossmini.com")).toBe(true);
        expect(tossOriginAllowed("https://onecue.private-apps.tossmini.com")).toBe(true);
        for (const o of ["https://other.apps.tossmini.com", "https://onecue.apps.tossmini.com.evil.kr", "http://onecue.apps.tossmini.com", "null", undefined]) expect(tossOriginAllowed(o)).toBe(false);
    });
    it("대전에 필요한 길만", () => {
        for (const [m, p] of [["GET", "/rooms"], ["GET", "/matches"], ["GET", "/handicap"], ["GET", "/matches/code/ABC123"], ["GET", `/matches/${ID}`], ["GET", `/matches/${ID}/shots`], ["GET", `/matches/${ID}/chats`],
            ["POST", "/matches"], ["POST", "/matches/code/ABC123/join"], ["POST", `/matches/${ID}/join`], ["POST", `/matches/${ID}/shots`], ["POST", `/matches/${ID}/chats/3/report`]]) expect(tossPathAllowed(m, p), `${m} ${p}`).toBe(true);
        for (const [m, p] of [["GET", "/opponents"], ["GET", "/watch"], ["POST", `/matches/${ID}/invite`], ["GET", `/matches/${ID}/rapport`], ["DELETE", `/matches/${ID}`], ["GET", "/../me"], ["POST", "/cup"], ["GET", "/rooms/x"]]) expect(tossPathAllowed(m, p), `${m} ${p}`).toBe(false);
    });
});

describe("등산 미니앱", () => {
    it("부른 출처로 앱을 가른다", () => {
        expect(tossAppOf("https://rankue-hiking.private-apps.tossmini.com")).toBe("hiking");
        expect(tossAppOf("https://onecue.apps.tossmini.com")).toBe("cue");
        expect(tossAppOf(undefined)).toBe("cue");
        expect(tossOriginAllowed("https://rankue-hiking.apps.tossmini.com")).toBe(true);
    });
    it("누구나 보는 것과 내 것을 가르고, 나머지는 닫는다", () => {
        for (const p of ["/hiking/hub", "/hiking/mountains", "/hiking/mountains/bukhansan", "/hiking/mountains/bukhansan/weather", "/hiking/featured-photos", "/trails", "/trails/haeparang/1", "/festivals", "/festivals/picks", "/festivals/123/weather"]) expect(tossHikingPath("GET", p), p).toBe("open");
        for (const [m, p] of [["GET", "/hiking/me/stamps"], ["GET", "/hiking/me/goal"], ["GET", "/trails/me"], ["POST", "/hiking/summits"], ["POST", "/hiking/summits/record-many"], ["POST", "/upload"], ["PUT", "/hiking/mountains/x/wish"], ["DELETE", "/hiking/mountains/x/wish"], ["DELETE", "/hiking/photos/1"]]) expect(tossHikingPath(m, p), `${m} ${p}`).toBe("mine");
        for (const [m, p] of [["GET", "/me"], ["GET", "/hiking/crews/1/summits"], ["GET", "/hiking/crews/1/wishes"], ["GET", "/hiking/recent-photos"], ["GET", "/hiking/mountains/x/photos"], ["PUT", "/hiking/photos/1/cheer"], ["PATCH", "/hiking/photos/1"], ["POST", "/hiking/map-load"], ["GET", "/hiking/../me"], ["PATCH", "/me"], ["GET", "/admin/stats"]]) expect(tossHikingPath(m, p), `${m} ${p}`).toBeNull();
    });
});

describe("골프 미니앱", () => {
    it("부른 출처로 앱을 가른다", () => {
        expect(tossAppOf("https://rankue-golf.apps.tossmini.com")).toBe("golf");
        expect(tossOriginAllowed("https://rankue-golf.private-apps.tossmini.com")).toBe(true);
    });
    it("누구나 보는 것과 내 것을 가르고, 조인 · 부킹 · 회원권 · 크루는 닫는다", () => {
        for (const p of ["/golf-courses", "/golf-courses/regions", "/golf-courses/by-id/12", "/golf-courses/88cc", "/golf-courses/88cc/weather", "/golf-courses/88cc/nearby", "/golf-rank/rankings", "/golf-rank/players/owgr/123", "/golf-rank/summary", "/festivals/picks", "/festivals/1"]) expect(tossGolfPath("GET", p), p).toBe("open");
        for (const [m, p] of [["GET", "/me"], ["GET", "/history"], ["GET", "/history/1/detail"], ["GET", "/golf/match/active"], ["GET", `/golf/match/${ID}`], ["GET", `/golf/match/${ID}/photos`], ["GET", "/golf/passport-stats"], ["GET", "/golf/clubs"], ["GET", "/golf/clubs/7/courses"], ["GET", "/golf/passport/footprints/share"],
            ["POST", "/golf/match/create"], ["POST", "/golf/match/join"], ["POST", `/golf/match/${ID}/score`], ["POST", `/golf/match/${ID}/checkin`], ["POST", "/golf/scan/record"], ["POST", "/me/terms"], ["POST", "/community/reports"], ["POST", "/community/blocks"], ["POST", "/upload"], ["DELETE", `/golf/photos/${ID}`]]) expect(tossGolfPath(m, p), `${m} ${p}`).toBe("mine");
        for (const [m, p] of [["GET", "/golf/bookings"], ["POST", "/golf/bookings"], ["GET", "/golf/joins"], ["GET", "/golf/places"], ["POST", "/golf/membership/orders"], ["POST", "/golf/clubs/7/courses"], ["PATCH", `/golf/photos/${ID}`], ["GET", "/golf-courses/listings"], ["GET", "/golf-courses/open-tees"], ["GET", "/golf-courses/alerts/mine"], ["GET", "/golf-courses/88cc/photos"], ["PUT", "/golf-courses/88cc/watch"],
            ["PUT", "/golf-rank/players/owgr/1/follow"], ["GET", "/golf-rank/players/owgr/1/cheers"], ["PATCH", "/me"], ["DELETE", "/me"], ["GET", "/community/posts"], ["GET", "/golf/arcade/rooms"], ["GET", "/golf/../me"], ["GET", "/admin/stats"]]) expect(tossGolfPath(m, p), `${m} ${p}`).toBeNull();
    });
});

describe("회원 표시", () => {
    it("전화번호 로그인에 쓸 수 없고, 키 원문이 남지 않는다", () => {
        const phone = TOSS_PHONE_PREFIX + tossKeyDigest("secret-anon-key");
        expect(isTossGuestPhone(phone)).toBe(true);
        expect(isLoginPhone(phone)).toBe(false);
        expect(phone).not.toContain("secret-anon-key");
        expect(isTossGuestPhone("social:kakao:1")).toBe(false);
    });
});
