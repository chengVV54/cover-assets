// 协作与风险治理中心 - Node.js 22 后端
// 数据优先写入 QW Pages 注入的托管数据库（settings.app_state 整型快照），
// 无托管库或写入失败时回退进程内存；前端另有 localStorage 兜底，保证刷新不丢。
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";

let supabaseCreate = null;
try {
  supabaseCreate = (await import("@supabase/supabase-js")).createClient;
} catch {
  supabaseCreate = null;
}

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT || 8081);
const HOST = process.env.HOST || "0.0.0.0";

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY;
let db = null;
if (SUPABASE_URL && SUPABASE_ANON_KEY && supabaseCreate) {
  try {
    db = supabaseCreate(SUPABASE_URL, SUPABASE_ANON_KEY);
    console.log("[db] 托管数据库客户端已就绪");
  } catch (e) {
    console.error("[db] 客户端初始化失败，回退内存:", e.message);
    db = null;
  }
} else {
  console.warn("[db] 未注入 SUPABASE 环境变量，使用进程内存兜底（前端仍以 localStorage 为准）");
}

// 进程内存快照（托管库不可用或写入失败时的兜底存储）
let memoryState = null;

async function readState() {
  if (db) {
    try {
      const { data, error } = await db
        .from("settings")
        .select("value")
        .eq("key", "app_state")
        .maybeSingle();
      if (!error && data && data.value && Array.isArray(data.value.tasks)) {
        return { state: data.value, where: "db" };
      }
    } catch (e) {
      console.error("[db] 读取失败，回退内存:", e.message);
    }
  }
  return { state: memoryState, where: memoryState ? "memory" : "empty" };
}

async function writeState(next) {
  if (!next || !Array.isArray(next.tasks)) return "invalid";
  memoryState = next;
  if (db) {
    try {
      const { error } = await db.from("settings").upsert(
        { key: "app_state", value: next, updated_at: new Date().toISOString() },
        { onConflict: "key" },
      );
      if (!error) return "db";
      console.error("[db] 写入失败，已存内存:", error.message);
    } catch (e) {
      console.error("[db] 写入异常，已存内存:", e.message);
    }
  }
  return "memory";
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

async function serveStatic(res, urlPath) {
  const distDir = join(__dirname, process.env.DIST_DIR || "dist2");
  let filePath = join(distDir, urlPath === "/" ? "index.html" : urlPath);
  if (!existsSync(filePath)) filePath = join(distDir, "index.html"); // SPA 回退
  try {
    const data = await readFile(filePath);
    res.writeHead(200, { "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream" });
    res.end(data);
  } catch (e) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 not found（请先构建前端产物到 dist2）");
  }
}

function json(res, code, body) {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname === "/api/health") {
      return json(res, 200, { ok: true, db: !!db, mode: db ? "managed-db" : "memory" });
    }
    if (url.pathname === "/api/state" && req.method === "GET") {
      const { state, where } = await readState();
      return json(res, 200, state ?? {});
    }
    if (url.pathname === "/api/state" && req.method === "POST") {
      const payload = JSON.parse((await readBody(req)) || "{}");
      const where = await writeState(payload);
      return json(res, 200, { ok: where !== "invalid" && where !== "empty", where });
    }
    if (!url.pathname.startsWith("/api/")) return await serveStatic(res, url.pathname);
    json(res, 404, { error: "not found" });
  } catch (e) {
    console.error("[error]", url.pathname, e.message);
    json(res, 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`协作与风险治理中心已启动: http://${HOST}:${PORT}  模式=${db ? "managed-db" : "memory"}`);
});
