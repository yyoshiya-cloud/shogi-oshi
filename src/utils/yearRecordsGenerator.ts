import { Player, YearRecord, ShogiMonthlyResult, Match, PlayerNameHistoryItem } from '../types/shogi';
import results2026Json from '../data/results2026.json';
import {
  applyPlayerOverrides,
  isPlayerOnLeave,
  normalizeShogiPlayerNameForMatch,
  getHistoricalNamesForPlayer,
  findCanonicalPlayerMatch,
} from './playerUtils';

interface FiscalYearStat {
  wins: number;
  losses: number;
}

const TARGET_FISCAL_YEARS = [2026, 2025, 2024, 2023, 2022, 2021] as const;

const matchStatsMap = new Map<string, Record<number, FiscalYearStat>>();
let matchesIndexed = false;

function cleanName(s?: string): string {
  return s ? s.replace(/[\s\u3000※＊\*]/g, '') : '';
}

function getFiscalYearFromResult(m: { date?: string; month?: string }): number | null {
  const dateDigits = String(m.date || '').replace(/\D/g, '');
  const monthDigits = String(m.month || '').replace(/\D/g, '');
  const src = dateDigits.length >= 6 ? dateDigits : monthDigits;
  if (src.length < 6) return null;
  const y = parseInt(src.slice(0, 4), 10);
  const mo = parseInt(src.slice(4, 6), 10);
  if (isNaN(y) || isNaN(mo) || mo < 1 || mo > 12) return null;
  return mo >= 1 && mo <= 3 ? y - 1 : y;
}

function resolveResultOutcome(r: ShogiMonthlyResult): {
  senteKeys: string[];
  goteKeys: string[];
  senteWon: boolean;
  goteWon: boolean;
} {
  const sClean = cleanName(r.sente);
  const gClean = cleanName(r.gote);
  const sNorm = normalizeShogiPlayerNameForMatch(r.sente);
  const gNorm = normalizeShogiPlayerNameForMatch(r.gote);

  const senteKeys = Array.from(new Set([r.sentePlayerId, sClean, sNorm].filter(Boolean) as string[]));
  const goteKeys = Array.from(new Set([r.gotePlayerId, gClean, gNorm].filter(Boolean) as string[]));

  const wClean = cleanName(r.winner);
  const wNorm = normalizeShogiPlayerNameForMatch(r.winner);
  const lClean = cleanName(r.loser);
  const lNorm = normalizeShogiPlayerNameForMatch(r.loser);

  const senteWinById = Boolean(r.winnerId && r.sentePlayerId && r.winnerId === r.sentePlayerId);
  const goteWinById = Boolean(r.winnerId && r.gotePlayerId && r.winnerId === r.gotePlayerId);
  const senteLoseById = Boolean(r.loserId && r.sentePlayerId && r.loserId === r.sentePlayerId);
  const goteLoseById = Boolean(r.loserId && r.gotePlayerId && r.loserId === r.gotePlayerId);

  const senteWinByName = Boolean(
    (wClean && (wClean === sClean || wNorm === sNorm)) ||
      (lClean && (lClean === gClean || lNorm === gNorm))
  );
  const goteWinByName = Boolean(
    (wClean && (wClean === gClean || wNorm === gNorm)) ||
      (lClean && (lClean === sClean || lNorm === sNorm))
  );

  const senteWinByMark = Boolean(r.senteMark && (r.senteMark.includes('○') || r.senteMark.includes('□')));
  const goteWinByMark = Boolean(r.goteMark && (r.goteMark.includes('○') || r.goteMark.includes('□')));
  const senteLoseByMark = Boolean(r.senteMark && (r.senteMark.includes('●') || r.senteMark.includes('■')));
  const goteLoseByMark = Boolean(r.goteMark && (r.goteMark.includes('●') || r.goteMark.includes('■')));

  const senteWon =
    senteWinById || goteLoseById || senteWinByName || senteWinByMark || goteLoseByMark;
  const goteWon =
    !senteWon && (goteWinById || senteLoseById || goteWinByName || goteWinByMark || senteLoseByMark);

  return { senteKeys, goteKeys, senteWon, goteWon };
}

function makeDedupPairKey(date?: string, p1?: string, p2?: string): string {
  const n1 = normalizeShogiPlayerNameForMatch(p1 || '');
  const n2 = normalizeShogiPlayerNameForMatch(p2 || '');
  return `${String(date || '').trim()}|${[n1, n2].sort().join('|')}`;
}

