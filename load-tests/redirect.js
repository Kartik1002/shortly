// Load test for GET /:code. Started by app/server/scripts/benchmark-redirect.ts.
import { check } from "k6";
import http from "k6/http";

const codes = Number(__ENV.CODES);
const hot = __ENV.TRAFFIC === "hot";

export const options = {
  scenarios: {
    redirects: { executor: "constant-vus", vus: Number(__ENV.VUS), duration: __ENV.DURATION },
  },
  // Measure Shortly, not the destination website.
  maxRedirects: 0,
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};

export default function () {
  // Normal traffic: a few links are popular. Hot traffic: one link gets 90%.
  const index =
    hot && Math.random() < 0.9 ? 0 : Math.floor(codes * Math.pow(Math.random(), 3));
  const response = http.get(`${__ENV.BASE_URL}/b${String(index).padStart(6, "0")}`, {
    tags: { name: "redirect" },
  });
  check(response, { "is a 302": (r) => r.status === 302 });
}
