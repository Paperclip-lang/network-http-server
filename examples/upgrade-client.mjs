import assert from "node:assert/strict";
import { createConnection } from "node:net";

const socket = createConnection({ host: "127.0.0.1", port: 8080 });
socket.setTimeout(3000, () => socket.destroy(new Error("Timed out waiting for echo")));
try {
  const request = "GET /echo HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: echo\r\n\r\n";
  const message = "Hello over the upgraded TCP socket!";
  socket.write(request + message);
  let reply = "";
  for await (const chunk of socket) {
    reply += chunk.toString("utf8");
    if (reply.endsWith(message)) break;
  }
  assert.match(reply, /^HTTP\/1\.1 101 Switching Protocols\r\n/);
  assert.equal(reply.split("\r\n\r\n")[1], message);
  console.log(message);
} finally {
  socket.destroy();
}
