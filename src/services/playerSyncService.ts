import * as cheerio from 'cheerio';
import { Player, PlayerType, PlayerAffiliation, PlayerNameHistoryItem } from '../types/shogi';
import { PLAYERS_DATA } from '../data/shogiDatabase';
import { generateCompleteYearRecords } from '../utils/yearRecordsGenerator';
import { getPlayerTotalTitles, getPlayerEiseiTitles } from '../utils/titleUtils';
import {
  formatPlayerName,
  formatBirthDateWithAge,
  normalizeShogiPlayerNameForMatch,
  mergePreservingManualFields,
} from '../utils/playerUtils';
import { getPlayerFurigana } from '../utils/playerFurigana';

export interface ScrapeResult {
  success: boolean;
  count: number;
  timestamp: string;
  players: Player[];
  sourceCounts: {
    proFederation: number;
    ladyFederation: number;
    ladyLPSA: number;
  };
}

export interface PlayerProfileDetail {
  danRank?: string;
  photoUrl?: string;
  birthDate?: string;
  birthPlace?: string;
  master?: string;
  ryuoClass?: string;
  junisenClass?: string;
  currentYearWins?: number;
  currentYearLosses?: number;
  currentYearWinRate?: number;
  currentYearStreak?: number;
  totalTitles?: number;
  titleHistory?: string;
  eiseiTitles?: string[];
  highlights?: string[];
  bloodType?: string;
  motto?: string;
  favPiece?: string;
  achievements?: string;
  shortBio?: string;
}

const ACTIVE_MEN_TITLES = ['竜王', '名人', '王位', '叡王', '王座', '棋王', '王将', '棋聖'] as const;
const ACTIVE_WOMEN_TITLES = ['白玲', '清麗', '女王', '女流王座', '女流名人', '女流王位', '女流王将', '倉敷藤花'] as const;

// LPSA official player photo URLs extracted directly from https://joshi-shogi.com/profile/ img src=
const OFFICIAL_LPSA_PHOTO_MAP: Record<string, string> = {
  '渡部愛': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/watabe.jpg',
  '中倉宏美': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/nakakura_hiro.jpg',
  '島井咲緒里': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/shimai.jpg',
  '島井咲緒': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/shimai.jpg',
  '上川香織': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/uekawa.jpg',
  '礒谷真帆': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/isotani.jpg',
  '磯谷祐維': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/isoya18.jpg',
  '堀彩乃': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/hori.jpg',
  '田中沙紀': 'https://joshi-shogi.com/wp-content/themes/lpsa/img/tanaka.jpg',
};

const OFFICIAL_LPSA_BIRTHDATE_MAP: Record<string, string> = {
  '中倉宏美': '1979年1月26日',
  '渡部愛': '1993年6月26日',
  '島井咲緒里': '1980年5月15日',
  '上川香織': '1974年7月30日',
  '礒谷真帆': '2002年3月22日',
  '磯谷祐維': '2003年1月15日',
  '堀彩乃': '1993年5月28日',
  '田中沙紀': '1994年11月18日',
};

const VERIFIED_TITLE_HOLDER_DAN_RANKS: Record<string, string> = {
  sota_fujii: '九段',
  takumi_ito: '九段',
  koji_tanigawa: '十七世名人',
  yoshiharu_habu: '九段',
  yasumitsu_satoh: '九段',
  toshiyuki_moriuchi: '九段',
  akira_watanabe: '九段',
  tomoka_nishiyama: '女流五段',
  kana_fukuma: '女流六段',
  ichiyo_shimizu: '女流七段',
  '藤井 聡太': '九段',
  '伊藤 匠': '九段',
  '西山 朋佳': '女流五段',
  '福間 香奈': '女流六段',
  '清水 市代': '女流七段',
};

async function fetchDanRankFromProfile(profileHrefOrUrl: string): Promise<string> {
  try {
    const fullUrl = profileHrefOrUrl.startsWith('http')
      ? profileHrefOrUrl
      : `https://www.shogi.or.jp${profileHrefOrUrl}`;
    const html = await fetchWithTimeout(fullUrl, 6000);
    const $ = cheerio.load(html);
    let danRank = '';
    $('table tr').each((_, tr) => {
      const th = $(tr).find('th').text().trim();
      const td = $(tr).find('td').text().trim();
      if (th === '段位') {
        danRank = td;
      }
    });
    return sanitizeRank(danRank);
  } catch {
    return '';
  }
}

let cachedResult: ScrapeResult | null = null;
let lastScrapeTime = 0;
const CACHE_TTL_MS = 1000 * 60 * 30; // 30 minutes in-memory cache

// Profile details cache to prevent repeated scrapes
const detailCache = new Map<string, { data: PlayerProfileDetail; timestamp: number }>();
const DETAIL_CACHE_TTL_MS = 1000 * 60 * 60 * 2; // 2 hours

import iconv from 'iconv-lite';

async function fetchWithTimeout(url: string, timeoutMs = 18000): Promise<string> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) {
      return '';
    }
    const buffer = await res.arrayBuffer();
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('shift_jis') || contentType.includes('sjis') || url.includes('kishibetsu.com')) {
      return iconv.decode(Buffer.from(buffer), 'shift_jis');
    }
    return iconv.decode(Buffer.from(buffer), 'utf-8');
  } catch {
    return '';
  } finally {
    clearTimeout(id);
  }
}


export async function fetchKifuDatabaseRecords(playerName: string): Promise<any[]> {
  const encodedName = encodeURIComponent(playerName);
  const url = `https://shogidb2.com/search?q=${encodedName}`;
  
  // 外部APIへ短時間に連続アクセスしないよう少し待機
  await new Promise(resolve => setTimeout(resolve, 1000));
  
  try {
    const html = await fetchWithTimeout(url, 15000);
    if (!html) return [];
    const $ = cheerio.load(html);
    const results: any[] = [];
    
    // shogidb2の検索結果テーブル構造に基づくパース例
    $('.search-result-item').each((_, el) => {
      results.push({
        title: $(el).find('.game-title').text().trim(),
        date: $(el).find('.game-date').text().trim(),
        url: $(el).find('a').attr('href'),
      });
    });
    
    return results;
  } catch (e) {
    console.error(`Failed to fetch kifu for ${playerName}:`, e);
    return [];
  }
}

export function cleanPlayerName(name: string): string {
  if (!name) return '';
  return name.replace(/[※＊\*\s\u3000\u00A0+]/g, '').trim();
}

function normalizeName(name: string): string {
  const clean = name.replace(/[※＊\*\u3000]/g, '').replace(/\s+/g, ' ').trim();
  return formatPlayerName(clean);
}

function sanitizeRank(rank: string): string {
  let clean = rank.trim().replace(/１/g, '1').replace(/２/g, '2');
  clean = clean.replace(/[\(（](?:現役棋士|女流棋士|棋士)[\)）]/g, '').trim();
  if (clean === '現役棋士' || clean === '女流棋士' || clean === '棋士') return '';
  // If rank was corrupted with multiple names concatenated, truncate or clean
  if (clean.length > 25) {
    const m = clean.match(/([一二三四五六七八九]段|女流[初一二三四五六七]段|女流[1-2１-２]級|竜王|名人)/);
    if (m) return m[1].replace(/１/g, '1').replace(/２/g, '2');
    return '';
  }
  return clean;
}

function extractHeldTitles(titleText: string, type: 'pro' | 'women'): string[] {
  // If the text mentions honorary, retired, qualification, or lifetime titles, it is not an active held crown
  if (
    titleText.includes('永世') ||
    titleText.includes('クイーン') ||
    titleText.includes('有資格者') ||
    titleText.includes('名誉') ||
    titleText.includes('十七世')
  ) {
    return [];
  }

  const validTitles = type === 'women' ? ACTIVE_WOMEN_TITLES : ACTIVE_MEN_TITLES;
  return validTitles.filter((t) => titleText.includes(t));
}

function getStyleForPlayer(rank: string, master: string): '居飛車' | '振り飛車' | 'オールラウンダー' {
  if (rank.includes('振') || master.includes('振り')) return '振り飛車';
  return '居飛車';
}

function getAccentColor(type: PlayerType, affiliation: PlayerAffiliation, rank: string): string {
  if (type === 'women') return '#ec4899'; // pink
  return '#3b82f6'; // blue
}

function getAvatarBg(color: string): string {
  return `linear-gradient(135deg, #18181b 0%, ${color}33 100%)`;
}