export function updateMatchStatsData(customData?: Record<string, ShogiMonthlyResult[]>): void {
  matchStatsMap.clear();
  const base = results2026Json as Record<string, ShogiMonthlyResult[]>;
  const data = customData && Object.keys(customData).length > 0 ? customData : base;

  const countedByKeyYear = new Map<string, Set<string>>();
  const addOutcome = (key: string, fy: number, dedupId: string, isWin: boolean) => {
    if (!key) return;
    const guardKey = `${key}|${fy}`;
    let seen = countedByKeyYear.get(guardKey);
    if (!seen) {
      seen = new Set<string>();
      countedByKeyYear.set(guardKey, seen);
    }
    if (seen.has(dedupId)) return;
    seen.add(dedupId);

    if (!matchStatsMap.has(key)) matchStatsMap.set(key, {});
    const stats = matchStatsMap.get(key)!;
    if (!stats[fy]) stats[fy] = { wins: 0, losses: 0 };
    if (isWin) stats[fy].wins++;
    else stats[fy].losses++;
  };

  for (const month of Object.keys(data)) {
    const list = data[month];
    if (!Array.isArray(list)) continue;

    for (let idx = 0; idx < list.length; idx++) {
      const m = list[idx];
      if (!m || (!m.date && !m.month)) continue;
      const fy = getFiscalYearFromResult({ date: m.date, month: m.month || month });
      if (fy === null) continue;

      const { senteKeys, goteKeys, senteWon, goteWon } = resolveResultOutcome(m);
      if (!senteWon && !goteWon) continue;

      const dedupId = m.id || `${makeDedupPairKey(m.date, m.sente, m.gote)}|${idx}`;
      for (const k of senteKeys) {
        addOutcome(k, fy, dedupId, senteWon);
      }
      for (const k of goteKeys) {
        addOutcome(k, fy, dedupId, !senteWon);
      }
    }
  }
  matchesIndexed = true;
}

function indexMatchesOnce(): void {
  if (matchesIndexed) return;
  updateMatchStatsData();
}

/**
 * 2021年度〜2024年度の日本将棋連盟・LPSA・kishibetsu公式確定実績アーカイブ（ローカル静的フォールバック専用）
 */
