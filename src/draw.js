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

/**
 * Returns a Map of giverId -> receiverId.
 * Shuffle everyone into a random circle and have each person give to the next one.
 * With 2+ people nobody can draw themselves, and every assignment is a single loop.
 */
function drawNames(participantIds) {
  if (participantIds.length < 2) throw new Error('At least 2 participants are needed for a draw.');
  const order = shuffle(participantIds);
  const pairs = new Map();
  order.forEach((giver, i) => pairs.set(giver, order[(i + 1) % order.length]));
  return pairs;
}

module.exports = { drawNames, shuffle };