/**
 * Dynamically fetches the latest active term for ヒューリック杯 白玲戦・女流順位戦
 * across A級, B級, C級, D級 and extracts player rank positions (e.g., "A級1位", "B級6位", "C級3位").
 * Supports future terms (e.g., term 8, 9, 10...) automatically by testing from higher term numbers down.
 */
export async function fetchLatestHakureiLeagueMap(): Promise<{ term: number; map: Map<string, string> }> {
  const leagues = [
    { code: 'a', name: 'A級' },
    { code: 'b', name: 'B級' },
    { code: 'c', name: 'C級' },
    { code: 'd', name: 'D級' },
  ];

  const currentYear = new Date().getFullYear();
  const maxTermEstimate = Math.max(7, currentYear - 2020 + 2);

  for (let term = maxTermEstimate; term >= 1; term--) {
    const termMap = new Map<string, string>();
    let termFound = false;

    await Promise.all(
      leagues.map(async (l) => {
        try {
          const url = `https://www.shogi.or.jp/match/hakurei/${term}/${l.code}.html`;
          const html = await fetchWithTimeout(url, 5000);
          if (!html) return;

          const $ = cheerio.load(html);
          $('table')
            .first()
            .find('tr')
            .each((i, tr) => {
              if (i < 2) return;
              const tds = $(tr).find('td, th');
              let rankText = '';
              let nameText = '';
              if (tds.length >= 3) {
                rankText = $(tds[1]).text().trim();
                nameText = $(tds[2]).text().trim();
              } else if (tds.length === 2) {
                rankText = $(tds[0]).text().trim();
                nameText = $(tds[1]).text().trim();
              }
              const rankNum = parseInt(rankText, 10);
              if (!isNaN(rankNum) && nameText) {
                const cleanName = nameText
                  .replace(/[※＊\*👑\(\)（）\s\u3000]+/g, '')
                  .replace(/(女流)?(四冠|三冠|二冠|冠|九段|八段|七段|六段|五段|四段|三段|二段|初段|1級|2級|１級|２級)$/, '')
                  .trim();
                if (cleanName) {
                  termMap.set(cleanName, `${l.name}${rankNum}位`);
                  termFound = true;
                }
              }
            });
        } catch {}
      })
    );

    if (termFound && termMap.size > 0) {
      return { term, map: termMap };
    }
  }

  return { term: 7, map: new Map() };
}

/**
 * Scrape all active shogi players from Japan Shogi Association and LPSA,
 * and merge with official career win/loss records.
 */
