import { describe, expect, it } from "vitest";
import { ONECUE_MASKS, isOnecueMask, onecueMaskOf, onecueMaskUrl } from "./onecueMasks";
import { CG_PHONE_PREFIX, cgLoginKind } from "./loginPhone";

describe("ONE CUE 탈", () => {
    it("9개 이름만 받는다", () => {
        expect(ONECUE_MASKS).toHaveLength(9);
        expect(isOnecueMask("tiger")).toBe(true);
        expect(isOnecueMask("https://evil.example/x.webp")).toBe(false);
        expect(isOnecueMask(undefined)).toBe(false);
    });
    it("주소 ↔ 이름이 오간다", () => {
        for (const m of ONECUE_MASKS) expect(onecueMaskOf(onecueMaskUrl(m))).toBe(m);
    });
    it("직접 올린 사진 · 다른 주소는 탈이 아니다(대전 화면으로 내보내지 않음)", () => {
        expect(onecueMaskOf("https://cdn.example.com/u/123.jpg")).toBeNull();
        expect(onecueMaskOf("https://www.rankue.co.kr/img/onecue/../secret.webp")).toBeNull();
        expect(onecueMaskOf(null)).toBeNull();
    });
});

describe("크레이지게임즈 손님의 들어온 방식", () => {
    it("요약 앞 글자로 구분한다", () => {
        expect(cgLoginKind(`${CG_PHONE_PREFIX}u${"a".repeat(64)}`)).toBe("user");
        expect(cgLoginKind(`${CG_PHONE_PREFIX}k${"a".repeat(64)}`)).toBe("key");
        expect(cgLoginKind("social:toss:abc")).toBeNull();
        expect(cgLoginKind("01012345678")).toBeNull();
    });
});
