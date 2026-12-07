// 인스타그램 댓글 키워드 → 자동 DM 서버
// Meta 공식 "Instagram API with Instagram Login" 의 Private Replies 기능을 사용합니다.
// 외부 패키지 없이 Node.js 18 이상에서 바로 실행됩니다.  실행: node server.js

const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// ---------- 설정 (환경변수) ----------
loadDotEnv(path.join(__dirname, ".env"));
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN || "";        // 웹훅 등록할 때 직접 정하는 아무 문자열
const APP_SECRET = process.env.IG_APP_SECRET || "";         // Meta 앱의 "Instagram 앱 시크릿 코드"
const ACCESS_TOKEN = process.env.IG_ACCESS_TOKEN || "";     // 내 인스타 계정의 액세스 토큰
const IG_USER_ID = process.env.IG_USER_ID || "me";          // 내 인스타 계정 ID (비워두면 me)
const API_VERSION = process.env.IG_API_VERSION || "v24.0";
const DRY_RUN = process.env.DRY_RUN === "1";                // 1 이면 실제 발송 없이 로그만

const RULES_FILE = path.join(__dirname, "rules.json");
const SENT_FILE = path.join(__dirname, "data", "sent.json");

// ---------- 이미 보낸 댓글 기록 (같은 댓글에 두 번 보내지 않기) ----------
fs.mkdirSync(path.dirname(SENT_FILE), { recursive: true });
let sent = {};
try { sent = JSON.parse(fs.readFileSync(SENT_FILE, "utf8")); } catch {}
function markSent(commentId, info) {
  sent[commentId] = { ...info, at: new Date().toISOString() };
  fs.writeFileSync(SENT_FILE, JSON.stringify(sent, null, 2));
}

// ---------- 규칙 ----------
function loadRules() {
  // 파일을 매번 읽으므로 rules.json 을 고치면 서버 재시작 없이 바로 반영됩니다.
  return JSON.parse(fs.readFileSync(RULES_FILE, "utf8"));
}

const norm = (s) => (s || "").toLowerCase().replace(/\s+/g, "");

function findRule(rules, mediaId, text) {
  const t = norm(text);
  for (const r of rules.rules || []) {
    if (r.enabled === false) continue;
    if (r.media_ids && r.media_ids.length && !r.media_ids.includes(mediaId)) continue;
    const hit = (r.keywords || []).some((k) =>
      r.match === "exact" ? t === norm(k) : t.includes(norm(k))
    );
    if (hit) return r;
  }
  return null;
}

function fill(template, vars) {
  return (template || "").replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}

// ---------- Instagram API 호출 ----------
async function igPost(urlPath, body) {
  const url = `https://graph.instagram.com/${API_VERSION}/${urlPath}`;
  if (DRY_RUN) { log("DRY_RUN 발송 생략", url, JSON.stringify(body)); return { dry_run: true }; }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ACCESS_TOKEN}` },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${JSON.stringify(json)}`);
  return json;
}

// 댓글 단 사람에게 DM (Private Reply): 댓글 1개당 1번, 댓글 후 7일 이내만 가능
function sendPrivateReply(commentId, text) {
  return igPost(`${IG_USER_ID}/messages`, {
    recipient: { comment_id: commentId },
    message: { text },
  });
}

// 댓글에 공개 답글 (선택)
function replyToComment(commentId, text) {
  return igPost(`${commentId}/replies`, { message: text });
}

// ---------- 웹훅 처리 ----------
async function handleComment(ownerId, v) {
  const commentId = v.id;
  const fromId = v.from && v.from.id;
  const username = (v.from && v.from.username) || "";
  const mediaId = v.media && v.media.id;

  if (!commentId) return;
  if (fromId && (fromId === ownerId || fromId === IG_USER_ID)) return; // 내가 단 댓글은 무시
  if (v.parent_id) return; // 답글(대댓글)은 무시
  if (sent[commentId]) return log("이미 처리한 댓글", commentId);

  const rules = loadRules();
  const rule = findRule(rules, mediaId, v.text);
  if (!rule) return log(`키워드 없음 @${username}: ${v.text}`);

  const vars = { username, comment: v.text || "" };
  try {
    await sendPrivateReply(commentId, fill(rule.dm, vars));
    log(`DM 발송 완료 → @${username} (규칙: ${rule.name || rule.keywords.join(",")})`);
    markSent(commentId, { username, rule: rule.name || "" });
    if (rule.public_reply) {
      const replies = [].concat(rule.public_reply);
      const pick = replies[Math.floor(Math.random() * replies.length)];
      await replyToComment(commentId, fill(pick, vars));
      log(`공개 답글 완료 → @${username}`);
    }
  } catch (e) {
    log(`발송 실패 @${username}:`, e.message);
  }
}

function verifySignature(raw, header) {
  if (!APP_SECRET) return true; // 시크릿 미설정 시 검사 생략 (테스트용)
  if (!header) return false;
  const expected = "sha256=" + crypto.createHmac("sha256", APP_SECRET).update(raw).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(header);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (url.pathname === "/" ) { res.end("insta-auto-dm 작동 중"); return; }

  // 1) Meta가 웹훅 주소를 확인할 때 (GET)
  if (req.method === "GET" && url.pathname === "/webhook") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" &&
               url.searchParams.get("hub.verify_token") === VERIFY_TOKEN;
    res.writeHead(ok ? 200 : 403);
    res.end(ok ? url.searchParams.get("hub.challenge") : "verify token mismatch");
    log(ok ? "웹훅 인증 성공" : "웹훅 인증 실패 (VERIFY_TOKEN 확인)");
    return;
  }

  // 2) 새 댓글 알림 (POST)
  if (req.method === "POST" && url.pathname === "/webhook") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      if (!verifySignature(raw, req.headers["x-hub-signature-256"])) {
        res.writeHead(401); res.end(); log("서명 불일치, 무시함"); return;
      }
      res.writeHead(200); res.end("EVENT_RECEIVED"); // Meta에는 바로 200 응답
      let body;
      try { body = JSON.parse(raw.toString("utf8")); } catch { return; }
      for (const entry of body.entry || []) {
        for (const ch of entry.changes || []) {
          if (ch.field === "comments" || ch.field === "live_comments") {
            handleComment(entry.id, ch.value || {}).catch((e) => log("오류", e.message));
          }
        }
      }
    });
    return;
  }

  res.writeHead(404); res.end();
});

server.listen(PORT, () => {
  log(`서버 시작: http://localhost:${PORT}  (웹훅 주소: /webhook)${DRY_RUN ? "  [DRY_RUN]" : ""}`);
  if (!ACCESS_TOKEN && !DRY_RUN) log("경고: IG_ACCESS_TOKEN 이 비어 있습니다.");
});

// ---------- 유틸 ----------
function log(...a) { console.log(new Date().toLocaleString("ko-KR"), ...a); }

function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}