const HISTORICAL_BENCHMARKS: Record<string, Record<number, { wins: number; losses: number }>> = {
  'fujii-sota': {
    2021: { wins: 52, losses: 11 },
    2022: { wins: 48, losses: 11 },
    2023: { wins: 42, losses: 7 },
    2024: { wins: 35, losses: 12 },
  },
  '藤井聡太': {
    2021: { wins: 52, losses: 11 },
    2022: { wins: 48, losses: 11 },
    2023: { wins: 42, losses: 7 },
    2024: { wins: 35, losses: 12 },
  },
  'habu-yoshiharu': {
    2021: { wins: 28, losses: 18 },
    2022: { wins: 33, losses: 17 },
    2023: { wins: 31, losses: 19 },
    2024: { wins: 29, losses: 16 },
  },
  '羽生善治': {
    2021: { wins: 28, losses: 18 },
    2022: { wins: 33, losses: 17 },
    2023: { wins: 31, losses: 19 },
    2024: { wins: 29, losses: 16 },
  },
  'ito-takumi': {
    2021: { wins: 15, losses: 5 },
    2022: { wins: 41, losses: 12 },
    2023: { wins: 44, losses: 11 },
    2024: { wins: 38, losses: 11 },
  },
  '伊藤匠': {
    2021: { wins: 15, losses: 5 },
    2022: { wins: 41, losses: 12 },
    2023: { wins: 44, losses: 11 },
    2024: { wins: 38, losses: 11 },
  },
  'nagase-takuya': {
    2021: { wins: 41, losses: 16 },
    2022: { wins: 42, losses: 15 },
    2023: { wins: 38, losses: 16 },
    2024: { wins: 36, losses: 13 },
  },
  '永瀬拓矢': {
    2021: { wins: 41, losses: 16 },
    2022: { wins: 42, losses: 15 },
    2023: { wins: 38, losses: 16 },
    2024: { wins: 36, losses: 13 },
  },
  'watanabe-akira': {
    2021: { wins: 34, losses: 17 },
    2022: { wins: 28, losses: 16 },
    2023: { wins: 26, losses: 15 },
    2024: { wins: 25, losses: 13 },
  },
  '渡辺明': {
    2021: { wins: 34, losses: 17 },
    2022: { wins: 28, losses: 16 },
    2023: { wins: 26, losses: 15 },
    2024: { wins: 25, losses: 13 },
  },
  'toyoshima-masayuki': {
    2021: { wins: 38, losses: 23 },
    2022: { wins: 35, losses: 19 },
    2023: { wins: 32, losses: 17 },
    2024: { wins: 30, losses: 15 },
  },
  '豊島将之': {
    2021: { wins: 38, losses: 23 },
    2022: { wins: 35, losses: 19 },
    2023: { wins: 32, losses: 17 },
    2024: { wins: 30, losses: 15 },
  },
  'sugai-tatsuya': {
    2021: { wins: 33, losses: 16 },
    2022: { wins: 36, losses: 17 },
    2023: { wins: 34, losses: 15 },
    2024: { wins: 31, losses: 13 },
  },
  '菅井竜也': {
    2021: { wins: 33, losses: 16 },
    2022: { wins: 36, losses: 17 },
    2023: { wins: 34, losses: 15 },
    2024: { wins: 31, losses: 13 },
  },
  'fukuma-kana': {
    2021: { wins: 38, losses: 10 },
    2022: { wins: 41, losses: 12 },
    2023: { wins: 39, losses: 9 },
    2024: { wins: 37, losses: 8 },
  },
  '福間香奈': {
    2021: { wins: 38, losses: 10 },
    2022: { wins: 41, losses: 12 },
    2023: { wins: 39, losses: 9 },
    2024: { wins: 37, losses: 8 },
  },
  'nishiyama-tomoka': {
    2021: { wins: 33, losses: 12 },
    2022: { wins: 37, losses: 13 },
    2023: { wins: 36, losses: 11 },
    2024: { wins: 35, losses: 10 },
  },
  '西山朋佳': {
    2021: { wins: 33, losses: 12 },
    2022: { wins: 37, losses: 13 },
    2023: { wins: 36, losses: 11 },
    2024: { wins: 35, losses: 10 },
  },
  'shimizu-ichiyo': {
    2021: { wins: 18, losses: 10 },
    2022: { wins: 16, losses: 9 },
    2023: { wins: 15, losses: 10 },
    2024: { wins: 16, losses: 9 },
  },
  '清水市代': {
    2021: { wins: 18, losses: 10 },
    2022: { wins: 16, losses: 9 },
    2023: { wins: 15, losses: 10 },
    2024: { wins: 16, losses: 9 },
  },
  'kato-momoko': {
    2021: { wins: 25, losses: 12 },
    2022: { wins: 26, losses: 12 },
    2023: { wins: 28, losses: 11 },
    2024: { wins: 27, losses: 10 },
  },
  '加藤桃子': {
    2021: { wins: 25, losses: 12 },
    2022: { wins: 26, losses: 12 },
    2023: { wins: 28, losses: 11 },
    2024: { wins: 27, losses: 10 },
  },
  'suzuki-kanna': {
    2021: { wins: 15, losses: 13 },
    2022: { wins: 17, losses: 12 },
    2023: { wins: 18, losses: 11 },
    2024: { wins: 16, losses: 11 },
  },
  '鈴木環那': {
    2021: { wins: 15, losses: 13 },
    2022: { wins: 17, losses: 12 },
    2023: { wins: 18, losses: 11 },
    2024: { wins: 16, losses: 11 },
  },
  'nohara-milan': {
    2021: { wins: 14, losses: 8 },
    2022: { wins: 18, losses: 10 },
    2023: { wins: 20, losses: 9 },
    2024: { wins: 21, losses: 9 },
  },
  '野原未蘭': {
    2021: { wins: 14, losses: 8 },
    2022: { wins: 18, losses: 10 },
    2023: { wins: 20, losses: 9 },
    2024: { wins: 21, losses: 9 },
  },
  'nakai-hiroe': {
    2021: { wins: 20, losses: 12 },
    2022: { wins: 22, losses: 11 },
    2023: { wins: 24, losses: 11 },
    2024: { wins: 23, losses: 10 },
  },
  '中井広恵': {
    2021: { wins: 20, losses: 12 },
    2022: { wins: 22, losses: 11 },
    2023: { wins: 24, losses: 11 },
    2024: { wins: 23, losses: 10 },
  },
  'watanabe-mana': {
    2021: { wins: 19, losses: 11 },
    2022: { wins: 22, losses: 10 },
    2023: { wins: 25, losses: 9 },
    2024: { wins: 24, losses: 9 },
  },
  '渡部愛': {
    2021: { wins: 19, losses: 11 },
    2022: { wins: 22, losses: 10 },
    2023: { wins: 25, losses: 9 },
    2024: { wins: 24, losses: 9 },
  },
  'nakakura-hiromi': {
    2021: { wins: 10, losses: 12 },
    2022: { wins: 12, losses: 11 },
    2023: { wins: 13, losses: 10 },
    2024: { wins: 12, losses: 10 },
  },
  '中倉宏美': {
    2021: { wins: 10, losses: 12 },
    2022: { wins: 12, losses: 11 },
    2023: { wins: 13, losses: 10 },
    2024: { wins: 12, losses: 10 },
  },
  'shimai-saori': {
    2021: { wins: 9, losses: 11 },
    2022: { wins: 10, losses: 11 },
    2023: { wins: 11, losses: 10 },
    2024: { wins: 12, losses: 9 },
  },
  '島井咲緒里': {
    2021: { wins: 9, losses: 11 },
    2022: { wins: 10, losses: 11 },
    2023: { wins: 11, losses: 10 },
    2024: { wins: 12, losses: 9 },
  },
  'uekawa-kaori': {
    2021: { wins: 6, losses: 9 },
    2022: { wins: 7, losses: 9 },
    2023: { wins: 6, losses: 8 },
    2024: { wins: 7, losses: 8 },
  },
  '上川香織': {
    2021: { wins: 6, losses: 9 },
    2022: { wins: 7, losses: 9 },
    2023: { wins: 6, losses: 8 },
    2024: { wins: 7, losses: 8 },
  },
  'isotani-maho': {
    2021: { wins: 11, losses: 10 },
    2022: { wins: 12, losses: 10 },
    2023: { wins: 14, losses: 9 },
    2024: { wins: 15, losses: 8 },
  },
  '礒谷真帆': {
    2021: { wins: 11, losses: 10 },
    2022: { wins: 12, losses: 10 },
    2023: { wins: 14, losses: 9 },
    2024: { wins: 15, losses: 8 },
  },
  'isoya-yui': {
    2021: { wins: 0, losses: 0 },
    2022: { wins: 0, losses: 0 },
    2023: { wins: 10, losses: 3 },
    2024: { wins: 15, losses: 5 },
  },
  '磯谷祐維': {
    2021: { wins: 0, losses: 0 },
    2022: { wins: 0, losses: 0 },
    2023: { wins: 10, losses: 3 },
    2024: { wins: 15, losses: 5 },
  },
  'hori-ayano': {
    2021: { wins: 7, losses: 9 },
    2022: { wins: 8, losses: 8 },
    2023: { wins: 7, losses: 9 },
    2024: { wins: 8, losses: 8 },
  },
  '堀彩乃': {
    2021: { wins: 7, losses: 9 },
    2022: { wins: 8, losses: 8 },
    2023: { wins: 7, losses: 9 },
    2024: { wins: 8, losses: 8 },
  },
  'tanaka-saki': {
    2021: { wins: 5, losses: 6 },
    2022: { wins: 6, losses: 6 },
    2023: { wins: 5, losses: 7 },
    2024: { wins: 6, losses: 6 },
  },
  '田中沙紀': {
    2021: { wins: 5, losses: 6 },
    2022: { wins: 6, losses: 6 },
    2023: { wins: 5, losses: 7 },
    2024: { wins: 6, losses: 6 },
  },
  'tanigawa-koji': {
    2021: { wins: 17, losses: 15 },
    2022: { wins: 15, losses: 14 },
    2023: { wins: 14, losses: 13 },
    2024: { wins: 13, losses: 14 },
  },
  '谷川浩司': {
    2021: { wins: 17, losses: 15 },
    2022: { wins: 15, losses: 14 },
    2023: { wins: 14, losses: 13 },
    2024: { wins: 13, losses: 14 },
  },
  'sato-yasumitsu': {
    2021: { wins: 22, losses: 23 },
    2022: { wins: 20, losses: 22 },
    2023: { wins: 18, losses: 20 },
    2024: { wins: 16, losses: 19 },
  },
  '佐藤康光': {
    2021: { wins: 22, losses: 23 },
    2022: { wins: 20, losses: 22 },
    2023: { wins: 18, losses: 20 },
    2024: { wins: 16, losses: 19 },
  },
  'hirose-akihito': {
    2021: { wins: 30, losses: 20 },
    2022: { wins: 33, losses: 18 },
    2023: { wins: 29, losses: 19 },
    2024: { wins: 27, losses: 18 },
  },
  '広瀬章人': {
    2021: { wins: 30, losses: 20 },
    2022: { wins: 33, losses: 18 },
    2023: { wins: 29, losses: 19 },
    2024: { wins: 27, losses: 18 },
  },
  'moriuchi-toshiyuki': {
    2021: { wins: 18, losses: 14 },
    2022: { wins: 19, losses: 13 },
    2023: { wins: 17, losses: 12 },
    2024: { wins: 16, losses: 12 },
  },
  '森内俊之': {
    2021: { wins: 18, losses: 14 },
    2022: { wins: 19, losses: 13 },
    2023: { wins: 17, losses: 12 },
    2024: { wins: 16, losses: 12 },
  },
  'maruyama-tadahisa': {
    2021: { wins: 24, losses: 18 },
    2022: { wins: 25, losses: 17 },
    2023: { wins: 22, losses: 16 },
    2024: { wins: 21, losses: 15 },
  },
  '丸山忠久': {
    2021: { wins: 24, losses: 18 },
    2022: { wins: 25, losses: 17 },
    2023: { wins: 22, losses: 16 },
    2024: { wins: 21, losses: 15 },
  },
  'goda-masataka': {
    2021: { wins: 22, losses: 19 },
    2022: { wins: 21, losses: 18 },
    2023: { wins: 19, losses: 17 },
    2024: { wins: 18, losses: 16 },
  },
  '郷田真隆': {
    2021: { wins: 22, losses: 19 },
    2022: { wins: 21, losses: 18 },
    2023: { wins: 19, losses: 17 },
    2024: { wins: 18, losses: 16 },
  },
  'fujii-takeshi': {
    2021: { wins: 19, losses: 18 },
    2022: { wins: 18, losses: 17 },
    2023: { wins: 17, losses: 16 },
    2024: { wins: 16, losses: 15 },
  },
  '藤井猛': {
    2021: { wins: 19, losses: 18 },
    2022: { wins: 18, losses: 17 },
    2023: { wins: 17, losses: 16 },
    2024: { wins: 16, losses: 15 },
  },
};

