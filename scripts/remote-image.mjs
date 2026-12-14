// 下载网络图片（浏览器开发模式）：与桌面端 lib.rs 的 fetch_remote_image 是同一套规则的两个实现。
// 粘贴进来的 HTML 里可能混着指向本机或内网的图片地址，后端替页面去下载，所以每一跳都只放行公网 http/https。
import net from "node:net";

const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 20_000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const privateNets = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) {
  privateNets.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) {
  privateNets.addSubnet(addr, prefix, "ipv6");
}

/** 本机、内网、链路本地、组播保留段的 IP 字面量。域名只认 localhost——解析后才落到内网的地址这里拦不住 */
function isPrivateHost(hostname) {
  let h = hostname;
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  // IPv4 映射的 IPv6（URL 解析后是十六进制写法）：还原成 IPv4 再按 IPv4 规则判
  const mapped = /^::ffff:([\da-f]{1,4}):([\da-f]{1,4})$/i.exec(h);
  if (mapped) {
    h = [parseInt(mapped[1], 16) >> 8, parseInt(mapped[1], 16) & 255, parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255].join(".");
  }
  if (net.isIPv4(h)) return privateNets.check(h, "ipv4");
  if (net.isIPv6(h)) return privateNets.check(h, "ipv6");
  return h === "localhost" || h.endsWith(".localhost");
}

/** 校验一个图片地址；通过返回解析后的 URL。allowPrivate 只有本机测试用 */
export function checkRemoteUrl(url, allowPrivate = false) {
  let u;
  try {
    u = new URL(String(url));
  } catch {
    throw new Error("图片地址无效");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("只支持 http / https 图片");
  if (!allowPrivate && (!u.hostname || isPrivateHost(u.hostname))) throw new Error("不允许访问本机或内网地址");
  return u;
}

async function readLimited(body, maxBytes) {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error("图片超过大小上限");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * 下载一张图片，返回 { base64, mime }。mime 是服务器声明的 Content-Type，没声明是空串——
 * 是不是图片、是哪种图片，最终由调用方按文件头判断（lib/imageBlob.ts）。
 */
export async function fetchRemoteImage(url, { allowPrivate = false, maxBytes = 25 * 1024 * 1024 } = {}) {
  let current = checkRemoteUrl(url, allowPrivate);
  for (let hops = 0; ; hops++) {
    if (hops > MAX_REDIRECTS) throw new Error("重定向次数过多");
    const res = await fetch(current, {
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "user-agent": USER_AGENT, accept: "image/*,*/*;q=0.8" },
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel();
      const location = res.headers.get("location");
      if (!location) throw new Error("重定向缺少地址");
      current = checkRemoteUrl(new URL(location, current).href, allowPrivate);
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`下载失败：HTTP ${res.status}`);
    }
    const mime = (res.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // 二进制流也算：不少图床不给 Content-Type。页面之类明确不是图片的直接拒绝
    if (mime && !mime.startsWith("image/") && mime !== "application/octet-stream") {
      await res.body?.cancel();
      throw new Error(`不是图片：${mime}`);
    }
    return { base64: Buffer.from(await readLimited(res.body, maxBytes)).toString("base64"), mime };
  }
}
