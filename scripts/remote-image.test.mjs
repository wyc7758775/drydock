// 网络图片下载器的单元测试：node --test scripts/remote-image.test.mjs（npm run test:remote-image）
// 只起本机回环服务，不出网；allowPrivate 只在这些用例里打开。
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { checkRemoteUrl, fetchRemoteImage } from "./remote-image.mjs";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64"
);

function startServer() {
  const server = http.createServer((req, res) => {
    const send = (status, headers, body = "") => {
      res.writeHead(status, headers);
      res.end(body);
    };
    switch (req.url) {
      case "/img.png":
        return send(200, { "content-type": "image/png" }, PNG);
      case "/octet":
        return send(200, { "content-type": "application/octet-stream" }, PNG);
      case "/html":
        return send(200, { "content-type": "text/html; charset=utf-8" }, "<html></html>");
      case "/redirect":
        return send(302, { location: "/img.png" });
      case "/to-bad":
        return send(302, { location: "ftp://example.com/a.png" });
      case "/loop":
        return send(302, { location: "/loop" });
      case "/403":
        return send(403, { "content-type": "text/plain" }, "forbidden");
      default:
        return send(404, {}, "");
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

test("checkRemoteUrl：只放行公网 http/https", () => {
  for (const bad of ["", "not a url", "ftp://example.com/a.png", "file:///C:/a.png", "data:image/png;base64,AAAA"]) {
    assert.throws(() => checkRemoteUrl(bad), /无效|只支持/, JSON.stringify(bad));
  }
  const privateHosts = [
    "http://localhost/a.png",
    "http://a.localhost/a.png",
    "http://127.0.0.1/a.png",
    "http://127.1/a.png",
    "http://2130706433/a.png",
    "http://0x7f.0.0.1/a.png",
    "http://0.0.0.0/a.png",
    "http://10.1.2.3/a.png",
    "http://172.16.0.1/a.png",
    "http://172.31.255.254/a.png",
    "http://192.168.1.1/a.png",
    "http://169.254.169.254/latest/meta-data",
    "http://100.64.0.1/a.png",
    "http://[::1]/a.png",
    "http://[::ffff:127.0.0.1]/a.png",
    "http://[fd00::1]/a.png",
    "http://[fe80::1]/a.png",
  ];
  for (const bad of privateHosts) {
    assert.throws(() => checkRemoteUrl(bad), /本机或内网/, bad);
    assert.ok(checkRemoteUrl(bad, true), `allowPrivate 应放行 ${bad}`);
  }
  for (const ok of ["http://8.8.8.8/a.png", "https://example.com/a.png", "http://172.32.0.1/a.png"]) {
    assert.equal(checkRemoteUrl(ok).href, ok);
  }
});

test("fetchRemoteImage：下载、Content-Type、重定向与各条拒绝", async (t) => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const png = await fetchRemoteImage(`${base}/img.png`, { allowPrivate: true });
  assert.equal(png.base64, PNG.toString("base64"));
  assert.equal(png.mime, "image/png");

  assert.equal((await fetchRemoteImage(`${base}/octet`, { allowPrivate: true })).mime, "application/octet-stream");
  assert.equal(
    (await fetchRemoteImage(`${base}/redirect`, { allowPrivate: true })).base64,
    PNG.toString("base64")
  );

  await assert.rejects(fetchRemoteImage(`${base}/img.png`), /本机或内网/);
  // 每一跳都重新校验：重定向目标换了协议也照样拒绝
  await assert.rejects(fetchRemoteImage(`${base}/to-bad`, { allowPrivate: true }), /只支持/);
  await assert.rejects(fetchRemoteImage(`${base}/html`, { allowPrivate: true }), /不是图片/);
  await assert.rejects(fetchRemoteImage(`${base}/403`, { allowPrivate: true }), /HTTP 403/);
  await assert.rejects(fetchRemoteImage(`${base}/loop`, { allowPrivate: true }), /重定向次数过多/);
  await assert.rejects(
    fetchRemoteImage(`${base}/img.png`, { allowPrivate: true, maxBytes: 8 }),
    /大小上限/
  );
});
