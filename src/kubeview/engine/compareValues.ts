/**
 * Compare two values according to the column's sortType.
 */
export function compareValues(aValue: unknown, bValue: unknown, sortType?: 'string' | 'number' | 'date'): number {
  if (aValue == null && bValue == null) return 0;
  if (aValue == null) return 1;
  if (bValue == null) return -1;

  if (sortType === 'number') {
    const aNum = Number(aValue);
    const bNum = Number(bValue);
    const aSafe = Number.isFinite(aNum) ? aNum : 0;
    const bSafe = Number.isFinite(bNum) ? bNum : 0;
    return aSafe - bSafe;
  }

  if (sortType === 'date') {
    const aTime = new Date(String(aValue)).getTime();
    const bTime = new Date(String(bValue)).getTime();
    const aSafe = Number.isFinite(aTime) ? aTime : 0;
    const bSafe = Number.isFinite(bTime) ? bTime : 0;
    return aSafe - bSafe;
  }

  return String(aValue).localeCompare(String(bValue));
}
