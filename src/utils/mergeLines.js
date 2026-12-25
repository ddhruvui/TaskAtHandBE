/**
 * Merging two edits of the same list of Journal lines.
 *
 * A Journal page can sit open on one device while a habit is ticked on
 * another. The open page then saves a list that never had the new line. It
 * also says what it had last seen (`base`), so the two sets of changes can be
 * told apart and both kept.
 */

/**
 * The lines two lists share, in order (longest common subsequence).
 * @returns {Map<number, number>} index in `a` → index in `b`
 */
function shared(a, b) {
  const length = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      length[i][j] =
        a[i] === b[j]
          ? length[i + 1][j + 1] + 1
          : Math.max(length[i + 1][j], length[i][j + 1]);
    }
  }
  const pairs = new Map();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.set(i++, j++);
    else if (length[i + 1][j] >= length[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/**
 * `mine` with every change made to `base` in `stored` applied to it. A line
 * both sides changed is kept in both versions: a line is never lost.
 * @param {string[]} base  the list as the client last saw it
 * @param {string[]} mine  the list the client wants to save
 * @param {string[]} stored  the list as it is now
 * @returns {string[]}
 */
function mergeLines(base, mine, stored) {
  const inStored = shared(base, stored);
  const inMine = shared(base, mine);
  const keptByMine = new Set(inMine.values());

  // Lines only this save adds: one that is stored already came from here (a
  // save whose answer was lost), so it isn't added twice
  const ownNew = mine.filter((_, j) => !keptByMine.has(j));
  const isOwn = (line) => {
    const at = ownNew.indexOf(line);
    if (at < 0) return false;
    ownNew.splice(at, 1);
    return true;
  };

  const dropped = new Set();
  /** Lines to put in before each index of `mine` */
  const added = new Map();
  let from = 0; // where the current change starts in `base`
  let storedFrom = 0;
  for (let i = 0; i <= base.length; i++) {
    if (i < base.length && !inStored.has(i)) continue;
    const storedTo = i < base.length ? inStored.get(i) : stored.length;
    const lines = stored.slice(storedFrom, storedTo).filter((l) => !isOwn(l));

    let at = null;
    for (let k = from; k < i; k++) {
      if (!inMine.has(k)) continue;
      dropped.add(inMine.get(k));
      at ??= inMine.get(k);
    }
    if (lines.length > 0) {
      if (at === null && i === base.length) at = mine.length;
      // After the closest line above that is still on the page
      for (let k = from - 1; at === null && k >= 0; k--) {
        if (inMine.has(k)) at = inMine.get(k) + 1;
      }
      at ??= 0;
      added.set(at, [...(added.get(at) ?? []), ...lines]);
    }
    from = i + 1;
    storedFrom = storedTo + 1;
  }

  const merged = [];
  for (let j = 0; j <= mine.length; j++) {
    merged.push(...(added.get(j) ?? []));
    if (j < mine.length && !dropped.has(j)) merged.push(mine[j]);
  }
  return merged;
}

module.exports = { mergeLines };
