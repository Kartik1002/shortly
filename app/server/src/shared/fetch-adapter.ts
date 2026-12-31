import { once } from "node:events";
import { createServer, request as httpRequest, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

const NO_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * Lets a Node request listener, such as an Express app, serve web-standard
 * requests. Neon Functions call `fetch(request)`, while Express needs Node's
 * own request and response objects. Requests pass through a private server on
 * the loopback interface, so Express sees completely ordinary HTTP.
 */
export function toFetchHandler(listener: RequestListener): (request: Request) => Promise<Response> {
  const server = createServer(listener);
  // This private server must not keep the process alive on its own.
  server.unref();
  server.on("connection", (socket) => socket.unref());
  const listening = once(server.listen(0, "127.0.0.1"), "listening");

  return async (request) => {
    await listening;
    const url = new URL(request.url);
    const headers = Object.fromEntries(request.headers);
    // Short links are looked up by hostname, so keep the public one.
    headers.host = url.host;

    const upstream = httpRequest({
      host: "127.0.0.1",
      port: (server.address() as AddressInfo).port,
      method: request.method,
      path: url.pathname + url.search,
      headers,
    });
    const responded = once(upstream, "response");
    upstream.end(request.body ? Buffer.from(await request.arrayBuffer()) : undefined);
    const [incoming] = await responded;

    const responseHeaders = new Headers();
    for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
      const name = incoming.rawHeaders[i];
      // These describe the loopback connection, not the public one.
      if (!/^(connection|keep-alive|transfer-encoding)$/i.test(name)) {
        responseHeaders.append(name, incoming.rawHeaders[i + 1]);
      }
    }
    const empty = NO_BODY_STATUSES.has(incoming.statusCode) || request.method === "HEAD";
    if (empty) incoming.resume();
    const body = empty ? null : (Readable.toWeb(incoming) as NodeReadableStream as ReadableStream);
    return new Response(body, { status: incoming.statusCode, headers: responseHeaders });
  };
}
