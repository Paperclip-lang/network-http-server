import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { request } from "node:http";
import { createConnection } from "node:net";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

async function startServer(t, { app = "server", args = [] } = {}) {
  const suffix = process.platform === "win32" ? ".exe" : "";
  const override = app === "server" ? process.env.PAPER_HTTP_SERVER : process.env.PAPER_HTTP_SETTINGS;
  const executable = resolve(override ?? `build/${app}${suffix}`);
  const child = spawn(executable, args, { cwd: dirname(executable), stdio: ["ignore", "pipe", "pipe"] });
  const stopped = once(child, "close");
  let diagnostics = "";
  child.stderr.setEncoding("utf8").on("data", chunk => { diagnostics += chunk; });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout });
  const port = await Promise.race([
    once(lines, "line").then(([line]) => Number(line)),
    stopped.then(() => undefined),
  ]);
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65535, diagnostics);
  return port;
}

function exchange(port, path, { host = "127.0.0.1", method = "GET", headers, body, chunked = false, expectContinue = false } = {}) {
  return new Promise((resolve, reject) => {
    const client = request({ host, port, path, agent: false, method, headers }, response => {
      const fragments = [];
      response.on("data", chunk => fragments.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        bytes: Buffer.concat(fragments),
      }));
      response.on("error", reject);
    });
    const framing = expectContinue ? " (100-continue)" : chunked ? " (chunked)" : "";
    client.setTimeout(3000, () => client.destroy(new Error(`Timed out on ${method} ${path}${framing}`)));
    client.on("error", reject);
    if (expectContinue) {
      client.on("continue", () => client.end(body));
      client.flushHeaders();
    } else if (chunked) {
      client.write(body.subarray(0, 33000));
      client.end(body.subarray(33000));
    } else {
      client.end(body);
    }
  });
}

async function rawExchange(port, text, paused = 0) {
  const socket = createConnection({ host: "127.0.0.1", port });
  socket.setTimeout(3000, () => socket.destroy(new Error("Timed out waiting for the HTTP connection to close")));
  const chunks = [];
  const closed = new Promise(resolve => socket.once("close", resolve));
  let failure;
  socket.on("error", error => { failure = error; });
  try {
    if (paused) {
      const first = once(socket, "data");
      socket.write(text);
      chunks.push((await first)[0]);
      socket.pause();
      await Promise.race([delay(paused), closed]);
    } else socket.write(text);
    for await (const chunk of socket) chunks.push(chunk);
    await closed;
  } catch (error) {
    if (!paused || error.code !== "ECONNRESET") throw error;
    await closed;
  }
  if (failure && (!paused || failure.code !== "ECONNRESET")) throw failure;
  return Buffer.concat(chunks).toString("utf8");
}

test("dispatches callbacks independently and handles HTTP framing", { timeout: 15_000 }, async t => {
  const port = await startServer(t);
  const stalled = createConnection({ host: "127.0.0.1", port });
  t.after(() => stalled.destroy());
  await once(stalled, "connect");
  stalled.write("GET / HTTP/1.1\r\nHost: local");
  const completion = [];
  const slow = exchange(port, "/slow").then(response => { completion.push("slow"); return response; });
  await delay(35);
  const fast = exchange(port, "/").then(response => { completion.push("fast"); return response; });
  const [delayed, immediate] = await Promise.all([slow, fast]);
  assert.deepEqual(completion, ["fast", "slow"]);
  assert.equal(delayed.bytes.toString(), "slow");
  assert.equal(immediate.status, 200);
  assert.equal(immediate.bytes.toString(), "Hello from Paper!");

  const payload = Buffer.alloc(70_000);
  for (let index = 0; index < payload.length; index++) payload[index] = index % 256;
  const fixed = await exchange(port, "/echo", {
    method: "POST", headers: { "Content-Length": payload.length }, body: payload,
  });
  assert.equal(fixed.status, 200);
  assert.deepEqual(fixed.bytes, payload);
  const streamed = await exchange(port, "/echo", { method: "POST", body: payload, chunked: true });
  assert.equal(streamed.status, 200);
  assert.deepEqual(streamed.bytes, payload);
  const expect = await exchange(port, "/echo", {
    method: "POST", headers: { Expect: "100-continue", "Content-Length": payload.length },
    body: payload, expectContinue: true,
  });
  assert.equal(expect.status, 200);
  assert.deepEqual(expect.bytes, payload);

  const head = await exchange(port, "/", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.headers["content-length"], "17");
  assert.equal(head.bytes.length, 0);

  const pipeline = await rawExchange(port,
    "GET / HTTP/1.1\r\nHost: local\r\n\r\n" +
    "GET / HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n");
  assert.equal((pipeline.match(/HTTP\/1\.1 200 OK/g) ?? []).length, 2);
  assert.equal((pipeline.match(/Hello from Paper!/g) ?? []).length, 2);
  assert.match(pipeline, /Connection: close/);

  const invalid = await rawExchange(port,
    "POST /echo HTTP/1.1\r\nHost: local\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n");
  assert.match(invalid, /^HTTP\/1\.1 400 Bad Request/);
});

test("listens on a hostname and an IPv6 literal", { timeout: 12_000 }, async t => {
  const hostnamePort = await startServer(t, { args: ["localhost"] });
  const viaName = await exchange(hostnamePort, "/", { host: "localhost" });
  assert.equal(viaName.status, 200);
  const ipv6Port = await startServer(t, { args: ["::1"] });
  const viaIpv6 = await exchange(ipv6Port, "/", { host: "::1" });
  assert.equal(viaIpv6.status, 200);
});

test("enforces header, request and idle deadlines and the request limit", { timeout: 12_000 }, async t => {
  const port = await startServer(t, { app: "settings" });
  const header = await rawExchange(port, "GET / HTTP/1.1\r\nHost: local");
  assert.match(header, /^HTTP\/1\.1 408 Request Timeout/);
  const started = performance.now();
  const body = await rawExchange(port, "POST / HTTP/1.1\r\nHost: local\r\nContent-Length: 5\r\n\r\na");
  assert.match(body, /^HTTP\/1\.1 408 Request Timeout/);
  assert.ok(performance.now() - started >= 250);
  const idle = await rawExchange(port, "GET / HTTP/1.1\r\nHost: local\r\n\r\n");
  assert.match(idle, /^HTTP\/1\.1 200 OK/);
  assert.doesNotMatch(idle, /408 Request Timeout/);
  const pipeline = await rawExchange(port, "GET / HTTP/1.1\r\nHost: local\r\n\r\n".repeat(3));
  assert.equal((pipeline.match(/HTTP\/1\.1 200 OK/g) ?? []).length, 2);
  assert.match(pipeline, /Connection: close/);

  const stopped = await rawExchange(port, "GET /large HTTP/1.1\r\nHost: local\r\nConnection: close\r\n\r\n", 1200);
  assert.match(stopped, /^HTTP\/1\.1 200 OK/);
  const boundary = stopped.indexOf("\r\n\r\n");
  assert.ok(boundary > 0);
  assert.ok(stopped.length - boundary - 4 < 16 * 1024 * 1024);
});
