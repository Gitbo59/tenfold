import { DAILY_TOPICS, dailyTopic } from "../src/daily-topics";

let failures = 0;
const ok = (condition: boolean, message: string) => {
  console.log(condition ? "  PASS" : "  FAIL", message);
  if (!condition) failures++;
};

const date = "2026-12-01";
const first = dailyTopic(date);
ok(first !== null && DAILY_TOPICS.includes(first), "selects a category from the catalog");
ok(dailyTopic(date) === first, "the selection is stable for the same date and history");
ok(dailyTopic(date, [first!.toUpperCase()]) !== first, "category matching ignores case");
ok(dailyTopic(date, DAILY_TOPICS) === null, "does not reuse a category after the catalog is exhausted");
ok(dailyTopic(date, DAILY_TOPICS.slice(1)) === DAILY_TOPICS[0], "uses the remaining category when only one is unused");

console.log(failures ? `\n${failures} FAILURE(S)` : "\nDAILY TOPIC CHECKS PASSED");
process.exit(failures ? 1 : 0);