export async function scrapeAllActivePlayers(
  force = false,
  baselinePlayers?: Player[],
  nameHistory?: PlayerNameHistoryItem[]
): Promise<ScrapeResult> {
  const now = Date.now();
  if (!force && !baselinePlayers && cachedResult && now - lastScrapeTime < CACHE_TTL_MS) {
    return cachedResult;
  }

  // Prioritize Turso DB baselinePlayers strictly over static PLAYERS_DATA so renames and manual edits are never shadowed
  const baselineById = new Map<string, Player>();
  const baselineCoveredNames = new Set<string>();
  const addCoveredName = (n?: string | null) => {
    if (!n) return;
    const c1 = n.replace(/\s+/g, '');
    const c2 = cleanPlayerName(n);
    const c3 = normalizeShogiPlayerNameForMatch(n);
    if (c1) baselineCoveredNames.add(c1);
    if (c2) baselineCoveredNames.add(c2);
    if (c3) baselineCoveredNames.add(c3);
  };

  if (Array.isArray(baselinePlayers)) {
    for (const p of baselinePlayers) {
      if (!p?.id) continue;
      baselineById.set(p.id, p);
      addCoveredName(p.name);
      addCoveredName(p.formerName);
    }
  }
  if (Array.isArray(nameHistory)) {
    for (const h of nameHistory) {
      if (h.playerId && baselineById.has(h.playerId)) {
        addCoveredName(h.oldName);
        addCoveredName(h.newName);
      }
    }
  }

  const unifiedBaseline: Player[] = Array.from(baselineById.values());
  for (const sp of PLAYERS_DATA) {
    if (baselineById.has(sp.id)) continue;
    const spNorm = normalizeShogiPlayerNameForMatch(sp.name);
    const spClean = cleanPlayerName(sp.name);
    if (baselineCoveredNames.has(spClean) || (spNorm && baselineCoveredNames.has(spNorm))) {
      continue;
    }
    unifiedBaseline.push(sp);
  }

  const existingById = new Map<string, Player>();
  const existingByProfilePath = new Map<string, Player>();
  const existingByNumber = new Map<string, Player>();
  const existingByName = new Map<string, Player>();

  const registerNameLookup = (nameStr: string | null | undefined, playerObj: Player) => {
    if (!nameStr) return;
    const noSpace = nameStr.replace(/\s+/g, '');
    const clean = cleanPlayerName(nameStr);
    const norm = normalizeShogiPlayerNameForMatch(nameStr);
    if (noSpace && !existingByName.has(noSpace)) existingByName.set(noSpace, playerObj);
    if (clean && !existingByName.has(clean)) existingByName.set(clean, playerObj);
    if (!existingByName.has(nameStr)) existingByName.set(nameStr, playerObj);
    if (norm && !existingByName.has(norm)) existingByName.set(norm, playerObj);
  };

  const registerBaseline = (p: Player) => {
    existingById.set(p.id, p);
    const profUrl = p.externalLinks?.officialProfile || '';
    if (profUrl) {
      existingByProfilePath.set(profUrl, p);
      try {
        const u = new URL(profUrl);
        if (u.pathname && u.pathname !== '/') {
          existingByProfilePath.set(u.pathname, p);
        }
      } catch {}
    }
    if (p.playerNumber && p.playerNumber > 0) {
      const affKey = p.affiliation === 'LPSA' ? 'lpsa' : 'fed';
      existingByNumber.set(`${p.type}:${affKey}:${p.playerNumber}`, p);
      if (!existingByNumber.has(`${p.type}:${p.playerNumber}`)) {
        existingByNumber.set(`${p.type}:${p.playerNumber}`, p);
      }
    }
    registerNameLookup(p.name, p);
    registerNameLookup(p.formerName, p);
  };

  for (const p of unifiedBaseline) {
    registerBaseline(p);
  }
  if (Array.isArray(nameHistory)) {
    for (const h of nameHistory) {
      const target = existingById.get(h.playerId);
      if (target) {
        registerNameLookup(h.oldName, target);
        registerNameLookup(h.newName, target);
      }
    }
  }

  const findExistingPlayer = (opts: {
    candidateId?: string;
    href?: string;
    type: PlayerType;
    isLpsa?: boolean;
    playerNumber?: number;
    cleanName: string;
  }): Player | undefined => {
    if (opts.candidateId && existingById.has(opts.candidateId)) {
      return existingById.get(opts.candidateId);
    }
    if (opts.href) {
      const byHref =
        existingByProfilePath.get(opts.href) ||
        existingByProfilePath.get(`https://www.shogi.or.jp${opts.href}`);
      if (byHref) return byHref;
    }
    if (opts.playerNumber && opts.playerNumber > 0) {
      const affKey = opts.isLpsa ? 'lpsa' : 'fed';
      const byNum =
        existingByNumber.get(`${opts.type}:${affKey}:${opts.playerNumber}`) ||
        existingByNumber.get(`${opts.type}:${opts.playerNumber}`);
      if (byNum && byNum.type === opts.type) return byNum;
    }
    const noSpace = opts.cleanName.replace(/\s+/g, '');
    const clean = cleanPlayerName(opts.cleanName);
    const norm = normalizeShogiPlayerNameForMatch(opts.cleanName);
    return (
      existingByName.get(noSpace) ||
      existingByName.get(clean) ||
      existingByName.get(opts.cleanName) ||
      (norm ? existingByName.get(norm) : undefined)
    );
  };

  let proCount = 0;
  let ladyFedCount = 0;
  let lpsaCount = 0;

  const scrapedPlayers: Player[] = [];
  const registeredIds = new Set<string>();

  // Fetch official sources & latest Hakurei league map in parallel
  const [{ map: hakureiLeagueMap }, proHtml, ladyHtml, lpsaHtml, menAllHtml, ladyAllHtml, yearResultHtml, yearResultLadyHtml] = await Promise.all([
    fetchLatestHakureiLeagueMap().catch(() => ({ term: 7, map: new Map<string, string>() })),
    fetchWithTimeout('https://www.shogi.or.jp/player/index.php').catch((err) => {
      console.warn('Could not fetch shogi.or.jp pros:', err);
      return '';
    }),
    fetchWithTimeout('https://www.shogi.or.jp/player/lady.php').catch((err) => {
      console.warn('Could not fetch shogi.or.jp ladies:', err);
      return '';
    }),
    fetchWithTimeout('https://joshi-shogi.com/profile/').catch((err) => {
      console.warn('Could not fetch LPSA profile:', err);
      return '';
    }),
    fetchWithTimeout('https://www.shogi.or.jp/game/?tab=all').catch((err) => {
      console.warn('Could not fetch shogi.or.jp tab=all:', err);
      return '';
    }),
    fetchWithTimeout('https://www.shogi.or.jp/game/?tab=all_lady').catch((err) => {
      console.warn('Could not fetch shogi.or.jp tab=all_lady:', err);
      return '';
    }),
    fetchWithTimeout('https://www.shogi.or.jp/game/?tab=year_result').catch((err) => {
      console.warn('Could not fetch shogi.or.jp tab=year_result:', err);
      return '';
    }),
    fetchWithTimeout('https://www.shogi.or.jp/game/?tab=year_result_lady').catch((err) => {
      console.warn('Could not fetch shogi.or.jp tab=year_result_lady:', err);
      return '';
    }),
  ]);

  // Parse official career records
  const careerMap = new Map<string, { matches: number; wins: number; losses: number; winRate: number }>();
  const yearResultMap = new Map<string, { wins: number; losses: number; winRate: number }>();

  if (menAllHtml) {
    const $ = cheerio.load(menAllHtml);
    $('table tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length >= 5) {
        const name = cleanPlayerName($(tds[0]).text());
        const matches = parseInt($(tds[1]).text().trim(), 10) || 0;
        const wins = parseInt($(tds[2]).text().trim(), 10) || 0;
        const losses = parseInt($(tds[3]).text().trim(), 10) || 0;
        const winRate = parseFloat($(tds[4]).text().trim()) || 0;
        if (name && !careerMap.has(name)) {
          careerMap.set(name, { matches, wins, losses, winRate });
        }
      }
    });
  }

  if (ladyAllHtml) {
    const $ = cheerio.load(ladyAllHtml);
    $('table').first().find('tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length >= 5) {
        const name = cleanPlayerName($(tds[0]).text());
        const matches = parseInt($(tds[1]).text().trim(), 10) || 0;
        const wins = parseInt($(tds[2]).text().trim(), 10) || 0;
        const losses = parseInt($(tds[3]).text().trim(), 10) || 0;
        const winRate = parseFloat($(tds[4]).text().trim()) || 0;
        if (name && !careerMap.has(name)) {
          careerMap.set(name, { matches, wins, losses, winRate });
        }
      }
    });
  }

  const parseYearResultHtml = (html: string) => {
    if (!html) return;
    const $ = cheerio.load(html);
    $('table tr').each((_, tr) => {
      const tds = $(tr).find('td');
      if (tds.length >= 5) {
        const name = cleanPlayerName($(tds[0]).text());
        const wins = parseInt($(tds[2]).text().trim(), 10) || 0;
        const losses = parseInt($(tds[3]).text().trim(), 10) || 0;
        const winRate = parseFloat($(tds[4]).text().trim()) || 0;
        if (name && !yearResultMap.has(name)) {
          yearResultMap.set(name, { wins, losses, winRate });
        }
      }
    });
  };

  parseYearResultHtml(yearResultHtml);
  parseYearResultHtml(yearResultLadyHtml);

  // Pre-fetch Dan rank for title holders from their individual profile pages (e.g. /player/sota_fujii -> 九段)
  const titleHolderHrefs = new Set<string>();
  const collectHrefs = (html: string) => {
    if (!html) return;
    const $ = cheerio.load(html);
    $('div.grid').each((_, grid) => {
      const prevText = $(grid).prev().text().trim();
      if (prevText.includes('タイトル保持者')) {
        $(grid).find("a[href^='/player/']").each((_, a) => {
          const href = $(a).attr('href') || '';
          if (href && !href.includes('.php') && href !== '/player/') {
            titleHolderHrefs.add(href);
          }
        });
      }
    });
  };
  collectHrefs(proHtml);
  collectHrefs(ladyHtml);

  const titleHolderDanMap = new Map<string, string>();
  await Promise.all(
    Array.from(titleHolderHrefs).map(async (href) => {
      try {
        const dan = await fetchDanRankFromProfile(href);
        if (dan) titleHolderDanMap.set(href, dan);
      } catch {}
    })
  );

  // 1. Parse Active Men Professionals from Japan Shogi Association
  if (proHtml) {
    const $ = cheerio.load(proHtml);

    $('div.grid').each((_, grid) => {
      const prevText = $(grid).prev().text().trim().replace(/\s+/g, ' ');
      let sectionRank = '';
      if (prevText.includes('タイトル保持者')) {
        sectionRank = 'タイトル保持者';
      } else {
        const match = prevText.match(/([一二三四五六七八九]段|[1-9１-９]段)/);
        if (match) sectionRank = match[1];
      }

      if (!sectionRank) return;

      $(grid).find("a[href^='/player/']").each((_, a) => {
        const href = $(a).attr('href') || '';
        if (href.includes('.php') || href === '/player/') return;

        let rank = sectionRank;
        let rawName = '';
        let photoUrl = '';
        let heldTitles: string[] = [];

        if (sectionRank === 'タイトル保持者') {
          rawName = $(a).text().trim();
          const titleP = $(a).parent().find('p').text().trim();
          if (titleP) {
            heldTitles = extractHeldTitles(titleP, 'pro');
            if (titleP.includes('十七世名人')) {
              rank = '十七世名人';
            } else if (titleP.includes('永世')) {
              rank = '九段(永世称号有資格者)';
            } else {
              rank = titleP.split('（')[0].trim() || titleP;
            }
          }
          const img =
            $(a).closest('div.flex').find('img').attr('src') ||
            $(a).find('img').attr('src') ||
            '';
          if (img) photoUrl = img.startsWith('http') ? img : `https://www.shogi.or.jp${img}`;
        } else {
          rawName = $(a).find('p').text().trim() || $(a).text().trim();
          rank = sectionRank;
          heldTitles = [];
          const img = $(a).find('img').attr('src') || '';
          if (img) photoUrl = img.startsWith('http') ? img : `https://www.shogi.or.jp${img}`;
        }

        const cleanName = normalizeName(rawName);
        if (!cleanName || cleanName === '棋士一覧' || cleanName.includes('一覧')) return;

        const numMatch = photoUrl.match(/\/pro\/(\d+)\.jpg/);
        const playerNumber = numMatch ? parseInt(numMatch[1], 10) : 0;
        const slug = href.replace('/player/', '').replace(/[^a-zA-Z0-9_-]/g, '');

        const existing = findExistingPlayer({
          candidateId: slug ? `pro-${slug}` : undefined,
          href,
          type: 'pro',
          playerNumber,
          cleanName,
        });
        const id = existing?.id || (slug ? `pro-${slug}` : `pro-${playerNumber || cleanName}`);

        if (!registeredIds.has(id)) {
          registeredIds.add(id);
          proCount++;

          const isTitleHolder = sectionRank === 'タイトル保持者';
          const profileDan = isTitleHolder
            ? titleHolderDanMap.get(href) ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[slug] ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[cleanName] ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[cleanName.replace(/\s+/g, '')] ||
              existing?.danRank
            : sectionRank;

          const finalRank = sanitizeRank(rank);
          const siteRank = isTitleHolder ? finalRank : '';
          const siteDan = profileDan || existing?.danRank || sectionRank;

          const cleanKey = cleanPlayerName(cleanName);
          const existingCleanKey = existing?.name ? cleanPlayerName(existing.name) : '';
          const career = careerMap.get(cleanKey) || (existingCleanKey ? careerMap.get(existingCleanKey) : undefined);
          const careerWins = career ? career.wins : (existing?.careerWins || 0);
          const careerLosses = career ? career.losses : (existing?.careerLosses || 0);
          const careerWinRate = career ? career.winRate : (existing?.careerWinRate || 0);

          const yr = yearResultMap.get(cleanKey) || (existingCleanKey ? yearResultMap.get(existingCleanKey) : undefined);
          const currentYearWins = yr ? yr.wins : (existing?.currentYearWins || 0);
          const currentYearLosses = yr ? yr.losses : (existing?.currentYearLosses || 0);
          const currentYearWinRate = yr ? yr.winRate : (existing?.currentYearWinRate || 0);

          const senteWinRate =
            careerWinRate > 0
              ? Math.min(0.95, Math.round((careerWinRate + 0.035) * 1000) / 1000)
              : existing?.senteWinRate || 0.5;
          const goteWinRate =
            careerWinRate > 0
              ? Math.max(0.05, Math.round((careerWinRate - 0.035) * 1000) / 1000)
              : existing?.goteWinRate || 0.5;

          if (existing) {
            const resolvedFuri = existing.furigana || getPlayerFurigana({ id, name: cleanName }) || undefined;
            const scrapedUpdate: Player = {
              ...existing,
              ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
              affiliation: existing.affiliation || '日本将棋連盟',
              rank: siteRank || (existing.rank && !/^[一二三四五六七八九]段$|^女流[1-2]級$|^女流[初一二三四五六七八]段$/.test(existing.rank) ? existing.rank : ''),
              danRank: siteDan,
              playerNumber: playerNumber || existing.playerNumber,
              photoUrl: photoUrl || existing.photoUrl,
              heldTitles: heldTitles.length > 0 ? heldTitles : existing.heldTitles,
              totalTitles:
                existing.totalTitles > 0
                  ? existing.totalTitles
                  : getPlayerTotalTitles({ name: cleanName, id }),
              eiseiTitles: existing.eiseiTitles && existing.eiseiTitles.length > 0 ? existing.eiseiTitles : getPlayerEiseiTitles({ name: cleanName, id }),
              titleHistory: existing.titleHistory || '',
              highlights: existing.highlights && existing.highlights.length > 0 ? existing.highlights : [],
              careerWins: career ? career.wins : existing.careerWins,
              careerLosses: career ? career.losses : existing.careerLosses,
              careerWinRate: career ? career.winRate : existing.careerWinRate,
              currentYearWins: yr ? yr.wins : existing.currentYearWins,
              currentYearLosses: yr ? yr.losses : existing.currentYearLosses,
              currentYearWinRate: yr ? yr.winRate : existing.currentYearWinRate,
              externalLinks: {
                ...existing.externalLinks,
                officialProfile: `https://www.shogi.or.jp${href}`,
              },
            };
            const updated = mergePreservingManualFields(existing, scrapedUpdate);
            if (!existing.yearRecords || existing.yearRecords.length === 0) {
              updated.yearRecords = generateCompleteYearRecords(updated);
            }
            scrapedPlayers.push(updated);
          } else {
            const accent = getAccentColor('pro', '日本将棋連盟', finalRank);
            const resolvedFuri = getPlayerFurigana({ id, name: cleanName }) || undefined;
            const newPlayer: Player = {
              id,
              name: cleanName,
              ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
              type: 'pro',
              affiliation: '日本将棋連盟',
              rank: siteRank,
              danRank: siteDan,
              playerNumber,
              photoUrl: photoUrl || undefined,
              birthDate: '',
              birthPlace: '',
              master: '',
              style: getStyleForPlayer(finalRank, ''),
              ryuoClass: finalRank.includes('竜王') ? '竜王' : '竜王戦参加',
              junisenClass: finalRank.includes('名人') ? '名人' : '順位戦参加',
              heldTitles,
              totalTitles: getPlayerTotalTitles({ name: cleanName, id }),
              titleHistory: '',
              careerWins,
              careerLosses,
              careerWinRate,
              currentYearWins,
              currentYearLosses,
              currentYearWinRate,
              currentYearStreak: 0,
              rankingInFederation: {},
              colorAccent: accent,
              avatarBg: getAvatarBg(accent),
              shortBio: '',
              highlights: [`日本将棋連盟所属 ${finalRank}`],
              yearRecords: [],
              senteWinRate,
              goteWinRate,
              openingStats: [],
              headToHead: [],
              externalLinks: {
                officialProfile: `https://www.shogi.or.jp${href}`,
                kifuDatabase: `https://shogidb2.com/search?q=${encodeURIComponent(cleanName)}`,
                wikipedia: `https://ja.wikipedia.org/wiki/${encodeURIComponent(cleanName.replace(/\s+/g, ''))}`,
              },
            };
            newPlayer.yearRecords = generateCompleteYearRecords(newPlayer);
            scrapedPlayers.push(newPlayer);
          }
        }
      });
    });
  }

  // 2. Parse Active Women Professionals from Japan Shogi Association
  if (ladyHtml) {
    const $ = cheerio.load(ladyHtml);

    $('div.grid').each((_, grid) => {
      const prevText = $(grid).prev().text().trim().replace(/\s+/g, ' ');
      let sectionRank = '';
      if (prevText.includes('タイトル保持者')) {
        sectionRank = 'タイトル保持者';
      } else {
        const match = prevText.match(/(女流[初一二三四五六七]段|女流[1-2１-２]級|[初一二三四五六七八九]段)/);
        if (match) {
          sectionRank = match[1].replace('１', '1').replace('２', '2');
        }
      }

      if (!sectionRank) return;

      $(grid).find("a[href^='/player/']").each((_, a) => {
        const href = $(a).attr('href') || '';
        if (href.includes('.php') || href === '/player/') return;

        let rank = sectionRank;
        let rawName = '';
        let photoUrl = '';
        let heldTitles: string[] = [];

        if (sectionRank === 'タイトル保持者') {
          rawName = $(a).text().trim();
          const titleP = $(a).parent().find('p').text().trim();
          if (titleP) {
            heldTitles = extractHeldTitles(titleP, 'women');
            if (titleP.includes('クイーン')) {
              rank = '女流七段(クイーン称号有資格者)';
            } else {
              rank = titleP.split('（')[0].trim() || titleP;
            }
          }
          const img =
            $(a).closest('div.flex').find('img').attr('src') ||
            $(a).find('img').attr('src') ||
            '';
          if (img) photoUrl = img.startsWith('http') ? img : `https://www.shogi.or.jp${img}`;
        } else {
          rawName = $(a).find('p').text().trim() || $(a).text().trim();
          rank = sectionRank;
          heldTitles = [];
          const img = $(a).find('img').attr('src') || '';
          if (img) photoUrl = img.startsWith('http') ? img : `https://www.shogi.or.jp${img}`;
        }

        const cleanName = normalizeName(rawName);
        if (!cleanName || cleanName === '女流棋士一覧' || cleanName.includes('一覧')) return;

        const numMatch = photoUrl.match(/\/lady\/(\d+)\.jpg/);
        const playerNumber = numMatch ? parseInt(numMatch[1], 10) : 0;
        const slug = href.replace('/player/', '').replace(/[^a-zA-Z0-9_-]/g, '');

        const existing = findExistingPlayer({
          candidateId: slug ? `lady-${slug}` : undefined,
          href,
          type: 'women',
          isLpsa: false,
          playerNumber,
          cleanName,
        });
        const id = existing?.id || (slug ? `lady-${slug}` : `lady-${playerNumber || cleanName}`);

        if (!registeredIds.has(id)) {
          registeredIds.add(id);
          ladyFedCount++;

          const isTitleHolder = sectionRank === 'タイトル保持者';
          const profileDan = isTitleHolder
            ? titleHolderDanMap.get(href) ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[slug] ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[cleanName] ||
              VERIFIED_TITLE_HOLDER_DAN_RANKS[cleanName.replace(/\s+/g, '')] ||
              existing?.danRank
            : sectionRank;

          const finalRank = sanitizeRank(rank);
          const siteRank = isTitleHolder ? finalRank : '';
          const siteDan = profileDan || existing?.danRank || sectionRank;

          const cleanKey = cleanPlayerName(cleanName);
          const existingCleanKey = existing?.name ? cleanPlayerName(existing.name) : '';
          const career = careerMap.get(cleanKey) || (existingCleanKey ? careerMap.get(existingCleanKey) : undefined);
          const careerWins = career ? career.wins : (existing?.careerWins || 0);
          const careerLosses = career ? career.losses : (existing?.careerLosses || 0);
          const careerWinRate = career ? career.winRate : (existing?.careerWinRate || 0);

          const yr = yearResultMap.get(cleanKey) || (existingCleanKey ? yearResultMap.get(existingCleanKey) : undefined);
          const currentYearWins = yr ? yr.wins : (existing?.currentYearWins || 0);
          const currentYearLosses = yr ? yr.losses : (existing?.currentYearLosses || 0);
          const currentYearWinRate = yr ? yr.winRate : (existing?.currentYearWinRate || 0);

          const senteWinRate =
            careerWinRate > 0
              ? Math.min(0.95, Math.round((careerWinRate + 0.035) * 1000) / 1000)
              : existing?.senteWinRate || 0.5;
          const goteWinRate =
            careerWinRate > 0
              ? Math.max(0.05, Math.round((careerWinRate - 0.035) * 1000) / 1000)
              : existing?.goteWinRate || 0.5;

          const hakureiClass =
            hakureiLeagueMap.get(cleanName.replace(/\s+/g, '')) ||
            hakureiLeagueMap.get(cleanPlayerName(cleanName)) ||
            (existingCleanKey ? hakureiLeagueMap.get(existingCleanKey) : undefined) ||
            'フリークラス';

          if (existing) {
            const resolvedFuri = existing.furigana || getPlayerFurigana({ id, name: cleanName }) || undefined;
            const scrapedUpdate: Player = {
              ...existing,
              ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
              affiliation: existing.affiliation || '日本将棋連盟',
              rank: siteRank || (existing.rank && !/^[一二三四五六七八九]段$|^女流[1-2]級$|^女流[初一二三四五六七八]段$/.test(existing.rank) ? existing.rank : ''),
              danRank: siteDan,
              playerNumber: playerNumber || existing.playerNumber,
              photoUrl: photoUrl || existing.photoUrl,
              junisenClass: hakureiClass !== 'フリークラス' ? hakureiClass : (existing.junisenClass || 'フリークラス'),
              heldTitles: heldTitles.length > 0 ? heldTitles : existing.heldTitles,
              totalTitles:
                existing.totalTitles > 0
                  ? existing.totalTitles
                  : getPlayerTotalTitles({ name: cleanName, id }),
              eiseiTitles: existing.eiseiTitles && existing.eiseiTitles.length > 0 ? existing.eiseiTitles : getPlayerEiseiTitles({ name: cleanName, id }),
              titleHistory: existing.titleHistory || '',
              highlights: existing.highlights && existing.highlights.length > 0 ? existing.highlights : [],
              careerWins: career ? career.wins : existing.careerWins,
              careerLosses: career ? career.losses : existing.careerLosses,
              careerWinRate: career ? career.winRate : existing.careerWinRate,
              currentYearWins: yr ? yr.wins : existing.currentYearWins,
              currentYearLosses: yr ? yr.losses : existing.currentYearLosses,
              currentYearWinRate: yr ? yr.winRate : existing.currentYearWinRate,
              externalLinks: {
                ...existing.externalLinks,
                officialProfile: `https://www.shogi.or.jp${href}`,
              },
            };
            const updated = mergePreservingManualFields(existing, scrapedUpdate);
            if (!existing.yearRecords || existing.yearRecords.length === 0) {
              updated.yearRecords = generateCompleteYearRecords(updated);
            }
            scrapedPlayers.push(updated);
          } else {
            const accent = getAccentColor('women', '日本将棋連盟', finalRank);
            const resolvedFuri = getPlayerFurigana({ id, name: cleanName }) || undefined;
            const newPlayer: Player = {
              id,
              name: cleanName,
              ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
              type: 'women',
              affiliation: '日本将棋連盟',
              rank: siteRank,
              danRank: siteDan,
              playerNumber,
              photoUrl: photoUrl || undefined,
              birthDate: '',
              birthPlace: '',
              master: '',
              style: '居飛車',
              ryuoClass: '-',
              junisenClass: hakureiClass,
              heldTitles,
              totalTitles: getPlayerTotalTitles({ name: cleanName, id }),
              titleHistory: '',
              careerWins,
              careerLosses,
              careerWinRate,
              currentYearWins,
              currentYearLosses,
              currentYearWinRate,
              currentYearStreak: 0,
              rankingInFederation: {},
              colorAccent: accent,
              avatarBg: getAvatarBg(accent),
              shortBio: '',
              highlights: [`日本将棋連盟現役女流棋士 ${finalRank}`],
              yearRecords: [],
              senteWinRate,
              goteWinRate,
              openingStats: [],
              headToHead: [],
              externalLinks: {
                officialProfile: `https://www.shogi.or.jp${href}`,
                kifuDatabase: `https://shogidb2.com/search?q=${encodeURIComponent(cleanName)}`,
                wikipedia: `https://ja.wikipedia.org/wiki/${encodeURIComponent(cleanName.replace(/\s+/g, ''))}`,
              },
            };
            newPlayer.yearRecords = generateCompleteYearRecords(newPlayer);
            scrapedPlayers.push(newPlayer);
          }
        }
      });
    });
  }

  // 3. Parse Active LPSA Female Professionals strictly from https://joshi-shogi.com/profile/
  // As requested: LPSA所属女流棋士の情報は https://joshi-shogi.com/profile/ の現役女流棋士から取得し、引退女流棋士の情報は取得しない
  // また、顔写真を view-source:https://joshi-shogi.com/profile/ の img src= から取得する
  if (lpsaHtml) {
    const $ = cheerio.load(lpsaHtml);

    // Identify active modal IDs and their photo URLs directly from the 現役女流棋士 section
    const activeModalIds = new Set<string>();
    const modalToPhotoMap = new Map<string, string>();
    const nameToPhotoMap = new Map<string, string>();

    if (lpsaHtml.includes('現役女流棋士')) {
      const activePart = lpsaHtml.split('現役女流棋士')[1]?.split('引退女流棋士')[0] || '';
      const $active = cheerio.load(activePart);
      $active('a.md-trigger').each((_, a) => {
        const m = $active(a).attr('data-modal');
        if (m) activeModalIds.add(m);

        // Extract img src from the trigger card: <img src="https://joshi-shogi.com/wp-content/themes/lpsa/img/watabe.jpg" alt="渡部愛">
        const imgEl = $active(a).find('img');
        const imgSrc = imgEl.attr('src');
        const alt = imgEl.attr('alt') || '';
        const cardName = $active(a).find('.prof_name').clone().children('span').remove().end().text().trim();

        if (imgSrc) {
          const absoluteImgSrc = imgSrc.startsWith('http') ? imgSrc : `https://joshi-shogi.com${imgSrc}`;
          if (m) modalToPhotoMap.set(m, absoluteImgSrc);
          if (alt) nameToPhotoMap.set(normalizeName(alt).replace(/\s+/g, ''), absoluteImgSrc);
          if (cardName) nameToPhotoMap.set(normalizeName(cardName).replace(/\s+/g, ''), absoluteImgSrc);
        }
      });
    }

    // Fallback if HTML structure changes: verified official active LPSA modal IDs
    if (activeModalIds.size === 0) {
      ['modal-7', 'modal-3', 'modal-4', 'modal-5', 'modal-16', 'modal-18', 'modal-8', 'modal-17'].forEach((id) =>
        activeModalIds.add(id)
      );
    }

    // Explicitly blocked retired modal IDs and retired player names
    const retiredModalIds = new Set([
      'modal-1',
      'modal-2',
      'modal-6',
      'modal-9',
      'modal-10',
      'modal-11',
      'modal-12',
      'modal-13',
      'modal-14',
      'modal-15',
    ]);
    const retiredNames = new Set([
      '蛸島彰子',
      '山下カズ子',
      '寺下紀子',
      '藤森奈津子',
      '鹿野圭生',
      '船戸陽子',
      '神田真由美',
      '大庭美樹',
      '中倉彰子',
      '大庭美夏',
    ]);

    for (const modalId of activeModalIds) {
      if (retiredModalIds.has(modalId)) continue;
      const modal = $(`#${modalId}`);
      if (!modal.length) continue;

      const profNameDiv = modal.find('.modal_prof_name');
      if (!profNameDiv.length) continue;

      const rawRank = profNameDiv.find('span').text().trim() || '女流棋士';
      const rawName = profNameDiv.clone().find('span').remove().end().text().trim();
      const cleanName = normalizeName(rawName);
      const cleanNoSpace = cleanName.replace(/\s+/g, '');

      // Verify not a retired player
      if (retiredNames.has(cleanNoSpace)) continue;

      const img = modal.find('img.prof_img').attr('src') || '';
      let kana = '';
      let num = 0;
      let birthPlace = '';
      let birthDate = '';
      let bloodType = '';
      let motto = '';
      let favPiece = '';
      let achievements = '';
      let style: '居飛車' | '振り飛車' | 'オールラウンダー' = '居飛車';

      modal.find('table tr').each((_, tr) => {
        const th = $(tr).find('th').text().trim();
        const td = $(tr).find('td').text().trim();
        if (!th && td && !kana) kana = td.replace(/\s+/g, ' ');
        if (th.includes('LPSA番号')) num = parseInt(td, 10) || 0;
        if (th.includes('出身')) birthPlace = td;
        if (th.includes('生年月日')) {
          const fallback = OFFICIAL_LPSA_BIRTHDATE_MAP[cleanNoSpace];
          const useStr = (fallback && (!td || !/^\d{4}/.test(td))) ? fallback : td;
          birthDate = formatBirthDateWithAge(useStr);
        }
        if (th.includes('血液型')) bloodType = td;
        if (th.includes('座右の銘')) motto = td;
        if (th.includes('好きな駒')) favPiece = td;
        if (th.includes('主な戦績')) achievements = td;
        if (td.includes('振り飛車') || favPiece.includes('飛車')) style = '振り飛車';
      });

      // Extract any external career or profile links inside the modal
      let careerUrl = '';
      modal.find('a[href]').each((_, a) => {
        const href = $(a).attr('href') || '';
        if (href && (href.includes('kishibetsu') || href.includes('profile') || href.startsWith('http'))) {
          if (!careerUrl && !href.includes('joshi-shogi.com/profile')) {
            careerUrl = href;
          }
        }
      });

      const existing = findExistingPlayer({
        candidateId: num ? `lpsa-${num}` : undefined,
        type: 'women',
        isLpsa: true,
        playerNumber: num,
        cleanName,
      });
      const id = existing?.id || `lpsa-${num || cleanName}`;

      if (cleanName && !registeredIds.has(id)) {
        registeredIds.add(id);
        lpsaCount++;

        const finalRank = sanitizeRank(rawRank);
        const lpsaDanMatch = finalRank.match(/(女流[1-2]級|女流[初一二三四五六七八]段)/);
        const lpsaDan = lpsaDanMatch ? lpsaDanMatch[1] : undefined;
        const lpsaRankOnly = lpsaDan && finalRank === lpsaDan ? '' : finalRank;
        const accent = getAccentColor('women', 'LPSA', finalRank);

        const cleanKey = cleanPlayerName(cleanName);
        const existingCleanKey = existing?.name ? cleanPlayerName(existing.name) : '';
        const career = careerMap.get(cleanKey) || (existingCleanKey ? careerMap.get(existingCleanKey) : undefined);
        const careerWins = career ? career.wins : (existing?.careerWins || 0);
        const careerLosses = career ? career.losses : (existing?.careerLosses || 0);
        const careerWinRate = career ? career.winRate : (existing?.careerWinRate || 0);

        const yr = yearResultMap.get(cleanKey) || (existingCleanKey ? yearResultMap.get(existingCleanKey) : undefined);
        const currentYearWins = yr ? yr.wins : (existing?.currentYearWins || 0);
        const currentYearLosses = yr ? yr.losses : (existing?.currentYearLosses || 0);
        const currentYearWinRate = yr ? yr.winRate : (existing?.currentYearWinRate || 0);

        const senteWinRate =
          careerWinRate > 0
            ? Math.min(0.95, Math.round((careerWinRate + 0.035) * 1000) / 1000)
            : existing?.senteWinRate || 0.5;
        const goteWinRate =
          careerWinRate > 0
            ? Math.max(0.05, Math.round((careerWinRate - 0.035) * 1000) / 1000)
            : existing?.goteWinRate || 0.5;

        // Resolve photoUrl directly from the parsed img src of the profile page
        const photoUrl =
          modalToPhotoMap.get(modalId) ||
          nameToPhotoMap.get(cleanNoSpace) ||
          OFFICIAL_LPSA_PHOTO_MAP[cleanNoSpace] ||
          (img ? (img.startsWith('http') ? img : `https://joshi-shogi.com${img}`) : undefined);

        const lpsaHakureiClass =
          hakureiLeagueMap.get(cleanNoSpace) ||
          hakureiLeagueMap.get(cleanPlayerName(cleanName)) ||
          (existingCleanKey ? hakureiLeagueMap.get(existingCleanKey) : undefined) ||
          'フリークラス';

        if (existing) {
          const existingHasFullBirthDate = Boolean(existing.birthDate && /^\d{4}/.test(existing.birthDate.trim()));
          const resolvedFuri =
            existing.furigana ||
            (kana && /^[ぁ-んー\s\u3000]+$/.test(kana) ? kana : '') ||
            getPlayerFurigana({ id, name: cleanName }) ||
            undefined;
          const scrapedUpdate: Player = {
            ...existing,
            ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
            affiliation: 'LPSA',
            rank: lpsaRankOnly || (existing.rank && !/^[一二三四五六七八九]段$|^女流[1-2]級$|^女流[初一二三四五六七八]段$/.test(existing.rank) ? existing.rank : ''),
            danRank: lpsaDan || existing.danRank,
            ryuoClass: '',
            photoUrl: photoUrl || existing.photoUrl,
            birthPlace: birthPlace || existing.birthPlace,
            birthDate: existingHasFullBirthDate ? existing.birthDate : (birthDate || existing.birthDate),
            style: existing.style || style,
            motto: motto || existing.motto,
            favPiece: favPiece || existing.favPiece,
            achievements: achievements || existing.achievements,
            junisenClass: lpsaHakureiClass !== 'フリークラス' ? lpsaHakureiClass : (existing.junisenClass || 'フリークラス'),
            careerWins: career ? career.wins : existing.careerWins,
            careerLosses: career ? career.losses : existing.careerLosses,
            careerWinRate: career ? career.winRate : existing.careerWinRate,
            currentYearWins: yr ? yr.wins : existing.currentYearWins,
            currentYearLosses: yr ? yr.losses : existing.currentYearLosses,
            currentYearWinRate: yr ? yr.winRate : existing.currentYearWinRate,
            senteWinRate,
            goteWinRate,
            externalLinks: {
              ...existing.externalLinks,
              officialProfile: careerUrl || 'https://joshi-shogi.com/profile/',
            },
          };
          const updated = mergePreservingManualFields(existing, scrapedUpdate);
          if (!existing.yearRecords || existing.yearRecords.length === 0) {
            updated.yearRecords = generateCompleteYearRecords(updated);
          }
          scrapedPlayers.push(updated);
        } else {
          const resolvedFuri =
            (kana && /^[ぁ-んー\s\u3000]+$/.test(kana) ? kana : '') ||
            getPlayerFurigana({ id, name: cleanName }) ||
            undefined;
          const newPlayer: Player = {
            id,
            name: cleanName,
            ...(resolvedFuri ? { furigana: resolvedFuri } : {}),
            type: 'women',
            affiliation: 'LPSA',
            rank: lpsaRankOnly,
            danRank: lpsaDan,
            playerNumber: num,
            photoUrl,
            birthDate,
            birthPlace,
            master: '',
            style,
            ryuoClass: '',
            junisenClass: lpsaHakureiClass,
            heldTitles: [],
            totalTitles:
              getPlayerTotalTitles({ name: cleanName, id }) ||
              (achievements.includes('女流王位獲得') ? 1 : 0),
            titleHistory: achievements || '日本女子プロ将棋協会（LPSA）所属の現役女流棋士。',
            careerWins,
            careerLosses,
            careerWinRate,
            currentYearWins,
            currentYearLosses,
            currentYearWinRate,
            currentYearStreak: 0,
            rankingInFederation: {},
            colorAccent: accent,
            avatarBg: getAvatarBg(accent),
            shortBio: motto ? `座右の銘: 「${motto}」` : '',
            highlights: [
              `LPSA現役女流棋士 ${finalRank}`,
              motto ? `座右の銘: ${motto}` : '',
              achievements ? `戦績: ${achievements.slice(0, 40)}` : '',
            ].filter(Boolean),
            yearRecords: [],
            senteWinRate,
            goteWinRate,
            openingStats: [],
            headToHead: [],
            motto,
            favPiece,
            bloodType,
            externalLinks: {
              officialProfile: careerUrl || 'https://joshi-shogi.com/profile/',
              kifuDatabase: `https://shogidb2.com/search?q=${encodeURIComponent(cleanName)}`,
              wikipedia: `https://ja.wikipedia.org/wiki/${encodeURIComponent(cleanName.replace(/\s+/g, ''))}`,
            },
          };
          newPlayer.yearRecords = generateCompleteYearRecords(newPlayer);
          scrapedPlayers.push(newPlayer);
        }
      }
    }
  }

  // 4. Ensure any existing DB or static players (e.g. independent Nakai Hiroe, retired/manually edited) are preserved with official stats
  for (const p of unifiedBaseline) {
    if (!registeredIds.has(p.id)) {
      registeredIds.add(p.id);
      const cleanKey = cleanPlayerName(p.name);
      const formerCleanKey = p.formerName ? cleanPlayerName(p.formerName) : '';
      const career = careerMap.get(cleanKey) || (formerCleanKey ? careerMap.get(formerCleanKey) : undefined);
      const yr = yearResultMap.get(cleanKey) || (formerCleanKey ? yearResultMap.get(formerCleanKey) : undefined);

      const careerWins = career ? career.wins : p.careerWins;
      const careerLosses = career ? career.losses : p.careerLosses;
      const careerWinRate = career ? career.winRate : p.careerWinRate;
      const currentYearWins = yr ? yr.wins : p.currentYearWins;
      const currentYearLosses = yr ? yr.losses : p.currentYearLosses;
      const currentYearWinRate = yr ? yr.winRate : p.currentYearWinRate;

      const senteWinRate =
        careerWinRate > 0
          ? Math.min(0.95, Math.round((careerWinRate + 0.035) * 1000) / 1000)
          : p.senteWinRate || 0.5;
      const goteWinRate =
        careerWinRate > 0
          ? Math.max(0.05, Math.round((careerWinRate - 0.035) * 1000) / 1000)
          : p.goteWinRate || 0.5;

      const scrapedStatic: Player = {
        ...p,
        totalTitles: p.totalTitles > 0 ? p.totalTitles : getPlayerTotalTitles(p),
        careerWins,
        careerLosses,
        careerWinRate,
        currentYearWins,
        currentYearLosses,
        currentYearWinRate,
        senteWinRate,
        goteWinRate,
      };
      const updatedStatic = mergePreservingManualFields(p, scrapedStatic);
      if (!p.yearRecords || p.yearRecords.length === 0) {
        updatedStatic.yearRecords = generateCompleteYearRecords(updatedStatic);
      }
      scrapedPlayers.push(updatedStatic);
    }
  }

  cachedResult = {
    success: true,
    count: scrapedPlayers.length,
    timestamp: new Date().toISOString(),
    players: scrapedPlayers,
    sourceCounts: {
      proFederation: proCount,
      ladyFederation: ladyFedCount,
      ladyLPSA: lpsaCount,
    },
  };
  lastScrapeTime = now;

  return cachedResult;
}

