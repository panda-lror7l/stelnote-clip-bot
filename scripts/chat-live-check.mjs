// 실제 방송 중인 채널 하나에 붙어 채팅이 들어오는지 확인하는 점검 스크립트.
// 봇에 넣은 chzzk.js·chat.js 를 그대로 쓰고, 20초 동안 받은 메시지만 센다(저장하지 않음).
//   node scripts/chat-live-check.mjs

import { fetchLiveStatus, fetchChatAccessToken } from "../src/chzzk.js";
import { openChat } from "../src/chat.js";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const res = await fetch("https://api.chzzk.naver.com/service/v1/lives?size=3&sortType=POPULAR&filterType=ALL", {
  headers: { "user-agent": UA, accept: "application/json" },
});
const json = await res.json();
const target = (json.content && json.content.data && json.content.data[0]) || null;
if (!target) {
  console.log("지금 방송 중인 채널이 없어요");
  process.exit(0);
}

const channelId = target.channel.channelId;
const channelName = target.channel.channelName;
const status = await fetchLiveStatus(channelId);
console.log("대상:", channelName, "·", status.title, "·", status.status, "·", status.viewers, "명");

if (status.status !== "OPEN" || !status.chatChannelId) {
  console.log("방송 중이 아니어서 채팅을 열 수 없어요");
  process.exit(0);
}

const token = await fetchChatAccessToken(status.chatChannelId);
if (!token) {
  console.log("채팅 토큰을 받지 못했어요");
  process.exit(1);
}

let count = 0;
let donation = 0;
let laugh = 0;
let ready = false;

const socket = openChat({
  chatChannelId: status.chatChannelId,
  accessToken: token.accessToken,
  log: (line) => console.log(line),
  onReady: () => {
    ready = true;
    console.log("채팅 읽기 시작 — 20초 셉니다");
  },
  onMessage: (messages) => {
    for (const message of messages) {
      count += 1;
      if (message.kind === "donation") donation += 1;
      if (/(ㅋ{2,}|ㅎ{2,})/.test(message.msg)) laugh += 1;
    }
  },
  onClose: (info) => console.log("소켓 닫힘", info),
});

setTimeout(() => {
  socket.close();
  console.log(`결과: ready=${ready} · 채팅 ${count}건 · ㅋ ${laugh}건 · 후원 ${donation}건`);
  process.exit(ready ? 0 : 1);
}, 20000);