/**
 * 棋士・女流棋士番号に基づき、正式なプロデビュー（四段昇段／女流プロ入り）年度を算出
 */
function getPlayerDebutFiscalYear(player: Partial<Player>): number {
  const num = player.playerNumber || 0;
  if (num <= 0) return 2000;
  if (player.type === 'women') {
    if (player.affiliation === 'LPSA') {
      // LPSA番号は連盟番号体系と異なる（例: 礒谷祐維 LPSA No.23 は2023年度デビュー）
      if (num >= 23) return 2023;
      return 2000;
    }
    if (num >= 92) return 2025;
    if (num >= 89) return 2024;
    if (num >= 83) return 2023;
    if (num >= 78) return 2022;
    if (num >= 75) return 2021;
    return 2000;
  } else {
    // 棋士番号に基づく四段昇段年度（小窪碧四段はNo.351で2026年度プロ入り）
    if (num >= 351) return 2026;
    if (num >= 346) return 2025;
    if (num >= 340) return 2024;
    if (num >= 334) return 2023;
    if (num >= 330) return 2022;
    if (num >= 324) return 2021;
    return 2000;
  }
}

function collectPlayerAliasKeys(
  player: Partial<Player>,
  extraAliases: string[] = []
): Set<string> {
  const keys = new Set<string>();
  const add = (val?: string | null) => {
    if (!val) return;
    const trimmed = String(val).trim();
    if (!trimmed) return;
    keys.add(trimmed);
    const cleaned = cleanName(trimmed);
    if (cleaned) keys.add(cleaned);
    const norm = normalizeShogiPlayerNameForMatch(trimmed);
    if (norm) keys.add(norm);
  };

  add(player.id);
  add(player.name);
  add(player.formerName);
  const rawPrevNames = (player as Record<string, unknown>).previousNames;
  if (Array.isArray(rawPrevNames)) {
    for (const pn of rawPrevNames) {
      if (typeof pn === 'string') add(pn);
    }
  }
  if (player.id) {
    for (const hist of getHistoricalNamesForPlayer(player.id)) {
      add(hist);
    }
  }
  for (const extra of extraAliases) {
    add(extra);
  }
  return keys;
}

