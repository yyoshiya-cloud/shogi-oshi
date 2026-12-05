import { FollowedPlayerConfig, PushNotificationItem, Match, Player, ShogiMonthlyResult } from '../types/shogi';
import { PLAYERS_DATA } from '../data/shogiDatabase';
import results2026Json from '../data/results2026.json';
import { filterBulletinNotifications } from './notificationFilter';
import { getTodayDateString, getTodayInfo } from './dateUtils';


const STORAGE_KEYS = {
  FOLLOWED: 'shogi_oshi_followed_v2',
  NOTIFICATIONS: 'shogi_oshi_notifications_v3',
  SETTINGS: 'shogi_oshi_settings_v2',
  PLAYERS: 'shogi_oshi_all_players_v17',
  LAST_SYNC: 'shogi_oshi_players_last_sync_v17',
  MATCHES: 'shogi_oshi_all_matches_v3',
  MATCH_LAST_SYNC: 'shogi_oshi_matches_last_sync_v3',
  RESULTS_2026: 'shogi_oshi_results_2026_v6',
  RESULTS_LAST_SYNC: 'shogi_oshi_results_last_sync_v3',
};

/**
 * Automatically purges legacy storage keys from previous versions to keep
 * localStorage usage well under the browser's 5MB quota.
 */
function pruneOldStorage(): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith('shogi_oshi_all_players_') && k !== STORAGE_KEYS.PLAYERS) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_players_last_sync_') && k !== STORAGE_KEYS.LAST_SYNC) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_all_matches_') && k !== STORAGE_KEYS.MATCHES) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_matches_last_sync_') && k !== STORAGE_KEYS.MATCH_LAST_SYNC) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_results_2026_') && k !== STORAGE_KEYS.RESULTS_2026) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_results_last_sync_') && k !== STORAGE_KEYS.RESULTS_LAST_SYNC) {
        keysToRemove.push(k);
      }
      if (k.startsWith('shogi_oshi_notifications_') && k !== STORAGE_KEYS.NOTIFICATIONS) {
        keysToRemove.push(k);
      }
      if (k === 'shogi_oshi_backup_snapshot_v1') {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
  } catch {}
}

// Proactive initial cleanup
pruneOldStorage();

const DEFAULT_FOLLOWED: FollowedPlayerConfig[] = [
  {
    playerId: 'sota_fujii',
    badge: '本命',
    color: '#6366f1',
    cheeringNote: '',
    notificationsEnabled: true,
    notifyTiming: {
      dayBefore: true,
      morningOf: true,
      matchStart: true,
      resultImmediately: true,
    },
    cheerCount: 88,
    followedAt: '2026-09-01T10:00:00.000Z',
    fanComments: [
      { id: 'c1', text: '今日の順位戦A級も応援しています！頑張れ藤井名人！', createdAt: '2026-10-18 08:30' },
      { id: 'c2', text: '仁和寺の竜王戦第3局も見守ります！', createdAt: '2026-10-15 19:40' }
    ]
  },
  {
    playerId: 'kana_fukuma',
    badge: '神推し',
    color: '#ec4899',
    cheeringNote: '',
    notificationsEnabled: true,
    notifyTiming: {
      dayBefore: true,
      morningOf: true,
      matchStart: true,
      resultImmediately: true,
    },
    cheerCount: 52,
    followedAt: '2026-09-05T12:00:00.000Z',
    fanComments: [
      { id: 'c3', text: '女流名人戦開幕戦、箱根での対局楽しみにしています！', createdAt: '2026-10-16 11:20' }
    ]
  }
];

