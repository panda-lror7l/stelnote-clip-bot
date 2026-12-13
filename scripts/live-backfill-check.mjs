import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createStore } from "../src/store.js";
import { runBackfill } from "../src/backfill.js";
import { MEMBERS } from "../src/members.js";

const tabi = MEMBERS.find((m) => m.id === "tabi");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clip-live-"));
const store = createStore({ dir });

const openAt = Date.parse("2026-12-13T20:39:05+09:00");
const endAt = Date.parse("2026-12-13T23:31:15+09:00");
const session = store.startSession({
  member: tabi,
  live: { liveId: "real-test", title: "명조 공방 같이 보기 !", openAt },
  at: openAt,
});
store.addPeak(session.id, { at: openAt + 600000, count: 42, ratio: 3.9, perMin: 252, score: 42, reason: "채팅 3.9배 · 분당 252" });
store.addPeak(session.id, { at: openAt + 3600000, count: 61, ratio: 4.4, perMin: 366, score: 61, reason: "채팅 4.4배 · 분당 366" });
store.endSession(session.id, endAt);

const result = await runBackfill({ store, log: (line) => console.log(line), now: () => endAt + 20 * 60 * 1000 });
const saved = store.getSession(session.id);

console.log("filled:", result.filled.length);
console.log("videoNo:", saved.videoNo);
console.log("title:", saved.title);
console.log("peaks:", saved.peaks.map((p) => p.offsetSec));
console.log("restart-keeps:", (() => {
  store.flush({ force: true });
  const again = createStore({ dir });
  return again.recent({ limit: 1 })[0].videoNo;
})());