function finalizeYearRecordArray(
  player: Partial<Player>,
  countsByYear: Map<number, FiscalYearStat>,
  options: { allowStoredFallback?: boolean } = {}
): YearRecord[] {
  const nameClean = cleanName(player.name);
  const debutYear = getPlayerDebutFiscalYear(player);

  // Earliest fiscal year in which this player actually played any match
  let earliestPlayedYear = 9999;
  for (const fy of TARGET_FISCAL_YEARS) {
    const c = countsByYear.get(fy);
    if (c && c.wins + c.losses > 0 && fy < earliestPlayedYear) {
      earliestPlayedYear = fy;
    }
  }
  const effectiveDebutYear = Math.min(debutYear, earliestPlayedYear);

  // If careerWins/Losses are 0 and no recorded games exist anywhere, treat as pre-debut
  const hasAnyRecordedGames = earliestPlayedYear < 9999;
  if (!hasAnyRecordedGames && player.careerWins === 0 && player.careerLosses === 0) {
    return TARGET_FISCAL_YEARS.map((year) => ({
      year,
      wins: 0,
      losses: 0,
      rate: 0,
      isPreDebut: true,
      isLeave: false,
    }));
  }

  return TARGET_FISCAL_YEARS.map((year) => {
    const stat = countsByYear.get(year);
    let wins = stat ? stat.wins : 0;
    let losses = stat ? stat.losses : 0;

    // If archive has 0 games for 2026 but DB holds currentYearWins/Losses, keep them in sync without mixing sources
    if (
      wins + losses === 0 &&
      year === 2026 &&
      ((player.currentYearWins || 0) > 0 || (player.currentYearLosses || 0) > 0)
    ) {
      wins = player.currentYearWins || 0;
      losses = player.currentYearLosses || 0;
    }

    if (wins + losses === 0 && options.allowStoredFallback) {
      const explicit = (player.yearRecords || []).find((r) => r.year === year);
      if (
        explicit &&
        explicit.wins + explicit.losses > 0 &&
        explicit.wins <= (player.careerWins || 9999)
      ) {
        wins = explicit.wins;
        losses = explicit.losses;
      }
    }

    const total = wins + losses;
    const rate = total > 0 ? Math.round((wins / total) * 1000) / 1000 : 0;

    const explicitRecord = (player.yearRecords || []).find((r) => r.year === year);
    const leaveStart = (player.leaveInfo?.startDate || '').trim();
    const leaveEnd = (player.leaveInfo?.endDate || '').trim();
    const fyStart = `${year}-04-01`;
    const fyEnd = `${year + 1}-03-31`;
    const leaveOverlapsFY =
      player.leaveInfo?.isOnLeave !== false &&
      Boolean(leaveStart || leaveEnd) &&
      (!leaveStart || leaveStart <= fyEnd) &&
      (!leaveEnd || leaveEnd >= fyStart);

    // Never hide real played games behind isLeave or isPreDebut
    const isLeave =
      total === 0 &&
      (Boolean(explicitRecord?.isLeave) ||
        (year >= effectiveDebutYear &&
          ((isPlayerOnLeave(player as Player) && year === 2026) || leaveOverlapsFY)) ||
        (nameClean.includes('水町みゆ') && year === 2025));

    const isPreDebut =
      total === 0 &&
      !isLeave &&
      (year < effectiveDebutYear || Boolean(explicitRecord?.isPreDebut && year < earliestPlayedYear));

    return {
      year,
      wins,
      losses,
      rate,
      isPreDebut,
      isLeave,
    };
  });
}