function getDefaultNotifications(): PushNotificationItem[] {
  const todayStr = getTodayDateString();
  const todayInfo = getTodayInfo();

  return [
    {
      id: 'notif-1',
      title: '【本日対局】藤井 聡太 竜王・名人の対局日です！',
      body: `本日 ${todayInfo.shortDisplay} 09:00〜 竜王戦 七番勝負 (vs 服部慎一郎 七段)。京都・仁和寺にて対局中！`,
      type: 'match_day',
      matchId: 'match-fin-01',
      playerId: 'sota_fujii',
      timestamp: `${todayStr}T08:00:00`,
      read: true,
    },
    {
      id: 'notif-2',
      title: '【対局結果】西山 朋佳 白玲が防衛を果たしました！',
      body: '第4期 白玲戦 七番勝負 第6局にて、西山白玲が福間女流四冠に127手で勝利し白玲を防衛！棋譜速報が公開されました。',
      type: 'match_result',
      matchId: 'match-fin-02',
      playerId: 'tomoka_nishiyama',
      timestamp: `${todayStr}T17:45:00`,
      read: true,
    },
    {
      id: 'notif-3',
      title: '【対局結果】藤井 聡太 竜王が第2局を制しました！',
      body: '第39期 竜王戦 第2局にて、藤井竜王が伊藤匠叡王に115手で勝利（2連勝）。棋譜をアプリ内で再生できます。',
      type: 'match_result',
      matchId: 'match-fin-01',
      playerId: 'sota_fujii',
      timestamp: `${todayStr}T18:10:00`,
      read: true,
    },
    {
      id: 'notif-4',
      title: '【対局結果】福間 香奈 女流四冠が勝利しました！',
      body: '第18期 マイナビ女子オープン本戦 2回戦にて勝利。終局までの棋譜を再生できます。',
      type: 'match_result',
      matchId: 'match-fin-04',
      playerId: 'kana_fukuma',
      timestamp: `${todayStr}T18:30:00`,
      read: true,
    }
  ];
}

export function getStoredFollowed(userEmail?: string): FollowedPlayerConfig[] {
  try {
    if (userEmail) {
      const accountKey = `${STORAGE_KEYS.FOLLOWED}_${userEmail}`;
      const accountRaw = localStorage.getItem(accountKey);
      if (accountRaw) {
        return JSON.parse(accountRaw);
      }
    }
    const raw = localStorage.getItem(STORAGE_KEYS.FOLLOWED);
    if (!raw) {
      localStorage.setItem(STORAGE_KEYS.FOLLOWED, JSON.stringify(DEFAULT_FOLLOWED));
      if (userEmail) {
        localStorage.setItem(`${STORAGE_KEYS.FOLLOWED}_${userEmail}`, JSON.stringify(DEFAULT_FOLLOWED));
      }
      return DEFAULT_FOLLOWED;
    }
    const data = JSON.parse(raw);
    if (userEmail) {
      localStorage.setItem(`${STORAGE_KEYS.FOLLOWED}_${userEmail}`, JSON.stringify(data));
    }
    return data;
  } catch {
    return DEFAULT_FOLLOWED;
  }
}

export function saveStoredFollowed(data: FollowedPlayerConfig[], userEmail?: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.FOLLOWED, JSON.stringify(data));
    if (userEmail) {
      localStorage.setItem(`${STORAGE_KEYS.FOLLOWED}_${userEmail}`, JSON.stringify(data));
    }
  } catch (e) {
    console.warn('Failed to save followed players:', e);
  }
}

let memoryPlayers: Player[] | null = null;

export function getStoredPlayers(): Player[] {
  if (memoryPlayers && memoryPlayers.length > 0) {
    return memoryPlayers;
  }
  try {
    pruneOldStorage();
    const raw = localStorage.getItem(STORAGE_KEYS.PLAYERS);
    if (!raw) {
      return PLAYERS_DATA;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length < 20) {
      return PLAYERS_DATA;
    }
    return parsed as Player[];
  } catch {
    return PLAYERS_DATA;
  }
}