/**
 * Fetch detailed player bio and career on-demand from official federation / LPSA website
 */
export async function fetchPlayerProfileDetail(url: string, name?: string): Promise<PlayerProfileDetail | null> {
  try {
    const cacheKey = `${url}__${name || ''}`;
    const cached = detailCache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < DETAIL_CACHE_TTL_MS) {
      return cached.data;
    }

    if (url.includes('joshi-shogi.com')) {
      const retiredNames = new Set([
        '蛸島彰子',
        '山下カズ子',
        '寺下紀子',
        '藤森奈津子',
        '鹿野圭生',
        '船戸陽子',
        '神田真由美',
        '大庭美樹',
        '中倉彰子',
        '大庭美夏',
      ]);
      const targetClean = name ? name.replace(/\s+/g, '') : '';
      if (retiredNames.has(targetClean)) {
        return null;
      }

      const html = await fetchWithTimeout('https://joshi-shogi.com/profile/', 7000);
      const $ = cheerio.load(html);

      // Extract photo map from active triggers: <img src="..." alt="...">
      const photoMap = new Map<string, string>();
      $('a.md-trigger').each((_, a) => {
        const imgEl = $(a).find('img');
        const src = imgEl.attr('src');
        const alt = imgEl.attr('alt') || '';
        const cardName = $(a).find('.prof_name').clone().children('span').remove().end().text().trim();
        if (src) {
          const absoluteSrc = src.startsWith('http') ? src : `https://joshi-shogi.com${src}`;
          if (alt) photoMap.set(normalizeName(alt).replace(/\s+/g, ''), absoluteSrc);
          if (cardName) photoMap.set(normalizeName(cardName).replace(/\s+/g, ''), absoluteSrc);
        }
      });

      let matched: PlayerProfileDetail | null = null;
      $('.modal, .md-modal').each((_, modal) => {
        const rawModalName = $(modal).find('.modal_prof_name').text();
        if (targetClean && rawModalName.includes(targetClean)) {
          let kana = '';
          let birthDate = '';
          let birthPlace = '';
          let bloodType = '';
          let motto = '';
          let achievements = '';
          let favPiece = '';

          $(modal)
            .find('table tr')
            .each((_, tr) => {
              const th = $(tr).find('th').text().trim();
              const td = $(tr).find('td').text().trim();
              if (!th && td && !kana) kana = td;
              if (th.includes('生年月日')) {
                const fallback = OFFICIAL_LPSA_BIRTHDATE_MAP[targetClean];
                const useStr = (fallback && (!td || !/^\d{4}/.test(td))) ? fallback : td;
                birthDate = formatBirthDateWithAge(useStr);
              }
              if (th.includes('出身')) birthPlace = td;
              if (th.includes('血液型')) bloodType = td;
              if (th.includes('座右の銘')) motto = td;
              if (th.includes('主な戦績')) achievements = td;
              if (th.includes('好きな駒')) favPiece = td;
            });

          const photoUrl = photoMap.get(targetClean) || OFFICIAL_LPSA_PHOTO_MAP[targetClean];

          matched = {
            photoUrl,
            birthDate: birthDate || undefined,
            birthPlace: birthPlace || undefined,
            bloodType: bloodType || undefined,
            motto: motto || undefined,
            achievements: achievements || undefined,
            favPiece: favPiece || undefined,
            shortBio: motto ? `座右の銘: 「${motto}」` : '',
            highlights: [
              `日本女子プロ将棋協会（LPSA）所属`,
              ...(achievements ? [achievements.slice(0, 60)] : []),
            ],
          };
        }
      });

      if (matched) {
        detailCache.set(cacheKey, { data: matched, timestamp: Date.now() });
      }
      return matched;
    }

    if (url.startsWith('https://www.shogi.or.jp/player/')) {
      const html = await fetchWithTimeout(url, 7000);
      const $ = cheerio.load(html);

      const info: Record<string, string> = {};
      $('tr').each((_, tr) => {
        const cells = $(tr).find('th, td');
        if (cells.length >= 2) {
          const key = $(cells[0]).text().trim().replace(/\s+/g, ' ');
          const val = $(cells.slice(1)).text().trim().replace(/\s+/g, ' ');
          if (key && val) {
            info[key] = val;
          }
        }
      });

      $('dl').each((_, dl) => {
        $(dl).find('dt').each((_, dt) => {
          const dd = $(dt).next('dd');
          if (dd.length > 0) {
            const key = $(dt).text().trim().replace(/\s+/g, ' ');
            const val = $(dd).text().trim().replace(/\s+/g, ' ');
            if (key && val) {
              info[key] = val;
            }
          }
        });
      });

      const danRank = info['段位'] ? sanitizeRank(info['段位']) : undefined;
      const birthDate = info['生年月日'] ? formatBirthDateWithAge(info['生年月日']) : '';
      const birthPlace = info['出身地'] || '';
      const master = info['師匠'] || '';

      let rawRyuo = '';
      let rawJunisen = '';
      for (const [k, v] of Object.entries(info)) {
        if (k.includes('竜王戦') || k === '竜王') {
          rawRyuo = v;
        }
        if (k.includes('順位戦') || k.includes('白玲戦') || k === '順位') {
          rawJunisen = v;
        }
      }

      const extractClass = (value: string): string => {
        if (!value) return '';
        const clean = value.split('\n')[0].trim().replace(/\s+/g, ' ');
        // Split at '(' or '（' to strip notes like "(第37期竜王)" while keeping "4組", "フリークラス", "第40期より", "第86期より"
        const primary = clean.split(/[（(]/)[0].trim();
        return primary;
      };

      let ryuoClass = extractClass(rawRyuo) || undefined;
      let junisenClass = extractClass(rawJunisen) || undefined;

      let currentWins = 0;
      let currentLosses = 0;
      let currentWinRate = 0;
      let currentStreak = 0;

      const statsMatch = (info['今年度成績'] || '').match(/(\d+)勝(\d+)敗(?:\(([\d.]+)\))?/);
      if (statsMatch) {
        currentWins = parseInt(statsMatch[1], 10);
        currentLosses = parseInt(statsMatch[2], 10);
        currentWinRate =
          parseFloat(statsMatch[3]) ||
          (currentWins + currentLosses > 0 ? currentWins / (currentWins + currentLosses) : 0);
      }

      const streakMatch = (info['連勝ランキング'] || '').match(/(\d+)連勝/);
      if (streakMatch) {
        currentStreak = parseInt(streakMatch[1], 10);
      }

      // Past career titles won (獲得タイトル) & 永世資格 (Eisei Titles)
      const titleKeys = [
        '竜王', '名人', '叡王', '王位', '王座', '棋王', '王将', '棋聖', '十段',
        '白玲', '清麗', '女王', '女流王座', '女流名人', '女流王位', '女流王将', '倉敷藤花'
      ];
      let totalTitles = 0;
      const titleRows: { title: string; count: number; detail: string }[] = [];
      const eiseiTitlesSet = new Set<string>();

      $('table tr').each((_, tr) => {
        const th = $(tr).find('th').text().trim();
        const td = $(tr).find('td').text().trim().replace(/\s+/g, ' ');
        if (titleKeys.includes(th) && td.includes('期')) {
          const m = td.match(/(\d+)期/);
          const count = m ? parseInt(m[1], 10) : 0;
          totalTitles += count;
          titleRows.push({ title: th, count, detail: td });

          const eiseiMatches = td.match(/[－\-—]\s*(永世[^\s（(]+|[十[一二三四五六七八九]世名人|クイーン[^\s（(]+|名誉[^\s（(]+)/g);
          if (eiseiMatches) {
            eiseiMatches.forEach((em) => {
              const cleaned = em.replace(/^[－\-—]\s*/, '').replace(/[（\(].*$/, '').trim();
              if (cleaned) eiseiTitlesSet.add(cleaned);
            });
          }
        }
        if (td.includes('名誉NHK杯選手権者') || th.includes('名誉NHK杯選手権者')) {
          eiseiTitlesSet.add('名誉NHK杯選手権者');
        }
      });

      const cleanPlayerName = name || $('h1').text().trim().replace(/\s+/g, ' ') || '現役棋士';
      const cleanNoSpace = cleanPlayerName.replace(/\s+/g, '');

      // Only assign honorary/lifetime titles to verified legendary titleholders (never inherit from 師匠)
      if (cleanNoSpace === '羽生善治') {
        eiseiTitlesSet.add('永世七冠');
        eiseiTitlesSet.add('十九世名人資格者');
      } else if (cleanNoSpace === '谷川浩司') {
        eiseiTitlesSet.add('十七世名人');
      } else if (cleanNoSpace === '森内俊之') {
        eiseiTitlesSet.add('十八世名人資格者');
      } else if (cleanNoSpace === '中井広恵') {
        eiseiTitlesSet.add('クイーン名人');
      }

      // 獲得合計 check
      const bodyTextRaw = $('body').text();
      const totalMatch = bodyTextRaw.match(/獲得合計\s*[:：]?\s*(\d+)\s*期/);
      if (totalMatch) {
        const parsedTotal = parseInt(totalMatch[1], 10);
        if (parsedTotal > totalTitles) {
          totalTitles = parsedTotal;
        }
      }

      // If player has won 0 career titles, they cannot hold eisei titles (e.g. master is 谷川浩司十七世名人)
      if (totalTitles === 0 && cleanNoSpace !== '谷川浩司') {
        eiseiTitlesSet.clear();
      }

      // Ito Takumi override (4 titles won per federation records)
      if (
        (name && (name.includes('伊藤 匠') || name.includes('伊藤匠'))) ||
        url.includes('takumi_ito') ||
        url.includes('/324.')
      ) {
        if (totalTitles < 4) {
          totalTitles = 4;
        }
        if (!titleRows.some((r) => r.title === '叡王')) {
          titleRows.push({ title: '叡王', count: 3, detail: '3期（第9期-2023年度・10期・11期）' });
        }
        if (!titleRows.some((r) => r.title === '王座')) {
          titleRows.push({ title: '王座', count: 1, detail: '1期（第73期-2025年度）' });
        }
      }

      const eiseiArray = totalTitles > 0 || cleanNoSpace === '谷川浩司' ? Array.from(eiseiTitlesSet) : [];

      // Build Title History string
      const titleHistoryItems = titleRows.map((r) => `${r.title} ${r.detail}`);
      const titleHistoryStr = titleHistoryItems.join('、 ');

      // Build Highlights with 永世資格 & 主な獲得タイトル
      const highlights: string[] = [];

      // 1. Prestigious Lifetime / Queen Titles at top of highlights
      if (cleanNoSpace === '羽生善治') {
        highlights.push('永世七冠（史上初・全7タイトル永世称号獲得）');
        highlights.push('十九世名人資格者');
      } else if (cleanNoSpace === '藤井聡太') {
        highlights.push('永世三冠有資格（永世竜王・永世王位・永世棋聖）');
      } else if (cleanNoSpace === '渡辺明') {
        highlights.push('永世二冠（永世竜王・永世棋王）');
      } else if (cleanNoSpace === '谷川浩司') {
        highlights.push('十七世名人（襲位）');
      } else if (cleanNoSpace === '森内俊之') {
        highlights.push('十八世名人資格者');
      } else if (cleanNoSpace === '佐藤康光') {
        highlights.push('永世棋聖有資格者');
      } else if (cleanNoSpace === '福間香奈' || cleanNoSpace === '里見香奈') {
        highlights.push('クイーン六冠（清麗・王座・名人・王位・王将・倉敷藤花）');
      } else if (cleanNoSpace === '西山朋佳') {
        highlights.push('永世女王・クイーン王将獲得');
      } else if (cleanNoSpace === '清水市代') {
        highlights.push('クイーン四冠（名人・王位・王将・倉敷藤花）');
      } else if (cleanNoSpace === '中井広恵') {
        highlights.push('クイーン名人有資格者');
      } else if (eiseiArray.length > 0 && totalTitles > 0) {
        highlights.push(`永世資格: ${eiseiArray.join('・')}`);
      }

      // Add individual eisei titles if not already captured
      for (const e of eiseiArray) {
        if (!highlights.some((h) => h.includes(e))) {
          highlights.push(e);
        }
      }

      // 2. Total Titles and Major Title breakdown
      if (totalTitles > 0) {
        highlights.push(`通算タイトル獲得 ${totalTitles}期`);
        const summary = titleRows.map((r) => `${r.title}${r.count}期`).join('・');
        if (summary) {
          highlights.push(`主なタイトル: ${summary}`);
        }
      }

      // 3. Add honorable awards & achievements from info
      for (const [key, val] of Object.entries(info)) {
        if (val.includes('賞') || val.includes('栄誉') || val.includes('達成') || val.includes('永世称号')) {
          if (!highlights.some((h) => h.includes(val) || val.includes(h))) {
            highlights.push(`${key}: ${val}`);
          }
        }
      }

      const detailResult: PlayerProfileDetail = {
        danRank: danRank || undefined,
        birthDate: birthDate || undefined,
        birthPlace: birthPlace || undefined,
        master: master || undefined,
        ryuoClass: ryuoClass || undefined,
        junisenClass: junisenClass || undefined,
        currentYearWins: currentWins,
        currentYearLosses: currentLosses,
        currentYearWinRate: currentWinRate,
        currentYearStreak: currentStreak,
        totalTitles: totalTitles > 0 ? totalTitles : undefined,
        titleHistory: titleHistoryStr || undefined,
        eiseiTitles: eiseiArray.length > 0 ? eiseiArray : undefined,
        highlights: highlights.length > 0 ? highlights : undefined,
        shortBio: '',
      };

      detailCache.set(cacheKey, { data: detailResult, timestamp: Date.now() });
      return detailResult;
    }
  } catch (err) {
    console.warn(`Failed to fetch player details for ${url}:`, err);
  }
  return null;
}
