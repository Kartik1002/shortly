import express from "express";
import { toFetchHandler } from "../src/shared/fetch-adapter";

const app = express();
app.post("/echo", express.json(), (req, res) => {
  res.append("Set-Cookie", "a=1").append("Set-Cookie", "b=2");
  res.status(201).json({ host: req.hostname, query: req.query, body: req.body, auth: req.get("authorization") });
});
app.get("/go", (_req, res) => void res.status(302).set("Location", "https://example.com/").end());
app.delete("/gone", (_req, res) => void res.status(204).end());
const handle = toFetchHandler(app);

test("passes method, host, query, headers and body through", async () => {
  const response = await handle(
    new Request("https://sho.rt/echo?x=1", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer t" },
      body: JSON.stringify({ hello: "wörld" }),
    }),
  );
  expect(response.status).toBe(201);
  expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
  expect(await response.json()).toEqual({
    host: "sho.rt", query: { x: "1" }, body: { hello: "wörld" }, auth: "Bearer t",
  });
});

test("returns redirects instead of following them, and handles empty responses", async () => {
  const redirect = await handle(new Request("https://sho.rt/go"));
  expect([redirect.status, redirect.headers.get("location")]).toEqual([302, "https://example.com/"]);
  expect((await handle(new Request("https://sho.rt/gone", { method: "DELETE" }))).status).toBe(204);
});