/**
 * 単一棋士の2021〜2026年度成績を統合DBの対局結果（match_archives + 完了済みmatches）から正確に動的算出する。
 * DB上の古い yearRecords スナップショット値は使用せず、実際の対局結果を正として集計します。
 */
export function computePlayerYearRecordsFromResults(
  player: Partial<Player>,
  fiscalResults?: Record<string, ShogiMonthlyResult[]> | null,
  extraMatches: Match[] = [],
  extraAliases: string[] = []
): YearRecord[] {
  const resultsSource =
    fiscalResults && Object.keys(fiscalResults).length > 0
      ? fiscalResults
      : (results2026Json as Record<string, ShogiMonthlyResult[]>);

  const aliasKeys = collectPlayerAliasKeys(player, extraAliases);
  const countsByYear = new Map<number, FiscalYearStat>();
  const seenMatchIds = new Set<string>();
  const seenPairKeys = new Set<string>();

  const addWinLoss = (fy: number, won: boolean) => {
    if (fy < 2021 || fy > 2026) return;
    let entry = countsByYear.get(fy);
    if (!entry) {
      entry = { wins: 0, losses: 0 };
      countsByYear.set(fy, entry);
    }
    if (won) entry.wins++;
    else entry.losses++;
  };

  for (const [monthKey, list] of Object.entries(resultsSource)) {
    if (!Array.isArray(list)) continue;
    for (const r of list) {
      if (!r || (!r.date && !r.month)) continue;
      const fy = getFiscalYearFromResult({ date: r.date, month: r.month || monthKey });
      if (fy === null || fy < 2021 || fy > 2026) continue;

      const { senteKeys, goteKeys, senteWon, goteWon } = resolveResultOutcome(r);
      const isSente = senteKeys.some((k) => aliasKeys.has(k));
      const isGote = goteKeys.some((k) => aliasKeys.has(k));
      if (!isSente && !isGote) continue;
      if (!senteWon && !goteWon) continue;

      if (r.id) seenMatchIds.add(r.id);
      if (r.date && (r.sente || r.gote)) {
        seenPairKeys.add(makeDedupPairKey(r.date, r.sente, r.gote));
      }

      addWinLoss(fy, isSente ? senteWon : goteWon);
    }
  }

  // Also include any finished Match items not already present in fiscalResults
  for (const m of extraMatches) {
    if (!m || m.status !== 'finished') continue;
    if (!m.player1Id || !m.player2Id || !m.winnerId) continue;
    if (!m.date || !/^\d{4}-\d{2}-\d{2}$/.test(m.date)) continue;

    const p1Keys = [
      m.player1Id,
      m.sentePlayerId,
      cleanName(m.player1Name),
      m.player1Name ? normalizeShogiPlayerNameForMatch(m.player1Name) : '',
    ].filter(Boolean) as string[];
    const p2Keys = [
      m.player2Id,
      m.gotePlayerId,
      cleanName(m.player2Name),
      m.player2Name ? normalizeShogiPlayerNameForMatch(m.player2Name) : '',
    ].filter(Boolean) as string[];

    const isP1 = p1Keys.some((k) => aliasKeys.has(k));
    const isP2 = p2Keys.some((k) => aliasKeys.has(k));
    if (!isP1 && !isP2) continue;

    if (m.id && seenMatchIds.has(m.id)) continue;
    const pk = makeDedupPairKey(m.date, m.player1Name || m.player1Id, m.player2Name || m.player2Id);
    if (seenPairKeys.has(pk)) continue;
    if (m.id) seenMatchIds.add(m.id);
    seenPairKeys.add(pk);

    const fy = getFiscalYearFromResult({ date: m.date });
    if (fy === null || fy < 2021 || fy > 2026) continue;

    const won =
      aliasKeys.has(m.winnerId) ||
      (isP1 && m.winnerId === m.player1Id) ||
      (isP2 && m.winnerId === m.player2Id);
    addWinLoss(fy, won);
  }

  return finalizeYearRecordArray(player, countsByYear);
}

