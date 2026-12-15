// SPDX-License-Identifier: Apache-2.0
"use strict";

// Use Node's transport in the host realm, also when OpenFn imports the adaptor
// from a VM. No ambient job headers or authentication follow a directory URL.
const { request: http } = require("node:http");
const { request: https } = require("node:https");
const { URL } = require("node:url");
const maximumBytes = 4 * 1024 * 1024;

function base(value, development) {
  if (typeof value !== "string" || !URL.canParse(value)) throw new Error("Supply an absolute base URL");
  const url = new URL(value);
  const clean = url.origin + url.pathname.replace(/\/$/, "");
  if ((value !== clean && value !== clean + "/") || url.port === "0") {
    throw new Error("Use a canonical base URL without credentials, query or fragment");
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (development && !loopback) throw new Error("Development requires a loopback URL");
  if (url.protocol !== "https:" && !(development && url.protocol === "http:")) {
    throw new Error("Use HTTPS or explicitly select development for loopback HTTP");
  }
  return clean;
}

function invalidResponse(message) {
  return Object.assign(new Error(message), { invalidResponse: true });
}

function reader(origin, development) {
  const request = origin.startsWith("https:") ? https : http;
  return async (path, { headers = {}, requireNoStore = false } = {}) => {
    const response = await new Promise((resolve, reject) => {
      const req = request(origin + path, {
        method: "GET", headers: { accept: "application/json", ...headers },
        signal: AbortSignal.timeout(10000),
      }, resolve);
      req.once("error", () => reject(new Error("Connection failed. Check the configured URL and TLS.")));
      req.end();
    });
    try {
      const status = response.statusCode;
      if (status !== 200) throw Object.assign(new Error("GET refused (HTTP " + status + ")"), { status });
      const has = (name, value) => response.headers[name]?.split(",").some(v => v.trim().toLowerCase() === value);
      if (!development && has("registry-posture", "development")) {
        throw invalidResponse("Refused a development service. Check the configured URL.");
      }
      if (requireNoStore && !has("cache-control", "no-store")) {
        throw invalidResponse("Expected a private no-store response");
      }
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers["content-type"] ?? "")) {
        throw invalidResponse("Expected an application/json response");
      }
      const chunks = [];
      let bytes = 0;
      for await (const chunk of response) {
        bytes += chunk.length;
        if (bytes > maximumBytes) throw invalidResponse("Response exceeds 4 MiB");
        chunks.push(chunk);
      }
      try {
        return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch {
        throw invalidResponse("Invalid JSON response");
      }
    } finally {
      response.destroy();
    }
  };
}

module.exports = { base, reader };
