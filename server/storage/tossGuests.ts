/** 토스 손님 회원 찾기 · 만들기. 표시는 phone 접두(shared/loginPhone TOSS_PHONE_PREFIX) 하나 — 열을 더하지 않는다. */
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db } from "../db.js";
import { hiqMembers, hiqStores, profiles, type HiqMember } from "../../shared/schema.js";
import { TOSS_PHONE_PREFIX } from "../../shared/loginPhone.js";
import { GLOBAL_STORE_SLUG } from "../../shared/systemStores.js";

export async function findOrCreateTossGuest(digest: string): Promise<{ member: HiqMember; isNew: boolean }> {
    const [home] = await db.select({ id: hiqStores.id }).from(hiqStores).where(eq(hiqStores.slug, GLOBAL_STORE_SLUG)).limit(1);
    if (!home) throw new Error("GLOBAL_STORE_NOT_SEEDED");
    const phone = `${TOSS_PHONE_PREFIX}${digest}`;
    const find = async () => (await db.select().from(hiqMembers).where(and(eq(hiqMembers.storeId, home.id), eq(hiqMembers.phone, phone))).limit(1))[0];
    const had = await find();
    if (had) return { member: had, isNew: false };
    const name = `토스손님 ${randomInt(1000, 10_000)}`;
    // 자동 핸들(player_####)은 번호가 9,000개뿐이라 손님이 몰리면 바닥난다 — 토스 손님은 따로 짓는다
    const handle = `toss_${randomBytes(6).toString("hex")}`;
    try {
        // 프로필은 계정 정지(profiles.status)가 걸리는 자리라 같이 만든다
        const member = await db.transaction(async (tx) => {
            const [p] = await tx.insert(profiles).values({ id: randomUUID(), nickname: name, role: "user", handle, countryCode: "KR" }).returning({ id: profiles.id });
            const [m] = await tx.insert(hiqMembers).values({ storeId: home.id, phone, name, profileId: p.id, country: "KR" } as typeof hiqMembers.$inferInsert).returning();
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
