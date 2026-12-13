// 치지직 채팅 웹소켓 — 로그인 없이 읽기 전용으로 붙는다.
//
//   wss://kr-ss{N}.chat.naver.com/chat   (N = chatChannelId 글자 코드 합 % 9 + 1)
//   ① cmd 100    인증(READ)
//   ② cmd 10100  인증 응답(bdy.sid)
//   ③ cmd 5101   최근 채팅 요청 — count 0 이면 "지금부터 새로 오는 것만"
//   ④ cmd 10000  20초마다 핑
//   ⑤ cmd 93101 채팅 · 93102 후원이 계속 내려온다
//
// 이 파일은 "한 번 붙어서 메시지를 넘겨주는" 일만 한다. 재연결은 collector 가 맡는다.

import WebSocket from "ws";

export const CHAT_ORIGIN = "https://chzzk.naver.com";
export const HEARTBEAT_MS = 20000;

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export function chatServerNo(chatChannelId) {
  let sum = 0;
  const id = String(chatChannelId || "");
  for (let i = 0; i < id.length; i += 1) sum += id.charCodeAt(i);
  return (sum % 9) + 1;
}

export function chatSocketUrl(serverNo) {
  return `wss://kr-ss${serverNo}.chat.naver.com/chat`;
}

export function authPacket(chatChannelId, accessToken) {
  return {
    ver: "3",
    cmd: 100,
    svcid: "game",
    cid: chatChannelId,
    tid: 1,
    bdy: {
      uid: null,
      devType: 2001,
      accTkn: accessToken,
      auth: "READ",
      libVer: "4.9.3",
      osVer: "Windows/10",
      devName: "Google Chrome/131.0.0.0",
      locale: "ko",
      timezone: "Asia/Seoul",
    },
  };
}

export function recentPacket(chatChannelId, sid, count = 0) {
  return {
    ver: "3",
    cmd: 5101,
    svcid: "game",
    cid: chatChannelId,
    sid,
    tid: 2,
    bdy: { recentMessageCount: count },
  };
}

export function pingPacket(sid) {
  return { ver: "3", cmd: 10000, sid };
}

function safeParse(value) {
  if (value == null) return null;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch (e) {
    return null;
  }
}

function normalize(raw, kind) {
  const profile = safeParse(raw.profile) || {};
  const extras = safeParse(raw.extras) || {};
  return {
    kind,
    nick: String(profile.nickname || extras.nickname || ""),
    msg: String(raw.msg == null ? raw.message || "" : raw.msg),
    at: Number(raw.messageTime || raw.msgTime) || Date.now(),
    donation: kind === "donation" ? Number(extras.payAmount || extras.donationAmount || extras.amount) || 0 : 0,
  };
}

/** 소켓 패킷 -> {cmd, sid?, authed?, messages[]} */
export function parseChatPacket(packet) {
  const cmd = Number(packet && packet.cmd);
  const out = { cmd, messages: [] };
  if (cmd === 10100) {
    out.authed = true;
    out.sid = String(((packet && packet.bdy) || {}).sid || "");
    return out;
  }
  if (cmd === 93101 || cmd === 93102) {
    const kind = cmd === 93102 ? "donation" : "chat";
    const bdy = packet && packet.bdy;
    const rows = Array.isArray(bdy) ? bdy : [bdy];
    for (const row of rows) {
      const raw = safeParse(row);
      if (raw && (raw.msg || raw.message)) out.messages.push(normalize(raw, kind));
    }
    return out;
  }
  if (cmd === 15101) {
    const list = (packet && packet.bdy && packet.bdy.messageList) || [];
    for (const row of list) {
      const raw = safeParse(row);
      if (!raw || !raw.msg) continue;
      out.messages.push(normalize(raw, Number(raw.msgTypeCode) === 10 ? "donation" : "chat"));
    }
  }
  return out;
}

/**
 * 채팅 소켓 하나를 연다. 끊기면 onClose 로 알리고, 다시 잇는 일은 부르는 쪽이 한다.
 * @returns {{ close: Function, send: Function, ready: () => boolean }}
 */
export function openChat({
  chatChannelId,
  accessToken,
  WebSocketImpl = WebSocket,
  onMessage = () => {},
  onReady = () => {},
  onClose = () => {},
  onError = () => {},
  log = () => {},
  heartbeatMs = HEARTBEAT_MS,
} = {}) {
  const url = chatSocketUrl(chatServerNo(chatChannelId));
  let socket = null;
  let sid = "";
  let authed = false;
  let closed = false;
  let timer = null;

  const stopTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const finish = (why, code) => {
    if (closed) return;
    closed = true;
    stopTimer();
    try {
      if (socket && socket.readyState === 1) socket.close(1000, "bye");
    } catch (e) {
      // 이미 닫혔으면 그만.
    }
    onClose({ reason: why, code: code || 0 });
  };

  try {
    socket = new WebSocketImpl(url, { headers: { Origin: CHAT_ORIGIN, "User-Agent": UA } });
  } catch (error) {
    log(`[chat] 소켓을 열지 못했어요 — ${error && error.message ? error.message : error}`);
    setTimeout(() => finish("open_failed"), 0);
    return { close: () => {}, send: () => {}, ready: () => false };
  }

  const send = (packet) => {
    try {
      if (socket.readyState === 1) socket.send(JSON.stringify(packet));
    } catch (e) {
      // 못 보내면 다음 핑에서 다시 시도한다.
    }
  };

  socket.on("open", () => send(authPacket(chatChannelId, accessToken)));

  socket.on("message", (data) => {
    let packet = null;
    try {
      packet = JSON.parse(typeof data === "string" ? data : data.toString("utf8"));
    } catch (e) {
      return;
    }
    if (Number(packet && packet.cmd) === 0) {
      send(pingPacket(sid));
      return;
    }
    const parsed = parseChatPacket(packet);
    if (parsed.authed) {
      authed = true;
      sid = parsed.sid;
      send(recentPacket(chatChannelId, sid, 0));
      if (!timer) {
        timer = setInterval(() => send(pingPacket(sid)), heartbeatMs);
        if (typeof timer.unref === "function") timer.unref();
      }
      onReady({ sid });
      return;
    }
    if (parsed.messages.length) onMessage(parsed.messages);
  });

  socket.on("close", (code) => {
    stopTimer();
    finish("closed", code);
  });

  socket.on("error", (error) => {
    onError(error);
    stopTimer();
    finish("error");
  });

  return {
    close: () => finish("bye"),
    send,
    ready: () => authed && !closed,
  };
}
