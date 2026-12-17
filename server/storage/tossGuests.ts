/**
 * 앱 밖 손님 회원 찾기 · 만들기 — 토스(한큐)와 크레이지게임즈(ONE CUE). 표시는 phone 접두 하나(shared/loginPhone) — 열을 더하지 않는다.
 */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { hiqMembers, hiqStores, profiles, type HiqMember } from "../../shared/schema.js";
import { CG_PHONE_PREFIX, TOSS_PHONE_PREFIX } from "../../shared/loginPhone.js";
import { GLOBAL_STORE_SLUG } from "../../shared/systemStores.js";

type GuestKind = { prefix: string; handle: string; name: (n: number) => string; country: string | null };

async function findOrCreateGuest(kind: GuestKind, digest: string, mayCreate: () => boolean = () => true): Promise<{ member: HiqMember; isNew: boolean } | null> {
    const [home] = await db.select({ id: hiqStores.id }).from(hiqStores).where(eq(hiqStores.slug, GLOBAL_STORE_SLUG)).limit(1);
    if (!home) throw new Error("GLOBAL_STORE_NOT_SEEDED");
    const phone = `${kind.prefix}${digest}`;
    const find = async () => (await db.select().from(hiqMembers).where(and(eq(hiqMembers.storeId, home.id), eq(hiqMembers.phone, phone))).limit(1))[0];
    const had = await find();
    if (had) return { member: had, isNew: false };
    if (!mayCreate()) return null;
    const name = kind.name(randomInt(1000, 10_000));
    // 자동 핸들(player_####)은 번호가 9,000개뿐이라 손님이 몰리면 바닥난다 — 앱 손님은 따로 짓는다
    const handle = `${kind.handle}_${randomBytes(6).toString("hex")}`;
    try {
        // 프로필은 계정 정지(profiles.status)가 걸리는 자리라 같이 만든다
        const member = await db.transaction(async (tx) => {
            const [p] = await tx.insert(profiles).values({ id: randomUUID(), nickname: name, role: "user", handle, countryCode: kind.country }).returning({ id: profiles.id });
            const [m] = await tx.insert(hiqMembers).values({ storeId: home.id, phone, name, profileId: p.id, country: kind.country } as typeof hiqMembers.$inferInsert).returning();
            return m;
        });
        return { member, isNew: true };
    } catch (e) {
        // 같은 손님이 동시에 두 번 들어오면 유니크(매장 · phone)가 한쪽을 막는다 — 먼저 만든 행을 쓴다
        const raced = await find();
        if (raced) return { member: raced, isNew: false };
        throw e;
    }
}

const TOSS: GuestKind = { prefix: TOSS_PHONE_PREFIX, handle: "toss", name: (n) => `토스손님 ${n}`, country: "KR" };
export async function findOrCreateTossGuest(digest: string): Promise<{ member: HiqMember; isNew: boolean }> {
    return (await findOrCreateGuest(TOSS, digest))!;
}

/**
 * 크레이지게임즈 손님. 이름은 그들의 이름(2~10자일 때) 또는 "Guest ####", 국가는 접속 국가(없으면 비움).
 * mayCreate 가 false 면 새로 만들지 않고 null — 한 주소에서 손님을 마구 찍어 내지 못하게(라우트가 정한다).
 */
export async function findOrCreateCgGuest(digest: string, name: (n: number) => string, country: string | null, mayCreate: () => boolean): Promise<{ member: HiqMember; isNew: boolean } | null> {
    return findOrCreateGuest({ prefix: CG_PHONE_PREFIX, handle: "cg", name, country }, digest, mayCreate);
}

/** 손님의 프로필 사진 주소(ONE CUE 탈, 2026-12-17). 프로필이 없으면 null */
export async function guestFace(profileId: string | null | undefined): Promise<string | null> {
    if (!profileId) return null;
    const [p] = await db.select({ url: profiles.profileImageUrl }).from(profiles).where(eq(profiles.id, profileId)).limit(1);
    return p?.url ?? null;
}

/**
 * 손님의 얼굴을 바꾼다. 사진 칸이 비었거나 이미 ONE CUE 탈일 때만 — 다른 곳에서 넣은 사진은 덮지 않는다(그때 false).
 * isMine: 지금 값이 덮어도 되는 것인지(shared/onecueMasks onecueMaskOf) — 저장소가 그림 규칙을 몰라도 되게 밖에서 받는다.
 */
export async function setGuestFace(profileId: string, url: string, isMine: (current: string) => boolean): Promise<boolean> {
    const current = await guestFace(profileId);
    if (current && !isMine(current)) return false;
    await db.update(profiles).set({ profileImageUrl: url, updatedAt: new Date() }).where(eq(profiles.id, profileId));
    return true;
}
