import React, { useState, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { Player, FollowedPlayerConfig, Match, ShogiMonthlyResult } from '../types/shogi';
import { PlayerStatsCharts, YearlyChartZoomModal } from './PlayerStatsCharts';
import { getPlayerTotalTitles, getPlayerEiseiTitles, formatEiseiBadgeLabel, isEiseiPlayer } from '../utils/titleUtils';
import { formatPlayerName, formatBirthDateWithAge, isPlayerOnLeave, formatPlayerLeavePeriod, isPlayerRetired, isPlayerRetiredStatus, formatPlayerRetirementDate, formatWinRate, isBoilerplateBio, formatPlayerRankAndDan, formatPlayerDanOnly, resolvePlayer, getPlayerNumberPrefix } from '../utils/playerUtils';
import { getPlayerFurigana } from '../utils/playerFurigana';
import { getStoredFiscalResults } from '../utils/storage';
import { getTodayDateString } from '../utils/dateUtils';
import results2026Json from '../data/results2026.json';
import { enrichPlayerMatches, getShogiDbSearchUrl } from '../services/shogiDbMatchEnrichment';
import { OshiConfigModal } from './OshiConfigModal';
import { OshiBadgeTag } from '../utils/badgeUtils';
import {
  X,
  Heart,
  Trophy,
  ExternalLink,
  Filter,
  Settings2,
} from 'lucide-react';
import confetti from 'canvas-confetti';

interface PlayerProfileModalProps {
  player: Player | null;
  followedConfig?: FollowedPlayerConfig;
  matches: Match[];
  allPlayers: Player[];
  onClose: () => void;
  onRemoveFollow: (playerId: string) => void;
  onToggleFollow?: (config: FollowedPlayerConfig) => void;
  onSelectMatch: (match: Match) => void;
}

export function appendMeijinRankIfMissing(rawClass: string, player: Player): string {
  const clean = (rawClass || '').trim();
  if (!clean) return clean;
  if (
    clean === '名人' ||
    clean === '白玲' ||
    clean.includes('フリークラス') ||
    clean.includes('より') ||
    /[0-9０-９]+\s*位/.test(clean)
  ) {
    return clean;
  }
  const rawMr = player.meijinRank ?? (player as Player & { meijin_rank?: number | null }).meijin_rank;
  if (typeof rawMr === 'number' && Number.isFinite(rawMr) && rawMr > 0) {
    return `${clean} ${rawMr}位`;
  }
  return clean;
}

function formatWomenJunisenClass(player: Player): string {
  if (isPlayerRetiredStatus(player)) return '';
  if ((player.rank || '').includes('白玲')) {
    return '白玲（タイトル保持）';
  }
  const raw = (player.junisenClass || '').trim();
  if (
    !raw ||
    raw === '-' ||
    raw === '－' ||
    raw === '参加棋戦' ||
    raw === '未参加' ||
    raw === 'なし' ||
    raw === '順位戦なし' ||
    raw === '女流順位戦なし' ||
    raw.includes('不参加') ||
    raw.includes('未参加')
  ) {
    return '';
  }
  const clean = raw.replace(/^白玲戦/g, '').trim();
  return appendMeijinRankIfMissing(clean, player);
}

export function formatProRyuoClass(player: Player): string {
  if (isPlayerRetiredStatus(player)) return '';
  if (player.type === 'women') return '未参加';
  if (player.ryuoClass && player.ryuoClass !== '-' && player.ryuoClass !== '参加棋戦' && player.ryuoClass !== '竜王戦参加') {
    return player.ryuoClass;
  }
  return '未参加';
}

export function formatProJunisenClass(player: Player): string {
  if (isPlayerRetiredStatus(player)) return '';
  if (player.type === 'women') return '未参加';
  if (player.junisenClass && player.junisenClass !== '-' && player.junisenClass !== '参加棋戦' && player.junisenClass !== '順位戦参加') {
    return appendMeijinRankIfMissing(player.junisenClass, player);
  }
  return '未参加';
}

export const PlayerProfileModal: React.FC<PlayerProfileModalProps> = ({
  player,
  followedConfig,
  matches,
  allPlayers,
  onClose,
  onRemoveFollow,
  onToggleFollow,
  onSelectMatch,
}) => {
  if (!player) return null;

  const [activeTab, setActiveTab] = useState<'stats' | 'results' | 'matches'>('stats');
  const [activePlayer, setActivePlayer] = useState<Player>(player);
  const [resultsFiscalYear, setResultsFiscalYear] = useState<number>(2026);
  const [resultsMonthFilter, setResultsMonthFilter] = useState<string>('all');
  const [resultsOutcomeFilter, setResultsOutcomeFilter] = useState<'all' | 'win' | 'loss'>('all');
  const [isChartZoomOpen, setIsChartZoomOpen] = useState<boolean>(false);
  const [isConfigModalOpen, setIsConfigModalOpen] = useState<boolean>(false);
  const [resultsRevision, setResultsRevision] = useState(0);

  // Lock body scroll while modal is active
  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  useEffect(() => {
    const handleResultsUpdated = () => {
      setResultsRevision((prev) => prev + 1);
    };
    window.addEventListener('shogi_results_updated', handleResultsUpdated);
    return () => window.removeEventListener('shogi_results_updated', handleResultsUpdated);
  }, []);

  useEffect(() => {
    if (!player) return;
    const latest = allPlayers && allPlayers.length > 0 ? resolvePlayer(player.id || player.name, allPlayers) : player;
    if (latest && latest.playerNumber !== 0) {
      setActivePlayer(latest);
    } else {
      setActivePlayer(player);
    }
  }, [player, allPlayers, resultsRevision]);

  // Past and upcoming matches involving this player (sorted descending by date)
  const playerMatches = useMemo(() => {
    const todayStr = getTodayDateString();
    return matches
      .filter((m) => m.player1Id === activePlayer.id || m.player2Id === activePlayer.id)
      .map((m) => {
        if (m.date < todayStr && (m.status === 'live' || m.status === 'upcoming')) {
          return { ...m, status: 'finished' as const };
        }
        return m;
      })
      .sort((a, b) => b.date.localeCompare(a.date));
  }, [matches, activePlayer.id]);

  const playerUpcomingMatches = useMemo(() => {
    const todayStr = getTodayDateString();
    return playerMatches.filter((m) => m.date >= todayStr && m.status !== 'finished');
  }, [playerMatches]);

  // Months belonging to the selected fiscal year (4月〜翌年3月)
  const fiscalYearMonths = useMemo(() => {
    const list: string[] = [];
    for (let m = 4; m <= 12; m++) {
      list.push(`${resultsFiscalYear}${String(m).padStart(2, '0')}`);
    }
    for (let m = 1; m <= 3; m++) {
      list.push(`${resultsFiscalYear + 1}${String(m).padStart(2, '0')}`);
    }
    return list;
  }, [resultsFiscalYear]);

  // Complete official match results for this player in selected fiscal year (4月〜翌年3月) with external ShogiDB2 enrichment
  const playerOfficialResults = useMemo(() => {
    const rawData = getStoredFiscalResults() || (results2026Json as Record<string, ShogiMonthlyResult[]>);
    const validMonthsSet = new Set(fiscalYearMonths);
    const flatResults: ShogiMonthlyResult[] = [];
    for (const m of Object.keys(rawData)) {
      if (validMonthsSet.has(m)) {
        flatResults.push(...(rawData[m] || []));
      }
    }
    return enrichPlayerMatches(activePlayer, resultsFiscalYear, flatResults);
  }, [activePlayer, resultsFiscalYear, fiscalYearMonths, resultsRevision]);

  // Player's statistics calculated from actual official match results in fiscal year
  const playerFiscalStats = useMemo(() => {
    const total = playerOfficialResults.length;
    let wins = 0;
    let losses = 0;
    let senteWins = 0;
    let senteLosses = 0;
    let goteWins = 0;
    let goteLosses = 0;

    for (const r of playerOfficialResults) {
      if (!r.hasResult) continue;
      if (r.isPlayerWinner) {
        wins++;
        if (r.isPlayerSente) senteWins++;
        else goteWins++;
      } else {
        losses++;
        if (r.isPlayerSente) senteLosses++;
        else goteLosses++;
      }
    }

    const decisive = wins + losses;
    const rate = decisive > 0 ? formatWinRate(wins / decisive) : '0.000';
    const ratePercent = decisive > 0 ? ((wins / decisive) * 100).toFixed(1) : '0.0';

    return {
      total,
      wins,
      losses,
      rate,
      ratePercent,
      senteWins,
      senteLosses,
      goteWins,
      goteLosses,
    };
  }, [playerOfficialResults]);

  // Months in which this player actually had games
  const availableMonths = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of playerOfficialResults) {
      counts.set(r.month, (counts.get(r.month) || 0) + 1);
    }
    const res: { key: string; short: string; count: number }[] = [];
    const sortedFiscalMonths = [...fiscalYearMonths].reverse();
    for (const m of sortedFiscalMonths) {
      if (counts.has(m)) {
        const monthNum = parseInt(m.slice(4), 10);
        const isNextYear = parseInt(m.slice(0, 4), 10) > resultsFiscalYear;
        res.push({
          key: m,
          short: isNextYear ? `翌${monthNum}月` : `${monthNum}月`,
          count: counts.get(m)!,
        });
      }
    }
    return res;
  }, [playerOfficialResults, fiscalYearMonths, resultsFiscalYear]);

  // Filtered player match results (sorted descending by date)
  const filteredPlayerResults = useMemo(() => {
    let list = playerOfficialResults;
    if (resultsMonthFilter !== 'all') {
      list = list.filter((r) => r.month === resultsMonthFilter);
    }
    if (resultsOutcomeFilter === 'win') {
      list = list.filter((r) => r.hasResult && r.isPlayerWinner);
    } else if (resultsOutcomeFilter === 'loss') {
      list = list.filter((r) => r.hasResult && !r.isPlayerWinner);
    }
    return [...list].sort((a, b) => b.date.localeCompare(a.date));
  }, [playerOfficialResults, resultsMonthFilter, resultsOutcomeFilter]);

  const handleSelectResultMatch = (
    r: ShogiMonthlyResult & { isPlayerWinner: boolean; hasResult: boolean; opponentName: string; isPlayerSente: boolean }
  ) => {
    onClose();
    const p1 = resolvePlayer(r.sentePlayerId || r.sente, allPlayers, r.sente);
    const p2 = resolvePlayer(r.gotePlayerId || r.gote, allPlayers, r.gote);

    const sClean = (r.sente || '').replace(/\s+/g, '');
    const gClean = (r.gote || '').replace(/\s+/g, '');
    const wClean = (r.winner || '').replace(/\s+/g, '');
    const isSenteWin =
      (Boolean(wClean) && wClean === sClean) ||
      Boolean(r.senteMark && (r.senteMark.includes('○') || r.senteMark.includes('□')));
    const isGoteWin =
      (Boolean(wClean) && wClean === gClean) ||
      Boolean(r.goteMark && (r.goteMark.includes('○') || r.goteMark.includes('□')));
    const resolvedWinnerId = isSenteWin
      ? (p1?.id || r.sente)
      : isGoteWin
      ? (p2?.id || r.gote)
      : undefined;
    const resolvedWinnerName = isSenteWin ? r.sente : isGoteWin ? r.gote : '';

    const isFusen =
      r.resultType === 'fusen' ||
      Boolean(
        (r.senteMark && (r.senteMark.includes('□') || r.senteMark.includes('■'))) ||
        (r.goteMark && (r.goteMark.includes('□') || r.goteMark.includes('■')))
      );

    const m: Match = {
      id: r.id,
      tournament: r.tournament,
      category: r.category,
      round: r.note || '公式戦',
      date: r.date,
      time: '10:00',
      player1Id: p1?.id || `p1-${r.sente}`,
      player2Id: p2?.id || `p2-${r.gote}`,
      sentePlayerId: p1?.id || `p1-${r.sente}`,
      gotePlayerId: p2?.id || `p2-${r.gote}`,
      status: 'finished',
      venue: r.venue || '東京・将棋会館',
      timeControl: '公式持ち時間',
      endCondition: isFusen ? '不戦' : undefined,
      broadcast: r.note?.includes('YouTube') ? ['将棋連盟YouTube'] : [],
      youtubeUrl: r.note?.includes('YouTube') ? 'https://www.youtube.com/@shogi_channel' : undefined,
      winnerId: resolvedWinnerId,
      kifuUrl: `https://shogidb2.com/search?q=${encodeURIComponent(`${r.sente} ${r.gote}`)}`,
      kifuMoves: [],
      highlights: resolvedWinnerName
        ? `${r.sente} 対 ${r.gote}（${r.tournament}）。勝者: ${resolvedWinnerName}${isFusen ? '（不戦）' : ''}。`
        : `${r.sente} 対 ${r.gote}（${r.tournament}）。結果未登録。`,
    };
    onSelectMatch(m);
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/90 touch-none"
      style={{
        transform: 'translateZ(0)',
        WebkitBackfaceVisibility: 'hidden',
        backfaceVisibility: 'hidden',
      }}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <div
        className="relative w-full max-w-3xl h-[92vh] max-h-[900px] bg-zinc-950 border border-zinc-800 rounded-3xl shadow-2xl flex flex-col overflow-hidden touch-auto overscroll-contain"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        style={{
          transform: 'translateZ(0)',
          WebkitBackfaceVisibility: 'hidden',
          backfaceVisibility: 'hidden',
          isolation: 'isolate',
        }}
      >
        {/* Top Header Banner with Player Color */}
        <div
          className="relative px-4 sm:px-6 pt-3 pb-3 text-white flex-shrink-0"
          style={{ background: activePlayer.avatarBg || 'linear-gradient(135deg, #1c1917 0%, #292524 100%)' }}
        >
          {/* Close button */}
          <button
            onClick={onClose}
            className="absolute top-3 right-3 sm:top-3.5 sm:right-4 p-1.5 rounded-full bg-black/50 hover:bg-black/70 text-zinc-300 hover:text-white transition z-20 cursor-pointer shadow-md"
            title="閉じる (Esc)"
          >
            <X size={18} />
          </button>

          {/* Top badges row (above photo and name) - with pr-12 right margin to guarantee zero overlap with top-right X button */}
          <div className="flex items-center gap-2 flex-wrap pr-12 mb-2.5">
            <span className="text-[11px] font-bold px-2.5 py-0.5 rounded-full bg-black/40 text-amber-200 border border-white/10 shadow-sm">
              {getPlayerNumberPrefix(activePlayer)} No.{activePlayer.playerNumber}
            </span>
            <span
              className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full border shadow-sm ${
                activePlayer.affiliation === 'LPSA'
                  ? 'bg-cyan-500/30 text-cyan-200 border-cyan-400/50'
                  : activePlayer.affiliation === '無所属'
                  ? 'bg-amber-500/30 text-amber-200 border-amber-400/50'
                  : 'bg-white/10 text-zinc-200 border-white/20'
              }`}
            >
              {activePlayer.affiliation || '日本将棋連盟'}
            </span>
            {isPlayerRetiredStatus(activePlayer) && (
              <span
                className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-zinc-700 text-red-400 border border-zinc-500/80"
                title={formatPlayerRetirementDate(activePlayer)}
              >
                引退
              </span>
            )}
            {isPlayerOnLeave(activePlayer) && (
              <span
                className="text-[10px] font-extrabold px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300 border border-amber-400/40"
                title={formatPlayerLeavePeriod(activePlayer)}
              >
                休場
              </span>
            )}
            {followedConfig && (
              <div className="mr-2">
                <OshiBadgeTag badge={followedConfig.badge} size="sm" />
              </div>
            )}
          </div>

          {/* Photo + Name row with Action Buttons on the right */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-0.5">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div
                className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl flex items-center justify-center text-2xl font-black font-serif-jp shadow-2xl border-2 border-white/20 overflow-hidden bg-zinc-900 flex-shrink-0"
                style={{ backgroundColor: activePlayer.type === 'women' ? '#ec4899' : '#3b82f6' }}
              >
                {activePlayer.photoUrl ? (
                  <img
                    src={activePlayer.photoUrl}
                    alt={activePlayer.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                    onError={(e) => {
                      (e.target as HTMLElement).style.display = 'none';
                    }}
                  />
                ) : (
                  activePlayer.name[0]
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2 flex-wrap">
                  <h2 className="text-xl sm:text-2xl font-black font-serif-jp tracking-wider leading-tight">
                    {formatPlayerName(activePlayer.name)}
                  </h2>
                  {activePlayer.formerName && (
                    <span className="text-xs text-zinc-400 font-medium">
                      （旧姓：{activePlayer.formerName}）
                    </span>
                  )}
                  <span className="text-xs sm:text-sm font-bold text-amber-300 font-serif-jp leading-tight">
                    {formatPlayerRankAndDan(activePlayer)}
                  </span>
                </div>
                {getPlayerFurigana(activePlayer) && (
                  <p className="text-[11px] sm:text-xs text-white/80 font-medium tracking-wider mt-0.5 leading-tight">
                    {getPlayerFurigana(activePlayer)}
                  </p>
                )}
              </div>
            </div>

            {/* Action buttons (positioned cleanly with clear margins and no overlap with top-right X button) */}
            <div className="flex items-center gap-2 shrink-0 self-start sm:self-center mt-1 sm:mt-0">
              {!isPlayerRetiredStatus(activePlayer) && (
                followedConfig ? (
                  <>
                    <button
                      type="button"
                      onClick={() => setIsConfigModalOpen(true)}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-black/60 hover:bg-black/80 text-amber-300 font-bold text-xs border border-amber-500/40 shadow-sm transition cursor-pointer active:scale-95"
                      title="推し設定（バッジ・推しカラー・応援メモ）を変更"
                    >
                      <Settings2 size={13} />
                      <span>設定変更</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onRemoveFollow(activePlayer.id);
                        onClose();
                      }}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-black/60 hover:bg-rose-950/80 text-zinc-300 hover:text-rose-300 font-bold text-xs border border-white/20 shadow-sm transition cursor-pointer active:scale-95"
                      title="推し解除"
                    >
                      <span>推し解除</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsConfigModalOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500 to-amber-400 hover:from-amber-400 hover:to-amber-300 text-stone-950 font-black text-xs shadow-md transition cursor-pointer active:scale-95"
                  >
                    <Heart size={14} className="fill-stone-950" />
                    <span>推し登録する</span>
                  </button>
                )
              )}
            </div>
          </div>

          {/* Cheering note if set */}
          {followedConfig?.cheeringNote && (
            <div className="mt-2 px-3 py-1.5 rounded-xl bg-black/40 border border-amber-500/30 flex items-center gap-2 text-xs text-amber-200">
              <span className="text-sm">💬</span>
              <span className="font-bold text-amber-300 shrink-0">応援メモ:</span>
              <span className="truncate">{followedConfig.cheeringNote}</span>
            </div>
          )}

          {/* Currently Held Titles */}
          {activePlayer.heldTitles.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5 pt-1.5 border-t border-white/10 items-center">
              <span className="text-xs text-amber-300 flex items-center gap-1 mr-1 font-bold">
                <Trophy size={13} className="text-amber-400" />
                現在保持タイトル:
              </span>
              {activePlayer.heldTitles.map((title) => (
                <span
                  key={title}
                  className="px-2.5 py-0.5 rounded-md text-xs font-black bg-amber-400/25 text-amber-200 border border-amber-300/50 shadow-sm"
                >
                  {title}
                </span>
              ))}
            </div>
          )}

          {/* Permanent Titles / Eisei Qualifications Banner */}
          {(() => {
            const eiseiList = getPlayerEiseiTitles(activePlayer);
            const badgeLabel = formatEiseiBadgeLabel(activePlayer);
            if (eiseiList.length === 0 && !badgeLabel) return null;
            return (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-amber-500/20 text-xs">
                <span className="text-amber-300 flex items-center gap-1 mr-1 font-bold">
                  永世資格・名誉称号:
                </span>
                {badgeLabel && (
                  <span className="px-2.5 py-0.5 rounded-md text-xs font-black bg-gradient-to-r from-amber-500/30 to-yellow-500/20 text-amber-200 border border-amber-400/50 shadow-sm flex items-center gap-1">
                    {badgeLabel}
                  </span>
                )}
                {eiseiList.filter(e => e !== badgeLabel).map((eisei) => (
                  <span
                    key={eisei}
                    className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-950/60 text-amber-300 border border-amber-500/30 shadow-sm"
                  >
                    {eisei}
                  </span>
                ))}
              </div>
            );
          })()}

          {/* Past / Career Titles Won */}
          {(() => {
            const totalTitles = getPlayerTotalTitles(activePlayer);
            if (totalTitles <= 0) return null;
            return (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 pt-1.5 border-t border-white/10 text-xs">
                <span className="text-amber-300/90 flex items-center gap-1 mr-1 font-bold">
                  <Trophy size={13} className="text-amber-400/80" />
                  通算タイトル獲得:
                </span>
                <span className="px-2.5 py-0.5 rounded-md text-xs font-black bg-amber-500/20 text-amber-200 border border-amber-400/40 shadow-sm flex items-center gap-1">
                  <span>通算獲得</span>
                  <strong className="text-amber-300">{totalTitles}期</strong>
                </span>
                {activePlayer.titleHistory && (
                  <span className="text-[11px] text-zinc-300 ml-1">
                    ({(() => {
                      const parts = activePlayer.titleHistory.split('、 ').map((p) => {
                        const m = p.match(/^([^\s]+)\s*(\d+期)/);
                        if (m) return `${m[1]}${m[2]}`;
                        return p.split('（')[0].trim();
                      });
                      return parts.join('・');
                    })()})
                  </span>
                )}
              </div>
            );
          })()}
        </div>

        {/* Tab Navigation */}
        <div className="flex border-b border-zinc-800 bg-zinc-900/60 px-4 sm:px-6 pt-1 overflow-x-auto scrollbar-none gap-1">
          <button
            onClick={() => setActiveTab('stats')}
            className={`py-2.5 px-3 sm:px-4 text-[10px] leading-[14px] font-bold border-b-2 transition whitespace-nowrap ${
              activeTab === 'stats'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            プロフィール・通算成績
          </button>
          <button
            onClick={() => setActiveTab('results')}
            className={`py-2.5 px-3 sm:px-4 text-[10px] leading-[14px] font-bold border-b-2 transition whitespace-nowrap flex items-center gap-1.5 ${
              activeTab === 'results'
                ? 'border-amber-400 text-amber-300'
                : 'border-transparent text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Trophy size={14} className={activeTab === 'results' ? 'text-amber-400' : 'text-zinc-500'} />
            <span>{resultsFiscalYear}年度 対局結果 ({playerOfficialResults.length})</span>
          </button>
          {!isPlayerRetiredStatus(activePlayer) && (
            <button
              onClick={() => setActiveTab('matches')}
              className={`py-2.5 px-3 sm:px-4 text-[10px] leading-[14px] font-bold border-b-2 transition whitespace-nowrap ${
                activeTab === 'matches'
                  ? 'border-amber-400 text-amber-300'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              対局予定 ({playerUpcomingMatches.length})
            </button>
          )}
        </div>

        {/* Modal Scrollable Body */}
        <div className="flex-1 min-h-0 p-4 sm:p-6 overflow-y-auto space-y-6">
          {/* TAB 1: Profile & Statistical Charts */}
          {activeTab === 'stats' && (
            <div className="space-y-6">
              {/* Detailed Profile Table */}
              <div className="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-4">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-xs font-bold text-amber-400 uppercase tracking-wider">
                    基本プロフィール情報
                  </h3>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <span className="text-zinc-500 block">段位</span>
                    <span className="font-semibold text-amber-300">
                      {formatPlayerDanOnly(activePlayer)}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">生年月日</span>
                    <span className="font-semibold text-zinc-200 whitespace-pre-line">
                      {formatBirthDateWithAge(activePlayer.birthDate, activePlayer.age)}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">出身地</span>
                    <span className="font-semibold text-zinc-200">
                      {activePlayer.birthPlace || '非公開'}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">師匠</span>
                    <span className="font-semibold text-zinc-200">
                      {activePlayer.master || '－'}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">得意戦型</span>
                    <span className="font-semibold text-zinc-200">
                      {activePlayer.style || '居飛車'}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block">所属組織</span>
                    <span className="font-semibold text-amber-300">
                      {activePlayer.affiliation || '日本将棋連盟'}
                    </span>
                  </div>

                  {activePlayer.type === 'women' ? (
                    <>
                      <div>
                        <span className="text-zinc-500 block">
                          {activePlayer.affiliation === 'LPSA' ? 'LPSA番号' : '女流棋士番号'}
                        </span>
                        <span className="font-semibold text-zinc-200">
                          {activePlayer.affiliation === 'LPSA' ? 'LPSA ' : ''}No.{activePlayer.playerNumber || '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500 block">女流順位戦クラス</span>
                        <span className="font-semibold text-amber-300 font-serif-jp min-h-[1rem] block">
                          {formatWomenJunisenClass(activePlayer)}
                        </span>
                      </div>
                      {activePlayer.bloodType && (
                        <div>
                          <span className="text-zinc-500 block">血液型</span>
                          <span className="font-semibold text-zinc-200">
                            {activePlayer.bloodType}
                          </span>
                        </div>
                      )}
                      {activePlayer.favPiece && (
                        <div>
                          <span className="text-zinc-500 block">好きな駒</span>
                          <span className="font-semibold text-zinc-200">
                            {activePlayer.favPiece}
                          </span>
                        </div>
                      )}
                      {activePlayer.motto && (
                        <div className="col-span-2 sm:col-span-3 pt-2 border-t border-zinc-800/60">
                          <span className="text-zinc-500 block">座右の銘</span>
                          <span className="font-semibold text-amber-300">
                            「{activePlayer.motto}」
                          </span>
                        </div>
                      )}
                      {activePlayer.achievements && (
                        <div className="col-span-2 sm:col-span-3 pt-2 border-t border-zinc-800/60">
                          <span className="text-zinc-500 block">主な戦績・棋歴</span>
                          <span className="font-medium text-zinc-300 leading-relaxed">
                            {activePlayer.achievements}
                          </span>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <div>
                        <span className="text-zinc-500 block">棋士番号</span>
                        <span className="font-semibold text-zinc-200">
                          No.{activePlayer.playerNumber || '-'}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500 block">竜王戦クラス</span>
                        <span className="font-semibold text-zinc-200 min-h-[1rem] block">
                          {formatProRyuoClass(activePlayer)}
                        </span>
                      </div>
                      <div>
                        <span className="text-zinc-500 block">順位戦クラス</span>
                        <span className="font-semibold text-zinc-200 min-h-[1rem] block">
                          {formatProJunisenClass(activePlayer)}
                        </span>
                      </div>
                    </>
                  )}
                </div>

                {isPlayerRetiredStatus(activePlayer) && (
                  <div className="mt-3 px-3 py-2 rounded-xl bg-zinc-800/70 border border-zinc-600/60 flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-zinc-700 text-red-400 border border-zinc-500/80">
                        引退
                      </span>
                      <span className="font-bold text-zinc-200">
                        {activePlayer.retirementDate
                          ? `引退年月日: ${activePlayer.retirementDate.replace(/-/g, '/')}`
                          : '現役引退'}
                      </span>
                    </div>
                  </div>
                )}

                {isPlayerOnLeave(activePlayer) && (
                  <div className="mt-3 px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-500/25 text-amber-300 border border-amber-400/40">
                        休場
                      </span>
                      <span className="font-bold text-amber-200">
                        休場期間: {formatPlayerLeavePeriod(activePlayer)}
                      </span>
                    </div>
                  </div>
                )}

                {/* 通算タイトル獲得（一本化） */}
                {((activePlayer.totalTitles && activePlayer.totalTitles > 0) ||
                  activePlayer.titleHistory ||
                  (activePlayer.eiseiTitles && activePlayer.eiseiTitles.length > 0 && isEiseiPlayer(activePlayer))) && (
                  <div className="mt-3 pt-3 border-t border-zinc-800/80 text-xs text-zinc-300">
                    <div className="flex items-center justify-between mb-2.5">
                      <span className="text-amber-400 font-bold flex items-center gap-1.5 text-xs sm:text-sm">
                        <Trophy size={14} className="text-amber-400" />
                        通算タイトル獲得
                      </span>
                      {activePlayer.totalTitles > 0 && (
                        <span className="px-2.5 py-0.5 rounded-md text-xs font-black bg-amber-500/20 text-amber-200 border border-amber-400/40 shadow-sm flex items-center gap-1">
                          <span>通算獲得</span>
                          <strong className="text-amber-300 font-black">{activePlayer.totalTitles}期</strong>
                        </span>
                      )}
                    </div>

                    {/* 永世資格・名誉称号コールアウト */}
                    {activePlayer.eiseiTitles && activePlayer.eiseiTitles.length > 0 && isEiseiPlayer(activePlayer) && (
                      <div className="mb-2.5 p-2.5 rounded-xl bg-gradient-to-r from-amber-500/15 to-yellow-500/10 border border-amber-400/40 text-amber-200 shadow-sm">
                        <div className="flex items-center gap-1.5 font-bold mb-1 text-amber-300">
                          <span>連盟公認 永世資格・称号:</span>
                        </div>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {activePlayer.eiseiTitles.map((et) => (
                            <span
                              key={et}
                              className="px-2 py-0.5 rounded-md bg-amber-950/60 text-amber-200 font-bold border border-amber-400/40 text-[11px]"
                            >
                              {et}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* タイトル詳細一覧（獲得期数・年度・永世資格） */}
                    {activePlayer.titleHistory && (
                      <div className="space-y-1.5">
                        {activePlayer.titleHistory.split('、 ').map((item, idx) => {
                          const hasEisei =
                            item.includes('永世') ||
                            item.includes('クイーン') ||
                            item.includes('世名人') ||
                            item.includes('名誉');
                          return (
                            <div
                              key={idx}
                              className={`p-2 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 ${
                                hasEisei
                                  ? 'bg-amber-950/30 border-amber-500/40 text-amber-100'
                                  : 'bg-zinc-900/80 border-zinc-800 text-zinc-300'
                              }`}
                            >
                              <div className="flex items-center gap-2 flex-wrap">
                                <span className="font-bold text-amber-300 font-serif-jp">
                                  {item.split(' ')[0] || item.split(':')[0]}
                                </span>
                                <span className="text-[11px] text-zinc-300">
                                  {item.split(' ').slice(1).join(' ') || item}
                                </span>
                              </div>
                              {hasEisei && (
                                <span className="text-[10px] font-black px-1.5 py-0.2 rounded bg-amber-500/30 text-amber-300 border border-amber-400/50 flex items-center gap-1 shrink-0 self-start sm:self-center">
                                  永世資格
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {activePlayer.shortBio && !isBoilerplateBio(activePlayer.shortBio) && (
                  <div className="mt-3 pt-3 border-t border-zinc-800/80 text-xs text-zinc-300 leading-relaxed">
                    {activePlayer.shortBio}
                  </div>
                )}
              </div>

              {/* Statistical Charts Component */}
              <PlayerStatsCharts
                player={activePlayer}
                matches={matches}
                onOpenZoom={() => setIsChartZoomOpen(true)}
              />

              {/* External Links */}
              <div className="flex flex-wrap items-center gap-3 pt-2">
                <a
                  href={activePlayer.externalLinks.officialProfile}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 hover:text-amber-300 transition"
                >
                  <span>
                    {activePlayer.affiliation === 'LPSA'
                      ? 'LPSA公式 プロフィール'
                      : activePlayer.affiliation === '無所属'
                      ? '公式 プロフィール'
                      : '日本将棋連盟公式 棋士名鑑'}
                  </span>
                  <ExternalLink size={12} />
                </a>
                <a
                  href={activePlayer.externalLinks.kifuDatabase}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 hover:text-amber-300 transition"
                >
                  <span>将棋DB2 棋譜データベース</span>
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
          )}

          {/* TAB: Official Match Results for this Player by Fiscal Year (4月〜翌年3月) */}
          {activeTab === 'results' && (
            <div className="space-y-4">
              {/* Fiscal Year Switcher & Annual Summary Metrics Card */}
              <div className="bg-gradient-to-r from-zinc-900 via-zinc-900 to-amber-950/30 rounded-2xl p-4 border border-amber-500/30 shadow-md">
                {/* Fiscal Year Selection Buttons & ShogiDB2 Quick Search */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 mb-3 pb-3 border-b border-zinc-800/80">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-bold text-zinc-300 shrink-0">年度切替:</span>
                    <div className="inline-flex flex-wrap rounded-xl bg-zinc-950 p-1 border border-zinc-800 gap-0.5">
                      {[2026, 2025, 2024, 2023, 2022, 2021].map((fy) => (
                        <button
                          key={fy}
                          onClick={() => {
                            setResultsFiscalYear(fy);
                            setResultsMonthFilter('all');
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-bold transition cursor-pointer ${
                            resultsFiscalYear === fy
                              ? 'bg-amber-500 text-zinc-950 shadow-sm'
                              : 'text-zinc-400 hover:text-zinc-200'
                          }`}
                        >
                          {fy}年度
                        </button>
                      ))}
                    </div>
                  </div>

                  <a
                    href={getShogiDbSearchUrl(activePlayer.name)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-950/80 hover:bg-zinc-800 border border-amber-500/30 text-amber-300 text-xs font-bold transition shadow-sm shrink-0"
                  >
                    <ExternalLink size={12} />
                    <span>ShogiDB2で全棋譜を検索</span>
                  </a>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <span className="px-2.5 py-1 rounded-md text-xs font-bold bg-amber-500/20 text-amber-400 border border-amber-500/30">
                      {resultsFiscalYear}年度 公式記録
                    </span>
                  </div>

                  <div className="flex items-baseline gap-2 bg-zinc-950/80 px-3.5 py-2 rounded-xl border border-zinc-800">
                    <span className="text-xs text-zinc-400 font-medium">勝率:</span>
                    <span className="text-lg font-bold text-amber-300 font-mono">
                      {playerFiscalStats.rate}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3 pt-3 border-t border-zinc-800/80">
                  <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800">
                    <span className="text-[10px] text-zinc-500 block">総対局数</span>
                    <span className="text-sm font-bold text-zinc-100">{playerFiscalStats.total} 局</span>
                  </div>
                  <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800">
                    <span className="text-[10px] text-zinc-500 block">勝敗</span>
                    <span className="text-sm font-bold text-emerald-400">
                      {playerFiscalStats.wins}勝 <span className="text-zinc-400">{playerFiscalStats.losses}敗</span>
                    </span>
                  </div>
                  <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800">
                    <span className="text-[10px] text-zinc-500 block">☗ 先手番</span>
                    <span className="text-xs font-bold text-zinc-200">
                      {playerFiscalStats.senteWins}勝 {playerFiscalStats.senteLosses}敗
                    </span>
                  </div>
                  <div className="bg-zinc-950/60 p-2.5 rounded-xl border border-zinc-800">
                    <span className="text-[10px] text-zinc-500 block">☖ 後手番</span>
                    <span className="text-xs font-bold text-zinc-200">
                      {playerFiscalStats.goteWins}勝 {playerFiscalStats.goteLosses}敗
                    </span>
                  </div>
                </div>
              </div>

              {/* Filters Toolbar */}
              <div className="bg-zinc-900/60 rounded-2xl p-3 border border-zinc-800 space-y-2.5">
                <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center justify-between">
                  {/* Month Filter */}
                  <div className="flex items-center gap-1 overflow-x-auto pb-1 max-w-full text-xs">
                    <span className="text-[11px] text-zinc-400 mr-1 flex items-center gap-1 shrink-0">
                      <Filter size={11} />
                      月別:
                    </span>
                    <button
                      onClick={() => setResultsMonthFilter('all')}
                      className={`px-2.5 py-1 rounded-lg font-medium transition shrink-0 ${
                        resultsMonthFilter === 'all'
                          ? 'bg-amber-500 text-zinc-950 font-bold'
                          : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      すべて ({playerOfficialResults.length})
                    </button>
                    {availableMonths.map((m) => (
                      <button
                        key={m.key}
                        onClick={() => setResultsMonthFilter(m.key)}
                        className={`px-2.5 py-1 rounded-lg font-medium transition shrink-0 ${
                          resultsMonthFilter === m.key
                            ? 'bg-amber-500 text-zinc-950 font-bold'
                            : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                        }`}
                      >
                        {m.short} ({m.count})
                      </button>
                    ))}
                  </div>

                  {/* Outcome Filter */}
                  <div className="flex items-center gap-1 bg-zinc-950 p-0.5 rounded-xl border border-zinc-800 text-xs shrink-0">
                    <button
                      onClick={() => setResultsOutcomeFilter('all')}
                      className={`px-2 py-1 rounded-lg transition ${
                        resultsOutcomeFilter === 'all'
                          ? 'bg-zinc-800 text-white font-bold'
                          : 'text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      すべて
                    </button>
                    <button
                      onClick={() => setResultsOutcomeFilter('win')}
                      className={`px-2 py-1 rounded-lg transition ${
                        resultsOutcomeFilter === 'win'
                          ? 'bg-emerald-600 text-white font-bold'
                          : 'text-zinc-400 hover:text-emerald-400'
                      }`}
                    >
                      ○ 勝利 ({playerFiscalStats.wins})
                    </button>
                    <button
                      onClick={() => setResultsOutcomeFilter('loss')}
                      className={`px-2 py-1 rounded-lg transition ${
                        resultsOutcomeFilter === 'loss'
                          ? 'bg-rose-600 text-white font-bold'
                          : 'text-zinc-400 hover:text-rose-400'
                      }`}
                    >
                      ● 敗戦 ({playerFiscalStats.losses})
                    </button>
                  </div>
                </div>
              </div>

              {/* Match Cards List */}
              {filteredPlayerResults.length === 0 ? (
                <div className="py-10 text-center text-xs text-zinc-400 bg-zinc-900/40 rounded-2xl border border-zinc-800/60 space-y-3">
                  <p className="font-bold text-zinc-200 text-sm">
                    {playerOfficialResults.length === 0
                      ? `${resultsFiscalYear}年度の公式戦対局データはありません`
                      : '該当する対局結果がありません'}
                  </p>
                  <p className="text-[11px] text-zinc-400 max-w-md mx-auto">
                    {playerOfficialResults.length === 0
                      ? '日本将棋連盟またはShogiDB2（棋譜データベース）にて全過去対局を直接検索・閲覧できます。'
                      : '条件をリセットするか、他の月をお試しください。'}
                  </p>
                  <a
                    href={getShogiDbSearchUrl(activePlayer.name)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 border border-amber-500/40 text-xs font-bold transition shadow-sm"
                  >
                    <ExternalLink size={12} />
                    <span>ShogiDB2で「{activePlayer.name}」の棋譜を検索</span>
                  </a>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="text-xs text-zinc-400 px-1 flex items-center justify-between">
                    <span>表示中: {filteredPlayerResults.length} 局</span>
                    <span className="text-[11px] text-zinc-500">
                      カードをタップで詳細・棋譜を確認
                    </span>
                  </div>

                  {filteredPlayerResults.map((r) => {
                    const opponent = allPlayers.find(
                      (p) => p.name.replace(/\s+/g, '') === r.opponentName.replace(/\s+/g, '')
                    );

                    return (
                      <div
                        key={r.id}
                        onClick={() => handleSelectResultMatch(r)}
                        className={`p-3 sm:p-4 rounded-2xl bg-zinc-900/80 border transition hover:border-amber-400/50 cursor-pointer ${
                          r.isPlayerWinner
                            ? 'border-emerald-500/30 hover:border-emerald-400/60'
                            : 'border-zinc-800 hover:border-zinc-700'
                        }`}
                      >
                        {/* Top row: Date & Tournament */}
                        <div className="flex items-center justify-between gap-2 text-xs mb-2">
                          <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                            <span className="text-zinc-400 font-mono text-[11px] bg-zinc-950 px-2 py-0.5 rounded border border-zinc-800">
                              {r.date}
                            </span>
                            <span className="font-bold text-zinc-200 font-serif-jp truncate">
                              {r.tournament}
                            </span>
                            {r.note && (
                              <span className="text-[11px] text-zinc-400 truncate">
                                {r.note}
                              </span>
                            )}
                          </div>

                          {/* Win/Loss Badge */}
                          <div className="shrink-0">
                            {r.hasResult ? (
                              (() => {
                                const isFusenItem =
                                  r.resultType === 'fusen' ||
                                  Boolean(
                                    (r.senteMark && (r.senteMark.includes('□') || r.senteMark.includes('■'))) ||
                                    (r.goteMark && (r.goteMark.includes('□') || r.goteMark.includes('■')))
                                  );
                                return r.isPlayerWinner ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-black bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-300 text-zinc-950 border border-amber-200 shadow-sm">
                                    <span>{isFusenItem ? '□ 不戦勝' : '○ 勝利'}</span>
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-zinc-800 text-zinc-400 border border-zinc-700">
                                    <span>{isFusenItem ? '■ 不戦敗' : '● 敗戦'}</span>
                                  </span>
                                );
                              })()
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold bg-zinc-800/80 text-zinc-300 border border-zinc-700">
                                <span>結果未定</span>
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Middle: Opponent info */}
                        <div className="flex items-center justify-between gap-3 bg-zinc-950/70 p-2.5 rounded-xl border border-zinc-800/80 my-1.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="text-xs text-zinc-400 font-medium shrink-0">対戦相手:</span>
                            <div className="flex items-center gap-1.5 truncate">
                              <span className="text-sm font-bold text-zinc-100 truncate">
                                {r.opponentName}
                              </span>
                              {opponent && (
                                <span className="text-xs text-amber-300 font-medium shrink-0">
                                  {formatPlayerDanOnly(opponent)}
                                </span>
                              )}
                            </div>
                          </div>

                          <div className="text-[11px] text-zinc-400 shrink-0">
                            手番: {r.isPlayerSente ? '☗先手' : '☖後手'}
                          </div>
                        </div>

                        {/* Bottom: Links & Actions */}
                        <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800/60 text-xs">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <a
                              href={r.kifuUrl || getShogiDbSearchUrl(activePlayer.name, r.opponentName)}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[11px] text-amber-400 hover:text-amber-300 bg-amber-500/10 hover:bg-amber-500/20 px-2 py-0.5 rounded border border-amber-500/20 transition"
                            >
                              <ExternalLink size={10} />
                              <span>ShogiDB2 棋譜</span>
                            </a>

                            <a
                              href="https://www.shogi.or.jp/game/"
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[11px] text-zinc-400 hover:text-zinc-200 bg-zinc-800/60 hover:bg-zinc-800 px-2 py-0.5 rounded border border-zinc-700/60 transition"
                            >
                              <ExternalLink size={10} />
                              <span>連盟公式</span>
                            </a>
                          </div>

                          <span className="text-[10px] text-zinc-500 font-mono">
                            連盟公式記録
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: Matches list for this player (upcoming/schedule only) */}
          {activeTab === 'matches' && (
            <div className="space-y-3">
              {playerUpcomingMatches.length > 0 ? (
                playerUpcomingMatches.map((match) => {
                  const opponentId =
                    match.player1Id === activePlayer.id ? match.player2Id : match.player1Id;
                  const opponent = allPlayers.find((p) => p.id === opponentId);
                  const isWinner = match.winnerId === activePlayer.id;
                  const isFinished = match.status === 'finished';

                  return (
                    <div
                      key={match.id}
                      onClick={() => {
                        onClose();
                        onSelectMatch(match);
                      }}
                      className="p-3.5 rounded-2xl bg-zinc-900/60 border border-zinc-800 hover:border-amber-500/50 transition cursor-pointer"
                    >
                      <div className="flex items-center justify-between text-xs mb-1.5">
                        <span className="font-bold text-zinc-200 font-serif-jp">
                          {match.tournament}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            match.status === 'live'
                              ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                              : isFinished
                              ? isWinner
                                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                                : match.winnerId
                                ? 'bg-zinc-800 text-zinc-400 border border-zinc-700'
                                : 'bg-zinc-800 text-zinc-300 border border-zinc-700'
                              : 'bg-amber-500/20 text-amber-300'
                          }`}
                        >
                          {match.status === 'live'
                            ? '対局中'
                            : isFinished
                            ? isWinner
                              ? '○ 勝利'
                              : match.winnerId
                              ? '● 敗戦'
                              : '対局終了'
                            : '対局予定'}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-xs text-zinc-300 py-1">
                        {(() => {
                          const opponentTitle = (opponent?.rank || opponent?.danRank || '').trim();
                          return (
                            <span>
                              vs {opponent?.name || '相手棋士'}
                              {opponentTitle ? ` (${opponentTitle})` : ''}
                            </span>
                          );
                        })()}
                        <span className="text-zinc-500">{match.date}</span>
                      </div>

                      {isFinished && (
                        <div className="flex items-center justify-between text-[11px] text-zinc-400 pt-1.5 border-t border-zinc-800/60 mt-1">
                          <span>
                            戦型: {match.openingStrategy || '力戦'} ({match.movesCount}手)
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })
              ) : (
                <div className="py-10 text-center text-xs text-zinc-400 bg-zinc-900/40 rounded-2xl border border-zinc-800/60 space-y-1.5">
                  <p className="font-bold text-zinc-200 text-sm">本日以降の対局予定はありません</p>
                  <p className="text-[11px] text-zinc-400 max-w-sm mx-auto">
                    対局日が経過した過去の公式戦対局結果（勝敗・棋譜）は「年度対局結果」タブよりご確認いただけます。
                  </p>
                </div>
              )}
            </div>
          )}

        </div>
      </div>

      {/* Fullscreen Overlay Modal for Enlarged Statistics Chart */}
      {isChartZoomOpen && (
        <YearlyChartZoomModal
          player={activePlayer}
          matches={matches}
          isOpen={isChartZoomOpen}
          onClose={() => setIsChartZoomOpen(false)}
        />
      )}

      {/* Oshi Configuration Modal */}
      {isConfigModalOpen && (
        <OshiConfigModal
          player={activePlayer}
          currentConfig={followedConfig}
          onSave={(newConfig) => {
            if (onToggleFollow) {
              onToggleFollow(newConfig);
            }
            confetti({ particleCount: 50, spread: 60, origin: { y: 0.7 } });
            setIsConfigModalOpen(false);
          }}
          onRemove={(playerId) => {
            onRemoveFollow(playerId);
            setIsConfigModalOpen(false);
          }}
          onClose={() => setIsConfigModalOpen(false)}
        />
      )}
    </div>,
    document.body
  );
};
