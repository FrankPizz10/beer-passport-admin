import { scoreMatch } from './discoveryMatchCore';

// Brewery-token overlap is useful for ranking suggestions, but alone it
// cannot establish a product rival. Callers resolve the producer separately.
export function isPossibleBeerRival(name: string, otherName: string): boolean {
  if (typeof name !== 'string' || typeof otherName !== 'string') return false;
  const match = scoreMatch({ name }, { id: 1, name: otherName });
  return !!match && match.evidence.some(e => e === 'name_exact' || e === 'name_normalized' || e === 'name_similar');
}
