/**
 * 실전 점수판의 무승부(2026-12-06 — 해외 회원 문의: 초구가 먼저 목표에 닿고 후구에서 상대도 닿아 20 대 20 인데
 * 한 사람에게 승, 다른 사람에게 패가 적혔다). 오너 결정: 승부치기는 두지 않고 **무승부만** 둔다.
 *
 * 무승부 = 목표가 있는 사람 둘 이상이 저마다의 목표(다마)에 닿은 채 끝난 경기. 목표가 서로 달라도 같다.
 * 표시는 hiq_games.result = "draw"(winnerId 는 비운다). winnerId 가 빈 것만으로는 알 수 없다 — 게스트가 이긴 판도 비어 있다.
 * 무승부는 RP 를 올리지도 깎지도 않는다. 점수 · 이닝 · 에버리지는 그대로 남는다.
 *
 * 점수판(화면)과 종료 API(서버)가 같은 식을 쓴다 — 화면이 보낸 '무승부' 표시를 서버가 점수로 다시 확인한다.
 */
export const DRAW_RESULT = "draw";

export interface DrawSlot {
    /** 그 자리에 사람이 있는가(회원 id 나 게스트 이름) */
    present: boolean;
    target: number;
    score: number;
    /** 마무리 룰이 남았는가 — 남았으면 아직 끝난 사람이 아니다(화면만 안다. 서버는 비워 둔다) */
    finishLeft?: number;
}

/** 목표에 닿아 '끝낼 수 있는' 사람 수 */
export function reachedCount(slots: DrawSlot[]): number {
    return slots.filter((s) => s.present && s.target > 0 && s.score >= s.target && !((s.finishLeft ?? 0) > 0)).length;
}

/** 둘 이상이 목표에 닿았다 — 이대로 끝내면 무승부 */
export function isDrawNow(slots: DrawSlot[]): boolean {
    return reachedCount(slots) >= 2;
}

/** 경기 행(또는 그와 같은 모양)에서 자리 넷을 뽑는다. scores 를 주면 그 점수로 본다(종료 요청이 보낸 마지막 점수) */
export function drawSlotsOf(game: Record<string, any>, scores?: Partial<Record<1 | 2 | 3 | 4, number>>): DrawSlot[] {
    return ([1, 2, 3, 4] as const).map((n) => ({
        present: !!(game[`player${n}Id`] || game[`player${n}Name`]),
        target: Number(game[`player${n}Target`] ?? 0) || 0,
        score: Number(scores?.[n] ?? game[`player${n}Score`] ?? 0) || 0,
    }));
}

/** 끝난 경기가 무승부였는가 */
export function isDrawResult(game: { result?: string | null } | null | undefined): boolean {
    return game?.result === DRAW_RESULT;
}
