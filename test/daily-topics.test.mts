import { DAILY_TOPICS, dailyTopic } from "../src/daily-topics";

let failures = 0;
const ok = (condition: boolean, message: string) => {
  console.log(condition ? "  PASS" : "  FAIL", message);
  if (!condition) failures++;
};

const date = "2026-12-01";
const first = dailyTopic(date);
ok(DAILY_TOPICS.includes(first), "selects a category from the catalog");
ok(dailyTopic(date) === first, "the selection is stable for the same date");
ok(dailyTopic("2026-12-02") !== first, "consecutive days select different categories");

console.log(failures ? `\n${failures} FAILURE(S)` : "\nDAILY TOPIC CHECKS PASSED");
process.exit(failures ? 1 : 0);