export function saveStoredPlayers(data: Player[]): void {
  memoryPlayers = data;
  try {
    pruneOldStorage();
    localStorage.setItem(STORAGE_KEYS.PLAYERS, JSON.stringify(data));
  } catch {
    // If localStorage quota is exceeded, keep full objects in memoryPlayers and fall back to minimal cache
    try {
      pruneOldStorage();
      const slim = data.map((p) => ({
        id: p.id,
        name: p.name,
        furigana: p.furigana,
        formerName: p.formerName,
        type: p.type,
        affiliation: p.affiliation,
        playerNumber: p.playerNumber,
        style: p.style,
        birthDate: p.birthDate,
        age: p.age,
        birthPlace: p.birthPlace,
        master: p.master,
        currentYearWins: p.currentYearWins,
        currentYearLosses: p.currentYearLosses,
        currentYearWinRate: p.currentYearWinRate,
        careerWins: p.careerWins,
        careerLosses: p.careerLosses,
        careerWinRate: p.careerWinRate,
        yearRecords: p.yearRecords,
        rank: p.rank,
        danRank: p.danRank,
        heldTitles: p.heldTitles,
        totalTitles: p.totalTitles,
        junisenClass: p.junisenClass,
        ryuoClass: p.ryuoClass,
        photoUrl: p.photoUrl,
        shortBio: p.shortBio,
        highlights: p.highlights,
        leaveInfo: p.leaveInfo,
        retirementDate: p.retirementDate,
        status: p.status,
      }));
      localStorage.setItem(STORAGE_KEYS.PLAYERS, JSON.stringify(slim));
    } catch {}
  }
}

export function getStoredLastSync(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.LAST_SYNC);
  } catch {
    return null;
  }
}

export function saveStoredLastSync(timeString: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.LAST_SYNC, timeString);
  } catch (e) {
    console.error('Failed to save last sync time', e);
  }
}

let memoryMatches: Match[] | null = null;

export function getStoredMatches(): Match[] | null {
  if (memoryMatches) {
    return memoryMatches;
  }
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.MATCHES);
    if (!raw) return null;
    const parsed: Match[] = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (m) =>
            m &&
            m.id &&
            !m.id.startsWith('match-live-') &&
            !m.id.startsWith('match-up-') &&
            !m.id.startsWith('match-fin-')
        )
      : null;
  } catch {
    return null;
  }
}

export function saveStoredMatches(data: Match[]): void {
  memoryMatches = data;
  try {
    pruneOldStorage();
    localStorage.setItem(STORAGE_KEYS.MATCHES, JSON.stringify(data));
  } catch (e) {
    console.warn('Failed to save matches:', e);
  }
}

export function getStoredMatchLastSync(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.MATCH_LAST_SYNC);
  } catch {
    return null;
  }
}

export function saveStoredMatchLastSync(timeString: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.MATCH_LAST_SYNC, timeString);
  } catch (e) {
    console.error('Failed to save match last sync time', e);
  }
}

export function getStoredNotifications(matches?: Match[]): PushNotificationItem[] {
  const defaults = getDefaultNotifications();
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.NOTIFICATIONS);
    if (raw === null) {
      localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(defaults));
      return defaults;
    }
    const parsed: PushNotificationItem[] = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return filterBulletinNotifications(parsed, matches || []);
  } catch {
    return defaults;
  }
}

export function saveStoredNotifications(data: PushNotificationItem[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(data));
  } catch (e) {
    console.error('Failed to save notifications', e);
  }
}

export function deleteStoredNotification(id: string): PushNotificationItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.NOTIFICATIONS);
    const current: PushNotificationItem[] = raw ? JSON.parse(raw) : [];
    const updated = current.filter((item) => item.id !== id);
    localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify(updated));
    return updated;
  } catch (e) {
    console.error('Failed to delete notification', e);
    return [];
  }
}

export function clearStoredNotifications(): void {
  try {
    localStorage.setItem(STORAGE_KEYS.NOTIFICATIONS, JSON.stringify([]));
  } catch (e) {
    console.error('Failed to clear notifications', e);
  }
}

/**
 * Trigger an actual Web Notification if browser allows, plus store to notification center
 */
