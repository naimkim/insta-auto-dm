// 가짜 댓글 알림을 내 서버에 보내서 동작을 확인하는 스크립트
// 사용: node test-webhook.js "정보 주세요"   (서버가 DRY_RUN=1 로 켜져 있어야 안전)
const crypto = require("crypto");
const text = process.argv[2] || "정보 주세요";
const url = process.env.URL || "http://localhost:3000/webhook";
const body = JSON.stringify({
  object: "instagram",
  entry: [{
    id: "OWNER_ID", time: Date.now(),
    changes: [{ field: "comments", value: {
      id: "test_" + Date.now(), text,
      from: { id: "12345", username: "test_user" },
      media: { id: "MEDIA_1", media_product_type: "FEED" },
    } }],
  }],
});
const headers = { "Content-Type": "application/json" };
if (process.env.IG_APP_SECRET)
  headers["X-Hub-Signature-256"] = "sha256=" + crypto.createHmac("sha256", process.env.IG_APP_SECRET).update(body).digest("hex");
fetch(url, { method: "POST", headers, body }).then(async (r) => console.log(r.status, await r.text()));
