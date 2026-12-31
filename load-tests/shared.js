// Used by every load test. Settings come from environment variables:
//   BASE_URL, VUS, DURATION, CODES (number of links b000000, b000001, ...), TOKEN
import { check } from "k6";
import http from "k6/http";
import { Counter } from "k6/metrics";

const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";
const CODES = Number(__ENV.CODES || 5000);
export const redirects = new Counter("redirects");

export const options = (defaultVus) => ({
  scenarios: {
    traffic: {
      executor: "constant-vus",
      vus: Number(__ENV.VUS || defaultVus),
      duration: __ENV.DURATION || "15s",
    },
  },
  maxRedirects: 0, // Measure Shortly, not the destination website.
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
});

/** A few links are much more popular than the rest. */
export const popularCode = () => codeAt(Math.floor(CODES * Math.pow(Math.random(), 3)));
export const codeAt = (index) => `b${String(index).padStart(6, "0")}`;

export function visit(code) {
  redirects.add(1);
  const response = http.get(`${BASE_URL}/${code}`, { tags: { name: "redirect" } });
  check(response, { "expected status": (r) => r.status === 302 });
}

const headers = { Authorization: `Bearer ${__ENV.TOKEN}`, "Content-Type": "application/json" };

export function createUrl() {
  const body = JSON.stringify({ destinationUrl: `https://example.com/${__VU}/${__ITER}` });
  const response = http.post(`${BASE_URL}/api/v1/urls`, body, { headers, tags: { name: "create" } });
  check(response, { "expected status": (r) => r.status === 201 });
}

export function readUrl(code) {
  const response = http.get(`${BASE_URL}/api/v1/urls/${code}`, { headers, tags: { name: "read" } });
  check(response, { "expected status": (r) => r.status === 200 });
}
