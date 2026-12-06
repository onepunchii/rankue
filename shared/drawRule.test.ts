import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { isDrawNow, reachedCount, drawSlotsOf, isDrawResult, DRAW_RESULT } from "./drawRule";

const slot = (score: number, target = 20, present = true, finishLeft = 0) => ({ present, target, score, finishLeft });

describe("무승부 규칙(2026-12-06)", () => {
    it("둘 이상이 목표에 닿아야 무승부 — 한 사람이면 아니다", () => {
        expect(isDrawNow([slot(20), slot(20)])).toBe(true);
        expect(isDrawNow([slot(20), slot(19)])).toBe(false);
        expect(isDrawNow([slot(0), slot(0)])).toBe(false);
    });
    it("목표가 달라도 저마다 닿으면 무승부, 목표 없는 자리(0)와 빈 자리는 세지 않는다", () => {
        expect(isDrawNow([slot(20, 20), slot(15, 15)])).toBe(true);
        expect(isDrawNow([slot(20), slot(0, 0)])).toBe(false);
        expect(isDrawNow([slot(20), slot(20, 20, false)])).toBe(false);
    });
    it("마무리 룰이 남은 사람은 아직 끝난 사람이 아니다", () => {
        expect(isDrawNow([slot(20), slot(20, 20, true, 1)])).toBe(false);
        expect(reachedCount([slot(20), slot(20, 20, true, 0), slot(20, 20, true, 2)])).toBe(2);
    });
    it("경기 행에서 자리를 뽑는다 — 종료 요청의 점수가 먼저, 게스트(이름만)도 사람이다", () => {
        const game = { player1Id: "a", player2Name: "손님", player1Target: 20, player2Target: 20, player1Score: 3, player2Score: 20 };
        expect(isDrawNow(drawSlotsOf(game))).toBe(false);
        expect(isDrawNow(drawSlotsOf(game, { 1: 20 }))).toBe(true);
    });
    it("끝난 경기의 무승부는 result 로만 안다 — 승자가 빈 것(게스트 승)과 다르다", () => {
        expect(isDrawResult({ result: DRAW_RESULT })).toBe(true);
        expect(isDrawResult({ result: null })).toBe(false);
        expect(isDrawResult(undefined)).toBe(false);
    });
});

describe("무승부가 닿는 곳(소스 고정)", () => {
    const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
    it("서버: 무승부는 RP 를 건드리지 않고, 어드민 삭제도 되돌리지 않는다", () => {
        const repo = read("server/storage/game.repo.ts");
        expect(repo).toContain("if (game.isRanked && !isDraw)");
        expect(repo).toContain("game.isRanked && billiards && game.result !== DRAW_RESULT");
    });
    it("점수판: 동점이면 무승부로 끝내고 카드 글자가 바뀐다 · 결과 화면은 둘 다 승자로 그리지 않는다", () => {
        expect(read("client/src/hooks/useGameScore.ts")).toContain("= tied ? { draw: true } : asked;");
        expect(read("client/src/components/hiq/game/PlayerCard.tsx")).toContain('isDraw ? t("playerCard.draw") : t("playerCard.finish")');
        expect(read("client/src/pages/hiq/game/result.tsx")).toContain("const p1Win = isDraw ? false :");
    });
    it("다섯 언어에 무승부 문구가 있다", () => {
        for (const l of ["ko", "en", "es", "vi", "tr"]) {
            const c = read(`client/src/lib/i18n/${l}.ts`);
            for (const k of ["playerCard.draw", "gameResult.draw", "historyList.draw", "sharedResult.draw"]) expect(c, `${l} ${k}`).toContain(`"${k}"`);
            expect(read(`shared/i18n/${l}.ts`), l).toContain('"err.game.drawInBracket"');
        }
    });
});
