// 同步的 sha256（FIPS 180-4）：导入指纹、附件文件名用。浏览器的 crypto.subtle 是异步的，解析模块又不能用 Node 的 crypto，所以自己算。
const K = new Uint32Array(64), H0 = new Uint32Array(8);
{ let n = 2, i = 0; const frac = (x: number) => Math.floor((x - Math.floor(x)) * 2 ** 32);
  while (i < 64) { let prime = true; for (let f = 2; f * f <= n; f++) if (n % f === 0) { prime = false; break; } if (prime) { if (i < 8) H0[i] = frac(Math.sqrt(n)); K[i++] = frac(Math.cbrt(n)); } n++; } }

/** 可以分块喂的 sha256；大附件不必整个放进内存 */
export class Sha256 {
  declare private h: Uint32Array;
  declare private w: Uint32Array;
  declare private tail: Uint8Array;
  declare private used: number;
  declare private size: number;
  constructor(){ this.h = H0.slice(); this.w = new Uint32Array(64); this.tail = new Uint8Array(64); this.used = 0; this.size = 0; }
  private block(b: Uint8Array, at: number){
    const w = this.w, h = this.h;
    for (let i = 0; i < 16; i++, at += 4) w[i] = (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3];
    for (let i = 16; i < 64; i++) { const x = w[i - 15], y = w[i - 2]; w[i] = w[i - 16] + w[i - 7] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)); }
    let a = h[0], c1 = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], z = h[7];
    for (let i = 0; i < 64; i++) {
      const t1 = (z + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & c1) ^ (a & c) ^ (c1 & c))) | 0;
      z = g; g = f; f = e; e = (d + t1) | 0; d = c; c = c1; c1 = a; a = (t1 + t2) | 0;
    }
    h[0] += a; h[1] += c1; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += z;
  }
  update(b: Uint8Array): this{
    this.size += b.length; let i = 0;
    if (this.used) { i = Math.min(64 - this.used, b.length); this.tail.set(b.subarray(0, i), this.used); this.used += i; if (this.used < 64) return this; this.block(this.tail, 0); this.used = 0; }
    for (; i + 64 <= b.length; i += 64) this.block(b, i);
    this.tail.set(b.subarray(i)); this.used = b.length - i; return this;
  }
  /** 十六进制；取过结果后不要再喂 */
  hex(): string{
    const end = new Uint8Array(this.used < 56 ? 64 : 128), v = new DataView(end.buffer); end.set(this.tail.subarray(0, this.used)); end[this.used] = 0x80;
    v.setUint32(end.length - 8, Math.floor(this.size / 2 ** 29)); v.setUint32(end.length - 4, (this.size << 3) >>> 0);
    for (let i = 0; i < end.length; i += 64) this.block(end, i);
    return [...this.h].map(x => x.toString(16).padStart(8, '0')).join('');
  }
}
export const sha256 = (data: string | Uint8Array): string => new Sha256().update(typeof data === 'string' ? new TextEncoder().encode(data) : data).hex();
