const crypto = require('crypto');

// Fisher-Yates shuffle using a cryptographically secure RNG.
function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Thrown when the exclusions leave no way to give everyone someone to buy for.
class ImpossibleDrawError extends Error {}

/**
 * Returns a Map of giverId -> receiverId.
 *
 * Without exclusions: shuffle everyone into a random circle and have each person give
 * to the next one. With 2+ people nobody can draw themselves, and it's a single loop.
 *
 * With exclusions (Map of giverId -> Set of receiverIds they must not draw), finds a
 * random assignment that respects them, or throws ImpossibleDrawError if there is none.
 */
function drawNames(participantIds, exclusions = new Map()) {
  if (participantIds.length < 2) throw new Error('At least 2 participants are needed for a draw.');
  const hasExclusions = [...exclusions.values()].some((s) => s.size > 0);
  if (!hasExclusions) {
    const order = shuffle(participantIds);
    const pairs = new Map();
    order.forEach((giver, i) => pairs.set(giver, order[(i + 1) % order.length]));
    return pairs;
  }
  return matchWithExclusions(participantIds, exclusions);
}

// Bipartite matching (Kuhn's augmenting paths) over givers -> allowed receivers.
// Shuffling the visiting order makes the result random; the algorithm guarantees a
// match is found whenever one exists, so it never fails by bad luck.
function matchWithExclusions(ids, exclusions) {
  const allowed = new Map(
    ids.map((g) => [g, shuffle(ids.filter((r) => r !== g && !exclusions.get(g)?.has(r)))])
  );
  const giverOf = new Map(); // receiver -> giver

  function tryAssign(giver, seen) {
    for (const r of allowed.get(giver)) {
      if (seen.has(r)) continue;
      seen.add(r);
      if (!giverOf.has(r) || tryAssign(giverOf.get(r), seen)) {
        giverOf.set(r, giver);
        return true;
      }
    }
    return false;
  }

  for (const giver of shuffle(ids)) {
    if (!tryAssign(giver, new Set())) throw new ImpossibleDrawError('No valid draw exists with these exclusions.');
  }
  return new Map([...giverOf].map(([r, g]) => [g, r]));
}

/**
 * Slots latecomers into an existing draw with as little disruption as possible.
 * For each newcomer N, pick a random existing match A -> B and make it A -> N -> B:
 * N buys for B, and only A's match changes. Everyone else keeps their person.
 *
 * pairs: Map giverId -> receiverId (the current draw; not modified)
 * newIds: ids of people who joined after the draw
 * exclusions: Map giverId -> Set of receiverIds they must not draw
 *
 * Returns { pairs, changed }: the new full Map, and the existing givers whose match
 * changed. Throws ImpossibleDrawError if exclusions leave nowhere to put someone.
 */
function addToDraw(pairs, newIds, exclusions = new Map()) {
  const result = new Map(pairs);
  const changed = new Set();
  const isNew = new Set(newIds);
  const blocked = (giver, receiver) => exclusions.get(giver)?.has(receiver);
  for (const n of shuffle(newIds)) {
    const slots = [...result].filter(([a, b]) => !blocked(a, n) && !blocked(n, b));
    if (!slots.length) throw new ImpossibleDrawError('No place to add this person with these exclusions.');
    const [a, b] = slots[crypto.randomInt(slots.length)];
    result.set(a, n);
    result.set(n, b);
    if (!isNew.has(a)) changed.add(a);
  }
  return { pairs: result, changed };
}

module.exports = { drawNames, addToDraw, shuffle, ImpossibleDrawError };