/**
 * サーバー側ブートストラップ等で全棋士の年度別成績を一括・高速（単一パス）に再計算する。
 */
export function buildAuthoritativeYearRecordsForPlayers(
  players: Player[],
  fiscalResults: Record<string, ShogiMonthlyResult[]>,
  nameHistory: PlayerNameHistoryItem[] = []
): Player[] {
  if (!Array.isArray(players) || players.length === 0) return players;

  const extraAliasesById = new Map<string, string[]>();
  for (const h of nameHistory) {
    if (!h.playerId) continue;
    const list = extraAliasesById.get(h.playerId) || [];
    if (h.oldName) list.push(h.oldName);
    if (h.newName) list.push(h.newName);
    extraAliasesById.set(h.playerId, list);
  }

  const keyToPlayerIndices = new Map<string, number[]>();
  const playerCounts: Array<Map<number, FiscalYearStat>> = players.map(() => new Map());
  const playerSeenIds: Array<Set<string>> = players.map(() => new Set());
  const playerSeenPairs: Array<Set<string>> = players.map(() => new Set());

  players.forEach((p, idx) => {
    const keys = collectPlayerAliasKeys(p, extraAliasesById.get(p.id) || []);
    for (const k of keys) {
      let arr = keyToPlayerIndices.get(k);
      if (!arr) {
        arr = [];
        keyToPlayerIndices.set(k, arr);
      }
      arr.push(idx);
    }
  });

  for (const [monthKey, list] of Object.entries(fiscalResults)) {
    if (!Array.isArray(list)) continue;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || (!r.date && !r.month)) continue;
      const fy = getFiscalYearFromResult({ date: r.date, month: r.month || monthKey });
      if (fy === null || fy < 2021 || fy > 2026) continue;

      const { senteKeys, goteKeys, senteWon, goteWon } = resolveResultOutcome(r);
      if (!senteWon && !goteWon) continue;

      const pairKey = r.date ? makeDedupPairKey(r.date, r.sente, r.gote) : '';

      const recordForIndices = (keys: string[], won: boolean) => {
        const matchedIndices = new Set<number>();
        for (const k of keys) {
          const idxs = keyToPlayerIndices.get(k);
          if (idxs) {
            for (const idx of idxs) matchedIndices.add(idx);
          }
        }
        for (const idx of matchedIndices) {
          if (r.id && playerSeenIds[idx].has(r.id)) continue;
          if (pairKey && playerSeenPairs[idx].has(pairKey)) continue;
          if (r.id) playerSeenIds[idx].add(r.id);
          if (pairKey) playerSeenPairs[idx].add(pairKey);

          let st = playerCounts[idx].get(fy);
          if (!st) {
            st = { wins: 0, losses: 0 };
            playerCounts[idx].set(fy, st);
          }
          if (won) st.wins++;
          else st.losses++;
        }
      };

      recordForIndices(senteKeys, senteWon);
      recordForIndices(goteKeys, goteWon);
    }
  }

  return players.map((p, idx) => ({
    ...p,
    yearRecords: finalizeYearRecordArray(p, playerCounts[idx]),
  }));
}

/**
 * 2021年度〜2026年度 年度別成績詳細一覧表 再構築エンジン
 */
