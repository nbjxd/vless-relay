// Deno Deploy 版 vless-ws 中继（免前置、无需域名、免绑卡）
// 部署：deployctl deploy --project=NAME --prod deno_vless.ts
// 环境变量：UUID（必须）、PATH_SECRET（可选，自定义路径密钥）

const UUID = Deno.env.get("UUID") ?? "57d226fe-a1a3-44d7-9139-2f28b5b5f929";
const PATH_SECRET = Deno.env.get("PATH_SECRET") ?? "";

function uuidToBytes(s: string): Uint8Array {
  const h = s.replace(/-/g, "");
  const out = new Uint8Array(16);
  for (let i = 0; i < 16; i++) out[i] = parseInt(h.substr(i * 2, 2), 16);
  return out;
}
const UUID_BYTES = uuidToBytes(UUID);

function eq(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i];
  return r === 0;
}

function concat(chunks: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const c of chunks) n += c.length;
  const out = new Uint8Array(n);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out;
}

type Target = { host: string; port: number; head: Uint8Array; need: number };

// 解析 vless 请求头；need>0 表示数据还不够
function parseVless(buf: Uint8Array): Target {
  if (buf.length < 18) return { host: "", port: 0, head: new Uint8Array(0), need: 18 };
  if (buf[0] !== 0) throw new Error("bad version");
  if (!eq(buf.slice(1, 17), UUID_BYTES)) throw new Error("bad uuid");
  const optLen = buf[17];
  let p = 18 + optLen;
  if (buf.length < p + 4) return { host: "", port: 0, head: new Uint8Array(0), need: p + 4 };
  const cmd = buf[p];
  if (cmd !== 1 && cmd !== 2) throw new Error("bad cmd " + cmd);
  const port = (buf[p + 1] << 8) | buf[p + 2];
  const atyp = buf[p + 3];
  p += 4;
  let host = "";
  if (atyp === 1) {
    if (buf.length < p + 4) return { host: "", port: 0, head: new Uint8Array(0), need: p + 4 };
    host = Array.from(buf.slice(p, p + 4)).join(".");
    p += 4;
  } else if (atyp === 2) {
    if (buf.length < p + 1) return { host: "", port: 0, head: new Uint8Array(0), need: p + 1 };
    const len = buf[p];
    if (buf.length < p + 1 + len) return { host: "", port: 0, head: new Uint8Array(0), need: p + 1 + len };
    host = new TextDecoder().decode(buf.slice(p + 1, p + 1 + len));
    p += 1 + len;
  } else if (atyp === 3) {
    if (buf.length < p + 16) return { host: "", port: 0, head: new Uint8Array(0), need: p + 16 };
    const parts: string[] = [];
    for (let i = 0; i < 16; i += 2) parts.push(((buf[p + i] << 8) | buf[p + i + 1]).toString(16));
    host = parts.join(":");
    p += 16;
  } else {
    throw new Error("bad atyp " + atyp);
  }
  return { host, port, head: buf.slice(p), need: 0 };
}

Deno.serve({ port: Number(Deno.env.get("PORT") ?? 7860) }, (req: Request) => {
  const url = new URL(req.url);
  if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return new Response("deno-vless-ok", { status: 200 });
  }
  if (PATH_SECRET && !url.pathname.includes(PATH_SECRET)) {
    return new Response("not found", { status: 404 });
  }

  const { socket, response } = Deno.upgradeWebSocket(req);
  let conn: Deno.Conn | null = null;
  let writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  let acc: Uint8Array[] = [];
  let ready = false;
  let chain: Promise<void> = Promise.resolve();

  async function connect(t: Target): Promise<void> {
    conn = await Deno.connect({ hostname: t.host, port: t.port, transport: "tcp" });
    try { conn.setNoDelay(true); } catch (_) { /* ignore */ }
    writer = conn.writable.getWriter();
    ready = true;
    // vless 响应头：version=0, addonLength=0
    if (socket.readyState === WebSocket.OPEN) socket.send(new Uint8Array([0, 0]));
    if (t.head.length) await writer.write(t.head);

    const readLoop = async () => {
      const reader = conn!.readable.getReader();
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (socket.readyState === WebSocket.OPEN) socket.send(value);
        }
      } catch (_) { /* ignore */ }
      try { socket.close(); } catch (_) { /* ignore */ }
    };
    readLoop();
  }

  socket.onmessage = (ev: MessageEvent) => {
    const data = new Uint8Array(ev.data as ArrayBuffer);
    chain = chain.then(async () => {
      if (ready) {
        await writer!.write(data);
        return;
      }
      acc.push(data);
      let t: Target;
      try {
        t = parseVless(concat(acc));
      } catch (e) {
        try { socket.close(1002, String(e)); } catch (_) { /* ignore */ }
        return;
      }
      if (t.need > 0) return;
      const total = concat(acc);
      acc = [];
      t.head = total.slice(total.length - t.head.length);
      await connect(t);
    }).catch(() => {});
  };

  socket.onclose = () => { try { conn?.close(); } catch (_) { /* ignore */ } };
  socket.onerror = () => { try { conn?.close(); } catch (_) { /* ignore */ } };
  return response;
});
