import type { ShogiMonthlyResult } from '../types/shogi';
import { normalizeShogiPlayerNameForMatch } from './playerUtils';

/**
 * Returns true when a match result was registered via 対局手動入力機能 or CSV一括インポート機能
 * and must be protected from deletion or overwrite during official match data syncs.
 */
export function isProtectedMatchResult(r?: Partial<ShogiMonthlyResult> | null): boolean {
  if (!r) return false;
  if (r.isProtected === true) return true;
  if (r.entrySource === 'manual' || r.entrySource === 'csv') return true;
  const id = String(r.id || '');
  return id.startsWith('db-manual-') || id.startsWith('csv-');
}

/**
 * Builds multiple normalized deduplication keys for a match result:
 * 1. By normalized player names: `${date}_${normP1}_${normP2}` (absorbs 﨑/崎, 髙/高, spaces)
 * 2. By player IDs: `${date}_${p1Id}_${p2Id}`
 */
export function getMatchDeduplicationKeys(r: Partial<ShogiMonthlyResult>): string[] {
  const keys: string[] = [];
  const date = String(r.date || '').trim();
  if (!date) return keys;

  const sNorm = normalizeShogiPlayerNameForMatch(String(r.sente || ''));
  const gNorm = normalizeShogiPlayerNameForMatch(String(r.gote || ''));
  if (sNorm && gNorm) {
    const pair = [sNorm, gNorm].sort().join('_');
    keys.push(`${date}_name_${pair}`);
  }

  const p1Id = String(r.sentePlayerId || (r as any).player1Id || (r as any).senteId || '').trim();
  const p2Id = String(r.gotePlayerId || (r as any).player2Id || (r as any).goteId || '').trim();
  if (p1Id && p2Id) {
    const idPair = [p1Id, p2Id].sort().join('_');
    keys.push(`${date}_id_${idPair}`);
  }

  const sClean = String(r.sente || '').replace(/\s+/g, '');
  const gClean = String(r.gote || '').replace(/\s+/g, '');
  if (sClean && gClean) {
    const rawPair = [sClean, gClean].sort().join('_');
    keys.push(`${date}_raw_${rawPair}`);
  }

  return keys;
}

/**
 * Merges two duplicate match records into a single complete record,
 * preserving protection flags, links, venue, and detailed notes.
 */
function mergeTwoResults(primary: ShogiMonthlyResult, secondary: ShogiMonthlyResult): ShogiMonthlyResult {
  const isPriProtected = isProtectedMatchResult(primary);
  const isSecProtected = isProtectedMatchResult(secondary);
  const base = isPriProtected ? primary : isSecProtected ? secondary : primary;
  const other = base === primary ? secondary : primary;

  const mergedLinks = [...(base.links || [])];
  if (other.links && Array.isArray(other.links)) {
    for (const l of other.links) {
      if (l && !mergedLinks.some((ml) => ml.url === l.url)) {
        mergedLinks.push(l);
      }
    }
  }

  return {
    ...other,
    ...base,
    venue: base.venue || other.venue || '',
    note: base.note || other.note || '',
    tournament: base.tournament || other.tournament || '公式戦',
    category: base.category || other.category || '一般棋戦',
    sentePlayerId: base.sentePlayerId || other.sentePlayerId,
    gotePlayerId: base.gotePlayerId || other.gotePlayerId,
    winnerId: base.winnerId || other.winnerId,
    loserId: base.loserId || other.loserId,
    links: mergedLinks,
    isProtected: isPriProtected || isSecProtected || undefined,
  };
}

/**
 * Deduplicates an array of ShogiMonthlyResult items using normalized player names and IDs.
 */
export function deduplicateMonthlyResults(results: ShogiMonthlyResult[]): ShogiMonthlyResult[] {
  if (!Array.isArray(results) || results.length <= 1) return results || [];

  const seenKeys = new Map<string, number>();
  const mergedList: ShogiMonthlyResult[] = [];

  for (const item of results) {
    if (!item || !item.id) continue;
    const keys = getMatchDeduplicationKeys(item);
    let existingIndex = -1;

    for (const k of keys) {
      if (seenKeys.has(k)) {
        existingIndex = seenKeys.get(k)!;
        break;
      }
    }

    if (existingIndex >= 0) {
      // Merge into existing record
      mergedList[existingIndex] = mergeTwoResults(mergedList[existingIndex], item);
    } else {
      const newIndex = mergedList.length;
      mergedList.push(item);
      for (const k of keys) {
        seenKeys.set(k, newIndex);
      }
      seenKeys.set(`id_${item.id}`, newIndex);
    }
  }

  return mergedList.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
}

/**
 * Merges incoming official match results with existing results while guaranteeing that
 * all manual-input and CSV-imported results are never deleted or overwritten.
 */
export function mergeProtectedWithOfficialResults(
  existingResults: ShogiMonthlyResult[],
  incomingOfficialResults: ShogiMonthlyResult[]
): ShogiMonthlyResult[] {
  const existing = Array.isArray(existingResults) ? existingResults : [];
  const incoming = Array.isArray(incomingOfficialResults) ? incomingOfficialResults : [];

  const protectedEntries = existing.filter((r) => isProtectedMatchResult(r));
  if (protectedEntries.length === 0) {
    return deduplicateMonthlyResults(incoming);
  }

  const protectedKeys = new Set<string>();
  const protectedIds = new Set<string>();
  for (const p of protectedEntries) {
    protectedIds.add(p.id);
    for (const k of getMatchDeduplicationKeys(p)) {
      protectedKeys.add(k);
    }
  }

  const nonConflictingIncoming: ShogiMonthlyResult[] = [];
  for (const item of incoming) {
    if (!item || !item.id) continue;
    if (protectedIds.has(item.id)) continue;
    const keys = getMatchDeduplicationKeys(item);
    const hasCollision = keys.some((k) => protectedKeys.has(k));
    if (hasCollision) {
      // Find matching protected entry to enrich it with official venue/links
      for (let i = 0; i < protectedEntries.length; i++) {
        const pKeys = getMatchDeduplicationKeys(protectedEntries[i]);
        if (pKeys.some((pk) => keys.includes(pk))) {
          protectedEntries[i] = mergeTwoResults(protectedEntries[i], item);
          break;
        }
      }
      continue;
    }
    nonConflictingIncoming.push(item);
  }

  return deduplicateMonthlyResults([...protectedEntries, ...nonConflictingIncoming]);
}