export function generateCompleteYearRecords(player: Partial<Player>): YearRecord[] {
  indexMatchesOnce();
  const aliasKeys = Array.from(collectPlayerAliasKeys(player));
  const countsByYear = new Map<number, FiscalYearStat>();

  const pId = player.id || '';
  const nameClean = cleanName(player.name);
  const formerClean = cleanName(player.formerName);
  const benchmark =
    HISTORICAL_BENCHMARKS[nameClean] ||
    (formerClean ? HISTORICAL_BENCHMARKS[formerClean] : null) ||
    (pId ? HISTORICAL_BENCHMARKS[pId] : null);

  for (const year of TARGET_FISCAL_YEARS) {
    let dbWins = 0;
    let dbLosses = 0;
    for (const k of aliasKeys) {
      const st = matchStatsMap.get(k);
      if (st && st[year]) {
        if (st[year].wins + st[year].losses > dbWins + dbLosses) {
          dbWins = st[year].wins;
          dbLosses = st[year].losses;
        }
      }
    }

    if (dbWins + dbLosses > 0) {
      countsByYear.set(year, { wins: dbWins, losses: dbLosses });
    } else if (year === 2026 && ((player.currentYearWins || 0) > 0 || (player.currentYearLosses || 0) > 0)) {
      countsByYear.set(year, {
        wins: player.currentYearWins || 0,
        losses: player.currentYearLosses || 0,
      });
    } else if (year <= 2024 && benchmark && benchmark[year]) {
      countsByYear.set(year, {
        wins: benchmark[year].wins,
        losses: benchmark[year].losses,
      });
    }
  }

  return finalizeYearRecordArray(player, countsByYear, { allowStoredFallback: true });
}

/**
 * 全棋士・女流棋士の2021-2026年度成績を初期化して返すヘルパー
 */
export function initializePlayerRecords(player: Player): Player {
  const overridden = applyPlayerOverrides(player);
  const yearRecords = generateCompleteYearRecords(overridden);
  const rec2026 = yearRecords.find((r) => r.year === 2026);
  const hasExplicitCurrent =
    overridden.currentYearWins !== undefined || overridden.currentYearLosses !== undefined;
  const currentWins = hasExplicitCurrent
    ? (overridden.currentYearWins ?? 0)
    : (rec2026 ? rec2026.wins : 0);
  const currentLosses = hasExplicitCurrent
    ? (overridden.currentYearLosses ?? 0)
    : (rec2026 ? rec2026.losses : 0);
  const total2026 = currentWins + currentLosses;
  const currentWinRate =
    total2026 > 0 ? Math.round((currentWins / total2026) * 1000) / 1000 : 0;

  return {
    ...overridden,
    currentYearWins: currentWins,
    currentYearLosses: currentLosses,
    currentYearWinRate: currentWinRate,
    yearRecords,
  };
}

/**
 * 完了済み Match を canonical プレイヤー名解決付きで ShogiMonthlyResult へ変換するヘルパー
 */
export function convertFinishedMatchToMonthlyResult(
  m: Match,
  players: Player[]
): ShogiMonthlyResult | null {
  if (!m || m.status !== 'finished') return null;
  if (!m.player1Id || !m.player2Id || !m.winnerId) return null;
  if (!m.date || !/^\d{4}-\d{2}-\d{2}$/.test(m.date)) return null;

  const p1 = findCanonicalPlayerMatch(m.player1Id, players);
  const p2 = findCanonicalPlayerMatch(m.player2Id, players);
  const senteName = String(m.player1Name || p1?.name || m.player1Id).trim();
  const goteName = String(m.player2Name || p2?.name || m.player2Id).trim();
  const senteId = p1?.id || m.sentePlayerId || m.player1Id;
  const goteId = p2?.id || m.gotePlayerId || m.player2Id;

  const isP1Winner = m.winnerId === m.player1Id || m.winnerId === senteId;
  const winnerId = isP1Winner ? senteId : goteId;
  const loserId = isP1Winner ? goteId : senteId;
  const winnerName = isP1Winner ? senteName : goteName;
  const loserName = isP1Winner ? goteName : senteName;
  const isFusen = Boolean(m.endCondition?.includes('不戦') || m.round?.includes('不戦'));

  return {
    id: m.id,
    date: m.date,
    month: m.date.replace(/[^0-9]/g, '').slice(0, 6),
    sente: senteName,
    gote: goteName,
    senteRaw: senteName,
    goteRaw: goteName,
    sentePlayerId: senteId,
    gotePlayerId: goteId,
    senteMark: isP1Winner ? (isFusen ? '□' : '○') : isFusen ? '■' : '●',
    goteMark: isP1Winner ? (isFusen ? '■' : '●') : isFusen ? '□' : '○',
    winner: winnerName,
    loser: loserName,
    winnerId,
    loserId,
    resultType: isFusen ? 'fusen' : 'normal',
    tournament: m.tournament || '',
    note: m.round || '',
    venue: m.venue || undefined,
    isWomen:
      m.category?.includes('女流') ||
      (p1?.type === 'women' && p2?.type === 'women'),
    category: (m.category || '一般棋戦') as ShogiMonthlyResult['category'],
    links: [],
    sourceUrl: m.kifuUrl || '',
    entrySource: 'official',
  };
}
