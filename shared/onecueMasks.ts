/**
 * ONE CUE(크레이지게임즈판 한큐)의 얼굴 — 탈 9개(2026-12-17 오너: "프로필수정도 가능하게 그 프로필로 대전 알림이 오고 어드민에도 표시").
 * 고른 탈은 회원 프로필 사진 칸(profiles.profile_image_url)에 랭큐 그림 주소로 들어간다 — 어드민 · 랭큐 프로필 어디서나 같은 얼굴.
 * 그림은 client/public/img/onecue/<탈>.webp(268px, 게임과 같은 파일).
 * 대전 화면에는 이 주소에서 뽑은 **탈 이름만** 보낸다 — 랭큐 회원이 직접 올린 사진이 남의 사이트(크레이지게임즈)로 나가지 않게.
 */
export const ONECUE_MASKS = ["hahoe", "bride", "scholar", "granny", "monk", "butcher", "gaksi", "tiger", "magpie"] as const;
export type OnecueMask = (typeof ONECUE_MASKS)[number];

const BASE = "https://www.rankue.co.kr/img/onecue/";

export const isOnecueMask = (v: unknown): v is OnecueMask => typeof v === "string" && (ONECUE_MASKS as readonly string[]).includes(v);
export const onecueMaskUrl = (m: OnecueMask): string => `${BASE}${m}.webp`;
/** 프로필 사진 주소 → 탈 이름. ONE CUE 탈이 아니면(직접 올린 사진 · 없음) null */
export function onecueMaskOf(url: unknown): OnecueMask | null {
    if (typeof url !== "string" || !url.startsWith(BASE)) return null;
    const m = url.slice(BASE.length).replace(/\.webp$/, "");
    return isOnecueMask(m) ? m : null;
}
