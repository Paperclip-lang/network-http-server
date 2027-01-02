# @network/http-server

A callback-based HTTP server for Paper 0.13.x. It uses `@network/uv` for awaitable TCP. The accept loop and 16 concurrent connection tasks run on the same Paper executor thread.

```paper
import { createServer, serve } from "@network/http-server";
import { HttpRequest, HttpResponse } from "@network/http-server/message";
import { Time } from "std:time";

async function main(): i32 {
    const server = createServer(async (move req: HttpRequest, move res: HttpResponse) => {
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        if (req.url == "/slow") await Time.sleep(250);
        return res.end("Hello from Paper!");
    });
    server.options.headersTimeout = 8000;
    server.options.keepAliveTimeout = 5000;
    const port = server.listen(8080, "127.0.0.1");
    if (port < 0) return 1;
    return await serve(move server);
}
```

`createServer` accepts a named async function or an anonymous async function without captures. Use `createServerWithClosure` for a callback that captures values. The callback owns its request and response. Use `return res.end(text)` or `return res.endBytes(move bytes)` to return the completed response.

The server supports HTTP/1.0 and HTTP/1.1, keep-alive, pipelined requests in order, `HEAD`, both length-delimited and chunked request bodies, and `100-continue`. It buffers request bodies up to 1 MiB and headers up to 16 KiB. See the HTTP/1.x framing rules in [RFC 9112](https://www.rfc-editor.org/rfc/rfc9112.html).

## Listen and server options

`listen(port)` binds to `127.0.0.1`. Use `listen(port, host)` to select an IPv4 address, IPv6 address or hostname. A hostname is resolved during startup and the listener uses the first address that can be bound. Use port `0` for an ephemeral port. The method returns the actual port or a negative status. Use `0.0.0.0` to listen on all IPv4 interfaces.

Set `server.options` before calling `serve`. Timeout values are in milliseconds. Use `0` to disable an individual timeout.

| Option | Default | Behavior |
|---|---:|---|
| `headersTimeout` | 10,000 | Time to receive a complete request header. Expiry sends HTTP 408 and closes the connection. |
| `requestTimeout` | 30,000 | Time to receive the complete request including its body. Expiry sends HTTP 408 and closes the connection. |
| `keepAliveTimeout` | 5,000 | Time to wait for the next request after writing a response. Expiry closes the idle connection. |
| `responseTimeout` | 30,000 | Time to write the response to the socket. Expiry closes the connection. |
| `maxConnections` | 16 | Concurrent connections handled by the executor. Valid range is 1–126. |
| `maxRequestsPerSocket` | 100 | Responses allowed on a connection. Use `0` for an unlimited count. |

The receive and response timeouts cover network I/O. Each async callback runs between those phases.

## Stream a request body

Register `server.onBodyStream(move limit, move handler)` before serving. The synchronous limit callback receives the parsed request headers. Return the decoded body limit in bytes for requests you want to stream. Return zero to use the normal buffered handler and its 1 MiB body limit. The limit is checked before agreeing to `Expect: 100-continue` for requests with a known length. Chunked bodies are checked as their chunks arrive.

The async handler receives `(move HttpRequest, move HttpResponse, move BodyReader)`. Call `await readBody(move reader)` from `@network/http-server/body`. Each result carries the updated `reader`, a bounded byte array in `data`, and `finished` or an HTTP error status. The bytes are decoded from HTTP framing. The server closes the connection after sending the streaming handler's response, including when a handler rejects an unread body.

## Stream a response

Set the response status and headers before starting the stream. `begin` sends the headers immediately. Each `await write` waits for the TCP write before allowing the producer to continue. Pass the writer with `move` and return the result of `await end` from the request callback.

```paper
import { HttpRequest, HttpResponse } from "@network/http-server/message";
import { begin, end, writeText } from "@network/http-server/stream";
import { Time } from "std:time";

async function handler(move req: HttpRequest, move res: HttpResponse): HttpResponse {
    res.setHeader("Content-Type", "text/plain");
    let writer = await begin(move res);
    writer = await writeText(move writer, "first\n");
    await Time.sleep(250);
    writer = await writeText(move writer, "second\n");
    return await end(move writer);
}
```

Use `write(move writer, move chunk)` for binary data. HTTP/1.1 uses chunked framing by default. HTTP/1.0 uses connection close to delimit an unknown-length response. `beginFixed(move res, length)` sets `Content-Length` for either version. A fixed-length stream closes the connection if the amount written differs from the declared size. HEAD and bodyless status codes send headers only. `responseTimeout` applies to each pending stream operation.

### Files and std:io

Import `pipeline` and `pipeFile` from `@network/http-server/io`. This entry point uses `Stream.readAsync` and `io.openReadAsync`, and handles a checked `FsError` when opening a file.

`return await pipeFile(move res, "assets/example.bin")` opens a regular file for reading and sends it in bounded chunks. It returns 404 if the file cannot be opened. For a known length, use `beginFixed` and `return await pipeline(move source, move writer)`. The pipeline awaits each socket write before reading the next chunk. The file operations run on Paper's native I/O workers, and the HTTP and TCP callbacks share the executor thread.

### Request socket and protocol upgrades

`req.socket` identifies the TCP connection. HTTP callbacks receive a buffered request body in `req.body`. Use `destroySocket(req.socket)` from `@network/http-server/socket` to close the connection.

Register an async function with `server.onUpgrade(handler)` before calling `serve`. The handler receives `(move req: HttpRequest, move head: u8[])`. It can send the 101 handshake and read or write raw bytes using `await socketRead(req.socket)` and `await socketWrite(req.socket, move data)`. Process `head` before reading the socket because it contains bytes already received after the HTTP headers. The server closes the socket when the upgrade callback returns. Raw reads and writes are available during this callback. Check `event.status` and `event.isEnd()` after a read, and check the returned status after a write. The upgrade API handles the TCP handoff. Implement the selected protocol's handshake and framing in the handler.


Use `server.onUpgradeWithClosure(move handler)` when the upgrade callback captures configuration. An adapter can call `copyUpgradeHandler()` to delegate requests to an existing fallback handler.

## Run the streaming examples

Copy the shared bridge to `build` as described below, or build with the static flags. Examples bind to loopback.

```sh
paper build examples/stream-and-upgrade.paper -O2 -o build/stream-and-upgrade
(cd build && ./stream-and-upgrade)
```

From another terminal, run `curl --no-buffer http://127.0.0.1:8080/stream` to see the two chunks arrive separately. Run `node examples/upgrade-client.mjs` to test the raw TCP echo after the HTTP upgrade.

With the compiler that includes the new `std:io` APIs, build the file example and serve one local file.

```sh
paper build examples/file-server.paper -O2 -o build/file-server
(cd build && ./file-server /absolute/path/to/local.bin)
```

From another terminal, run `curl http://127.0.0.1:8081/file -o received.bin`. On Windows use the `.exe` suffix and `curl.exe`.

## Run from the checkout

Run `paperclip install` to install the dependency versions in the manifest. Copy the matching library from `paper_modules/@utils/uv-core/prebuilt/` to the example's output directory, then run the executable from that directory.

```sh
mkdir -p build
cp paper_modules/@utils/uv-core/prebuilt/linux-x64/paper_uv_core.so build/
paper build examples/server.paper -O2 -o build/server
(cd build && ./server)
```

On Windows, copy the bridge from `prebuilt/windows-x64`, build to `build/server.exe` and start it from `build`. The example prints an ephemeral port and accepts an optional bind hostname or IP as its first argument. Build `tests/settings.paper` to `build/settings` (with `.exe` on Windows), and `tests/streams.paper` to `build/streams` with Paper 0.13.0, then run `node --test tests/http.test.mjs`. You can also use the [static build flags](https://github.com/Paperclip-lang/network-uv#build-one-executable) with the same example.
