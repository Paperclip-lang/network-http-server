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
    const port = server.listen(8080);
    if (port < 0) return 1;
    return await serve(move server);
}
```

`createServer` accepts a named async function or an anonymous async function without captures. Use `createServerWithClosure` for a callback that captures values. The callback owns its request and response. Use `return res.end(text)` or `return res.endBytes(move bytes)` to return the completed response.

The server supports HTTP/1.0 and HTTP/1.1, keep-alive, pipelined requests in order, `HEAD`, both length-delimited and chunked request bodies, and `100-continue`. It buffers request bodies up to 1 MiB and headers up to 16 KiB, allows 30 seconds to receive a request, and serves up to 100 requests per connection. The listener binds to loopback through the current TCP package. See the HTTP/1.x framing rules in [RFC 9112](https://www.rfc-editor.org/rfc/rfc9112.html).

## Run from the checkout

Run `paperclip install` in the repository. Copy the matching library from `paper_modules/@utils/uv-core/prebuilt/` to the example's output directory, then run the executable from that directory.

```sh
mkdir -p build
cp paper_modules/@utils/uv-core/prebuilt/linux-x64/paper_uv_core.so build/
paper build examples/server.paper -O2 -o build/server
(cd build && ./server)
```

On Windows, copy the bridge from `prebuilt/windows-x64`, build to `build/server.exe` and start it from `build`. The example prints an ephemeral port. Run `node --test tests/http.test.mjs` after building. You can also use the [static build flags](https://github.com/Paperclip-lang/network-uv#build-one-executable) with the same example.
