# @network/http-server

A callback-based HTTP server for Paper 0.6.0. It uses `@network/uv` for awaitable TCP. The accept loop and 16 concurrent connection tasks run on the same Paper executor thread.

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

## Run from the checkout

Run `paperclip install` once the dependency versions in the manifest are available in the registry. Before publication, use the matching `utils-uv-core` and `network-uv` source checkouts in `paper_modules/@utils/uv-core` and `paper_modules/@network/uv`. Copy the matching library from `paper_modules/@utils/uv-core/prebuilt/` to the example's output directory, then run the executable from that directory.

```sh
mkdir -p build
cp paper_modules/@utils/uv-core/prebuilt/linux-x64/paper_uv_core.so build/
paper build examples/server.paper -O2 -o build/server
(cd build && ./server)
```

On Windows, copy the bridge from `prebuilt/windows-x64`, build to `build/server.exe` and start it from `build`. The example prints an ephemeral port and accepts an optional bind hostname or IP as its first argument. Build `tests/settings.paper` to `build/settings` (with `.exe` on Windows), then run `node --test tests/http.test.mjs`. You can also use the [static build flags](https://github.com/Paperclip-lang/network-uv#build-one-executable) with the same example.