export async function triggerPushNotification(
  title: string,
  body: string,
  type: PushNotificationItem['type'] = 'match_day',
  matchId?: string,
  playerId?: string
): Promise<PushNotificationItem> {
  const newItem: PushNotificationItem = {
    id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    title,
    body,
    type,
    matchId,
    playerId,
    timestamp: new Date().toISOString(),
    read: false,
  };

  const current = getStoredNotifications();
  const updated = [newItem, ...current];
  saveStoredNotifications(updated);

  // Attempt real browser notification
  if (typeof window !== 'undefined' && 'Notification' in window) {
    if (Notification.permission === 'granted') {
      try {
        new Notification(title, {
          body,
          icon: '/icon.svg',
          badge: '/icon.svg',
          tag: newItem.id,
        });
      } catch (e) {
        console.warn('Native notification call error', e);
      }
    }
  }

  return newItem;
}

let memoryFiscalResults: Record<string, ShogiMonthlyResult[]> | null = null;

export function hasMemoryFiscalResults(): boolean {
  return memoryFiscalResults !== null && Object.keys(memoryFiscalResults).length > 0;
}

export function getStoredFiscalResults(): Record<string, ShogiMonthlyResult[]> {
  if (memoryFiscalResults) {
    return memoryFiscalResults;
  }
  const base = results2026Json as Record<string, ShogiMonthlyResult[]>;
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.RESULTS_2026);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return parsed as Record<string, ShogiMonthlyResult[]>;
    }
    return base;
  } catch {
    return base;
  }
}

function persistFiscalResultsSafely(data: Record<string, ShogiMonthlyResult[]>): void {
  try {
    pruneOldStorage();
    const serialized = JSON.stringify(data);
    // Browser localStorage quota is typically ~5MB total across all keys.
    // Never leave an old stale RESULTS_2026 entry behind if the current DB dataset cannot fit.
    if (serialized.length > 2_500_000) {
      localStorage.removeItem(STORAGE_KEYS.RESULTS_2026);
      return;
    }
    localStorage.setItem(STORAGE_KEYS.RESULTS_2026, serialized);
  } catch {
    try {
      localStorage.removeItem(STORAGE_KEYS.RESULTS_2026);
    } catch {}
  }
}

export function replaceStoredFiscalResults(data: Record<string, ShogiMonthlyResult[]>): void {
  const exactData = data || {};
  memoryFiscalResults = exactData;
  persistFiscalResultsSafely(exactData);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('shogi_results_updated', { detail: exactData }));
    window.dispatchEvent(new Event('shogi_fiscal_results_updated'));
  }
}

export function saveStoredFiscalResults(data: Record<string, ShogiMonthlyResult[]>): void {
  const current = getStoredFiscalResults();
  const merged: Record<string, ShogiMonthlyResult[]> = { ...current };

  for (const key of Object.keys(data)) {
    if (data[key] && Array.isArray(data[key])) {
      merged[key] = data[key];
    }
  }

  memoryFiscalResults = merged;
  if (Object.keys(merged).length > 0) {
    persistFiscalResultsSafely(merged);
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('shogi_results_updated', { detail: merged }));
    window.dispatchEvent(new Event('shogi_fiscal_results_updated'));
  }
}

export function getStoredFiscalResultsLastSync(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEYS.RESULTS_LAST_SYNC);
  } catch {
    return null;
  }
}

export function saveStoredFiscalResultsLastSync(timeString: string): void {
  try {
    localStorage.setItem(STORAGE_KEYS.RESULTS_LAST_SYNC, timeString);
  } catch (e) {
    console.error('Failed to save results last sync time', e);
  }
}

/**
 * Extracts the latest match date (YYYY-MM-DD) from a list of match results.
 */
export function getLatestMatchDateFromResults(results: ShogiMonthlyResult[]): string | null {
  if (!results || results.length === 0) return null;
  let maxDate = '';
  for (const r of results) {
    if (r.date && r.date > maxDate) {
      maxDate = r.date;
    }
  }
  return maxDate || null;
}


