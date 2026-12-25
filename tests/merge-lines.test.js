const { mergeLines } = require("../src/utils/mergeLines");

describe("mergeLines", () => {
  test.each([
    // [what happened, base, mine, stored, merged]
    ["nothing changed elsewhere", ["A"], ["A", "B"], ["A"], ["A", "B"]],
    ["a line added elsewhere, nothing here", ["A"], ["A"], ["A", "X"], ["A", "X"]],
    ["both added a line", ["A"], ["A", "B"], ["A", "X"], ["A", "B", "X"]],
    ["the first line of the day, on both", [], ["B"], ["X"], ["B", "X"]],
    ["deleted here, added elsewhere", ["A"], [], ["A", "X"], ["X"]],
    ["edited here, added elsewhere", ["A"], ["A!"], ["A", "X"], ["A!", "X"]],
    ["a detail written elsewhere", ["Dhun", "Walk"], ["Dhun", "Walk far"], ["Dhun - 785", "Walk"], ["Dhun - 785", "Walk far"]],
    ["deleted elsewhere", ["A", "B"], ["A", "B", "C"], ["B"], ["B", "C"]],
    ["the same line edited on both is kept twice", ["Dhun"], ["Dhun - 808"], ["Dhun - 785"], ["Dhun - 808", "Dhun - 785"]],
    ["added elsewhere in the middle", ["A", "B"], ["A", "B!"], ["A", "X", "B"], ["A", "X", "B!"]],
    ["added elsewhere at the top", ["A"], ["A", "B"], ["X", "A"], ["X", "A", "B"]],
    ["a save repeated after its answer was lost", ["A"], ["A", "B"], ["A", "B"], ["A", "B"]],
    ["reordered here, added elsewhere", ["A", "B"], ["B", "A"], ["A", "B", "X"], ["B", "A", "X"]],
    ["the same line twice", ["A", "A"], ["A", "A"], ["A", "A", "A"], ["A", "A", "A"]],
    ["nested lines", ["P", "\tone"], ["P", "\tone", "\ttwo"], ["P", "\tone", "X"], ["P", "\tone", "\ttwo", "X"]],
  ])("%s", (_, base, mine, stored, merged) => {
    expect(mergeLines(base, mine, stored)).toEqual(merged);
  });

  test("never loses a line added on either side", () => {
    let seed = 7;
    const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
    for (let round = 0; round < 500; round++) {
      const base = Array.from({ length: random(6) }, (_, i) => `base ${i}`);
      const edit = (who) => {
        const list = base.filter(() => random(4) > 0);
        for (let i = random(4); i > 0; i--) {
          list.splice(random(list.length + 1), 0, `${who} ${i}`);
        }
        return list;
      };
      const mine = edit("mine");
      const stored = edit("stored");
      const merged = mergeLines(base, mine, stored);
      const expected = [
        ...base.filter((l) => mine.includes(l) && stored.includes(l)),
        ...mine.filter((l) => !base.includes(l)),
        ...stored.filter((l) => !base.includes(l)),
      ];
      expect([...merged].sort()).toEqual(expected.sort());
    }
  });
});
