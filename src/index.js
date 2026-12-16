// 실행 진입점 — 클립봇만 따로 띄울 때(단독 호스팅).
// 개인 봇과 한 프로세스로 합쳐 돌 때는 bot-hosting 쪽 진입점이 src/start.js 를 직접 부른다.

import { startClipBot } from "./start.js";

const log = (...args) => console.log(new Date().toISOString(), ...args);
const bot = startClipBot({ log });

process.on("unhandledRejection", (error) => {
  log(`[clip] 처리하지 못한 오류 — ${error && error.message ? error.message : error}`);
});

let exiting = false;
function shutdown(signal) {
  if (exiting) return;
  exiting = true;
  log(`[exit] ${signal} — 정리하고 있어요`);
  const done = () => process.exit(0);
  bot.stop().then(done, done);
  setTimeout(done, 4000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
