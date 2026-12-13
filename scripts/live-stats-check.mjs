// 지금 방송 중인 채널 하나에 실제로 붙어 /live-stats 숫자가 나오는지 확인한다.
//   node scripts/live-stats-check.mjs <channelId> [초]
// 85초(기본) 동안 채팅을 세므로 그만큼 기다린다. 방송이 꺼져 있으면 liveCount 0 이 나온다.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/store.js";
import { createCollector } from "../src/collector.js";

const channelId = String(process.argv[2] || "").trim();
const waitSec = Math.max(15, Number(process.argv[3]) || 85);

if (!channelId) {
  console.log("채널 ID를 넣어 주세요 · 예: node scripts/live-stats-check.mjs a6c4ddb09cdb160478996007bff35296");
  process.exit(1);
}

const member = { id: "probe", name: "확인용 채널", color: "#a9e5ff", channelId };
const store = createStore({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "live-stats-check-")) });
const collector = createCollector({ store, config: { members: [member] }, log: (line) => console.log(line) });

collector.start();
await new Promise((resolve) => setTimeout(resolve, waitSec * 1000));
console.log(JSON.stringify(collector.liveStats(), null, 2));
collector.stop();
process.exit(0);
