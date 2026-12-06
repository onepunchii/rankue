import { useEffect, useState } from "react";
import { useSearch, useLocation } from "wouter";
import { motion, AnimatePresence } from "framer-motion";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { LucideTrophy, LucideArrowRight, LucideX, LucideMedal, LucideCheckCircle2, LucideRefreshCw, LucideLayoutGrid } from "@/lib/icons";
import confetti from "canvas-confetti";
import { useQuery } from "@tanstack/react-query";
import { HiqMember } from "@shared/schema";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { FormBadges, MatchResult } from "@/components/hiq/ui/FormBadges";
import { ShareResultButton, type SharePlayer } from "@/components/hiq/game/ShareResultCard";
import { useT } from "@/lib/i18n";
import { RealMedal, REAL_TIER_INK } from "@/components/hiq/RealMedal";
import { handiChangeKind, realTierFor } from "@shared/realTier";
import { scoringInnings } from "@shared/averageRule";
import { ballThemeOf, breakerOf } from "@shared/scoreboardOrder";
import { isDrawResult } from "@shared/drawRule";

export default function HiqGameResult() {
    const { t } = useT();
    const search = useSearch();
    const gameId = new URLSearchParams(search).get("id");
    const [result, setResult] = useState<any>(null);
    const [, setLocation] = useLocation();
    const { toast } = useToast();
    const [claiming, setClaiming] = useState<number | null>(null);
    const [isInningModalOpen, setIsInningModalOpen] = useState(false);
    const [viewingPlayer, setViewingPlayer] = useState<any>(null);

    const { data: p1 } = useQuery<HiqMember>({
        queryKey: [`/api/hiq/members/${result?.game?.player1Id}`],
        enabled: !!result?.game?.player1Id,
    });

    const { data: p2 } = useQuery<HiqMember>({
        queryKey: [`/api/hiq/members/${result?.game?.player2Id}`],
        enabled: !!result?.game?.player2Id,
    });

    const { data: p3 } = useQuery<HiqMember>({
        queryKey: [`/api/hiq/members/${result?.game?.player3Id}`],
        enabled: !!result?.game?.player3Id,
    });

    const { data: p4 } = useQuery<HiqMember>({
        queryKey: [`/api/hiq/members/${result?.game?.player4Id}`],
        enabled: !!result?.game?.player4Id,
    });

    useEffect(() => {
        if (gameId) {
            const stored = localStorage.getItem(`game_result_${gameId}`);
            if (stored) {
                const parsed = JSON.parse(stored);
                setResult(parsed);

                // Trigger confetti for any handicap update or win
                const hasUpdate = parsed.handicapUpdate1?.message || parsed.handicapUpdate2?.message;
                if (hasUpdate) {
                    setTimeout(() => {
                        confetti({
                            particleCount: 150,
                            spread: 70,
                            origin: { y: 0.6 },
                            colors: ['#006241', '#cba258', '#ffffff']
                        });
                    }, 500);
                }
            }
        }
    }, [gameId]);

    if (!result) return (
        <div className="min-h-screen bg-surface-0 flex items-center justify-center p-6">
            <Card className="rk-card w-full max-w-sm">
                <CardContent className="p-8 flex flex-col items-center text-center gap-2">
                    <LucideX className="w-8 h-8 text-black/40 mb-2" strokeWidth={2} />
                    <p className="text-[15px] font-medium text-black/55">{t("gameResult.loadError")}</p>
                    <p className="text-[12px] font-medium text-black/40 mb-4">{t("gameResult.loadErrorDesc")}</p>
                    <Button
                        onClick={() => setLocation("/dashboard")}
                        className="rk-btn-secondary w-full h-12"
                    >
                        {t("gameResult.goHome")}
                    </Button>
                </CardContent>
            </Card>
        </div>
    );

    const { game, handicapUpdate1, handicapUpdate2 } = result;
    const isPractice = game.gameMode === "practice";

    // Use winnerIndex if available (new logic), then winnerId, then score fallback
    // 무승부(shared/drawRule) — 승자가 없다. 예전 식은 승자 표시가 없으면 목표에 닿은 사람을 모두 승자로 그렸다
    const isDraw = result.draw === true || isDrawResult(game);
    const winnerIdx = result.winnerIndex;
    const p1Win = isDraw ? false : winnerIdx ? winnerIdx === 1 : (game.winnerId ? game.winnerId === game.player1Id : (game.player1Score >= game.player1Target));
    const p2Win = isDraw ? false : winnerIdx ? winnerIdx === 2 : (!isPractice && (game.winnerId ? game.winnerId === game.player2Id : (game.player2Score >= game.player2Target)));
    const p3Win = isDraw ? false : winnerIdx ? winnerIdx === 3 : (!isPractice && (game.winnerId ? game.winnerId === game.player3Id : (game.player3Score >= game.player3Target)));
    const p4Win = isDraw ? false : winnerIdx ? winnerIdx === 4 : (!isPractice && (game.winnerId ? game.winnerId === game.player4Id : (game.player4Score >= game.player4Target)));

    let totalPlayers = 1;
    if (game.player2Id || game.player2Name) totalPlayers = 2;
    if (game.player3Id || game.player3Name) totalPlayers = 3;
    if (game.player4Id || game.player4Name) totalPlayers = 4;

    // 에버 = 점수 ÷ 그 선수가 친 이닝(목표에 닿은 이닝까지) — 점수판 · 전적(서버 저장)과 같은 규칙(shared/averageRule).
    // 예전엔 점수 ÷ 경기 전체 이닝이라, 마지막 이닝을 못 친 후공과 목표 뒤 마무리 이닝이 있는 선수는 여기서만 낮게 나왔다(2026-10-23).
    // 화면 카드와 공유 카드가 같은 값을 쓴다.
    // 공유 카드의 공 색 — 점수판과 같이 초구가 흰 공(shared/scoreboardOrder). 초구 칸이 없는 옛 경기는 1번이 흰 공
    const breaker = breakerOf(game.breakPlayer, totalPlayers);
    const ballOf = (n: 1 | 2 | 3 | 4) => ["white", "yellow", "red", "blue"].indexOf(ballThemeOf(n, breaker, totalPlayers));
    const avgOf = (n: 1 | 2 | 3 | 4) => {
        const innings = result[`p${n}Innings`] ?? game[`player${n}Innings`];
        const denom = scoringInnings(innings, Number(game[`player${n}Target`] ?? 0), game.totalInnings || 0);
        return (Number(game[`player${n}Score`] || 0) / Math.max(1, denom)).toFixed(2);
    };
    const sharePlayers: SharePlayer[] = [
        {
            name: p1?.name || game.player1Name || `${t("gameResult.player")} 1`,
            score: game.player1Score,
            target: game.player1Target,
            avg: avgOf(1),
            ball: ballOf(1),
            highRun: result.p1HighRun ?? 0,
            win: p1Win,
        },
    ];
    if (!isPractice) {
        sharePlayers.push({
            name: p2?.name || game.player2Name || `${t("gameResult.player")} 2`,
            score: game.player2Score,
            target: game.player2Target,
            avg: avgOf(2),
            ball: ballOf(2),
            highRun: result.p2HighRun ?? 0,
            win: p2Win,
        });
        if (totalPlayers >= 3) {
            sharePlayers.push({
                name: p3?.name || game.player3Name || `${t("gameResult.player")} 3`,
                score: game.player3Score,
                target: game.player3Target,
                avg: avgOf(3),
                ball: ballOf(3),
                highRun: result.p3HighRun ?? 0,
                win: p3Win,
            });
        }
        if (totalPlayers >= 4) {
            sharePlayers.push({
                name: p4?.name || game.player4Name || `${t("gameResult.player")} 4`,
                score: game.player4Score,
                target: game.player4Target,
                avg: avgOf(4),
                ball: ballOf(4),
                highRun: result.p4HighRun ?? 0,
                win: p4Win,
            });
        }
    }

    const handleClaim = async (slotIdx: number) => {
        if (!gameId) return;
        setClaiming(slotIdx);
        try {
            await apiRequest(`/api/hiq/game/${gameId}/claim`, {
                method: "POST",
                body: { targetSlot: slotIdx }
            });
            toast({
                title: t("gameResult.claimSuccessTitle"),
                description: t("gameResult.claimSuccessDesc"),
            });
            window.location.reload(); // Refresh to show member data
        } catch (e: any) {
            toast({
                title: t("gameResult.claimFailTitle"),
                description: e.message || t("gameResult.claimFailDesc"),
                variant: "destructive"
            });
        } finally {
            setClaiming(null);
        }
    };

    const PlayerStats = ({ name, score, target, avg, win, handicapUpdate, pNo, memberId, innings, highRun }: any) => (
        <Card className={`rk-card overflow-hidden ${win ? 'border-brand' : ''}`}>
            <CardContent className="p-6">
                <div className="flex justify-between items-start mb-4">
                    <div>
                        <p className={`text-[12px] font-semibold ${win ? 'text-brand' : 'text-black/55'}`} data-testid="result-outcome">
                            {isDraw ? t("gameResult.draw") : win ? t("gameResult.winner") : t("gameResult.score")}
                        </p>
                        <h3 className="text-[17px] font-semibold text-[rgba(0,0,0,0.87)] truncate max-w-[120px]">{name || `${t("gameResult.player")} ${pNo}`}</h3>
                    </div>
                    {win && <LucideMedal className="w-8 h-8 text-brand" strokeWidth={2.5} />}
                </div>

                <div className="flex items-baseline gap-2 mb-4">
                    <span className="text-[44px] leading-none font-bold tabular-nums tracking-tight text-[rgba(0,0,0,0.87)]">{score}</span>
                    <span className="text-black/40 font-medium text-xl tabular-nums">/ {target}</span>
                </div>

                <div className="grid grid-cols-3 gap-2 pt-4 border-t border-black/10">
                    <div>
                        <p className="text-[12px] font-medium text-black/55 mb-0.5">{t("gameResult.avg")}</p>
                        <p className={`text-lg font-bold tabular-nums ${win ? 'text-brand' : 'text-[rgba(0,0,0,0.87)]'}`}>{avg}</p>
                    </div>
                    <div className="text-center border-x border-black/10">
                        <p className="text-[12px] font-medium text-black/55 mb-0.5">{t("gameResult.highRun")}</p>
                        <p className={`text-lg font-bold tabular-nums ${win ? 'text-brand' : 'text-[rgba(0,0,0,0.87)]'}`}>{highRun}</p>
                    </div>
                    <div className="text-right">
                        <p className="text-[12px] font-medium text-black/55 mb-1.5">{t("gameResult.status")}</p>
                        <div className="flex justify-end">
                            <FormBadges results={[isDraw ? "D" : win ? "W" : "L"] as MatchResult[]} size={26} />
                        </div>
                    </div>
                </div>

                <div className="mt-4 pt-4 border-t border-black/10">
                    <Button
                        variant="ghost"
                        onClick={() => {
                            setViewingPlayer({ name: name || `${t("gameResult.player")} ${pNo}`, score, target, avg, innings });
                            setIsInningModalOpen(true);
                        }}
                        className="rk-btn-secondary w-full h-10 text-xs gap-2"
                    >
                        <LucideLayoutGrid className="w-4 h-4 text-brand" />
                        {t("gameResult.viewInnings")}
                    </Button>
                </div>

                {memberId && pNo > 1 && (
                    <div className="mt-4 pt-4 border-t border-black/10 flex items-center gap-2 text-brand justify-center">
                        <LucideCheckCircle2 className="w-4 h-4" />
                        <span className="text-[12px] font-semibold">{t("gameResult.verifiedMember")}</span>
                    </div>
                )}

                {/* 다마가 바뀌었다(2026-10-12 — 실전에서 배지를 '얻는' 순간).
                    올랐거나 처음 생겼으면 빛살 위에 새 다마 메달을 크게. 내려간 것은 알리지 않고 작은 한 줄만(온라인 대전과 같은 원칙).
                    예전에는 내려가도 "핸디캡 상승!"이라고 적었고, 까닭은 서버의 한국어 문장 그대로였다. */}
                {handicapUpdate?.message && (() => {
                    const kind = handiChangeKind(handicapUpdate.oldHandi, handicapUpdate.newHandi);
                    const g: "3c" | "4c" = game.gameType === "4c" ? "4c" : "3c";
                    const basis = typeof handicapUpdate.games === "number" && typeof handicapUpdate.avg === "number"
                        ? t("real.handiBasis").replace("{n}", String(handicapUpdate.games)).replace("{avg}", handicapUpdate.avg.toFixed(2))
                        : null;
                    if (kind === "up" || kind === "first") {
                        const tier = realTierFor(handicapUpdate.newHandi, g);
                        return (
                            <div className="rank-hall mt-4" data-testid="handi-promo">
                                <div className="hall-promo relative overflow-hidden rounded-[22px] px-4 pt-4 pb-4 text-center" style={{ ["--promo" as string]: tier ? REAL_TIER_INK[tier.id] : "#e8c46a" }}>
                                    <span className="hall-rays" aria-hidden="true" />
                                    <span className="hall-pop relative inline-block"><RealMedal game={g} handi={handicapUpdate.newHandi} size={112} /></span>
                                    <p className="relative text-[13px] font-black mt-1 text-[#F5C443]">{t(kind === "first" ? "real.handiFirst" : "real.handiUp")}</p>
                                    <p className="relative rk-num text-[26px] font-black text-white leading-tight">
                                        {kind === "first" ? handicapUpdate.newHandi : <>{handicapUpdate.oldHandi} → {handicapUpdate.newHandi}</>}
                                    </p>
                                    <p className="relative rk-num text-[12px] font-bold text-white/75 mt-1 break-keep">
                                        {tier ? t("real.tierOf").replace("{tier}", t(tier.nameKey)) : null}
                                        {tier && basis ? " · " : null}
                                        {basis}
                                    </p>
                                </div>
                            </div>
                        );
                    }
                    if (kind === "down") {
                        return (
                            <p className="mt-4 text-center text-[12px] font-semibold text-black/50 rk-num" data-testid="handi-adjusted">
                                {t("real.handiChanged")} · {handicapUpdate.oldHandi} → {handicapUpdate.newHandi}
                            </p>
                        );
                    }
                    return null;
                })()}
            </CardContent>
        </Card>
    );

    return (
        <div className="min-h-screen bg-surface-0 text-[rgba(0,0,0,0.87)] p-6 flex flex-col items-center justify-center font-sans">
            <motion.div
                initial={{ opacity: 0, y: -20 }}
                animate={{ opacity: 1, y: 0 }}
                className="text-center mb-10"
            >
                <h1 className="text-[26px] font-bold tracking-tight mb-1 text-brand">{t("gameResult.gameOver")}</h1>
                <p className="text-black/55 font-medium text-[12px] bg-black/[0.04] px-3 py-1 rounded-full inline-block">
                    {isPractice ? t("gameResult.practiceSession") : t("gameResult.matchResult")} • {game.totalInnings}{t("gameResult.inningsSuffix")}
                </p>
            </motion.div>

            <div className={`w-full max-w-4xl grid ${totalPlayers > 2 ? 'grid-cols-2' : 'grid-cols-1 md:grid-cols-2'} gap-4 mb-8`}>
                <PlayerStats
                    name={p1?.name}
                    score={game.player1Score}
                    target={game.player1Target}
                    avg={avgOf(1)}
                    win={p1Win}
                    handicapUpdate={handicapUpdate1}
                    pNo={1}
                    innings={result.p1Innings}
                    highRun={result.p1HighRun}
                />

                {!isPractice && (
                    <>
                        <PlayerStats
                            name={p2?.name || game.player2Name}
                            score={game.player2Score}
                            target={game.player2Target}
                            avg={avgOf(2)}
                            win={p2Win}
                            handicapUpdate={handicapUpdate2}
                            pNo={2}
                            memberId={game.player2Id}
                            innings={result.p2Innings}
                            highRun={result.p2HighRun}
                        />
                        {totalPlayers >= 3 && (
                            <PlayerStats
                                name={p3?.name || game.player3Name}
                                score={game.player3Score}
                                target={game.player3Target}
                                avg={avgOf(3)}
                                win={p3Win}
                                pNo={3}
                                memberId={game.player3Id}
                                innings={result.p3Innings}
                                highRun={result.p3HighRun}
                            />
                        )}
                        {totalPlayers >= 4 && (
                            <PlayerStats
                                name={p4?.name || game.player4Name}
                                score={game.player4Score}
                                target={game.player4Target}
                                avg={avgOf(4)}
                                win={p4Win}
                                pNo={4}
                                memberId={game.player4Id}
                                innings={result.p4Innings}
                                highRun={result.p4HighRun}
                            />
                        )}
                    </>
                )}
            </div>

            <div className="w-full max-w-md flex flex-col gap-3">
                {/* 결과 이미지 공유가 가장 값싼 유입 경로라 여기서는 이게 주 동선이다. */}
                <ShareResultButton
                    gameId={gameId}
                    data={{
                        players: sharePlayers,
                        innings: game.totalInnings,
                        gameType: game.gameType,
                        isPractice,
                        playedAt: game.playedAt,
                    }}
                    className="w-full h-16 rounded-2xl text-lg"
                />
                <Button
                    variant="ghost"
                    onClick={() => setLocation("/dashboard")}
                    className="rk-btn-secondary w-full h-16 rounded-2xl text-lg gap-2"
                >
                    <LucideArrowRight className="w-5 h-5" />
                    {t("gameResult.goHome")}
                </Button>
            </div>

            <Dialog open={isInningModalOpen} onOpenChange={setIsInningModalOpen}>
                <DialogContent className="bg-white border-black/[0.08] text-[rgba(0,0,0,0.87)] rounded-card max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="text-xl font-bold flex items-center gap-2">
                            <LucideLayoutGrid className="w-5 h-5 text-brand" />
                            {t("gameResult.inningsRecord")}
                        </DialogTitle>
                        <DialogDescription className="text-black/55">
                            {viewingPlayer?.name}{t("gameResult.inningsDescSuffix")}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="py-4 space-y-4">
                        <div className="bg-black/[0.04] rounded-2xl p-4 max-h-[40vh] overflow-y-auto">
                            <div className="space-y-3">
                                <div className="space-y-1">
                                    <div className="flex justify-between text-[12px] font-semibold text-black/55">
                                        <span>{t("gameResult.inningTrend")}</span>
                                        <span className="text-black/55 tabular-nums">{t("gameResult.totalPrefix")}{game.totalInnings}{t("gameResult.inningsSuffix")}</span>
                                    </div>
                                    <div className="grid grid-cols-5 gap-2 mt-2">
                                        {(viewingPlayer?.innings || []).map((inningScore: number, i: number) => (
                                            <div key={i} className="flex flex-col items-center gap-1">
                                                <span className="text-[12px] text-black/40 tabular-nums">{i + 1}</span>
                                                <div className="w-full h-10 flex items-center justify-center rounded-tile text-xs font-semibold tabular-nums bg-white text-brand">
                                                    {inningScore}
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <DialogFooter>
                        <Button
                            onClick={() => setIsInningModalOpen(false)}
                            className="rk-btn-secondary w-full h-12"
                        >
                            {t("gameResult.close")}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
