#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { planRegistration } from "../src/connector.js";

const usage = "Usage: registry-plan-connector <public-input.json>";

function readInput(file) {
  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    throw new Error("Cannot read input. Supply a readable local JSON file.");
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    // Node parse errors can include excerpts of the input file.
    throw new Error("Input must be a valid UTF-8 JSON document.");
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length !== 1) throw new Error(usage);
  if (args[0] === "--help") {
    console.log(usage);
    console.log("Preview an X-Road REST registration offline. No changes or grants are applied.");
  } else {
    if (args[0].startsWith("-")) throw new Error(usage);
    const plan = planRegistration(readInput(args[0]));
    console.log(JSON.stringify(plan, null, 2));
  }
} catch (error) {
  console.error(`registry-plan-connector: ${error.message}`);
  process.exitCode = 1;
}
