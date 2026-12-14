// 附件文件名里的时间戳（YYYYMMDD-HHmmss）：录音、粘贴进来的图片等没有原名可用的附件都用它
export function fileStamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(
    d.getSeconds()
  )}`;
}
